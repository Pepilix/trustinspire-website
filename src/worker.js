// trustinspire.com: static site files, plus the project portal under /projects.
// Only /projects runs code (see run_worker_first in wrangler.jsonc); everything else is served as files.
import {
  normalisePassword, generatePassword, hashPassword, verifyPassword, passwordIndex,
  signSession, readSession, sessionCookie, getProject, putProject, slugify, cleanUrl,
  DOCUMENTS, SLUG_RE,
} from './lib.js';
import { isAdmin } from './access.js';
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

  const slug = parts[0];
  if (!SLUG_RE.test(slug) || parts.length > 2) return html(loginPage(), 404);
  const project = await getProject(env, slug);
  const signedIn = project ? await readSession(env, request, project) : false;

  if (parts.length === 1 && (method === 'GET' || method === 'HEAD')) {
    // Signed out, wrong project or no such project: the same login page, so addresses reveal nothing.
    return html(signedIn ? projectPage(project) : loginPage());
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
    return html(adminList(projects, url.origin));
  }

  if (parts[0] === 'new' && parts.length === 1) {
    if (method === 'GET') return html(adminForm());
    if (method === 'POST') return createProject(request, env, url);
  }

  if (parts.length === 1 && SLUG_RE.test(parts[0])) {
    const project = await getProject(env, parts[0]);
    if (!project) return redirect('/projects/admin');
    if (method === 'GET') return html(adminForm({ project }));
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
    links: Object.fromEntries(DOCUMENTS.map(([k]) => [k, String(form.get(`link_${k}`) || '')])),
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

async function saveProject(env, project, form) {
  const error = await applyForm(env, project, form);
  if (error) return html(adminForm({ project, error }), 400);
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
