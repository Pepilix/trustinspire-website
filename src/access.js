// Admin pages sit behind Cloudflare Access (one-time email codes for approved addresses).
// Access blocks everyone else before they reach this Worker; as a second lock, the Worker
// also checks the signed token Access attaches, so a mistake in the Access settings
// cannot open the admin pages. With no Access settings configured, admin stays closed.
import { fromB64url } from './lib.js';

let certs = { fetchedAt: 0, keys: [] };

async function loadKeys(teamDomain, force = false) {
  if (!force && certs.keys.length && Date.now() - certs.fetchedAt < 3600e3) return certs.keys;
  const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access certs: ${res.status}`);
  certs = { fetchedAt: Date.now(), keys: (await res.json()).keys || [] };
  return certs.keys;
}

function decodeJson(part) {
  return JSON.parse(new TextDecoder().decode(fromB64url(part)));
}

export async function isAdmin(request, env) {
  const url = new URL(request.url);
  // Local development only: `wrangler dev` on this machine. Never set DEV_ADMIN in production.
  if (env.DEV_ADMIN === 'true' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')) return true;

  const team = env.ACCESS_TEAM_DOMAIN;
  const aud = env.ACCESS_AUD;
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!team || !aud || !token) return false;

  try {
    const [h, p, s] = token.split('.');
    const header = decodeJson(h);
    const claims = decodeJson(p);
    if (header.alg !== 'RS256') return false;

    let jwk = (await loadKeys(team)).find((k) => k.kid === header.kid);
    if (!jwk) jwk = (await loadKeys(team, true)).find((k) => k.kid === header.kid);
    if (!jwk) return false;

    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, fromB64url(s), new TextEncoder().encode(`${h}.${p}`));
    if (!valid) return false;

    const now = Date.now() / 1000;
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    return claims.iss === `https://${team}` && audiences.includes(aud) && claims.exp > now && (!claims.nbf || claims.nbf <= now + 60);
  } catch (err) {
    console.error('Access check failed', err);
    return false;
  }
}
