// SONKA's visitor counter. It tells SONKA's own server that this page was
// viewed, and which website sent you here (only that site's address, e.g.
// google.com). No cookies, nothing stored on your phone, no third-party code,
// and nothing that identifies you: SONKA only keeps daily totals.
(function () {
  try {
    if (!navigator.sendBeacon) return;
    // Coming back from SONKA's own sign-in page is not a new visit.
    if (/[?&]code=/.test(location.search) && /[?&]state=/.test(location.search)) return;
    var r = '';
    if (document.referrer) {
      var u = new URL(document.referrer);
      r = u.protocol + '//' + u.host;
    }
    var c = '';
    try { c = (new URLSearchParams(location.search).get('utm_source') || '').slice(0, 30); } catch (e) {}
    var body = JSON.stringify({ p: location.pathname, r: r, c: c });
    navigator.sendBeacon('https://api.sonkagh.com/api/site/visit', new Blob([body], { type: 'text/plain' }));
  } catch (e) { /* counting must never break the page */ }
})();
