// Project page: "Add to home screen" and "Save for offline".
// The offline helper (/projects/sw.js) serves what is saved here when there is no signal.
(function () {
  var main = document.querySelector('main[data-project]');
  if (!main) return;
  var slug = main.getAttribute('data-project');
  var FILES = 'portal-files-' + slug;
  var PAGES = 'portal-pages';
  var pageKey = '/projects/' + slug;
  var canOffline = 'serviceWorker' in navigator && 'caches' in window && window.isSecureContext;

  if (canOffline) navigator.serviceWorker.register('/projects/sw.js', { scope: '/projects/' }).catch(function () {});

  // --- Offline banner ------------------------------------------------------------
  var banner = document.querySelector('[data-offline-banner]');
  function connection() {
    var offline = navigator.onLine === false;
    if (banner) banner.hidden = !offline;
    document.documentElement.classList.toggle('is-offline', offline);
  }
  window.addEventListener('online', connection);
  window.addEventListener('offline', connection);
  connection();

  // --- Add to home screen -----------------------------------------------------------
  var tip = document.querySelector('[data-install]');
  if (tip) {
    var how = tip.querySelector('[data-install-how]');
    var go = tip.querySelector('[data-install-go]');
    var standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    var dismissed = false;
    try { dismissed = localStorage.getItem('portal-install-dismissed') === '1'; } catch (err) { /* private mode */ }
    var ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var prompt = null;

    if (!standalone && !dismissed) {
      window.addEventListener('beforeinstallprompt', function (event) {
        event.preventDefault();
        prompt = event;
        go.hidden = false;
        tip.hidden = false;
      });
      if (ios) {
        how.textContent = '';
        how.append('Tap the Share button ', shareIcon(), ', then ');
        var strong = document.createElement('strong');
        strong.textContent = 'Add to Home Screen';
        how.append(strong, '.');
        tip.hidden = false;
      }
    }
    go.addEventListener('click', function () {
      if (!prompt) return;
      prompt.prompt();
      prompt.userChoice.then(function () { tip.hidden = true; prompt = null; });
    });
    tip.querySelector('[data-install-close]').addEventListener('click', function () {
      tip.hidden = true;
      try { localStorage.setItem('portal-install-dismissed', '1'); } catch (err) { /* private mode */ }
    });
    window.addEventListener('appinstalled', function () { tip.hidden = true; });
  }

  function shareIcon() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'share-icon');
    svg.setAttribute('aria-label', '(the square with an arrow)');
    var path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M12 3v12M7.5 7.5 12 3l4.5 4.5M6 11H5v10h14V11h-1');
    svg.appendChild(path);
    return svg;
  }

  // --- Save for offline ------------------------------------------------------------
  var box = document.querySelector('[data-offline]');
  var forms = [].slice.call(document.querySelectorAll('form[action$="/logout"]'));

  // Logging out removes this project's saved copy from the device.
  forms.forEach(function (form) {
    form.addEventListener('submit', function (event) {
      if (!canOffline || form.getAttribute('data-cleaned')) return;
      event.preventDefault();
      var done = function () { form.setAttribute('data-cleaned', '1'); form.submit(); };
      Promise.race([forget(), new Promise(function (r) { setTimeout(r, 1500); })]).then(done, done);
    });
  });

  function forget() {
    return caches.delete(FILES).then(function () {
      return caches.open(PAGES).then(function (c) { return c.delete(pageKey); });
    });
  }

  if (!box || !canOffline) return;

  var title = box.querySelector('[data-offline-title]');
  var status = box.querySelector('[data-offline-status]');
  var bar = box.querySelector('[data-offline-progress]');
  var saveBtn = box.querySelector('[data-offline-save]');
  var removeBtn = box.querySelector('[data-offline-remove]');
  var busy = false;

  // One entry per document (each also appears in "Recently updated"), plus the photograph.
  var wanted = [];
  var seen = {};
  [].slice.call(document.querySelectorAll('[data-section] .file-link')).forEach(function (a) {
    var url = a.getAttribute('href');
    if (seen[url]) return;
    seen[url] = true;
    wanted.push({ url: url, size: parseInt(a.getAttribute('data-size'), 10) || 0 });
  });
  var photo = document.querySelector('.project-hero-media img');
  if (photo) wanted.push({ url: photo.getAttribute('src'), size: 0 });
  var docCount = wanted.length - (photo ? 1 : 0);
  var totalBytes = wanted.reduce(function (n, f) { return n + f.size; }, 0);

  function size(bytes) {
    if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
    return (bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
  }
  var summary = docCount + ' document' + (docCount === 1 ? '' : 's') + ', ' + size(totalBytes);

  function markSaved(have) {
    [].slice.call(document.querySelectorAll('.file-link')).forEach(function (a) {
      var li = a.closest('.file');
      if (li) li.classList.toggle('is-saved', Boolean(have && have[a.getAttribute('href')]));
    });
  }

  function savedKeys() {
    return caches.has(FILES).then(function (exists) {
      if (!exists) return null;
      return caches.open(FILES).then(function (c) { return c.keys(); }).then(function (keys) {
        var have = {};
        keys.forEach(function (r) { var u = new URL(r.url); have[u.pathname + u.search] = true; });
        return have;
      });
    });
  }

  function show(state, have) {
    box.hidden = false;
    bar.hidden = state !== 'saving';
    saveBtn.disabled = state === 'saving';
    if (state === 'off') {
      title.textContent = 'Use without signal';
      status.textContent = 'Save the documents to this device so they open in plant rooms and basements (' + summary + ').';
      saveBtn.hidden = false;
      saveBtn.textContent = 'Save for offline';
      removeBtn.hidden = true;
    } else if (state === 'saved') {
      title.textContent = 'Saved on this device';
      status.textContent = summary + '. New and changed documents download automatically when you open this page with signal.';
      saveBtn.hidden = true;
      removeBtn.hidden = false;
    } else if (state === 'partial') {
      title.textContent = 'Partly saved';
      saveBtn.hidden = false;
      saveBtn.textContent = 'Try again';
      removeBtn.hidden = false;
    } else if (state === 'saving') {
      title.textContent = 'Saving for offline';
      saveBtn.hidden = false;
      saveBtn.textContent = 'Saving…';
      removeBtn.hidden = true;
    }
    markSaved(have);
  }

  // Downloads anything new or changed and drops what's gone. File addresses carry a version,
  // so a changed drawing has a new address and the old copy is removed.
  function sync() {
    if (busy) return Promise.resolve();
    busy = true;
    var cache;
    return caches.open(FILES).then(function (c) {
      cache = c;
      return c.keys();
    }).then(function (keys) {
      var want = {};
      wanted.forEach(function (f) { want[f.url] = true; });
      var have = {};
      var removals = [];
      keys.forEach(function (r) {
        var u = new URL(r.url);
        var key = u.pathname + u.search;
        if (want[key]) have[key] = true; else removals.push(cache.delete(r));
      });
      var todo = wanted.filter(function (f) { return !have[f.url]; });
      return Promise.all(removals).then(function () {
        if (!todo.length) return { have: have, failed: 0 };
        var done = 0;
        var failed = 0;
        show('saving', have);
        bar.max = todo.length;
        var next = 0;
        function update() {
          bar.value = done + failed;
          status.textContent = 'Downloading ' + Math.min(done + failed + 1, todo.length) + ' of ' + todo.length + '…';
        }
        update();
        // Three at a time: quicker on site Wi-Fi without swamping a weak connection.
        function worker() {
          if (next >= todo.length) return Promise.resolve();
          var f = todo[next++];
          return fetch(f.url, { credentials: 'same-origin' }).then(function (res) {
            if (!res.ok) throw new Error(res.status);
            return cache.put(f.url, res);
          }).then(function () {
            done++;
            have[f.url] = true;
            markSaved(have);
          }, function () { failed++; }).then(function () { update(); return worker(); });
        }
        return Promise.all([worker(), worker(), worker()]).then(function () { return { have: have, failed: failed }; });
      });
    }).then(function (result) {
      // Keep the page itself too, so it opens with no signal at all.
      return fetch(pageKey, { credentials: 'same-origin' }).then(function (res) {
        if (res.ok && res.headers.get('X-Portal-Page') === 'project') {
          return caches.open(PAGES).then(function (c) { return c.put(pageKey, res); });
        }
      }).catch(function () {}).then(function () { return result; });
    }).then(function (result) {
      busy = false;
      if (result.failed) {
        show('partial', result.have);
        status.textContent = result.failed + ' of ' + docCount + ' documents didn’t download. Try again when the signal is better.';
      } else {
        show('saved', result.have);
      }
    }, function () {
      busy = false;
      show('partial', null);
      status.textContent = 'Saving stopped. Try again when the signal is better.';
    });
  }

  saveBtn.addEventListener('click', function () {
    var ready = navigator.storage && navigator.storage.persist ? navigator.storage.persist().catch(function () {}) : Promise.resolve();
    var room = navigator.storage && navigator.storage.estimate ? navigator.storage.estimate().catch(function () { return null; }) : Promise.resolve(null);
    Promise.all([ready, room]).then(function (r) {
      var est = r[1];
      if (est && est.quota && est.quota - est.usage < totalBytes * 1.1) {
        show('off', null);
        status.textContent = 'There isn’t enough free space on this device to save ' + summary + '.';
        return;
      }
      return sync();
    });
  });

  removeBtn.addEventListener('click', function () {
    forget().then(function () { show('off', null); });
  });

  savedKeys().then(function (have) {
    if (!have) { show('off', null); return; }
    show('saved', have);
    if (navigator.onLine !== false) sync();
  }).catch(function () { box.hidden = true; });
})();
