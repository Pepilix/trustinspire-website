// Project portal admin: shrink photos before upload, copy the new password, draw the QR code.
(function () {
  // Photos straight off a phone can be 5-10 MB; resize to 2000px wide JPEG before uploading.
  var photo = document.getElementById('photo');
  if (photo && window.DataTransfer && window.createImageBitmap) {
    photo.addEventListener('change', function () {
      var file = photo.files && photo.files[0];
      if (!file || file.size < 1.5 * 1024 * 1024) return;
      createImageBitmap(file).then(function (bitmap) {
        var scale = Math.min(1, 2000 / bitmap.width);
        var canvas = document.createElement('canvas');
        canvas.width = Math.round(bitmap.width * scale);
        canvas.height = Math.round(bitmap.height * scale);
        canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(function (blob) {
          if (!blob) return;
          var dt = new DataTransfer();
          dt.items.add(new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }));
          photo.files = dt.files;
        }, 'image/jpeg', 0.85);
      }).catch(function () { /* keep the original file; the server checks the size */ });
    });
  }

  document.querySelectorAll('[data-copy]').forEach(function (button) {
    var source = document.getElementById(button.getAttribute('data-copy'));
    if (!source || !navigator.clipboard) return;
    button.hidden = false;
    button.addEventListener('click', function () {
      navigator.clipboard.writeText(source.textContent.trim()).then(function () {
        button.textContent = 'Copied';
      }, function () {
        window.getSelection().selectAllChildren(source);
      });
    });
  });

  var qr = document.querySelector('[data-qr]');
  if (qr && window.QRCode) {
    new window.QRCode(qr, {
      text: qr.getAttribute('data-qr'),
      width: 240, height: 240,
      colorDark: '#231f20', colorLight: '#ffffff',
      correctLevel: window.QRCode.CorrectLevel.M,
    });
  }
})();
