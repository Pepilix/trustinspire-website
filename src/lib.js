// Shared helpers for the project portal: encoding, hashing, signed cookies, KV records.
// Everything uses the Workers runtime's Web Crypto; there are no dependencies.

const enc = new TextEncoder();

export function b64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(str) {
  const s = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

export function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

export async function hmac(secret, message) {
  const key = await hmacKey(secret);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

// --- Passwords --------------------------------------------------------------

// Passwords are generated, so they have plenty of entropy. Normalising lets people
// type them in lower case or without the dashes printed on a handover sheet.
export function normalisePassword(input) {
  return String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

// 12 characters from 29 symbols with look-alikes removed (no 0/O, 1/I/L, U/V): about 58 bits.
const ALPHABET = 'ABCDEFGHJKMNPQRSTWXYZ23456789';
export function generatePassword() {
  const out = [];
  const bytes = new Uint8Array(32);
  while (out.length < 12) {
    crypto.getRandomValues(bytes);
    for (const b of bytes) {
      if (b < 232 && out.length < 12) out.push(ALPHABET[b % 29]); // 232 = 29 * 8, avoids modulo bias
    }
  }
  const s = out.join('');
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}

// The Workers runtime caps PBKDF2 at 100,000 iterations.
const PBKDF2_ITERATIONS = 100000;

export async function hashPassword(normalised, saltBytes = crypto.getRandomValues(new Uint8Array(16)), iterations = PBKDF2_ITERATIONS) {
  const key = await crypto.subtle.importKey('raw', enc.encode(normalised), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations }, key, 256);
  return { hash: b64url(bits), salt: b64url(saltBytes), iterations };
}

export async function verifyPassword(normalised, record) {
  const { hash } = await hashPassword(normalised, fromB64url(record.pwSalt), record.pwIterations);
  return timingSafeEqual(fromB64url(hash), fromB64url(record.pwHash));
}

// Deterministic lookup key: lets the login find the right project from the password alone
// without hashing against every project. Keyed with a server-side secret, so it reveals nothing.
export async function passwordIndex(env, normalised) {
  return b64url(await hmac(env.PASSWORD_PEPPER, `pw:${normalised}`));
}

// --- Sessions ---------------------------------------------------------------

export const SESSION_DAYS = 30;

export function cookieName(slug) {
  return `inspire_project_${slug.replace(/-/g, '_')}`;
}

export async function signSession(env, slug, version) {
  const payload = b64url(enc.encode(JSON.stringify({ s: slug, v: version, e: Date.now() + SESSION_DAYS * 864e5 })));
  const sig = b64url(await hmac(env.SESSION_SECRET, payload));
  return `${payload}.${sig}`;
}

export async function readSession(env, request, project) {
  const cookies = parseCookies(request.headers.get('Cookie'));
  const raw = cookies[cookieName(project.slug)];
  if (!raw) return false;
  const [payload, sig] = raw.split('.');
  if (!payload || !sig) return false;
  const expected = await hmac(env.SESSION_SECRET, payload);
  let given;
  try { given = fromB64url(sig); } catch { return false; }
  if (!timingSafeEqual(expected, given)) return false;
  let data;
  try { data = JSON.parse(new TextDecoder().decode(fromB64url(payload))); } catch { return false; }
  return data.s === project.slug && data.v === project.sessionVersion && data.e > Date.now();
}

// Scoped to the project's own path, so a browser only ever sends it to that project.
export function sessionCookie(slug, value, maxAge = SESSION_DAYS * 86400) {
  return `${cookieName(slug)}=${value}; Path=/projects/${slug}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

export function parseCookies(header) {
  const out = {};
  for (const part of (header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

// --- Project records (KV) ---------------------------------------------------
// project:<slug>  JSON record (see README-portal.md)
// pwidx:<index>   slug that password belongs to
// photo:<slug>    image bytes, content type in metadata
// rl:<ip>         failed-login counter, expires after 15 minutes

export const DOCUMENTS = [
  ['scope', 'Scope of works'],
  ['floorplans', 'Floorplans'],
  ['elevations', 'Elevations'],
  ['cables', 'Cable schedules'],
  ['guides', 'Technical guides'],
  ['handover', 'Handover documentation'],
];

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export async function getProject(env, slug) {
  if (!SLUG_RE.test(slug)) return null;
  return env.PORTAL.get(`project:${slug}`, 'json');
}

export function putProject(env, project) {
  project.updatedAt = new Date().toISOString();
  // The name rides along as metadata so the admin list needs no extra reads.
  return env.PORTAL.put(`project:${project.slug}`, JSON.stringify(project), { metadata: { name: project.name } });
}

export function slugify(name) {
  return String(name).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}

// Only https links are stored, so a link can never run script in the page.
export function cleanUrl(value) {
  const v = String(value || '').trim();
  if (!v) return '';
  try {
    const u = new URL(v);
    return u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

// --- Contacts ---------------------------------------------------------------

export const MAX_CONTACTS = 4;

// Reads contact_<field>_<n> from the admin form. Returns { contacts } or { error }.
export function readContacts(form) {
  const contacts = [];
  for (let i = 0; i < MAX_CONTACTS; i++) {
    const get = (f) => String(form.get(`contact_${f}_${i}`) || '').trim();
    const c = { name: get('name').slice(0, 80), role: get('role').slice(0, 80), phone: get('phone'), email: get('email') };
    if (!c.name && !c.role && !c.phone && !c.email) continue;
    const who = c.name || c.role || `Contact ${i + 1}`;
    if (!c.name && !c.role) return { error: `Give ${who.toLowerCase()} a name or a role.` };
    if (c.phone && (!/^\+?[0-9 ()-]{6,25}$/.test(c.phone) || c.phone.replace(/\D/g, '').length < 6)) {
      return { error: `The phone number for ${who} doesn't look right. Use digits, spaces and an optional + only.` };
    }
    if (c.email && (c.email.length > 120 || !/^[^\s@<>"'()]+@[^\s@<>"'()]+\.[a-z]{2,}$/i.test(c.email))) {
      return { error: `The email address for ${who} doesn't look right.` };
    }
    if (!c.phone && !c.email) return { error: `Add a phone number or email address for ${who}.` };
    contacts.push(c);
  }
  return { contacts };
}

export function telHref(phone) {
  return `tel:${phone.replace(/[^\d+]/g, '')}`;
}

// --- Emergency card -----------------------------------------------------------

export const EMERGENCY_FIELDS = [
  // [key, label, max length, kind]
  ['site_address', 'Site address', 200, 'text'],
  ['assembly_point', 'Fire assembly point', 160, 'text'],
  ['first_aider_name', 'First aider', 80, 'text'],
  ['first_aider_phone', 'First aider phone', 25, 'phone'],
  ['site_contact_name', 'Site manager', 80, 'text'],
  ['site_contact_phone', 'Site manager phone', 25, 'phone'],
  ['hospital_name', 'Nearest A&E', 120, 'text'],
  ['hospital_address', 'A&E address', 200, 'text'],
  ['safety_notes', 'Other safety notes', 600, 'text'],
];

export function validPhone(phone) {
  return /^\+?[0-9 ()-]{6,25}$/.test(phone) && phone.replace(/\D/g, '').length >= 6;
}

// Reads emergency_<key> from the admin form. Returns { emergency } (null when all blank) or { error }.
export function readEmergency(form) {
  const out = {};
  for (const [key, label, max, kind] of EMERGENCY_FIELDS) {
    const value = String(form.get(`emergency_${key}`) || '').trim().replace(/\r\n?/g, '\n').slice(0, max);
    if (!value) continue;
    if (kind === 'phone' && !validPhone(value)) return { error: `The ${label.toLowerCase()} number doesn't look right. Use digits, spaces and an optional + only.` };
    out[key] = value;
  }
  return { emergency: Object.keys(out).length ? out : null };
}
export const PHOTO_FOLDER = 'Progress photos';
