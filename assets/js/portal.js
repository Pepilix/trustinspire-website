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

  var search = document.getElementById('doc-search');
  if (!search) return;
  var files = [].slice.call(document.querySelectorAll('.file[data-search]'));
  var groups = [].slice.call(document.querySelectorAll('[data-group]'));
  var none = document.querySelector('.docs-nomatch');
  // Only worth searching when there is more than a screenful.
  if (files.length > 6) search.parentNode.hidden = false;

  search.addEventListener('input', function () {
    var words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    var shown = 0;
    files.forEach(function (li) {
      var text = li.getAttribute('data-search');
      var match = words.every(function (w) { return text.indexOf(w) !== -1; });
      li.hidden = !match;
      if (match) shown++;
    });
    groups.forEach(function (g) { g.hidden = !g.querySelector('.file:not([hidden])'); });
    if (none) none.hidden = shown > 0;
  });
})();
