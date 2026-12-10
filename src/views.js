// Server-rendered pages for the project portal. They reuse the main site's stylesheet,
// fonts and logo, plus portal.css for the few portal-only components.
import { escapeHtml as e, DOCUMENTS, SESSION_DAYS, MAX_CONTACTS, EMERGENCY_FIELDS, PHOTO_FOLDER, telHref } from './lib.js';

const FONTS = 'https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@400;500;600&family=IBM+Plex+Mono:wght@400&family=Inter:wght@400;500;600&display=swap';

// Third-party scripts are pinned to an exact file: the browser refuses them if the CDN copy changes.
const INTEGRITY = {
  'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js': 'sha384-3zSEDfvllQohrq0PHL1fOXJuC/jSOO34H46t6UQfobFOmxE5BpjjaIJY5F2/bMnU',
};

function page({ title, body, bodyClass = '', scripts = [], head = '' }) {
  return `<!doctype html>
<html lang="en-GB">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${e(title)}</title>
  <meta name="robots" content="noindex, nofollow">
  <meta name="theme-color" content="#231f20">
  <link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="${FONTS}">
  <link rel="stylesheet" href="/assets/css/styles.css?v=6">
  <link rel="stylesheet" href="/assets/css/portal.css?v=9">
${head}</head>
<body class="portal ${bodyClass}">
${body}
${scripts.map((src) => `<script src="${e(src)}"${INTEGRITY[src] ? ` integrity="${INTEGRITY[src]}" crossorigin="anonymous"` : ''} defer></script>`).join('\n')}
</body>
</html>`;
}

function header(right = '') {
  return `<header class="site-header portal-header">
  <div class="wrap header-inner">
    <a class="wordmark" href="/"><img src="/assets/images/inspire-logo.svg" alt="Inspire Group home" width="315" height="59"></a>
    ${right}
  </div>
</header>`;
}

const visitButton = `<a class="portal-btn portal-btn--primary" href="/">Visit the Inspire Group <span class="rule-arrow" aria-hidden="true"></span></a>`;

// --- Login ------------------------------------------------------------------

export function loginPage({ error = '', locked = false } = {}) {
  const message = locked
    ? 'Too many attempts from this connection. Please wait 15 minutes and try again.'
    : error;
  return page({
    title: 'Project Portal | Inspire',
    bodyClass: 'portal--login',
    scripts: ['/assets/js/portal.js?v=4'],
    body: `${header(`<a class="portal-headlink" href="/">Inspire Group</a>`)}
<main class="wrap portal-login" id="main">
  <div class="login-panel">
    <span class="marks" aria-hidden="true"></span>
    <p class="portal-kicker">Project portal</p>
    <h1 class="portal-title">Your project documents</h1>
    <p class="portal-lede">Enter the password from your Inspire project team to open the drawings, schedules and handover documents for your project.</p>
    <form class="login-form" method="post" action="/projects/login" novalidate>
      <label for="password">Project password</label>
      <div class="password-field">
        <input id="password" name="password" type="password" autocomplete="current-password"
          autocapitalize="characters" autocorrect="off" spellcheck="false" required
          placeholder="XXXX-XXXX-XXXX"${message ? ' aria-describedby="login-error" aria-invalid="true"' : ''}>
        <button class="password-toggle" type="button" hidden aria-controls="password" aria-pressed="false">Show</button>
      </div>
      ${message ? `<p class="form-error" id="login-error" role="alert">${e(message)}</p>` : ''}
      <button class="portal-btn portal-btn--primary" type="submit"${locked ? ' disabled' : ''}>Open project <span class="rule-arrow" aria-hidden="true"></span></button>
    </form>
  </div>
  <p class="portal-help">No password? Ask your Inspire project manager.</p>
</main>`,
  });
}

// --- Project ----------------------------------------------------------------

const NEW_DAYS = 14;
const dateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/London' });

