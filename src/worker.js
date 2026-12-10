// trustinspire.com: static site files, plus the project portal under /projects.
// Only /projects runs code (see run_worker_first in wrangler.jsonc); everything else is served as files.
import {
  normalisePassword, generatePassword, hashPassword, verifyPassword, passwordIndex,
  signSession, readSession, sessionCookie, getProject, putProject, slugify, cleanUrl,
  DOCUMENTS, SLUG_RE, readContacts, readEmergency, EMERGENCY_FIELDS, PHOTO_FOLDER,
} from './lib.js';
import { isAdmin } from './access.js';
import {
  dropboxConfigured, listFiles, openFile, resolveFolder, accountName, canUpload, thumbnail, uploadFile, DropboxError,
} from './dropbox.js';
import { ensureDevice, logEvent, readActivity, deleteActivity } from './activity.js';
import { loginPage, projectPage, adminList, adminForm, adminPassword, adminDenied, adminActivity } from './views.js';

const MAX_FAILED_LOGINS = 10; // per connection, per 15 minutes
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const RESERVED_SLUGS = new Set(['admin', 'login', 'logout', 'new']);

const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "img-src 'self' data: blob:",
    "style-src 'self' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    "script-src 'self' https://cdnjs.cloudflare.com",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "object-src 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex, nofollow',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (path !== '/projects' && !path.startsWith('/projects/')) return env.ASSETS.fetch(request);

    let response;
    try {
      response = await portal(request, env, url, path, ctx);
    } catch (err) {
      console.error(err);
      response = html('<!doctype html><title>Something went wrong</title><p>Something went wrong. Please try again.</p>', 500);
    }
    const headers = new Headers(response.headers);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
    // Project files come from Dropbox: never let one run as a page on this site.
    // PDFs keep the browser's built-in viewer; everything else is sandboxed.
    const fileKind = headers.get('X-Portal-File');
    // The offline helper may fetch Google Fonts to keep them for use without signal.
    if (headers.get('X-Portal-SW')) {
      headers.delete('X-Portal-SW');
      headers.set('Content-Security-Policy', "default-src 'self'; connect-src 'self' https://fonts.googleapis.com https://fonts.gstatic.com");
    }
    if (fileKind) {
      headers.delete('X-Portal-File');
      headers.set('Content-Security-Policy', fileKind === 'pdf'
        ? "default-src 'none'; frame-ancestors 'self'"
        : "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'");
      headers.set('X-Frame-Options', 'SAMEORIGIN');
    }
    if (!headers.has('Cache-Control')) headers.set('Cache-Control', 'no-store');
    return new Response(response.body, { status: response.status, headers });
  },
};

function html(body, status = 200, extra = {}) {
  return new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', ...extra } });
}

function redirect(location, extra = {}) {
  return new Response(null, { status: 303, headers: { Location: location, ...extra } });
}

// Every form posts back to this site; refuse posts that come from anywhere else.
function sameOrigin(request, url) {
  return request.headers.get('Origin') === url.origin;
}

