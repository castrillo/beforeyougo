// Turns on offline support (see /sw.js) and, on the landing page, shows
// whether the site has been saved to this device.
(function () {
  if (!('serviceWorker' in navigator)) return;

  function show(status) {
    var el = document.getElementById('offline-status');
    if (!el || !status) return;
    if (status.complete) el.textContent = ' \u00b7 Saved for offline';
    else if (status.at) el.textContent = ' \u00b7 Offline copy incomplete (' + status.saved + ' of ' + status.total + ')';
    else el.textContent = ' \u00b7 Saving for offline (' + status.saved + ' of ' + status.total + ')';
  }

  navigator.serviceWorker.addEventListener('message', function (event) {
    if (event.data && event.data.type === 'offline-status') show(event.data.status);
  });

  window.addEventListener('load', function () {
    navigator.serviceWorker.register('/sw.js').then(function () {
      return navigator.serviceWorker.ready;
    }).then(function (reg) {
      if (!reg.active) return;
      reg.active.postMessage({ type: 'status' });
      if (navigator.onLine) reg.active.postMessage({ type: 'crawl' });
    }).catch(function () {});
  });
})();