function fileSize(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

const RECENT_MAX = 6;

function fileRow(slug, f, now, { showFolder = false } = {}) {
  const ext = f.name.includes('.') ? f.name.split('.').pop().toUpperCase().slice(0, 4) : 'FILE';
  const title = f.name.includes('.') ? f.name.slice(0, f.name.lastIndexOf('.')) : f.name;
  const modified = new Date(f.modified);
  const isNew = now - modified.getTime() < NEW_DAYS * 864e5;
  const where = showFolder && f.folder ? `${f.folder} · ` : '';
  return `<li class="file" data-search="${e(`${f.folder} ${f.name}`.toLowerCase())}">
          <a class="file-link" href="/projects/${e(slug)}/files/${e(f.id)}?v=${e(modified.getTime().toString(36))}" data-size="${e(f.size)}">
            <span class="file-type" aria-hidden="true">${e(ext)}</span>
            <span class="file-text">
              <span class="file-name">${e(title)}</span>
              <span class="file-meta"><span class="visually-hidden">${e(ext)}, </span>${e(where)}${e(dateFmt.format(modified))} · ${e(fileSize(f.size))}</span>
            </span>
            ${isNew ? '<span class="file-new">New</span>' : ''}
          </a>
        </li>`;
}

// Health and safety always comes first; photo folders show as a gallery, last.
const isSafety = (name) => /health|safety|\bh ?& ?s\b|\brams\b/i.test(name);
const isPhotos = (name) => /photo/i.test(name);
const IMAGE_RE = /\.(jpe?g|png|webp|gif|heic|heif)$/i;

function sectionRank(name) {
  if (isSafety(name)) return 0;
  if (name === 'General') return 1;
  if (isPhotos(name)) return 3;
  return 2;
}

function photoItem(slug, f) {
  const v = new Date(f.modified).getTime().toString(36);
  const label = f.name.replace(/\.[^.]+$/, '').replace(/^\d{4}-\d{2}-\d{2} \d{4} /, '');
  return `<li class="photo">
            <a class="photo-link" href="/projects/${e(slug)}/files/${e(f.id)}?v=${e(v)}">
              <img src="/projects/${e(slug)}/thumbs/${e(f.id)}?v=${e(v)}" alt="${e(label)}" loading="lazy" decoding="async" width="320" height="240">
              <span class="photo-cap"><span class="photo-cap-text">${e(label)}</span><span class="photo-cap-date">${e(dateFmt.format(new Date(f.modified)))}</span></span>
            </a>
          </li>`;
}

function uploadForm(slug, uploaded) {
  const n = Number(uploaded) || 0;
  return `<form class="photo-upload" method="post" action="/projects/${e(slug)}/photos" enctype="multipart/form-data" data-photo-upload>
          <div class="photo-upload-head">
            <p class="photo-upload-title">Add progress photos</p>
            <label class="portal-btn portal-btn--primary photo-pick">Take or choose photos
              <input class="photo-input" type="file" name="photos" accept="image/*" multiple required>
            </label>
          </div>
          <ul class="photo-preview" data-photo-preview role="list" hidden></ul>
          <div class="photo-upload-fields">
            <div class="field">
              <label for="pu-caption">What does it show? <span class="field-hint">optional</span></label>
              <input id="pu-caption" name="caption" maxlength="80" placeholder="Kitchen first fix" autocomplete="off">
            </div>
            <div class="field">
              <label for="pu-name">Your name</label>
              <input id="pu-name" name="name" maxlength="40" required autocomplete="name">
            </div>
          </div>
          <div class="photo-upload-foot">
            <button class="portal-btn portal-btn--quiet" type="submit" data-photo-submit>Add photos</button>
            <p class="photo-upload-status" data-photo-status role="status">${n ? `${n} photo${n === 1 ? '' : 's'} added. Thank you.` : ''}</p>
          </div>
          <progress class="offline-progress" data-photo-progress max="1" value="0" hidden></progress>
          <p class="field-note">Photos go into the project's Dropbox. Everyone with this project's password can see them.</p>
        </form>`;
}

// Top-level subfolders become sections with their own menu entry; deeper folders become sub-headings.
function fileBrowser(project, result, { uploads = false, uploaded = null } = {}) {
  if (result.error) {
    return `<p class="docs-empty">The documents couldn't be loaded just now. Refresh the page to try again.</p>`;
  }
  if (!result.files.length && !uploads) return `<p class="docs-empty">Documents will appear here as your project team adds them.</p>`;

  const now = Date.now();
  const sections = new Map(); // name -> Map(subfolder -> files)
  for (const f of result.files) {
    const [top, ...rest] = f.folder ? f.folder.split(' / ') : [''];
    const name = top || 'General';
    if (!sections.has(name)) sections.set(name, new Map());
    const sub = rest.join(' / ');
    const groups = sections.get(name);
    if (!groups.has(sub)) groups.set(sub, []);
    groups.get(sub).push(f);
  }
  if (uploads && ![...sections.keys()].some(isPhotos)) sections.set(PHOTO_FOLDER, new Map([['', []]]));
  const ordered = [...sections].sort(([a], [b]) => sectionRank(a) - sectionRank(b));
  // Photos have their own gallery, so "Recently updated" lists documents only.
  const recent = [...result.files]
    .filter((f) => now - new Date(f.modified).getTime() < NEW_DAYS * 864e5)
    .filter((f) => !(isPhotos(f.folder.split(' / ')[0]) && IMAGE_RE.test(f.name)))
    .sort((a, b) => b.modified.localeCompare(a.modified))
    .slice(0, RECENT_MAX);
  // The first photo folder gets the #photos address (used after an upload).
  const photosAt = ordered.findIndex(([name]) => isPhotos(name));
  const sectionId = (i) => (i === photosAt ? 'photos' : `docs-s${i}`);
  const count = (groups) => [...groups.values()].reduce((n, list) => n + list.length, 0);
  const kind = (name) => (isSafety(name) ? ' file-nav-item--safety' : '');

  const nav = `<nav class="file-nav" aria-label="Document folders" hidden>
      <ul role="list">
        <li><a class="file-nav-item" href="#docs-all" data-show="" aria-current="true">All documents <span class="file-nav-count">${result.files.length}</span></a></li>
        ${ordered.map(([name, groups], i) => `<li><a class="file-nav-item${kind(name)}" href="#${sectionId(i)}" data-show="${sectionId(i)}">${e(name)} <span class="file-nav-count">${count(groups)}</span></a></li>`).join('\n        ')}
      </ul>
    </nav>`;

  const section = ([name, groups], i) => {
    const photos = isPhotos(name);
    const safety = isSafety(name);
    const cls = `file-section${safety ? ' file-section--safety' : ''}${photos ? ' file-section--photos' : ''}`;
    const body = [...groups].map(([sub, files]) => {
      const images = photos ? files.filter((f) => IMAGE_RE.test(f.name)) : [];
      const others = photos ? files.filter((f) => !IMAGE_RE.test(f.name)) : files;
      return `<div class="file-group" data-group>
          ${sub ? `<h4 class="file-group-title">${e(sub)}</h4>` : ''}
          ${images.length ? `<ul class="photo-grid" role="list">
          ${[...images].sort((a, b) => b.modified.localeCompare(a.modified)).map((f) => photoItem(project.slug, f)).join('\n          ')}
          </ul>` : ''}
          ${others.length ? `<ul class="file-list" role="list">
          ${others.map((f) => fileRow(project.slug, f, now)).join('\n          ')}
          </ul>` : ''}
        </div>`;
    }).join('\n        ');
    const empty = photos && !count(groups) ? '<p class="docs-empty">No photos yet.</p>' : '';
    return `<section class="${cls}" id="${sectionId(i)}" data-section aria-labelledby="${sectionId(i)}-t">
        <h3 class="file-section-title" id="${sectionId(i)}-t">${safety ? '<span class="safety-mark" aria-hidden="true"></span>' : ''}${e(name)} <span class="file-section-count">${count(groups)}</span></h3>
        ${photos && uploads ? uploadForm(project.slug, uploaded) : ''}
        ${empty}
        ${body}
      </section>`;
  };

  return `<div class="files" id="docs-all">
    ${nav}
    <div class="files-main">
      <div class="doc-search-wrap" hidden>
        <label class="visually-hidden" for="doc-search">Search documents</label>
        <input class="doc-search" id="doc-search" type="search" placeholder="Search ${result.files.length} documents" autocomplete="off">
      </div>
      ${recent.length ? `<section class="file-section file-section--recent" data-recent aria-labelledby="docs-recent">
        <h3 class="file-section-title" id="docs-recent">Recently updated</h3>
        <ul class="file-list" role="list">
        ${recent.map((f) => fileRow(project.slug, f, now, { showFolder: true })).join('\n        ')}
        </ul>
      </section>` : ''}
      ${ordered.map(section).join('\n      ')}
      <p class="docs-empty docs-nomatch" hidden role="status">No documents match that search.</p>
    </div>
  </div>`;
}

function mapsLink(place) {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(place)}`;
}

// Shown above the documents: what to do and who to call, saved offline with the page.
function emergencyCard(em) {
  if (!em) return '';
  const person = (name, phone) => `${name ? `<span>${e(name)}</span>` : ''}${phone ? ` <a class="emergency-tel" href="${e(telHref(phone))}">${e(phone)}</a>` : ''}`;
  const rows = [
    em.site_address && ['Site address', `<span class="emergency-pre">${e(em.site_address)}</span><span class="emergency-hint">Give this to the 999 operator.</span>`],
    em.assembly_point && ['Fire assembly point', e(em.assembly_point)],
    (em.first_aider_name || em.first_aider_phone) && ['First aider', person(em.first_aider_name, em.first_aider_phone)],
    (em.site_contact_name || em.site_contact_phone) && ['Site manager', person(em.site_contact_name, em.site_contact_phone)],
    (em.hospital_name || em.hospital_address) && ['Nearest A&amp;E', `${em.hospital_name ? `<span>${e(em.hospital_name)}</span>` : ''}${em.hospital_address ? `<span class="emergency-pre">${e(em.hospital_address)}</span>` : ''}<a class="text-link emergency-maps" href="${e(mapsLink([em.hospital_name, em.hospital_address].filter(Boolean).join(', ')))}" target="_blank" rel="noopener noreferrer">Directions <span class="rule-arrow" aria-hidden="true"></span></a>`],
  ].filter(Boolean);
  return `<aside class="emergency" aria-labelledby="emergency-title">
      <div class="emergency-head">
        <h3 class="emergency-title" id="emergency-title"><span class="emergency-mark" aria-hidden="true"></span>In an emergency</h3>
        <a class="portal-btn emergency-call" href="tel:999">Call 999</a>
      </div>
      ${rows.length ? `<dl class="emergency-list">
        ${rows.map(([label, value]) => `<div class="emergency-row"><dt>${label}</dt><dd>${value}</dd></div>`).join('\n        ')}
      </dl>` : ''}
      ${em.safety_notes ? `<p class="emergency-notes emergency-pre">${e(em.safety_notes)}</p>` : ''}
    </aside>`;
}

function contactsSection(contacts) {
  return `<section class="wrap project-docs project-contacts" id="contacts" aria-labelledby="contacts-title">
    <h2 class="docs-title" id="contacts-title">Project contacts</h2>
    <ul class="pc-list" role="list">
      ${contacts.map((c) => `<li class="pc">
        <div class="pc-text">
          <p class="pc-name">${e(c.name || c.role)}</p>
          ${c.name && c.role ? `<p class="pc-role">${e(c.role)}</p>` : ''}
          ${c.phone ? `<p class="pc-detail">${e(c.phone)}</p>` : ''}
        </div>
        <div class="pc-actions">
          ${c.phone ? `<a class="portal-btn portal-btn--primary pc-btn" href="${e(telHref(c.phone))}">Call<span class="visually-hidden"> ${e(c.name || c.role)}</span></a>` : ''}
          ${c.email ? `<a class="portal-btn portal-btn--quiet pc-btn" href="mailto:${e(c.email)}">Email<span class="visually-hidden"> ${e(c.name || c.role)}</span></a>` : ''}
        </div>
      </li>`).join('\n      ')}
    </ul>
  </section>`;
}

// Filled in by portal-app.js: saving documents for use without signal.
const offlineTools = `<div class="offline-tools" data-offline hidden>
      <div class="offline-text">
        <p class="offline-title" data-offline-title>Use without signal</p>
        <p class="offline-status" data-offline-status role="status">Save the documents to this device so they open in plant rooms and basements.</p>
        <progress class="offline-progress" data-offline-progress max="1" value="0" hidden></progress>
      </div>
      <div class="offline-actions">
        <button class="portal-btn portal-btn--quiet" type="button" data-offline-save>Save for offline</button>
        <button class="portal-btn portal-btn--text" type="button" data-offline-remove hidden>Remove</button>
      </div>
    </div>`;

export function projectPage(project, files = null, { uploads = false, uploaded = null } = {}) {
  const docs = DOCUMENTS.filter(([key]) => project.links?.[key]);
  const contacts = project.contacts || [];
  const base = `/projects/${e(project.slug)}`;
  const photo = project.hasPhoto
    ? `<img src="${base}/photo?v=${e(project.photoVersion || 1)}" alt="" width="1600" height="1000">`
    : '';
  const canSave = Boolean(files?.files?.length);
  const card = emergencyCard(project.emergency);
  return page({
    title: `${project.name} | Inspire Project Portal`,
    bodyClass: 'portal--project',
    scripts: ['/assets/js/portal.js?v=5', '/assets/js/portal-app.js?v=2'],
    head: `  <link rel="manifest" href="${base}/manifest.webmanifest" crossorigin="use-credentials">
  <link rel="apple-touch-icon" href="/assets/images/app-icon-180.png">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black">
  <meta name="apple-mobile-web-app-title" content="${e(project.name.length > 24 ? 'Inspire project' : project.name)}">
`,
    body: `${header(`<form method="post" action="${base}/logout"><button class="portal-headlink" type="submit">Log out</button></form>`)}
<p class="offline-banner" data-offline-banner hidden role="status">You're offline. Documents saved on this device still open.</p>
<main id="main" data-project="${e(project.slug)}">
  <section class="project-hero${project.hasPhoto ? '' : ' project-hero--plain'}">
    <div class="project-hero-media">${photo}</div>
    <div class="wrap project-hero-text">
      <span class="marks" aria-hidden="true"></span>
      <p class="portal-kicker">Project portal</p>
      <h1 class="portal-title">${e(project.name)}</h1>
      ${project.location ? `<p class="project-location">${e(project.location)}</p>` : ''}
      ${contacts.length ? `<p class="project-jump"><a class="text-link" href="#contacts">Project contacts <span class="rule-arrow" aria-hidden="true"></span></a></p>` : ''}
    </div>
  </section>

  <div class="wrap install-tip" data-install hidden>
    <div class="install-text">
      <p class="install-title">Add ${e(project.name)} to your home screen</p>
      <p class="install-how" data-install-how>Open it like an app, straight to this project.</p>
    </div>
    <div class="install-actions">
      <button class="portal-btn portal-btn--primary" type="button" data-install-go hidden>Add to home screen</button>
      <button class="portal-btn portal-btn--text" type="button" data-install-close>Not now</button>
    </div>
  </div>

  ${files ? `<section class="wrap project-docs" aria-labelledby="docs-title">
    <h2 class="docs-title" id="docs-title">Project documents</h2>
    ${card}
    ${canSave ? offlineTools : ''}
    ${fileBrowser(project, files, { uploads, uploaded })}
  </section>` : card ? `<section class="wrap project-docs">${card}</section>` : ''}

  ${contacts.length ? contactsSection(contacts) : ''}

  ${files && !docs.length ? '' : `<section class="wrap project-docs" aria-labelledby="links-title">
    <h2 class="docs-title" id="links-title">${files ? 'Links' : 'Project documents'}</h2>
    ${docs.length ? `<ul class="doc-list" role="list">
      ${docs.map(([key, label], i) => `<li>
        <a class="doc-link" href="${e(project.links[key])}" target="_blank" rel="noopener noreferrer">
          <span class="doc-index" aria-hidden="true">${String(i + 1).padStart(2, '0')}</span>
          <span class="doc-text"><span class="doc-name">${e(label)}</span><span class="doc-where">Opens in Dropbox</span></span>
          <span class="rule-arrow" aria-hidden="true"></span>
        </a>
      </li>`).join('\n      ')}
    </ul>` : `<p class="docs-empty">Documents will appear here as your project team adds them.</p>`}
  </section>`}

  <section class="wrap project-foot">
    ${visitButton}
    <p class="session-note">This device stays signed in to ${e(project.name)} for ${SESSION_DAYS} days, or until you log out. Logging out also removes any documents saved for offline use.</p>
    <form method="post" action="${base}/logout"><button class="portal-btn portal-btn--quiet" type="submit">Log out</button></form>
  </section>
</main>`,
  });
}

// --- Admin ------------------------------------------------------------------

function adminShell(title, inner, scripts = []) {
  return page({
    title: `${title} | Portal admin`,
    bodyClass: 'portal--admin',
    // Libraries (the QR code) first: deferred scripts run in order.
    scripts: [...scripts, '/assets/js/portal-admin.js?v=1'],
    body: `${header(`<a class="portal-headlink" href="/projects/admin">All projects</a>`)}
<main class="wrap admin" id="main">
${inner}
</main>`,
  });
}

export function adminList(projects, origin, dropbox = { connected: false }) {
  const status = dropbox.connected
    ? `<p class="admin-meta admin-status admin-status--ok">Dropbox connected: ${e(dropbox.account)}${dropbox.uploads ? ' · photo uploads allowed' : ' · read-only (reconnect to allow photo uploads)'}</p>`
    : `<p class="admin-meta admin-status">${dropbox.broken
      ? 'Dropbox is set up but not responding. If this persists, reconnect it (README-portal.md).'
      : 'Dropbox is not connected yet, so projects can only use links. See README-portal.md.'}</p>`;
  const rows = projects.map((p) => `<li class="admin-row">
      <div>
        <p class="admin-name">${e(p.name)}</p>
        <p class="admin-meta">${e(origin)}/projects/${e(p.slug)}</p>
      </div>
      <div class="admin-row-actions">
        <a class="portal-btn portal-btn--text" href="/projects/admin/${e(p.slug)}/activity">Activity</a>
        <a class="portal-btn portal-btn--quiet" href="/projects/admin/${e(p.slug)}">Edit</a>
      </div>
    </li>`).join('\n');
  return adminShell('Projects', `<div class="admin-head">
  <h1 class="portal-title">Projects</h1>
  <a class="portal-btn portal-btn--primary" href="/projects/admin/new">Add a project</a>
</div>
${status}
${projects.length ? `<ul class="admin-list" role="list">${rows}</ul>` : '<p class="admin-empty">No projects yet.</p>'}`);
}

function linkFields(project = {}) {
  return DOCUMENTS.map(([key, label]) => `<div class="field">
      <label for="link-${key}">${e(label)} <span class="field-hint">Dropbox link</span></label>
      <input id="link-${key}" name="link_${key}" type="url" inputmode="url" placeholder="https://www.dropbox.com/…" value="${e(project.links?.[key] || '')}">
    </div>`).join('\n');
}

function contactFields(contacts = []) {
  const rows = [];
  for (let i = 0; i < MAX_CONTACTS; i++) {
    const c = contacts[i] || {};
    const f = (name, label, attrs) => `<div class="field">
        <label for="contact-${name}-${i}">${label}</label>
        <input id="contact-${name}-${i}" name="contact_${name}_${i}" value="${e(c[name] || '')}" ${attrs}>
      </div>`;
    rows.push(`<div class="contact-fields">
      ${f('name', 'Name', 'maxlength="80" autocomplete="off"')}
      ${f('role', 'Role', 'maxlength="80" autocomplete="off" placeholder="Project manager"')}
      ${f('phone', 'Phone', 'type="tel" maxlength="25" autocomplete="off" placeholder="07700 900123"')}
      ${f('email', 'Email', 'type="email" maxlength="120" autocomplete="off"')}
    </div>`);
  }
  return rows.join('\n    ');
}

// What the portal currently sees in the project's Dropbox folder, newest first.
function folderCheck(files) {
  if (!files) return '';
  if (files.error) return `<section class="admin-check"><h2 class="docs-title">What the portal can see</h2><p class="form-error">Dropbox couldn't be reached just now. Refresh to try again.</p></section>`;
  const newest = [...files.files].sort((a, b) => b.modified.localeCompare(a.modified)).slice(0, 8);
  const when = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
  return `<section class="admin-check">
  <h2 class="docs-title">What the portal can see</h2>
  <p>${files.files.length} document${files.files.length === 1 ? '' : 's'} in the folder right now${newest.length ? '. Most recently added or changed:' : '.'}</p>
  ${newest.length ? `<ul class="check-list" role="list">${newest.map((f) => `<li><span class="check-name">${e(f.folder ? `${f.folder} / ` : '')}${e(f.name)}</span><span class="check-when">${e(when.format(new Date(f.modified)))}</span></li>`).join('')}</ul>` : ''}
  <p class="field-note">Missing a file? Check it's inside the folder above (not the main project folder) and that Dropbox has finished syncing it. Hidden and temporary files (starting with . or ~$) are left out.</p>
</section>`;
}