async function portal(request, env, url, path, ctx) {
  const parts = path.split('/').slice(2); // ['', 'projects', ...rest]
  const method = request.method;

  if (method === 'POST' && !sameOrigin(request, url)) return html('Forbidden', 403);

  if (parts.length === 0) {
    return method === 'GET' || method === 'HEAD' ? html(loginPage()) : html('Method not allowed', 405);
  }
  if (parts[0] === 'login' && parts.length === 1 && method === 'POST') return login(request, env, ctx);
  if (parts[0] === 'admin') return admin(request, env, url, parts.slice(1));
  if (parts[0] === 'sw.js' && parts.length === 1 && method === 'GET') return serviceWorker(request, env, url);

  const slug = parts[0];
  const isFile = (parts[1] === 'files' || parts[1] === 'thumbs') && parts.length === 3;
  if (!SLUG_RE.test(slug) || (parts.length > 2 && !isFile)) return html(loginPage(), 404);
  const project = await getProject(env, slug);
  const signedIn = project ? await readSession(env, request, project) : false;

  if (parts.length === 1 && (method === 'GET' || method === 'HEAD')) {
    // Signed out, wrong project or no such project: the same login page, so addresses reveal nothing.
    if (!signedIn) return html(loginPage());
    // Background refreshes by "Save for offline" say how many documents they just saved.
    const sync = request.headers.get('X-Portal-Sync');
    const device = ensureDevice(request);
    if (method === 'GET' && sync === null) logEvent(env, ctx, request, slug, 'view', '', device.id);
    else if (Number(sync) > 0) logEvent(env, ctx, request, slug, 'offline', `${Number(sync)} documents`, device.id);
    const [files, uploads] = await Promise.all([projectFiles(env, project), uploadsOn(env, project)]);
    // The marker tells the offline helper this is a project page worth keeping, not the login page.
    return html(projectPage(project, files, { uploads, uploaded: url.searchParams.get('uploaded') }), 200, {
      'X-Portal-Page': 'project',
      ...(device.cookie ? { 'Set-Cookie': device.cookie } : {}),
    });
  }
  if (parts[1] === 'photos' && parts.length === 2 && method === 'POST') {
    if (!signedIn) return new Response('Not found', { status: 404 });
    return uploadPhotos(request, env, ctx, project);
  }
  if (parts[1] === 'thumbs' && method === 'GET') {
    if (!signedIn || !project.dropbox) return new Response('Not found', { status: 404 });
    return serveThumb(env, project, parts[2]);
  }
  if (parts[1] === 'manifest.webmanifest' && parts.length === 2 && method === 'GET') {
    if (!signedIn) return new Response('Not found', { status: 404 });
    return new Response(JSON.stringify(manifest(project)), {
      headers: { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'private, no-cache' },
    });
  }
  if (isFile && parts[1] === 'files' && (method === 'GET' || method === 'HEAD')) {
    if (!signedIn || !project.dropbox) return new Response('Not found', { status: 404 });
    return serveFile(env, project, parts[2], request, ctx);
  }
  if (parts[1] === 'photo' && method === 'GET') {
    if (!signedIn || !project.hasPhoto) return new Response('Not found', { status: 404 });
    const { value, metadata } = await env.PORTAL.getWithMetadata(`photo:${slug}`, 'arrayBuffer');
    if (!value) return new Response('Not found', { status: 404 });
    return new Response(value, {
      headers: { 'Content-Type': metadata?.type || 'image/jpeg', 'Cache-Control': 'private, max-age=86400' },
    });
  }
  if (parts[1] === 'logout' && method === 'POST') {
    if (signedIn) logEvent(env, ctx, request, slug, 'logout');
    return redirect('/projects', { 'Set-Cookie': sessionCookie(slug, '', 0) });
  }
  return html(loginPage(), 404);
}

