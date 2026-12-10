// Project portal: show/hide on the password (usually typed from a printed sheet),
// and instant search over the project's documents.
(function () {
  var input = document.getElementById('password');
  var toggle = document.querySelector('.password-toggle');
  if (input && toggle) {
    toggle.hidden = false;
    toggle.addEventListener('click', function () {
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      toggle.textContent = show ? 'Hide' : 'Show';
      toggle.setAttribute('aria-pressed', show ? 'true' : 'false');
      input.focus();
    });
  }

  var root = document.querySelector('.files');
  if (!root) return;
  var search = document.getElementById('doc-search');
  var nav = root.querySelector('.file-nav');
  var navItems = [].slice.call(root.querySelectorAll('.file-nav-item'));
  var sections = [].slice.call(root.querySelectorAll('[data-section]'));
  var recent = root.querySelector('[data-recent]');
  // Search covers the folder sections only, so "Recently updated" doesn't show each match twice.
  var files = [].slice.call(root.querySelectorAll('[data-section] .file[data-search]'));
  var groups = [].slice.call(root.querySelectorAll('[data-section] [data-group]'));
  var none = root.querySelector('.docs-nomatch');

  // The folder menu is only worth it with more than one folder; search with more than a screenful.
  if (nav && sections.length > 1) {
    nav.hidden = false;
    root.classList.add('files--nav');
  }
  if (search && files.length > 6) search.parentNode.hidden = false;

  function show(id, scroll) {
    navItems.forEach(function (a) {
      if ((a.getAttribute('data-show') || '') === id) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');
    });
    sections.forEach(function (s) { s.hidden = Boolean(id) && s.id !== id; });
    if (recent) recent.hidden = Boolean(id);
    // On phones the chips scroll sideways: bring the chosen one into view.
    var strip = nav && nav.querySelector('ul');
    var current = root.querySelector('.file-nav-item[aria-current]');
    if (current && strip && strip.scrollWidth > strip.clientWidth) {
      strip.scrollTo({ left: current.offsetLeft - (strip.clientWidth - current.offsetWidth) / 2, behavior: 'smooth' });
    }
    if (scroll && root.getBoundingClientRect().top < 0) root.scrollIntoView();
  }

  function clearSearch() {
    if (!search || !search.value) return;
    search.value = '';
    filter();
  }

  navItems.forEach(function (a) {
    a.addEventListener('click', function (event) {
      event.preventDefault();
      clearSearch();
      var id = a.getAttribute('data-show') || '';
      show(id, true);
      if (history.replaceState) history.replaceState(null, '', id ? '#' + id : location.pathname);
    });
  });

  function filter() {
    var words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    var shown = 0;
    if (words.length) show('', false);
    files.forEach(function (li) {
      var text = li.getAttribute('data-search');
      var match = words.every(function (w) { return text.indexOf(w) !== -1; });
      li.hidden = !match;
      if (match) shown++;
    });
    groups.forEach(function (g) { g.hidden = !g.querySelector('.file:not([hidden])'); });
    sections.forEach(function (s) { if (!s.hidden || words.length) s.hidden = !s.querySelector('.file:not([hidden])'); });
    if (recent) recent.hidden = words.length > 0;
    if (none) none.hidden = shown > 0;
    if (!words.length) show('', false);
  }
  if (search) search.addEventListener('input', filter);

  // Opening a shared #folder link, or coming Back from a file, keeps the chosen folder.
  if (/^#(docs-s\d+|photos)$/.test(location.hash) && document.getElementById(location.hash.slice(1))) show(location.hash.slice(1), false);
})();