function emergencyFields(em = {}) {
  return `<div class="emergency-fields">
    ${EMERGENCY_FIELDS.map(([key, label, max, kind]) => {
      const id = `emergency-${key.replace(/_/g, '-')}`;
      const value = e(em?.[key] || '');
      const input = key === 'safety_notes' || key.endsWith('address')
        ? `<textarea id="${id}" name="emergency_${key}" maxlength="${max}" rows="${key === 'safety_notes' ? 3 : 2}">${value}</textarea>`
        : `<input id="${id}" name="emergency_${key}" maxlength="${max}"${kind === 'phone' ? ' type="tel"' : ''} value="${value}" autocomplete="off">`;
      return `<div class="field${key === 'safety_notes' ? ' field--wide' : ''}">
        <label for="${id}">${e(label)}</label>
        ${input}
      </div>`;
    }).join('\n    ')}
  </div>`;
}

export function adminForm({ project = null, values = null, error = '', files = null, writable = false } = {}) {
  const isNew = !project;
  const p = project || values || {};
  const action = isNew ? '/projects/admin/new' : `/projects/admin/${e(p.slug)}`;
  return adminShell(isNew ? 'Add a project' : p.name, `<div class="admin-head"><h1 class="portal-title">${isNew ? 'Add a project' : e(p.name)}</h1>${isNew ? '' : `<a class="portal-btn portal-btn--quiet" href="/projects/admin/${e(p.slug)}/activity">Activity</a>`}</div>
${error ? `<p class="form-error" role="alert">${e(error)}</p>` : ''}
<form class="admin-form" method="post" action="${action}" enctype="multipart/form-data">
  <input type="hidden" name="action" value="save">
  <div class="field">
    <label for="name">Project name</label>
    <input id="name" name="name" required maxlength="120" value="${e(p.name || '')}" placeholder="82 Cavendish Street">
  </div>
  <div class="field">
    <label for="location">Location <span class="field-hint">optional, shown under the name</span></label>
    <input id="location" name="location" maxlength="120" value="${e(p.location || '')}" placeholder="London">
  </div>
  ${isNew ? `<div class="field">
    <label for="slug">Web address <span class="field-hint">optional; made from the name if left blank</span></label>
    <input id="slug" name="slug" maxlength="60" pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="82-cavendish-street">
  </div>` : ''}
  <div class="field">
    <label for="photo">Project photograph <span class="field-hint">${p.hasPhoto ? 'a photo is set; choose a file to replace it' : 'JPEG, PNG or WebP'}</span></label>
    <input id="photo" name="photo" type="file" accept="image/jpeg,image/png,image/webp">
  </div>
  <div class="field">
    <label for="dropbox_folder">Dropbox folder <span class="field-hint">everything in it, including subfolders, is shown to anyone with this project's password</span></label>
    <input id="dropbox_folder" name="dropbox_folder" maxlength="500" value="${e(p.dropbox?.path || '')}" placeholder="/Projects/82 Cavendish Street/Client portal">
    <p class="field-note">Paste the folder's path or a Dropbox link to it. Use a folder made for the portal, and keep anything internal (pricing, correspondence) outside it. Subfolders become headings.</p>
  </div>
  <fieldset class="field-group">
    <legend>Emergency card <span class="field-hint">optional; shown above the documents with a Call 999 button, and saved for offline use</span></legend>
    ${emergencyFields(p.emergency)}
    <p class="field-note">Any folder named Health and safety (or H&amp;S, RAMS) is pinned to the top of the documents.</p>
  </fieldset>
  <fieldset class="field-group">
    <legend>Progress photos</legend>
    <label class="check">
      <input type="checkbox" name="allow_uploads"${p.allowUploads ? ' checked' : ''}>
      <span>Let people add photos from the project page <span class="field-hint">saved to "${e(PHOTO_FOLDER)}" in the project's Dropbox folder; anyone with the password can add and see them</span></span>
    </label>
    ${isNew || writable ? '' : '<p class="field-note">Dropbox is connected read-only, so uploads stay hidden until it is reconnected with write access (README-portal.md).</p>'}
  </fieldset>
  <fieldset class="field-group">
    <legend>Project contacts <span class="field-hint">optional; shown on the project page with Call and Email buttons</span></legend>
    ${contactFields(p.contacts)}
  </fieldset>
  <fieldset class="field-group">
    <legend>Extra links <span class="field-hint">optional; leave any blank to hide that button</span></legend>
    ${linkFields(p)}
  </fieldset>
  <button class="portal-btn portal-btn--primary" type="submit">${isNew ? 'Create project and password' : 'Save changes'}</button>
</form>
${folderCheck(files)}
${isNew ? '' : `<section class="admin-danger">
  <h2 class="docs-title">Password</h2>
  <p>Resetting creates a new password and signs out everyone using the old one.</p>
  <form method="post" action="/projects/admin/${e(p.slug)}">
    <input type="hidden" name="action" value="reset">
    <button class="portal-btn portal-btn--quiet" type="submit">Reset password</button>
  </form>
  <h2 class="docs-title">Delete project</h2>
  <p>Removes the project, its photo and its password. Type the web address <code>${e(p.slug)}</code> to confirm.</p>
  <form method="post" action="/projects/admin/${e(p.slug)}">
    <input type="hidden" name="action" value="delete">
    <label class="visually-hidden" for="confirm">Web address to confirm</label>
    <input id="confirm" name="confirm" autocomplete="off" placeholder="${e(p.slug)}">
    <button class="portal-btn portal-btn--quiet" type="submit">Delete project</button>
  </form>
</section>`}`);
}

