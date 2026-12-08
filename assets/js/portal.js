// Project portal login: a Show/Hide button for the password, since it is usually typed from a printed sheet.
(function () {
  var input = document.getElementById('password');
  var toggle = document.querySelector('.password-toggle');
  if (!input || !toggle) return;
  toggle.hidden = false;
  toggle.addEventListener('click', function () {
    var show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    toggle.textContent = show ? 'Hide' : 'Show';
    toggle.setAttribute('aria-pressed', show ? 'true' : 'false');
    input.focus();
  });
})();
