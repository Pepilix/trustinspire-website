# Inspire project portal — trustinspire.com/projects

Private, password-protected pages for individual client projects (e.g. 82 Cavendish Street), opened on site from a QR code.

## How it works

- The whole site runs on a **Cloudflare Worker with static assets**. Everything except `/projects…` is served as plain static files, exactly as on GitHub Pages.
- `/projects` is handled by the Worker in [`src/`](src/):
  - `GET /projects` shows the login page. There is **no list of projects**, anywhere public.
  - A visitor enters a project password. The Worker finds the one project that password belongs to, checks it with PBKDF2, and sets a signed, HttpOnly session cookie scoped to that project's path only.
  - `/projects/<slug>` shows the project (photo, name, its documents, "Visit the Inspire Group"). Without a valid session it shows the same login page, so guessing addresses reveals nothing.
  - **Documents come straight from Dropbox.** Each project points at one Dropbox folder. The portal lists everything in it (subfolders become headings, files changed in the last 14 days are marked *New*, with a search box) and streams each file through `/projects/<slug>/files/<id>` only to visitors signed in to that project. No Dropbox shared links are created, and a file outside the project's folder is refused even if its id is guessed. The connection is read-only.
  - "Sign out" clears the cookie. Resetting a project's password signs everyone out of that project.
  - Failed logins are limited to 10 per IP address per 15 minutes.
- **Nothing private is in the repository.** Project names, Dropbox links, photos and password hashes live in Cloudflare KV (namespace `PORTAL`). Passwords themselves are never stored, only salted hashes.
- `/projects/admin` is where Inspire staff add and edit projects. It is protected by **Cloudflare Access** (sign-in by approved email), and the Worker independently checks the Access token. If Access isn't configured, admin is refused.

## Adding a project (day to day)

1. Go to **trustinspire.com/projects/admin** and sign in with your approved email.
2. In Dropbox, make a folder for what the client and site team should see, e.g. `Projects/82 Cavendish Street/Client portal`, with subfolders such as *Scope of works*, *Floorplans*, *Elevations*, *Cable schedules*, *Technical guides*, *Handover*. Keep pricing, correspondence and anything internal **outside** it: everything inside is visible to anyone with the project password.
3. **New project** → name, location, a photo, and the **Dropbox folder** (paste its path, or a Dropbox link to the folder). The extra-links boxes are optional, for anything that lives elsewhere.
4. Save. The next screen shows the **password once** and a **QR code** for the project's address. Copy the password, print the QR code for site. If the password is lost, use *Reset password* on the project (this signs out everyone using the old one).

From then on, the team just saves into the Dropbox folder as normal; the portal shows new and updated files within a minute. To check, open the project in admin: **What the portal can see** lists the newest files it finds in the folder, read fresh from Dropbox.

**Project contacts.** Up to four per project (name and/or role, phone, email), shown on the project page with *Call* and *Email* buttons. Useful for the project manager, the office and an out-of-hours number.

**Health and safety.** A top-level folder whose name includes *health*, *safety*, *H&S* or *RAMS* is pinned first, with a green marker. The **emergency card** (admin: site address, fire assembly point, first aider, site manager, nearest A&E, notes) sits above the documents with a *Call 999* button, tap-to-call numbers and directions to A&E. It is part of the page, so it is saved for offline use too.

**Progress photos.** Tick *Let people add photos* on a project. The project page then shows an *Add progress photos* form (take or choose up to 10, an optional caption, the person's name). Photos are shrunk to 2400px on the phone, then saved into `Progress photos/` inside the project's Dropbox folder as e.g. `2026-12-10 1432 Kitchen - first fix (Sam).jpg`. Any top-level folder with *photo* in its name shows as a gallery (newest first, previews from Dropbox). Uploads need Dropbox write access: tick `files.content.write` in the Dropbox app's Permissions, then reconnect (below). Until then the form stays hidden and admin says Dropbox is read-only. The portal never overwrites or deletes anything in Dropbox.

**Activity log.** *Activity* on each project in admin shows the last 30 days at a glance (opened, devices, documents opened, uploads), the most-opened documents, and every event: signed in, opened the project, opened a document, saved for offline, added photos, logged out. Everyone shares a password, so people appear as *Device 1, 2…* (a random id in a cookie) with the phone/browser type and rough location from Cloudflare. No IP addresses are stored; entries older than 12 months are deleted; deleting a project deletes its log. Stored in Cloudflare D1 (`portal-activity`, schema in `migrations/`).

## On the phone: home screen and offline

- **Add to home screen.** Signed-in visitors get an install prompt (Android) or a "Share, then Add to Home Screen" tip (iPhone). The icon opens straight to that project, without browser bars. The per-project manifest (`/projects/<slug>/manifest.webmanifest`) is only served to someone signed in to that project.
- **Save for offline.** A button above the documents saves every file in the project to the device, so they open with no signal. Each time the page is opened with signal, new and changed files download and removed ones are deleted (file addresses carry a version, so a revised drawing replaces the old copy).
  - Nothing is kept on a device unless someone taps *Save for offline*.
  - Logging out deletes the saved copy. Resetting the password deletes it the next time that device opens the page with signal.
  - The offline helper is `assets/js/portal-sw.js`, served as `/projects/sw.js`. It contains no project data.
  - iPhones may clear offline data for sites that aren't added to the home screen and haven't been opened for a few weeks; adding it to the home screen avoids this.

## Connecting Dropbox (once)

1. Go to **dropbox.com/developers/apps → Create app**: *Scoped access*, *Full Dropbox*, name e.g. `Inspire Project Portal`. Use the Dropbox account (or Business team member) that can see the project folders.
2. On the app's **Permissions** tab tick `files.metadata.read`, `files.content.read`, `sharing.read` and (for progress photos) `files.content.write`, then **Submit**. Nothing else with "write".
3. On the **Settings** tab copy the **App key** (not the secret; it isn't needed).
4. From this repo folder run `node scripts/connect-dropbox.mjs <App key>`. Dropbox opens; click **Allow**, paste the code back into the terminal. The script stores the connection in Cloudflare as secrets (`DROPBOX_REFRESH_TOKEN`, `DROPBOX_APP_KEY`); it is never printed or saved in a file.
5. Open `/projects/admin`: it should say **Dropbox connected**.

To disconnect: Dropbox → Settings → Connected apps → remove the app. To reconnect, run the script again.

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
| `src/dropbox.js` | Dropbox connection: list a project's folder, stream files and previews, add progress photos |
| `src/activity.js`, `migrations/` | Activity log (Cloudflare D1) |
| `scripts/connect-dropbox.mjs` | One-off Dropbox sign-in that stores the connection in Cloudflare |
| `assets/css/portal.css` | Portal styles (built on the site's `styles.css`) |
| `assets/js/portal.js`, `portal-admin.js` | Show/hide password, document folders and search; photo resize, copy and QR code in admin |
| `assets/js/portal-app.js`, `portal-sw.js` | Add to home screen and Save for offline; the offline helper (served as `/projects/sw.js`) |
| `assets/images/app-icon-*.png` | Home-screen icons |
| `wrangler.jsonc`, `.assetsignore` | Cloudflare config; which files are never served |

To change the list of document types, edit `DOCUMENTS` in `src/lib.js`.