// Shown once: the plain password is never stored, so it cannot be displayed again.
export function adminPassword(project, password, origin) {
  const url = `${origin}/projects/${project.slug}`;
  return adminShell(project.name, `<h1 class="portal-title">${e(project.name)}</h1>
<div class="reveal">
  <p class="portal-kicker">New password</p>
  <p class="reveal-password" id="new-password">${e(password)}</p>
  <p>Copy it now. It is stored only in scrambled form and cannot be shown again; if it is lost, reset it.</p>
  <button class="portal-btn portal-btn--quiet" type="button" data-copy="new-password" hidden>Copy password</button>
</div>
<div class="reveal">
  <p class="portal-kicker">Project address and QR code</p>
  <p class="reveal-url" id="project-url">${e(url)}</p>
  <div class="qr" data-qr="${e(url)}" aria-label="QR code for ${e(url)}" role="img"></div>
  <p>The QR code opens the project's login page. Print it for site, alongside the password.</p>
</div>
<p><a class="text-link" href="/projects/admin/${e(project.slug)}">Back to ${e(project.name)} <span class="rule-arrow" aria-hidden="true"></span></a></p>`,
  ['https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js']);
}

export function adminDenied() {
  return page({
    title: 'Not available | Inspire',
    body: `${header()}<main class="wrap portal-login"><div class="login-panel"><h1 class="portal-title">Not available</h1><p class="portal-lede">This page is for the Inspire team.</p></div></main>`,
  });
}

