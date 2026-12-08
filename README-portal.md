# Inspire project portal — trustinspire.com/projects

Private, password-protected pages for individual client projects (e.g. 82 Cavendish Street), opened on site from a QR code.

## How it works

- The whole site runs on a **Cloudflare Worker with static assets**. Everything except `/projects…` is served as plain static files, exactly as on GitHub Pages.
- `/projects` is handled by the Worker in [`src/`](src/):
  - `GET /projects` shows the login page. There is **no list of projects**, anywhere public.
  - A visitor enters a project password. The Worker finds the one project that password belongs to, checks it with PBKDF2, and sets a signed, HttpOnly session cookie scoped to that project's path only.
  - `/projects/<slug>` shows the project (photo, name, Dropbox document links, "Visit the Inspire Group"). Without a valid session it shows the same login page, so guessing addresses reveals nothing.
  - "Sign out" clears the cookie. Resetting a project's password signs everyone out of that project.
  - Failed logins are limited to 10 per IP address per 15 minutes.
- **Nothing private is in the repository.** Project names, Dropbox links, photos and password hashes live in Cloudflare KV (namespace `PORTAL`). Passwords themselves are never stored, only salted hashes.
- `/projects/admin` is where Inspire staff add and edit projects. It is protected by **Cloudflare Access** (sign-in by approved email), and the Worker independently checks the Access token. If Access isn't configured, admin is refused.

## Adding a project (day to day)

1. Go to **trustinspire.com/projects/admin** and sign in with your approved email.
2. **New project** → name (e.g. *82 Cavendish Street*), location, a photo, and the Dropbox links you want to show (scope of works, floorplans, elevations, cable schedules, technical guides, handover). Leave any you don't have blank; they're hidden.
3. Save. The next screen shows the **password once** and a **QR code** for the project's address. Copy the password, print the QR code for site. If the password is lost, use *Reset password* on the project (this signs out everyone using the old one).

Dropbox note: anyone who is sent a Dropbox shared link can open it, portal or not. For sensitive folders, set the link to *password-protected* or *expiry date* in Dropbox (Professional/Business plans), or restrict it to *team members only*.

## One-off setup (about 30 minutes)

You need a free Cloudflare account and Node.js on the machine you deploy from.

1. **Create the KV store and secrets**
   ```
   npx wrangler login
   npx wrangler kv namespace create PORTAL        # paste the id into wrangler.jsonc
   npx wrangler secret put SESSION_SECRET         # paste a long random string
   npx wrangler secret put PASSWORD_PEPPER        # a different long random string
   ```
   Keep `PASSWORD_PEPPER` safe: changing it makes every existing project password stop working (reset them in admin).
2. **Move DNS for trustinspire.com to Cloudflare**: add the site in Cloudflare (free plan), check the imported records match GoDaddy (including any email MX/TXT records), then change the nameservers at GoDaddy to the two Cloudflare gives you. The site stays up on GitHub Pages during the switch.
3. **Deploy**: `npx wrangler deploy`. The `routes` in `wrangler.jsonc` attach trustinspire.com and www to the Worker, replacing the GitHub Pages A records. (Or connect the GitHub repo in *Workers & Pages → Create → Import a repository* so every push to `main` deploys.)
4. **Protect admin with Cloudflare Access**: *Zero Trust → Access → Applications → Add → Self-hosted*, domain `trustinspire.com`, path `projects/admin`, policy *Allow* → *Emails* (the staff who may add projects). Copy the application's **AUD tag** and your **team domain** (`<team>.cloudflareaccess.com`) into `ACCESS_AUD` and `ACCESS_TEAM_DOMAIN` in `wrangler.jsonc`, and deploy again.
5. **Retire GitHub Pages**: in the GitHub repo *Settings → Pages*, remove the custom domain / unpublish. The old `projects/index.html` redirect is ignored by the Worker (it's in `.assetsignore`) and can be deleted.

## Local testing

Create `.dev.vars` (git-ignored):
```
SESSION_SECRET=dev-only-secret
PASSWORD_PEPPER=dev-only-pepper
DEV_ADMIN=true
```
Then `npm install` once, `npm run dev`, and open http://localhost:8787/projects/admin. (On Windows, if it fails with `SQLITE_CANTOPEN`, the folder path is too long: add `--persist-to C:/wrangler-data`.) `DEV_ADMIN` only works on localhost; never set it in production.

## Files

| File | Purpose |
| --- | --- |
| `src/worker.js` | Routing, login, sessions, admin actions, security headers |
| `src/lib.js` | Password hashing, session signing, KV records, the document list |
| `src/views.js` | HTML for the login, project, and admin pages |
| `src/access.js` | Verifies the Cloudflare Access token for admin |
| `assets/css/portal.css` | Portal styles (built on the site's `styles.css`) |
| `assets/js/portal.js`, `portal-admin.js` | Show/hide password; photo resize, copy and QR code in admin |
| `wrangler.jsonc`, `.assetsignore` | Cloudflare config; which files are never served |

To change the list of document types, edit `DOCUMENTS` in `src/lib.js`.
