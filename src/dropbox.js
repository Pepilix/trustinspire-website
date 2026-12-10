// Read-only Dropbox connection. The team keeps working in Dropbox as usual; the portal lists the
// files in each project's chosen folder and streams them to signed-in visitors. No Dropbox shared
// links are created or exposed, so a forwarded portal page is useless without the project password.
//
// Setup: `node scripts/connect-dropbox.mjs <app key>` stores DROPBOX_REFRESH_TOKEN and
// DROPBOX_APP_KEY as Cloudflare secrets (PKCE sign-in, so no app secret is needed). Scopes: account_info.read, files.metadata.read,
// files.content.read, sharing.read, and files.content.write for progress photo uploads (the only
// thing the portal ever writes: new photos into the project's "Progress photos" folder).

const LIST_TTL_MS = 60 * 1000;
const MAX_LIST_PAGES = 20; // 2,000 entries a page

let token = { value: null, expires: 0, scope: '' };
let pathRoot = { header: undefined, checkedAt: 0 };
const listCache = new Map();

export function dropboxConfigured(env) {
  return Boolean(env.DROPBOX_APP_KEY && env.DROPBOX_REFRESH_TOKEN);
}

function apiBase(env) {
  // DROPBOX_API_BASE is only for local tests against a mock; production uses Dropbox itself.
  const base = env.DROPBOX_API_BASE;
  return {
    api: base ? `${base}/api` : 'https://api.dropboxapi.com',
    content: base ? `${base}/content` : 'https://content.dropboxapi.com',
  };
}

export class DropboxError extends Error {
  constructor(message, status, summary) {
    super(message);
    this.status = status;
    this.summary = summary || '';
  }
}