// --- Activity ----------------------------------------------------------------

const EVENT_TEXT = {
  login: () => 'Signed in',
  view: () => 'Opened the project',
  open: (d) => `Opened <strong>${e(d)}</strong>`,
  offline: (d) => `Saved ${e(d)} for offline`,
  upload: (d) => `Added ${e(d)}`,
  logout: () => 'Logged out',
};

export function adminActivity(project, data) {
  const when = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
  const back = `<p><a class="text-link" href="/projects/admin/${e(project.slug)}">Back to ${e(project.name)} <span class="rule-arrow" aria-hidden="true"></span></a></p>`;
  if (!data) {
    return adminShell(`${project.name} activity`, `<h1 class="portal-title">Activity</h1><p class="admin-empty">The activity log isn't set up (no database binding).</p>${back}`);
  }
  // Devices are numbered in the order they first appeared.
  const names = new Map();
  for (const r of [...data.rows].reverse()) {
    if (r.device && !names.has(r.device)) names.set(r.device, `Device ${names.size + 1}`);
  }
  const s = data.summary;
  const tile = (n, label) => `<div class="stat"><p class="stat-n">${Number(n) || 0}</p><p class="stat-label">${label}</p></div>`;
  return adminShell(`${project.name} activity`, `<div class="admin-head">
  <h1 class="portal-title">${e(project.name)}: activity</h1>
</div>
<p class="admin-meta">Last 30 days. Everyone shares one password, so people are shown as devices. Nothing is kept for more than 12 months.</p>
<div class="stats">
  ${tile(s.views, 'Project opened')}
  ${tile(s.devices, 'Devices')}
  ${tile(s.opens, 'Documents opened')}
  ${tile(s.uploads, 'Photo uploads')}
</div>
${data.top.length ? `<section class="admin-check">
  <h2 class="docs-title">Most opened documents</h2>
  <ul class="check-list" role="list">${data.top.map((t) => `<li><span class="check-name">${e(t.detail)}</span><span class="check-when">${t.n}× on ${t.devices} device${t.devices === 1 ? '' : 's'} · last ${e(when.format(new Date(t.last)))}</span></li>`).join('')}</ul>
</section>` : ''}
<section class="admin-check">
  <h2 class="docs-title">Everything, newest first</h2>
  ${data.rows.length ? `<ul class="activity-list" role="list">${data.rows.map((r) => `<li class="activity activity--${e(r.event)}">
    <span class="activity-when">${e(when.format(new Date(r.at)))}</span>
    <span class="activity-what">${(EVENT_TEXT[r.event] || (() => e(r.event)))(r.detail || '')}</span>
    <span class="activity-who">${e(names.get(r.device) || 'Unknown device')} · ${e(r.agent || '')}${r.place ? ` · ${e(r.place)}` : ''}</span>
  </li>`).join('')}</ul>` : '<p class="admin-empty">Nothing yet. Activity appears here once someone signs in.</p>'}
</section>
${back}`);
}
