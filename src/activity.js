// Activity log: who opened what, when, for each project (Cloudflare D1, binding DB).
// Everyone on a project shares one password, so devices are told apart by a random id in a
// cookie, not by person. No IP addresses are stored. Rows older than 12 months are deleted.
import { parseCookies } from './lib.js';

const DEVICE_COOKIE = 'inspire_device';
const KEEP_MS = 365 * 864e5;

export function deviceId(request) {
  const id = parseCookies(request.headers.get('Cookie'))[DEVICE_COOKIE];
  return id && /^[A-Za-z0-9]{12}$/.test(id) ? id : null;
}

// Returns a Set-Cookie value when this device has no id yet, and the id to log with.
export function ensureDevice(request) {
  const existing = deviceId(request);
  if (existing) return { id: existing, cookie: null };
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const id = Array.from(bytes, (b) => chars[b % chars.length]).join('');
  return { id, cookie: `${DEVICE_COOKIE}=${id}; Path=/projects; Max-Age=34560000; HttpOnly; Secure; SameSite=Lax` };
}

// "iPhone · Safari", "Windows · Edge": enough to recognise a device, nothing more.
export function describeAgent(ua = '') {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Unknown device';
  const browser = /EdgA?\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet'
    : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return browser ? `${os} · ${browser}` : os;
}

export function logEvent(env, ctx, request, slug, event, detail = '', device = null) {
  if (!env.DB) return;
  const cf = request.cf || {};
  const place = [cf.city, cf.country].filter(Boolean).join(', ');
  const at = Date.now();
  const work = env.DB.prepare('INSERT INTO activity (slug, at, event, detail, device, agent, place) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(slug, at, event, String(detail || '').slice(0, 300), device || deviceId(request),
      describeAgent(request.headers.get('User-Agent') || ''), place.slice(0, 80))
    .run()
    .then(() => (Math.random() < 0.02
      ? env.DB.prepare('DELETE FROM activity WHERE at < ?').bind(at - KEEP_MS).run()
      : null))
    .catch((err) => console.error('Activity log failed', err));
  if (ctx?.waitUntil) ctx.waitUntil(work);
}

export async function readActivity(env, slug, limit = 500) {
  if (!env.DB) return null;
  const since = Date.now() - 30 * 864e5;
  const [rows, summary, top] = await env.DB.batch([
    env.DB.prepare('SELECT at, event, detail, device, agent, place FROM activity WHERE slug = ? ORDER BY at DESC LIMIT ?').bind(slug, limit),
    env.DB.prepare(`SELECT
        SUM(event = 'view') AS views,
        COUNT(DISTINCT CASE WHEN event IN ('view', 'login', 'open') THEN device END) AS devices,
        SUM(event = 'open') AS opens,
        SUM(event = 'upload') AS uploads
      FROM activity WHERE slug = ? AND at >= ?`).bind(slug, since),
    env.DB.prepare(`SELECT detail, COUNT(*) AS n, COUNT(DISTINCT device) AS devices, MAX(at) AS last
      FROM activity WHERE slug = ? AND event = 'open' GROUP BY detail ORDER BY n DESC LIMIT 10`).bind(slug),
  ]);
  return { rows: rows.results, summary: summary.results[0] || {}, top: top.results };
}

export function deleteActivity(env, slug) {
  return env.DB ? env.DB.prepare('DELETE FROM activity WHERE slug = ?').bind(slug).run() : null;
}
