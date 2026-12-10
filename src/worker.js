// trustinspire.com: static site files, plus the project portal under /projects.
// Only /projects runs code (see run_worker_first in wrangler.jsonc); everything else is served as files.
import {
  normalisePassword, generatePassword, hashPassword, verifyPassword, passwordIndex,
  signSession, readSession, sessionCookie, getProject, putProject, slugify, cleanUrl,
  DOCUMENTS, SLUG_RE, readContacts,
} from './lib.js';
import { isAdmin } from './access.js';
import { dropboxConfigured, listFiles, openFile, resolveFolder, accountName, DropboxError } from './dropbox.js';
import { loginPage, projectPage, adminList, adminForm, adminPassword, adminDenied } from './views.js';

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
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (path !== '/projects' && !path.startsWith('/projects/')) return env.ASSETS.fetch(request);

    let response;
    try {
      response = await portal(request, env, url, path);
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

async function portal(request, env, url, path) {
  const parts = path.split('/').slice(2); // ['', 'projects', ...rest]
  const method = request.method;

  if (method === 'POST' && !sameOrigin(request, url)) return html('Forbidden', 403);

  if (parts.length === 0) {
    return method === 'GET' || method === 'HEAD' ? html(loginPage()) : html('Method not allowed', 405);
  }
  if (parts[0] === 'login' && parts.length === 1 && method === 'POST') return login(request, env);
  if (parts[0] === 'admin') return admin(request, env, url, parts.slice(1));
  if (parts[0] === 'sw.js' && parts.length === 1 && method === 'GET') return serviceWorker(request, env, url);

  const slug = parts[0];
  const isFile = parts[1] === 'files' && parts.length === 3;
  if (!SLUG_RE.test(slug) || (parts.length > 2 && !isFile)) return html(loginPage(), 404);
  const project = await getProject(env, slug);
  const signedIn = project ? await readSession(env, request, project) : false;

  if (parts.length === 1 && (method === 'GET' || method === 'HEAD')) {
    // Signed out, wrong project or no such project: the same login page, so addresses reveal nothing.
    if (!signedIn) return html(loginPage());
    // The marker tells the offline helper this is a project page worth keeping, not the login page.
    return html(projectPage(project, await projectFiles(env, project)), 200, { 'X-Portal-Page': 'project' });
  }
  if (parts[1] === 'manifest.webmanifest' && parts.length === 2 && method === 'GET') {
    if (!signedIn) return new Response('Not found', { status: 404 });
    return new Response(JSON.stringify(manifest(project)), {
      headers: { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'private, no-cache' },
    });
  }
  if (isFile && (method === 'GET' || method === 'HEAD')) {
    if (!signedIn || !project.dropbox) return new Response('Not found', { status: 404 });
    return serveFile(env, project, parts[2], request);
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

async function serveFile(env, project, fileId, request) {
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
  return new Response(request.method === 'HEAD' ? null : res.body, { status: res.status, headers });
}

async function login(request, env) {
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
  return redirect(`/projects/${project.slug}`, { 'Set-Cookie': sessionCookie(project.slug, token) });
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
        dropbox = { connected: true, account: await accountName(env) };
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
    if (method === 'GET') return html(adminForm({ project, files: await projectFiles(env, project, { fresh: true }) }));
    if (method === 'POST') {
      const form = await request.formData();
      const action = form.get('action');
      if (action === 'save') return saveProject(env, project, form);
      if (action === 'reset') return resetPassword(env, project, url);
      if (action === 'delete') return deleteProject(env, project, form);
    }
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

async function saveProject(env, project, form) {
  const error = await applyForm(env, project, form);
  if (error) return html(adminForm({ project: { ...project, contacts: contactValues(form) }, error }), 400);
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
  ]);
  return redirect('/projects/admin');
}