async function accessToken(env) {
  if (token.value && Date.now() < token.expires) return token.value;
  const res = await fetch(`${apiBase(env).api}/oauth2/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: env.DROPBOX_REFRESH_TOKEN,
      client_id: env.DROPBOX_APP_KEY,
    }),
  });
  if (!res.ok) throw new DropboxError('Dropbox sign-in failed', res.status, await res.text());
  const data = await res.json();
  token = { value: data.access_token, expires: Date.now() + Math.max(60, (data.expires_in || 3600) - 300) * 1000, scope: data.scope || '' };
  return token.value;
}

// Dropbox-API-Arg and -Path-Root must be ASCII: escape anything else as \uXXXX.
function asciiJson(obj) {
  return JSON.stringify(obj).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

// Business accounts keep team folders outside the member's home folder; address the team root.
async function rootHeader(env, auth) {
  if (pathRoot.header !== undefined && Date.now() - pathRoot.checkedAt < 3600e3) return pathRoot.header;
  const res = await fetch(`${apiBase(env).api}/2/users/get_current_account`, {
    method: 'POST', headers: { Authorization: `Bearer ${auth}` },
  });
  if (!res.ok) throw new DropboxError('Dropbox account check failed', res.status, await res.text());
  const info = (await res.json()).root_info || {};
  pathRoot = {
    header: info.root_namespace_id && info.root_namespace_id !== info.home_namespace_id
      ? asciiJson({ '.tag': 'root', root: info.root_namespace_id })
      : null,
    checkedAt: Date.now(),
  };
  return pathRoot.header;
}

async function headers(env, extra = {}) {
  const auth = await accessToken(env);
  const root = await rootHeader(env, auth);
  return { Authorization: `Bearer ${auth}`, ...(root ? { 'Dropbox-API-Path-Root': root } : {}), ...extra };
}

async function rpc(env, endpoint, args) {
  const res = await fetch(`${apiBase(env).api}/2/${endpoint}`, {
    method: 'POST',
    headers: await headers(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(args),
  });
  if (!res.ok) {
    const text = await res.text();
    let summary = text;
    try { summary = JSON.parse(text).error_summary || text; } catch { /* plain text error */ }
    throw new DropboxError(`Dropbox ${endpoint} failed`, res.status, summary);
  }
  return res.json();
}

// Photo uploads need the write permission, granted when Dropbox was connected.
// Renewed access tokens don't say which permissions they carry, so ask Dropbox: an empty upload
// session needs the write permission but creates nothing (unused sessions simply expire).
// A "yes" is remembered for an hour; a "no" for a minute, and a new connection starts afresh.
let writeCheck = { ok: null, at: 0, conn: '' };
export async function canUpload(env) {
  if (!dropboxConfigured(env)) return false;
  await accessToken(env);
  if (token.scope) return token.scope.split(' ').includes('files.content.write');
  const conn = env.DROPBOX_REFRESH_TOKEN.slice(-12);
  if (writeCheck.conn === conn && writeCheck.ok !== null && Date.now() - writeCheck.at < (writeCheck.ok ? 3600e3 : 60e3)) return writeCheck.ok;
  const res = await fetch(`${apiBase(env).content}/2/files/upload_session/start`, {
    method: 'POST',
    headers: await headers(env, { 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': asciiJson({ close: true }) }),
    body: new Uint8Array(0),
  });
  if (res.status >= 500 || res.status === 429) throw new DropboxError('Dropbox permission check failed', res.status, await res.text());
  await res.body?.cancel();
  writeCheck = { ok: res.ok, at: Date.now(), conn };
  return writeCheck.ok;
}

export async function accountName(env) {
  const res = await fetch(`${apiBase(env).api}/2/users/get_current_account`, {
    method: 'POST', headers: { Authorization: `Bearer ${await accessToken(env)}` },
  });
  if (!res.ok) throw new DropboxError('Dropbox account check failed', res.status, await res.text());
  const a = await res.json();
  return `${a.name?.display_name || 'Dropbox'} (${a.email || 'unknown email'})`;
}

// Admin enters a folder path ("/Projects/82 Cavendish Street/Portal") or a Dropbox folder link.
// Returns { id, path } or throws a DropboxError with a message fit to show the admin.
export async function resolveFolder(env, input) {
  const value = String(input || '').trim();
  let meta;
  try {
    if (/^https:\/\/(www\.)?dropbox\.com\//i.test(value)) {
      meta = await rpc(env, 'sharing/get_shared_link_metadata', { url: value });
      if (!meta.id || !meta.path_lower) {
        throw new DropboxError("That link isn't for a folder in the connected Dropbox account. Paste the folder's path instead.", 400);
      }
      meta = await rpc(env, 'files/get_metadata', { path: meta.id });
    } else {
      const path = `/${value.replace(/^\/+|\/+$/g, '')}`;
      meta = await rpc(env, 'files/get_metadata', { path });
    }
  } catch (err) {
    if (err instanceof DropboxError && /not_found|path\/not_found|shared_link_not_found|shared_link_access_denied/.test(err.summary)) {
      throw new DropboxError("Dropbox can't find that folder. Check the path, or copy it from Dropbox.", 400);
    }
    throw err;
  }
  if (meta['.tag'] !== 'folder') throw new DropboxError('That is a file, not a folder. Choose the folder that holds the documents.', 400);
  return { id: meta.id, path: meta.path_display };
}

const HIDDEN = /^(\.|~\$)|^(desktop\.ini|thumbs\.db|icon\r)$/i;

// All files under the folder, including subfolders, with paths relative to it.
export async function listFiles(env, folderId, { fresh = false } = {}) {
  const cached = listCache.get(folderId);
  if (!fresh && cached && Date.now() - cached.at < LIST_TTL_MS) return cached.files;

  const folder = await rpc(env, 'files/get_metadata', { path: folderId });
  const base = folder.path_lower;
  const entries = [];
  let page = await rpc(env, 'files/list_folder', { path: folderId, recursive: true, limit: 2000 });
  entries.push(...page.entries);
  for (let i = 1; page.has_more && i < MAX_LIST_PAGES; i++) {
    page = await rpc(env, 'files/list_folder/continue', { cursor: page.cursor });
    entries.push(...page.entries);
  }

  const files = entries
    .filter((f) => f['.tag'] === 'file' && f.path_lower.startsWith(`${base}/`))
    .map((f) => {
      const rel = f.path_display.slice(base.length + 1);
      const parts = rel.split('/');
      return {
        id: f.id.replace(/^id:/, ''),
        name: f.name,
        folder: parts.slice(0, -1).join(' / '),
        modified: f.server_modified,
        size: f.size,
        hidden: parts.some((p) => HIDDEN.test(p)),
      };
    })
    .filter((f) => !f.hidden)
    .sort((a, b) => a.folder.localeCompare(b.folder, 'en', { numeric: true })
      || a.name.localeCompare(b.name, 'en', { numeric: true }));

  listCache.set(folderId, { at: Date.now(), files });
  return files;
}

// The file's metadata, but only if it sits inside the project's folder.
async function fileInFolder(env, folderId, fileId) {
  const [file, folder] = await Promise.all([
    rpc(env, 'files/get_metadata', { path: `id:${fileId}` }).catch((err) => {
      if (err instanceof DropboxError && err.status === 409) return null;
      throw err;
    }),
    rpc(env, 'files/get_metadata', { path: folderId }),
  ]);
  if (!file || file['.tag'] !== 'file' || !file.path_lower.startsWith(`${folder.path_lower}/`)) return null;
  return file;
}

// Streams one file, but only if it sits inside the project's folder.
export async function openFile(env, folderId, fileId, range) {
  const file = await fileInFolder(env, folderId, fileId);
  if (!file) return null;

  const res = await fetch(`${apiBase(env).content}/2/files/download`, {
    method: 'POST',
    headers: await headers(env, {
      'Dropbox-API-Arg': asciiJson({ path: `id:${fileId}` }),
      ...(range ? { Range: range } : {}),
    }),
  });
  if (!res.ok && res.status !== 206) throw new DropboxError('Dropbox download failed', res.status, await res.text());
  return { file, res };
}

// A small JPEG preview of an image in the project's folder, for the photo gallery.
export async function thumbnail(env, folderId, fileId) {
  const file = await fileInFolder(env, folderId, fileId);
  if (!file) return null;
  const res = await fetch(`${apiBase(env).content}/2/files/get_thumbnail_v2`, {
    method: 'POST',
    headers: await headers(env, {
      'Dropbox-API-Arg': asciiJson({ resource: { '.tag': 'path', path: `id:${fileId}` }, format: 'jpeg', size: 'w640h480', mode: 'bestfit' }),
    }),
  });
  if (!res.ok) throw new DropboxError('Dropbox thumbnail failed', res.status, await res.text());
  return res;
}

// Adds a new file under the project's folder (never overwrites: Dropbox renames on a clash).
export async function uploadFile(env, folderId, relativePath, bytes) {
  const folder = await rpc(env, 'files/get_metadata', { path: folderId });
  const res = await fetch(`${apiBase(env).content}/2/files/upload`, {
    method: 'POST',
    headers: await headers(env, {
      'Content-Type': 'application/octet-stream',
      'Dropbox-API-Arg': asciiJson({ path: `${folder.path_display}/${relativePath}`, mode: 'add', autorename: true, mute: true }),
    }),
    body: bytes,
  });
  if (!res.ok) throw new DropboxError('Dropbox upload failed', res.status, await res.text());
  listCache.delete(folderId);
  return res.json();
}