// "Add to home screen": the installed app opens straight to this project.
function manifest(project) {
  const start = `/projects/${project.slug}`;
  return {
    id: start,
    name: `${project.name} · Inspire`,
    short_name: project.name.length > 24 ? 'Inspire project' : project.name,
    description: 'Project documents from Inspire',
    start_url: start,
    scope: start,
    display: 'standalone',
    background_color: '#16171a',
    theme_color: '#231f20',
    icons: [
      { src: '/assets/images/app-icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/assets/images/app-icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/assets/images/app-icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}

// The offline helper is kept in /assets but must be served from /projects to look after project pages.
async function serviceWorker(request, env, url) {
  const res = await env.ASSETS.fetch(new Request(new URL('/assets/js/portal-sw.js', url)));
  if (!res.ok) return new Response('Not found', { status: 404 });
  return new Response(res.body, {
    headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Portal-SW': '1' },
  });
}

// --- Project files (Dropbox) -------------------------------------------------

// { files } when the folder was read, { error } when Dropbox couldn't be reached, null when not set up.
async function projectFiles(env, project, { fresh = false } = {}) {
  if (!project.dropbox || !dropboxConfigured(env)) return null;
  try {
    return { files: await listFiles(env, project.dropbox.id, { fresh }) };
  } catch (err) {
    console.error('Dropbox list failed', err.status, err.summary || err);
    return { error: true };
  }
}

const FILE_TYPES = {
  pdf: ['application/pdf', 'pdf'],
  jpg: ['image/jpeg', 'image'], jpeg: ['image/jpeg', 'image'], png: ['image/png', 'image'],
  webp: ['image/webp', 'image'], gif: ['image/gif', 'image'], heic: ['image/heic', 'download'],
  txt: ['text/plain; charset=utf-8', 'text'],
};
const FILE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/; // Dropbox ids, without their "id:" prefix

async function serveFile(env, project, fileId, request, ctx) {
  if (!FILE_ID_RE.test(fileId) || !dropboxConfigured(env)) return new Response('Not found', { status: 404 });
  let opened;
  try {
    opened = await openFile(env, project.dropbox.id, fileId, request.headers.get('Range'));
  } catch (err) {
    console.error('Dropbox download failed', err.status, err.summary || err);
    return html('<!doctype html><title>Unavailable</title><p>This document is temporarily unavailable. Please try again shortly.</p>', 502);
  }
  if (!opened) return new Response('Not found', { status: 404 });

  const { file, res } = opened;
  const ext = (file.name.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
  const [type, kind] = FILE_TYPES[ext] || ['application/octet-stream', 'download'];
  const inline = kind !== 'download';
  const asciiName = file.name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const headers = {
    'Content-Type': type,
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    'Cache-Control': 'private, max-age=300',
    'Accept-Ranges': 'bytes',
    'X-Portal-File': kind,
  };
  for (const h of ['Content-Length', 'Content-Range']) {
    if (res.headers.get(h)) headers[h] = res.headers.get(h);
  }
  // One entry per opening: viewers that fetch a PDF in pieces only count the first piece, and
  // "Save for offline" downloads aren't openings.
  const range = request.headers.get('Range');
  if (request.method === 'GET' && !request.headers.get('X-Portal-Sync') && (!range || /^bytes=0-/.test(range))) {
    const base = project.dropbox.path ? `${project.dropbox.path.toLowerCase()}/` : null;
    const name = base && file.path_lower.startsWith(base) ? file.path_display.slice(base.length) : file.name;
    logEvent(env, ctx, request, project.slug, 'open', name);
  }
  return new Response(request.method === 'HEAD' ? null : res.body, { status: res.status, headers });
}

async function serveThumb(env, project, fileId) {
  if (!FILE_ID_RE.test(fileId) || !dropboxConfigured(env)) return new Response('Not found', { status: 404 });
  let res;
  try {
    res = await thumbnail(env, project.dropbox.id, fileId);
  } catch (err) {
    console.error('Dropbox thumbnail failed', err.status, err.summary || err);
    return new Response('Unavailable', { status: 502 });
  }
  if (!res) return new Response('Not found', { status: 404 });
  return new Response(res.body, {
    headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400', 'X-Portal-File': 'image' },
  });
}

// --- Progress photos ------------------------------------------------------------

const UPLOAD_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif' };
const MAX_UPLOAD_FILES = 10;
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

async function uploadsOn(env, project) {
  if (!project.allowUploads || !project.dropbox) return false;
  try {
    return await canUpload(env);
  } catch (err) {
    console.error('Dropbox permission check failed', err.status, err.summary || err);
    return false;
  }
}

// "2026-12-10 1432" in UK time, so photos sort by when they were added.
function stamp(date = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}${p.minute}`;
}

function safeName(text) {
  // Characters Dropbox and Windows don't allow in file names; "Kitchen: first fix" becomes "Kitchen - first fix".
  return String(text).replace(/\s*:\s*/g, ' - ').replace(/[\\/*?"<>|\x00-\x1f]+/g, '-').replace(/\s+/g, ' ').trim();
}

async function uploadPhotos(request, env, ctx, project) {
  const wantsJson = (request.headers.get('Accept') || '').includes('application/json');
  const back = `/projects/${project.slug}`;
  const reply = (status, body) => (wantsJson
    ? new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    : status === 200
      ? redirect(`${back}?uploaded=${body.added}#photos`)
      : html(`<!doctype html><title>Photos not added</title><p>${body.error.replace(/</g, '&lt;')}</p><p><a href="${back}#photos">Back to the project</a></p>`, status));

  if (!(await uploadsOn(env, project))) return reply(403, { error: 'Photo uploads are not switched on for this project.' });
  let form;
  try {
    form = await request.formData();
  } catch {
    return reply(400, { error: 'The upload did not arrive. Please try again.' });
  }
  const name = safeName(form.get('name') || '').slice(0, 40);
  const caption = safeName(form.get('caption') || '').slice(0, 80);
  const files = form.getAll('photos').filter((p) => p && typeof p === 'object' && p.size > 0);
  if (!name) return reply(400, { error: 'Add your name, so the team knows who took the photos.' });
  if (!files.length) return reply(400, { error: 'Choose at least one photo.' });
  if (files.length > MAX_UPLOAD_FILES) return reply(400, { error: `Add up to ${MAX_UPLOAD_FILES} photos at a time.` });
  for (const p of files) {
    if (!UPLOAD_TYPES[p.type]) return reply(400, { error: 'Photos must be JPEG, PNG, WebP or HEIC images.' });
    if (p.size > MAX_UPLOAD_BYTES) return reply(400, { error: 'One of the photos is too large (over 20 MB).' });
  }

  const when = stamp();
  let added = 0;
  try {
    for (const [i, p] of files.entries()) {
      const label = `${when} ${caption || 'Photo'}${files.length > 1 ? ` ${i + 1}` : ''} (${name})`;
      await uploadFile(env, project.dropbox.id, `${PHOTO_FOLDER}/${label}.${UPLOAD_TYPES[p.type]}`, await p.arrayBuffer());
      added++;
    }
  } catch (err) {
    console.error('Dropbox upload failed', err.status, err.summary || err);
    if (added) logEvent(env, ctx, request, project.slug, 'upload', `${added} photo${added === 1 ? '' : 's'} by ${name}`);
    return reply(502, { error: added ? `Only ${added} of ${files.length} photos were added. Please try the rest again.` : "Dropbox couldn't be reached. Please try again." , added });
  }
  logEvent(env, ctx, request, project.slug, 'upload', `${added} photo${added === 1 ? '' : 's'} by ${name}${caption ? `: ${caption}` : ''}`);
  return reply(200, { added });
}

async function login(request, env, ctx) {
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const limitKey = `rl:${ip}`;
  const failures = parseInt((await env.PORTAL.get(limitKey)) || '0', 10);
  if (failures >= MAX_FAILED_LOGINS) return html(loginPage({ locked: true }), 429);

  const form = await request.formData();
  const password = normalisePassword(form.get('password'));
  let project = null;
  if (password.length >= 8) {
    const slug = await env.PORTAL.get(`pwidx:${await passwordIndex(env, password)}`);
    const candidate = slug ? await getProject(env, slug) : null;
    if (candidate && (await verifyPassword(password, candidate))) project = candidate;
  }

  if (!project) {
    await env.PORTAL.put(limitKey, String(failures + 1), { expirationTtl: 900 });
    return html(loginPage({ error: "That password doesn't match a project. Check it and try again." }), 401);
  }

  const token = await signSession(env, project.slug, project.sessionVersion);
  const device = ensureDevice(request);
  logEvent(env, ctx, request, project.slug, 'login', '', device.id);
  const headers = new Headers({ Location: `/projects/${project.slug}` });
  headers.append('Set-Cookie', sessionCookie(project.slug, token));
  if (device.cookie) headers.append('Set-Cookie', device.cookie);
  return new Response(null, { status: 303, headers });
}

// --- Admin ------------------------------------------------------------------

async function admin(request, env, url, parts) {
  if (!(await isAdmin(request, env))) return html(adminDenied(), 403);
  const method = request.method;

  if (parts.length === 0 && method === 'GET') {
    const list = await env.PORTAL.list({ prefix: 'project:' });
    const projects = list.keys
      .map((k) => ({ slug: k.name.slice('project:'.length), name: k.metadata?.name || k.name.slice('project:'.length) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    let dropbox = { connected: false };
    if (dropboxConfigured(env)) {
      try {
        dropbox = { connected: true, account: await accountName(env), uploads: await canUpload(env) };
      } catch (err) {
        console.error('Dropbox status check failed', err.status, err.summary || err);
        dropbox = { connected: false, broken: true };
      }
    }
    return html(adminList(projects, url.origin, dropbox));
  }

  if (parts[0] === 'new' && parts.length === 1) {
    if (method === 'GET') return html(adminForm());
    if (method === 'POST') return createProject(request, env, url);
  }

  if (parts.length === 1 && SLUG_RE.test(parts[0])) {
    const project = await getProject(env, parts[0]);
    if (!project) return redirect('/projects/admin');
    // A fresh look at the folder, so staff can check a new drawing has reached the portal.
    if (method === 'GET') {
      const [files, writable] = await Promise.all([
        projectFiles(env, project, { fresh: true }),
        dropboxConfigured(env) ? canUpload(env).catch(() => false) : false,
      ]);
      return html(adminForm({ project, files, writable }));
    }
    if (method === 'POST') {
      const form = await request.formData();
      const action = form.get('action');
      if (action === 'save') return saveProject(env, project, form);
      if (action === 'reset') return resetPassword(env, project, url);
      if (action === 'delete') return deleteProject(env, project, form);
    }
  }
  if (parts.length === 2 && parts[1] === 'activity' && SLUG_RE.test(parts[0]) && method === 'GET') {
    const project = await getProject(env, parts[0]);
    if (!project) return redirect('/projects/admin');
    return html(adminActivity(project, await readActivity(env, project.slug)));
  }
  return redirect('/projects/admin');
}

// Reads the shared fields; returns an error message or null.
async function applyForm(env, project, form) {
  const name = String(form.get('name') || '').trim();
  if (!name) return 'Give the project a name.';
  project.name = name.slice(0, 120);
  project.location = String(form.get('location') || '').trim().slice(0, 120);

  const links = {};
  for (const [key, label] of DOCUMENTS) {
    const clean = cleanUrl(form.get(`link_${key}`));
    if (clean === null) return `The ${label.toLowerCase()} link must be a full web address starting with https://`;
    if (clean) links[key] = clean;
  }
  project.links = links;

  const { contacts, error: contactError } = readContacts(form);
  if (contactError) return contactError;
  project.contacts = contacts;

  const { emergency, error: emergencyError } = readEmergency(form);
  if (emergencyError) return emergencyError;
  if (emergency) project.emergency = emergency; else delete project.emergency;
  project.allowUploads = form.get('allow_uploads') === 'on';

  const folderInput = String(form.get('dropbox_folder') || '').trim();
  if (!folderInput) {
    delete project.dropbox;
  } else if (folderInput !== project.dropbox?.path) {
    if (!dropboxConfigured(env)) return 'Dropbox is not connected yet, so a folder cannot be chosen. See README-portal.md.';
    try {
      project.dropbox = await resolveFolder(env, folderInput);
    } catch (err) {
      if (err instanceof DropboxError && err.status === 400) return err.message;
      console.error('Dropbox folder check failed', err.status, err.summary || err);
      return "Couldn't reach Dropbox to check that folder. Try again in a moment.";
    }
  }

  const photo = form.get('photo');
  if (photo && typeof photo === 'object' && photo.size > 0) {
    if (!PHOTO_TYPES.includes(photo.type)) return 'The photograph must be a JPEG, PNG or WebP image.';
    if (photo.size > MAX_PHOTO_BYTES) return 'The photograph is too large. Use one under 8 MB.';
    await env.PORTAL.put(`photo:${project.slug}`, await photo.arrayBuffer(), { metadata: { type: photo.type } });
    project.hasPhoto = true;
    project.photoVersion = (project.photoVersion || 0) + 1;
  }
  return null;
}

async function newPassword(env, project) {
  for (let i = 0; i < 5; i++) {
    const password = generatePassword();
    const normalised = normalisePassword(password);
    const index = await passwordIndex(env, normalised);
    if (await env.PORTAL.get(`pwidx:${index}`)) continue; // already used by another project
    const { hash, salt, iterations } = await hashPassword(normalised);
    if (project.pwIndex) await env.PORTAL.delete(`pwidx:${project.pwIndex}`);
    Object.assign(project, { pwHash: hash, pwSalt: salt, pwIterations: iterations, pwIndex: index });
    project.sessionVersion = (project.sessionVersion || 0) + 1; // signs out the old password's sessions
    await env.PORTAL.put(`pwidx:${index}`, project.slug);
    return password;
  }
  throw new Error('Could not generate a unique password');
}

async function createProject(request, env, url) {
  const form = await request.formData();
  const name = String(form.get('name') || '').trim();
  const slug = String(form.get('slug') || '').trim().toLowerCase() || slugify(name);
  // What was typed, so a rejected form comes back filled in.
  const values = {
    name,
    location: String(form.get('location') || ''),
    dropbox: form.get('dropbox_folder') ? { path: String(form.get('dropbox_folder')) } : null,
    links: Object.fromEntries(DOCUMENTS.map(([k]) => [k, String(form.get(`link_${k}`) || '')])),
    contacts: contactValues(form),
    emergency: emergencyValues(form),
    allowUploads: form.get('allow_uploads') === 'on',
  };

  if (!SLUG_RE.test(slug) || RESERVED_SLUGS.has(slug)) {
    return html(adminForm({ values, error: 'Choose a web address using lower-case letters, numbers and dashes.' }), 400);
  }
  if (await getProject(env, slug)) {
    return html(adminForm({ values, error: `A project already uses /projects/${slug}. Choose a different web address.` }), 409);
  }

  const project = { slug, createdAt: new Date().toISOString(), hasPhoto: false, sessionVersion: 0 };
  const error = await applyForm(env, project, form);
  if (error) {
    if (project.hasPhoto) await env.PORTAL.delete(`photo:${slug}`);
    return html(adminForm({ values, error }), 400);
  }
  const password = await newPassword(env, project);
  await putProject(env, project);
  return html(adminPassword(project, password, url.origin), 201);
}

// What was typed into the contact rows, to refill the form after an error.
function contactValues(form) {
  return [0, 1, 2, 3].map((i) => Object.fromEntries(['name', 'role', 'phone', 'email']
    .map((f) => [f, String(form.get(`contact_${f}_${i}`) || '')])));
}

function emergencyValues(form) {
  const out = {};
  for (const [k] of EMERGENCY_FIELDS) out[k] = String(form.get(`emergency_${k}`) || '');
  return out;
}

async function saveProject(env, project, form) {
  const before = { ...project };
  const error = await applyForm(env, project, form);
  if (error) {
    const typed = { ...before, contacts: contactValues(form), emergency: emergencyValues(form), allowUploads: form.get('allow_uploads') === 'on' };
    return html(adminForm({ project: typed, error }), 400);
  }
  await putProject(env, project);
  return redirect(`/projects/admin/${project.slug}`);
}

async function resetPassword(env, project, url) {
  const password = await newPassword(env, project);
  await putProject(env, project);
  return html(adminPassword(project, password, url.origin));
}

async function deleteProject(env, project, form) {
  if (String(form.get('confirm') || '').trim() !== project.slug) {
    return html(adminForm({ project, error: `To delete, type ${project.slug} in the confirmation box.` }), 400);
  }
  await Promise.all([
    env.PORTAL.delete(`project:${project.slug}`),
    env.PORTAL.delete(`photo:${project.slug}`),
    project.pwIndex ? env.PORTAL.delete(`pwidx:${project.pwIndex}`) : null,
    deleteActivity(env, project.slug),
  ]);
  return redirect('/projects/admin');
}
