/* SONKA booking page: sonka.tech/booking (5 Dec 2026).
 *
 * Book a SONKA cargo driver from a browser, without the app. It is the same
 * channel as booking through ChatGPT or Claude, with the same rules: it signs
 * in with "Connect SONKA" (phone + SMS code, typed only on SONKA's own page at
 * api.sonkagh.com) and books with the same tools (POST api.sonkagh.com/mcp).
 *
 * Why not the app's own sign-in: SONKA allows one device per account, so
 * signing in here the app's way would sign the person out of SONKA on their
 * phone. A Connect SONKA pass never touches the app, and it can only search,
 * book, confirm and cancel.
 *
 * Safety: no cookies; the pass goes only to api.sonkagh.com; sign-in uses PKCE
 * and a state check; everything from the server is put on the page as text,
 * never as HTML; index.html's Content-Security-Policy allows only this file,
 * SONKA's API and SONKA's own vehicle photos; the page will not run inside
 * another site's frame.
 */
(function () {
  'use strict';

  // Never inside someone else's page (clickjacking).
  if (window.top !== window.self) {
    document.body.textContent = '';
    var out = document.createElement('a');
    out.href = 'https://sonka.tech/booking/';
    out.target = '_top';
    out.rel = 'noopener';
    out.textContent = 'Open SONKA booking';
    document.body.appendChild(out);
    return;
  }

  var API = 'https://api.sonkagh.com';
  var CLIENT_ID = 'sonka-website';
  var REDIRECT = 'https://sonka.tech/booking/';
  var PASS_KEY = 'sonka_web_pass';
  var SIGNIN_KEY = 'sonka_web_signin';
  var DRAFT_KEY = 'sonka_web_draft';
  var JOB_KEY = 'sonka_web_job';
  var PHOTO = /^https:\/\/res\.cloudinary\.com\/debkzrho9\/image\/upload\//;
  var OPEN = ['pending', 'accepted', 'driver_arrived', 'in_progress'];
  var BOOKED = ['accepted', 'driver_arrived', 'in_progress', 'completed_driver', 'completed'];
  var POLL_MS = 15000;
  var MAX_DRIVERS = 3;
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // Smallest first. The same names and loads the AI assistants use.
  var VEHICLES = [
    { id: '', name: 'Any vehicle', load: '' },
    { id: 'motorcargo', name: 'Two Tyres', load: 'Motorbike cargo: a few boxes or 1-3 bags.' },
    { id: 'aboboyaa', name: 'Aboboyaa', load: 'Motor king (three-wheeler): about 10-20 bags of cement.' },
    { id: 'medium_truck', name: 'Abosokia Macho', load: 'About what an aboboyaa carries.' },
    { id: 'mini_bus', name: 'Light vehicle', load: 'About what an Abosokia Macho carries.' },
    { id: 'kia_truck', name: 'Kia truck', load: 'About 40-60 bags of cement.' },
    { id: 'rhino_truck', name: 'Rhino truck', load: '2-3 times a Kia: about 80-180 bags.' },
    { id: 'trailer', name: 'Trailer', load: 'Containers and very heavy loads.' }
  ];
  var WHEN = [
    { id: 'now', name: 'Now' },
    { id: 'today', name: 'Later today' },
    { id: 'tomorrow', name: 'Tomorrow' },
    { id: 'other', name: 'Another day' }
  ];
  var REASONS = {
    one_open_request: 'You already have a request waiting. Cancel it in My bookings, or wait for it to finish, before sending another.',
    daily_limit: 'That is the most requests you can send in one day here. The SONKA app has no limit: sonka.tech/app',
    driver_unavailable: 'Those drivers are not available now. Please search again.',
    booking_failed: 'SONKA could not send this request to those drivers. Please search again for others.'
  };

  // ── Small helpers ─────────────────────────────────────────────────────────
  function $(sel) { return document.querySelector(sel); }

  // Builds elements with text only: server data never becomes HTML.
  function el(tag, props, kids) {
    var n = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'text') n.textContent = v;
        else if (k === 'className') n.className = v;
        else if (k === 'onclick') n.addEventListener('click', v);
        else n.setAttribute(k, v === true ? '' : String(v));
      });
    }
    (kids || []).forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return n;
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function clock(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function dateText(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return (d.toDateString() === new Date().toDateString() ? 'Today' : d.getDate() + ' ' + MONTHS[d.getMonth()]) + ' ' + clock(d);
  }
  function localPhone(p) {
    var d = String(p || '').replace(/\D/g, '');
    if (d.indexOf('233') === 0 && d.length === 12) d = '0' + d.slice(3);
    return d.length === 10 ? d.slice(0, 3) + ' ' + d.slice(3, 6) + ' ' + d.slice(6) : String(p || '');
  }
  function telHref(p) {
    var d = String(p || '').replace(/[^\d+]/g, '');
    return /^\+?\d{9,15}$/.test(d) ? 'tel:' + d : null;
  }
  function listNames(names) {
    if (names.length <= 1) return names.join('');
    return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
  }
  // SONKA's WhatsApp, with her job already typed. When a search or a request
  // fails, a person can still find her a driver (23 Dec 2026: this page had no
  // tappable way to reach one, and unanswered requests simply ended here).
  var WHATSAPP = 'https://wa.me/233209557396';
  function whatsapp(o) {
    o = o || {};
    var t = ['Hello SONKA, please help me find a driver.',
      o.from ? 'From: ' + o.from : null, o.to ? 'To: ' + o.to : null, o.goods ? 'Goods: ' + o.goods : null,
      o.vehicle ? 'Vehicle: ' + o.vehicle : null, o.when ? 'When: ' + o.when : null, o.ref ? 'Request: ' + o.ref : null
    ].filter(Boolean).join('\n');
    return WHATSAPP + '?text=' + encodeURIComponent(t);
  }
  function whatsappDraft() {
    return whatsapp({ from: pickupText() || $('#pickup').value.trim(), to: draft.dropoff, goods: draft.goods,
      vehicle: draft.vehicle ? vehicleName(draft.vehicle) : '', when: draft.dropoff ? whenText() : '' });
  }
  function vehicleName(id) {
    var v = VEHICLES.filter(function (x) { return x.id === id; })[0];
    return v ? v.name : '';
  }

  // ── Storage (may be blocked: private windows, strict settings) ─────────────
  var mem = {};
  function store(kind) {
    try {
      var s = kind === 'local' ? window.localStorage : window.sessionStorage;
      s.setItem('__sonka_t', '1');
      s.removeItem('__sonka_t');
      return s;
    } catch (e) { return null; }
  }
  var STORES = { local: store('local'), session: store('session') };
  function read(key, kind) {
    var raw = null;
    try { raw = STORES[kind] ? STORES[kind].getItem(key) : null; } catch (e) { raw = null; }
    if (raw === null) raw = mem[kind + ':' + key] || null;
    try { return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
  }
  function write(key, val, kind) {
    var raw = JSON.stringify(val);
    try {
      if (STORES[kind]) { STORES[kind].setItem(key, raw); return; }
    } catch (e) { /* full or blocked: keep it in memory */ }
    mem[kind + ':' + key] = raw;
  }
  function forget(key, kind) {
    try { if (STORES[kind]) STORES[kind].removeItem(key); } catch (e) { /* ignore */ }
    delete mem[kind + ':' + key];
  }

  // ── The pass (Connect SONKA) ──────────────────────────────────────────────
  function getPass() { return read(PASS_KEY, 'local') || read(PASS_KEY, 'session'); }
  function savePass(t, remember) {
    var p = {
      access: String(t.access_token),
      refresh: t.refresh_token ? String(t.refresh_token) : '',
      exp: Date.now() + Math.max(120, Number(t.expires_in) || 3600) * 1000 - 60000,
      remember: !!remember
    };
    forget(PASS_KEY, 'local');
    forget(PASS_KEY, 'session');
    write(PASS_KEY, p, remember ? 'local' : 'session');
    updateNav();
    return p;
  }
  function clearPass() {
    forget(PASS_KEY, 'local');
    forget(PASS_KEY, 'session');
    updateNav();
  }

  function formBody(o) {
    return Object.keys(o).filter(function (k) { return o[k] !== undefined && o[k] !== null && o[k] !== ''; })
      .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(o[k]); }).join('&');
  }

  async function tokenCall(params) {
    var res = await fetch(API + '/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody(params),
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer'
    });
    var body = null;
    try { body = await res.json(); } catch (e) { body = null; }
    if (!res.ok || !body || !body.access_token) {
      var err = new Error('Sign-in did not work. Please sign in again.');
      err.status = res.status;
      throw err;
    }
    return body;
  }

  var refreshing = null;
  function refreshPass(p) {
    if (refreshing) return refreshing;
    refreshing = (async function () {
      try {
        if (!p.refresh) throw Object.assign(new Error('no refresh'), { status: 400 });
        var t = await tokenCall({ grant_type: 'refresh_token', refresh_token: p.refresh, client_id: CLIENT_ID });
        return savePass(t, p.remember);
      } catch (e) {
        var now = getPass();
        if (now && now.refresh !== p.refresh) return now; // another tab renewed it first
        if (e.status >= 400 && e.status < 500) { clearPass(); return null; }
        throw e; // no connection: keep the pass and try again later
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }

  function signInNeeded() {
    var e = new Error('Please sign in to continue.');
    e.signIn = true;
    return e;
  }

  // ── SONKA's booking tools ─────────────────────────────────────────────────
  var rpcId = 0;
  function post(name, args, p) {
    var headers = { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' };
    if (p) headers.Authorization = 'Bearer ' + p.access;
    return fetch(API + '/mcp', {
      method: 'POST',
      headers: headers,
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name: name, arguments: args } })
    });
  }

  async function tool(name, args, needsAccount) {
    var p = getPass();
    if (p && Date.now() > p.exp) p = await refreshPass(p);
    if (needsAccount && !p) throw signInNeeded();
    var res = await post(name, args, p);
    if (res.status === 401 && p) {
      p = await refreshPass(p);
      if (p) res = await post(name, args, p);
    }
    if (res.status === 401) { clearPass(); throw signInNeeded(); }
    if (res.status === 429) throw new Error('Too many requests just now. Please wait a minute and try again.');
    if (res.status === 503) throw new Error('Booking on the website is paused just now. You can book in the SONKA app: sonka.tech/app');
    var body = null;
    try { body = await res.json(); } catch (e) { body = null; }
    if (!body || body.error || !body.result) {
      var m = body && body.error && body.error.message;
      throw new Error(m && m.length < 160 ? m : 'SONKA could not answer just now. Please try again.');
    }
    var r = body.result;
    var text = (r.content || []).filter(function (c) { return c && c.type === 'text'; })
      .map(function (c) { return String(c.text || ''); }).join(' ');
    if (r.isError) {
      throw new Error(!text || text.length > 200 || /MCP error|validation|invalid/i.test(text)
        ? 'SONKA could not do that. Please check your details and try again.' : text);
    }
    var data = r.structuredContent || {};
    data._text = text;
    return data;
  }

  function friendly(err) {
    if (!err) return 'Something went wrong. Please try again.';
    if (err.signIn) return 'Please sign in to continue.';
    if (err instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(String(err.message))) {
      return 'No connection. Check your internet and try again.';
    }
    return String(err.message || 'Something went wrong. Please try again.');
  }
  function isNetwork(err) {
    return err instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(String(err && err.message));
  }

  // ── Sign-in: SONKA's page, PKCE + state ───────────────────────────────────
  function b64url(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function randomBytes(n) {
    var a = new Uint8Array(n);
    window.crypto.getRandomValues(a);
    return a;
  }

  async function signIn(next) {
    if (!window.crypto || !window.crypto.subtle || !window.TextEncoder) {
      notice('This browser cannot sign in safely. Please use an up-to-date Chrome, or the SONKA app: sonka.tech/app', 'bad');
      return;
    }
    var verifier = b64url(randomBytes(32));
    var state = b64url(randomBytes(16));
    var digest = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    var remember = $('#remember') ? $('#remember').checked : true;
    write(SIGNIN_KEY, { verifier: verifier, state: state, remember: remember, next: next || 'review', t: Date.now() },
      STORES.session ? 'session' : 'local');
    saveDraft();
    location.assign(API + '/authorize?' + formBody({
      response_type: 'code',
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      code_challenge: b64url(new Uint8Array(digest)),
      code_challenge_method: 'S256',
      state: state,
      scope: 'sonka.book',
      resource: API + '/mcp'
    }));
  }

  // Back from SONKA's sign-in page with ?code=…&state=… (or ?error=…).
  async function finishSignIn() {
    var q = new URLSearchParams(location.search);
    if (!q.has('code') && !q.has('error')) return null;
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ }
    var s = read(SIGNIN_KEY, 'session') || read(SIGNIN_KEY, 'local');
    forget(SIGNIN_KEY, 'session');
    forget(SIGNIN_KEY, 'local');
    if (q.get('error')) {
      notice('Sign-in was not finished. Please try again.', 'bad');
      return s ? s.next : null;
    }
    if (!s || !q.get('state') || s.state !== q.get('state') || Date.now() - s.t > 30 * 60000) {
      notice('That sign-in did not match this page. Please sign in again.', 'bad');
      return null;
    }
    try {
      var t = await tokenCall({
        grant_type: 'authorization_code', code: q.get('code'), code_verifier: s.verifier,
        client_id: CLIENT_ID, redirect_uri: REDIRECT
      });
      savePass(t, s.remember);
      notice((s.next || 'review') === 'review'
        ? 'Phone number confirmed. Your request is NOT sent yet: tap "Send request" below.'
        : 'You are signed in.', 'good');
      return s.next || 'review';
    } catch (e) {
      notice(isNetwork(e) ? friendly(e) : 'Sign-in did not work. Please try again.', 'bad');
      return s.next || null;
    }
  }

  async function signOut() {
    if (!window.confirm('Sign out of SONKA on this device?')) return;
    var p = getPass();
    clearPass();
    stopPolling();
    job = null;
    forget(JOB_KEY, 'session');
    draft = blankDraft();
    forget(DRAFT_KEY, 'session');
    $('#pickup').value = '';
    renderVehicles();
    go('find');
    notice('You are signed out.', 'good');
    if (p && p.refresh) {
      try {
        await fetch(API + '/revoke', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: formBody({ token: p.refresh, token_type_hint: 'refresh_token', client_id: CLIENT_ID }),
          credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', keepalive: true
        });
      } catch (e) { /* the pass is gone from this device either way */ }
    }
  }

  function updateNav() {
    var out = $('#nav-out');
    if (out) out.hidden = !getPass();
  }

  // ── The booking being prepared ────────────────────────────────────────────
  function blankDraft() {
    return {
      pickup: '', vehicle: '', searchVehicle: '', found: '', drivers: [], chosen: [],
      landmark: '', dropoff: '', goods: '', when: 'now', whenDetail: '', price: '',
      riding: false, loading: false, note: '', sent: false, asked: [], t: Date.now()
    };
  }
  var draft = blankDraft();
  var job = null;
  function saveDraft() { draft.t = Date.now(); write(DRAFT_KEY, draft, 'session'); }
  function loadDraft() {
    var d = read(DRAFT_KEY, 'session');
    if (d && Date.now() - (d.t || 0) < 3 * 3600 * 1000) draft = Object.assign(blankDraft(), d);
  }
  function chosenDrivers() {
    return draft.chosen.map(function (id) {
      return draft.drivers.filter(function (d) { return d.driver_id === id; })[0];
    }).filter(Boolean);
  }
  function chosenNames() {
    return listNames(chosenDrivers().map(function (d) { return d.first_name || 'driver'; }));
  }
  function pickupText() {
    return (draft.landmark ? draft.pickup + ' (' + draft.landmark + ')' : draft.pickup).slice(0, 120);
  }
  function whenText() {
    var d = draft.whenDetail;
    if (draft.when === 'now') return d ? 'now, ' + d : 'now';
    if (draft.when === 'today') return d ? 'today ' + d : 'later today';
    if (draft.when === 'tomorrow') return d ? 'tomorrow ' + d : 'tomorrow';
    return d;
  }

  // ── Messages and form errors ──────────────────────────────────────────────
  function notice(msg, tone, wa) {
    var n = $('#notice');
    n.textContent = msg;
    if (wa) n.appendChild(el('a', { className: 'wa', href: wa, target: '_blank', rel: 'noopener', text: 'WhatsApp SONKA for help' }));
    n.className = 'notice' + (tone ? ' ' + tone : '');
    n.hidden = false;
    try { window.scrollTo(0, 0); } catch (e) { /* ignore */ }
  }
  function clearNotice() {
    var n = $('#notice');
    n.hidden = true;
    n.textContent = '';
  }
  function fieldError(input, msg) {
    var id = input.id + '-err';
    var p = document.getElementById(id);
    if (!p) {
      p = el('p', { id: id, className: 'field-error' });
      input.parentNode.insertBefore(p, input.nextSibling);
    }
    p.textContent = msg;
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', id);
  }
  function fieldOk(input) {
    var p = document.getElementById(input.id + '-err');
    if (p) p.parentNode.removeChild(p);
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
  }
  function busy(btn, label) {
    btn.disabled = true;
    btn.setAttribute('data-label', btn.textContent);
    btn.textContent = '';
    btn.appendChild(el('span', { className: 'spin', 'aria-hidden': 'true' }));
    btn.appendChild(document.createTextNode(label));
  }
  function idle(btn) {
    var label = btn.getAttribute('data-label');
    if (label !== null) {
      btn.textContent = label;
      btn.removeAttribute('data-label');
    }
    btn.disabled = false;
  }

  // ── Steps ─────────────────────────────────────────────────────────────────
  var STEPS = ['find', 'results', 'details', 'review', 'job', 'mine'];
  var current = 'find';

  function can(step) {
    switch (step) {
      case 'results': return draft.drivers.length > 0;
      case 'details': return draft.chosen.length > 0;
      case 'review': return draft.chosen.length > 0 && draft.dropoff.length >= 2 && draft.goods.length >= 2;
      case 'job': return !!(job && job.refs && job.refs.length);
      case 'mine': return !!getPass();
      default: return step === 'find';
    }
  }

  function go(step, replace) {
    if (STEPS.indexOf(step) < 0 || !can(step)) step = 'find';
    current = step;
    STEPS.forEach(function (s) { $('#step-' + s).hidden = s !== step; });
    var hash = step === 'find' ? '' : '#' + step;
    if ((location.hash || '') !== hash) {
      try { history[replace ? 'replaceState' : 'pushState'](null, '', location.pathname + hash); } catch (e) { /* ignore */ }
    }
    if (step === 'results') renderDrivers();
    if (step === 'details') fillDetails();
    if (step === 'review') renderReview();
    if (step === 'job' || step === 'mine') startPolling(); else stopPolling();
    try { window.scrollTo(0, 0); } catch (e) { /* ignore */ }
    var h = $('#step-' + step + ' h1, #step-' + step + ' h2');
    if (h) { try { h.focus({ preventScroll: true }); } catch (e) { h.focus(); } }
  }

  // ── 1. Where are the goods? ───────────────────────────────────────────────
  function renderVehicles() {
    var box = $('#vehicles');
    box.textContent = '';
    VEHICLES.forEach(function (v) {
      box.appendChild(el('button', {
        type: 'button', className: 'chip', 'aria-pressed': String(draft.vehicle === v.id), text: v.name,
        onclick: function () { draft.vehicle = v.id; saveDraft(); renderVehicles(); focusChip('#vehicles', v.name); }
      }));
    });
    var cur = VEHICLES.filter(function (v) { return v.id === draft.vehicle; })[0];
    $('#vehicle-load').textContent = cur && cur.load ? cur.load : 'Not sure? Leave "Any vehicle" and see who is near.';
  }
  function focusChip(box, name) {
    var chips = document.querySelectorAll(box + ' .chip');
    for (var i = 0; i < chips.length; i++) if (chips[i].textContent === name) { chips[i].focus(); return; }
  }

  async function onFind(e) {
    e.preventDefault();
    clearNotice();
    var input = $('#pickup');
    var pickup = input.value.trim().replace(/\s+/g, ' ');
    if (pickup.length < 2) { fieldError(input, 'Type where the goods are.'); input.focus(); return; }
    fieldOk(input);
    var btn = $('#find-btn');
    busy(btn, 'Finding drivers…');
    try {
      var args = { pickup: pickup.slice(0, 80), limit: 8 };
      if (draft.vehicle) args.vehicle = draft.vehicle;
      var r = await tool('search_drivers', args, false);
      if (!r.found) {
        var what = draft.vehicle ? vehicleName(draft.vehicle) + ' drivers' : 'drivers';
        notice(r.reason === 'place_not_found' ? 'SONKA could not find "' + pickup + '". Try a nearby landmark, market or the town name.'
          : r.reason === 'outside_ghana' ? 'SONKA works in Ghana only. Check the place and try again.'
          : r.reason === 'no_drivers' ? 'No ' + what + ' within ' + (r.radius_km || 20) + ' km of that place right now. Try another vehicle, or try again a bit later.'
          : 'No drivers found. Try another place or vehicle.', 'bad',
          r.reason === 'outside_ghana' ? null : whatsappDraft());
        return;
      }
      if (draft.pickup !== pickup || draft.searchVehicle !== draft.vehicle) draft.chosen = [];
      draft.pickup = pickup;
      draft.searchVehicle = draft.vehicle;
      draft.found = String(r.pickup || '');
      draft.drivers = (r.drivers || []).slice(0, 10);
      var ids = draft.drivers.map(function (d) { return d.driver_id; });
      draft.chosen = draft.chosen.filter(function (id) { return ids.indexOf(id) >= 0; });
      saveDraft();
      go('results');
    } catch (err) {
      notice(friendly(err), 'bad', whatsappDraft());
    } finally {
      idle(btn);
    }
  }

  // ── 2. Choose drivers ─────────────────────────────────────────────────────
  var profiles = {};
  var opened = {};

  function renderDrivers(focusId, focusRole) {
    $('#results-found').textContent = draft.found ? 'Searching near: ' + draft.found : '';
    var list = $('#drivers');
    list.textContent = '';
    var toFocus = null;
    draft.drivers.forEach(function (d) {
      var chosen = draft.chosen.indexOf(d.driver_id) >= 0;
      var meta = [d.distance, d.travel_time, d.rating ? '★ ' + d.rating : null,
        d.completed_trips ? d.completed_trips + ' trip' + (d.completed_trips === 1 ? '' : 's') + ' on SONKA' : 'New on SONKA',
        draft.asked.indexOf(d.driver_id) >= 0 ? 'You already asked this driver' : null]
        .filter(Boolean).join(' · ');
      var choose = el('button', {
        type: 'button', className: 'btn small choose', 'aria-pressed': String(chosen),
        text: chosen ? '✓ Chosen' : 'Choose', onclick: function () { toggleDriver(d.driver_id); }
      });
      var see = el('button', {
        type: 'button', className: 'btn small ghost', 'aria-expanded': String(!!opened[d.driver_id]),
        text: opened[d.driver_id] ? 'Hide vehicle' : 'See vehicle', onclick: function () { toggleProfile(d.driver_id); }
      });
      if (d.driver_id === focusId) toFocus = focusRole === 'see' ? see : choose;
      list.appendChild(el('li', { className: 'card driver', 'aria-current': chosen ? 'true' : null }, [
        el('div', { className: 'driver-top' }, [
          el('div', null, [
            el('p', { className: 'driver-name', text: d.first_name || 'Driver' }),
            el('p', { className: 'driver-vehicle', text: d.vehicle || '' })
          ]),
          el('span', { className: 'badge ' + (d.status === 'Busy' ? 'busy' : 'free'), text: d.status === 'Busy' ? 'Busy' : 'Free' })
        ]),
        el('p', { className: 'driver-meta', text: meta }),
        el('div', { className: 'driver-actions' }, [choose, see]),
        opened[d.driver_id] ? profileBox(d.driver_id) : null
      ]));
    });
    var btn = $('#to-details');
    btn.disabled = draft.chosen.length === 0;
    btn.textContent = draft.chosen.length ? 'Continue with ' + chosenNames() : 'Choose a driver';
    if (toFocus) toFocus.focus();
  }

  function toggleDriver(id) {
    var i = draft.chosen.indexOf(id);
    if (i >= 0) draft.chosen.splice(i, 1);
    else if (draft.chosen.length >= MAX_DRIVERS) { notice('You can choose up to 3 drivers.', ''); return; }
    else draft.chosen.push(id);
    clearNotice();
    saveDraft();
    renderDrivers(id, 'choose');
  }

  async function toggleProfile(id) {
    opened[id] = !opened[id];
    renderDrivers(id, 'see');
    if (!opened[id] || (profiles[id] && !profiles[id].error)) return;
    profiles[id] = { loading: true };
    try {
      var r = await tool('get_driver', { driver_id: id }, false);
      profiles[id] = r.found && r.driver ? r.driver : { missing: true };
    } catch (e) {
      profiles[id] = { error: friendly(e) };
    }
    if (opened[id] && current === 'results') renderDrivers(id, 'see');
  }

  function smallPhoto(u) { return u.replace('/image/upload/', '/image/upload/w_480,c_limit,q_auto,f_auto/'); }

  function profileBox(id) {
    var p = profiles[id];
    if (!p || p.loading) return el('div', { className: 'profile' }, [el('p', { className: 'muted', text: 'Loading…' })]);
    if (p.error) return el('div', { className: 'profile' }, [el('p', { text: p.error })]);
    if (p.missing) return el('div', { className: 'profile' }, [el('p', { text: 'This driver is not available now.' })]);
    var photos = (p.vehicle_photos || []).filter(function (u) { return typeof u === 'string' && PHOTO.test(u); }).slice(0, 4);
    var lines = [
      [p.make_and_model, p.colour].filter(Boolean).join(', ') || null,
      p.typical_load ? 'Typical load: ' + p.typical_load : null,
      p.capacity_kg ? 'Carries about ' + p.capacity_kg + ' kg' : null,
      p.usual_routes && p.usual_routes.length ? 'Usual routes: ' + p.usual_routes.join('; ') : null,
      p.stations && p.stations.length ? 'Station: ' + p.stations.join(', ') : null,
      p.town ? 'Town: ' + p.town : null
    ].filter(Boolean);
    return el('div', { className: 'profile' }, [
      photos.length
        ? el('div', { className: 'photos' }, photos.map(function (u) {
          return el('img', { src: smallPhoto(u), alt: 'Photo of ' + (p.first_name || 'the driver') + '’s vehicle', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
        }))
        : el('p', { className: 'muted', text: 'No vehicle photos yet.' })
    ].concat(lines.map(function (t) { return el('p', { text: t }); })));
  }

  // ── 3. The job ────────────────────────────────────────────────────────────
  function renderWhen() {
    var box = $('#when');
    box.textContent = '';
    WHEN.forEach(function (w) {
      box.appendChild(el('button', {
        type: 'button', className: 'chip', 'aria-pressed': String(draft.when === w.id), text: w.name,
        onclick: function () { draft.when = w.id; saveDraft(); renderWhen(); focusChip('#when', w.name); }
      }));
    });
    $('#when-opt').textContent = draft.when === 'other' ? '(needed)' : '(optional)';
    $('#when-detail').placeholder = draft.when === 'other' ? 'e.g. Saturday morning' : 'e.g. 3 pm';
  }

  var FIELDS = { landmark: 'landmark', dropoff: 'dropoff', goods: 'goods', 'when-detail': 'whenDetail', price: 'price', note: 'note' };
  function fillDetails() {
    Object.keys(FIELDS).forEach(function (id) { $('#' + id).value = draft[FIELDS[id]] || ''; });
    $('#riding').checked = !!draft.riding;
    $('#loading').checked = !!draft.loading;
    renderWhen();
  }
  function val(id) { return $('#' + id).value.trim().replace(/\s+/g, ' '); }

  function onDetails(e) {
    e.preventDefault();
    clearNotice();
    var bad = [];
    var f = { landmark: val('landmark'), dropoff: val('dropoff'), goods: val('goods'), whenDetail: val('when-detail'), note: val('note') };
    var price = val('price').replace(/[^\d.]/g, '');
    if (f.dropoff.length < 2) { fieldError($('#dropoff'), 'Type where the goods are going.'); bad.push('#dropoff'); } else fieldOk($('#dropoff'));
    if (f.goods.length < 2) { fieldError($('#goods'), 'Say what you are moving, e.g. 10 bags of cement.'); bad.push('#goods'); } else fieldOk($('#goods'));
    if (draft.when === 'other' && f.whenDetail.length < 2) { fieldError($('#when-detail'), 'Say which day, e.g. Saturday morning.'); bad.push('#when-detail'); } else fieldOk($('#when-detail'));
    if (val('price') && (!/^\d{1,6}(\.\d{1,2})?$/.test(price) || Number(price) > 100000)) {
      fieldError($('#price'), 'Type an amount in cedis, e.g. 150, or leave it empty.');
      bad.push('#price');
    } else fieldOk($('#price'));
    if (bad.length) { $(bad[0]).focus(); return; }
    Object.assign(draft, f, { price: price, riding: $('#riding').checked, loading: $('#loading').checked });
    saveDraft();
    go('review');
  }

  // ── 4. Check and send ─────────────────────────────────────────────────────
  function renderReview() {
    var dl = $('#summary');
    dl.textContent = '';
    [
      ['Drivers', chosenNames()],
      ['Pickup', pickupText()],
      ['Drop-off', draft.dropoff],
      ['Goods', draft.goods],
      ['When', whenText()],
      ['Your price idea', draft.price ? 'GHS ' + draft.price : 'Agree it with the driver'],
      draft.riding ? ['Riding along', 'Yes'] : null,
      draft.loading ? ['Help loading', 'Yes'] : null,
      draft.note ? ['Note', draft.note] : null
    ].filter(Boolean).forEach(function (r) {
      dl.appendChild(el('dt', { text: r[0] }));
      dl.appendChild(el('dd', { text: r[1] }));
    });
    var signedIn = !!getPass();
    $('#signin-box').hidden = signedIn;
    $('#send-box').hidden = !signedIn;
    $('#send-hint').hidden = !signedIn;
    $('#send').textContent = 'Send request to ' + chosenNames();
  }

  var sending = false;
  async function onSend() {
    if (sending) return;
    sending = true;
    clearNotice();
    var btn = $('#send');
    busy(btn, 'Sending…');
    try {
      var args = {
        driver_ids: draft.chosen.slice(0, MAX_DRIVERS),
        pickup: pickupText(),
        dropoff: draft.dropoff.slice(0, 120),
        goods: draft.goods.slice(0, 300),
        when: whenText().slice(0, 60)
      };
      if (draft.price) args.suggested_price_ghs = Number(draft.price);
      if (draft.riding) args.person_riding_along = true;
      if (draft.loading) args.needs_loading_help = true;
      if (draft.note) args.note = draft.note.slice(0, 200);
      var r = await tool('request_booking', args, true);
      if (!r.sent) {
        notice(REASONS[r.reason] || r._text || 'SONKA could not send this request. Please try again.', 'bad');
        if (r.reason === 'driver_unavailable' || r.reason === 'booking_failed') {
          draft.chosen = [];
          draft.drivers = [];
          saveDraft();
          go('find');
        }
        return;
      }
      job = { refs: (r.requests || []).map(function (x) { return x.booking_ref; }), t: Date.now() };
      write(JOB_KEY, job, 'session');
      // Keep the job until a driver takes it: if nobody answers she must not
      // have to type it all again (jobTaken() clears it).
      draft.asked = draft.asked.concat(draft.chosen);
      draft.drivers = [];
      draft.chosen = [];
      draft.sent = true;
      saveDraft();
      var names = (r.requests || []).map(function (x) { return x.driver || 'driver'; });
      $('#job').textContent = '';
      $('#job').appendChild(el('p', { className: 'card', text: 'Sent to ' + listNames(names) + '. Waiting for an answer…' }));
      go('job');
    } catch (err) {
      if (err.signIn) {
        renderReview();
        notice('Please sign in again to send your request.', 'bad');
      } else if (isNetwork(err)) {
        notice('The connection dropped while sending. Check My bookings before you send it again.', 'bad', whatsappDraft());
      } else {
        notice(friendly(err), 'bad', whatsappDraft());
      }
    } finally {
      sending = false;
      idle(btn);
    }
  }

  // ── 5. Following a request, and My bookings ───────────────────────────────
  function isOpen(b) { return OPEN.indexOf(b.state) >= 0; }

  function stateWords(b) {
    var n = b.driver || 'The driver';
    if (b.needs_confirmation) return ['act', n + ' accepted. Confirm him within 5 minutes to book him.'];
    switch (b.closed_reason) {
      case 'no_answer': return ['off', n + ' did not answer in time.'];
      case 'customer_did_not_confirm': return ['off', 'Released: not confirmed within 5 minutes.'];
      case 'customer_chose_another': return ['off', 'Released: you chose another driver.'];
      case 'driver_trial_exhausted': return ['off', n + ' can’t take more jobs right now.'];
      default: break;
    }
    switch (b.state) {
      case 'pending': return ['wait', 'Waiting for ' + n + ' to accept (up to 5 minutes).'];
      case 'accepted': return ['good', 'Booked: ' + n + ' is coming and will call you.'];
      case 'driver_arrived': return ['good', n + ' has arrived at the pickup.'];
      case 'in_progress': return ['good', 'On the way to the drop-off.'];
      case 'completed_driver':
      case 'completed': return ['done', 'Delivered ✓'];
      case 'cancelled_driver': return ['off', n + ' cancelled.'];
      case 'cancelled_customer': return ['off', 'Cancelled.'];
      default: return ['wait', String(b.status || 'Waiting')];
    }
  }

  function groupJobs(list) {
    var order = [];
    var by = {};
    list.forEach(function (b) {
      var k = b.job || b.booking_ref;
      if (!by[k]) { by[k] = []; order.push(k); }
      by[k].push(b);
    });
    return order.map(function (k) { return by[k]; });
  }

  // Inside one request: the driver to act on or already booked comes first.
  function legOrder(b) {
    if (b.needs_confirmation) return 0;
    if (BOOKED.indexOf(b.state) >= 0) return 1;
    if (b.state === 'pending') return 2;
    return 3;
  }

  function jobCard(bs) {
    bs = bs.slice().sort(function (x, y) { return legOrder(x) - legOrder(y); });
    var head = bs[0];
    var booked = bs.filter(function (b) { return BOOKED.indexOf(b.state) >= 0 && !b.needs_confirmation; });
    var cancellable = bs.filter(function (b) { return b.state === 'pending' || b.state === 'accepted'; });
    var started = bs.some(function (b) { return b.state === 'driver_arrived' || b.state === 'in_progress'; });
    var card = el('div', { className: 'card job' }, [
      el('p', { className: 'job-head' }, [
        (head.from || '') + ' → ' + (head.to || ''),
        el('br'),
        el('span', { className: 'job-when', text: [dateText(head.created_at), bs.map(function (b) { return b.booking_ref; }).join(', ')].filter(Boolean).join(' · ') })
      ])
    ]);
    bs.forEach(function (b) {
      var w = stateWords(b);
      var leg = el('div', { className: 'leg' }, [
        el('p', { className: 'leg-name', text: b.driver || 'Driver' }),
        el('span', { className: 'state ' + w[0], text: w[1] })
      ]);
      var tel = b.driver_phone ? telHref(b.driver_phone) : null;
      if (tel) leg.appendChild(el('div', null, [el('a', { className: 'call', href: tel, text: 'Call ' + (b.driver || 'driver') + ': ' + localPhone(b.driver_phone) })]));
      if (b.needs_confirmation) {
        var confirmBtn = el('button', { type: 'button', className: 'btn small navy', text: 'Book ' + (b.driver || 'this driver') });
        confirmBtn.addEventListener('click', function () { confirmDriver(b, confirmBtn); });
        leg.appendChild(el('div', null, [confirmBtn]));
      }
      card.appendChild(leg);
    });
    if (cancellable.length && !started) {
      var late = booked.length > 0;
      var cancelBtn = el('button', { type: 'button', className: 'btn small ghost', text: bs.length > 1 && !late ? 'Cancel this request' : 'Cancel booking' });
      cancelBtn.addEventListener('click', function () { cancelJob(cancellable[0], bs.length > 1, late ? booked[0] : null, cancelBtn); });
      card.appendChild(el('div', null, [cancelBtn]));
    }
    if (!bs.some(isOpen) && !booked.length) {
      var hers = bs.every(function (b) { return b.state === 'cancelled_customer' && !b.closed_reason; }); // she cancelled it herself
      card.appendChild(el('div', null, [
        el('button', { type: 'button', className: 'btn small', text: 'Find other drivers', onclick: function () { tryAgain(head); } }),
        hers ? null : el('a', { className: 'btn small wa', target: '_blank', rel: 'noopener', text: 'WhatsApp SONKA for help',
          href: whatsapp({ from: head.from, to: head.to, goods: draft.sent ? draft.goods : '', when: draft.sent ? whenText() : '', ref: head.booking_ref }) })
      ]));
    }
    return card;
  }

  // Nobody took it: search again at once, with the job still filled in. From
  // an older booking, or a fresh page, the places come from the booking itself.
  function tryAgain(b) {
    clearNotice();
    var from = String(b.from || '');
    var same = draft.sent && from.indexOf(draft.pickup) === 0 && draft.pickup;
    if (!same) {
      var spot = /^(.*?) \(([^()]*)\)$/.exec(from); // "Kejetia Market (opposite the gate)"
      draft = Object.assign(blankDraft(), { pickup: (spot ? spot[1] : from).slice(0, 80), landmark: spot ? spot[2].slice(0, 40) : '', dropoff: String(b.to || '').slice(0, 120) });
    }
    saveDraft();
    $('#pickup').value = draft.pickup;
    renderVehicles();
    go('find');
    if (draft.pickup.length >= 2) onFind({ preventDefault: function () {} });
  }

  // A driver has the job: the next booking starts empty.
  function jobTaken(list) {
    if (!draft.sent || !job) return;
    var taken = list.some(function (b) { return job.refs.indexOf(b.booking_ref) >= 0 && BOOKED.indexOf(b.state) >= 0 && !b.needs_confirmation; });
    if (!taken) return;
    draft = Object.assign(blankDraft(), { pickup: draft.pickup, vehicle: draft.vehicle });
    saveDraft();
  }

  async function confirmDriver(b, btn) {
    var n = b.driver || 'this driver';
    if (!window.confirm('Book ' + n + '? The other drivers will be released, and you cannot change this afterwards.')) return;
    busy(btn, 'Booking…');
    try {
      var r = await tool('confirm_driver', { booking_ref: b.booking_ref }, true);
      if (r.confirmed) notice(n + ' is booked and will call you.', 'good');
      else notice(r._text || 'That driver could not be booked. Choose another who accepted, or search again.', 'bad');
    } catch (err) {
      notice(friendly(err), 'bad');
    } finally {
      idle(btn);
    }
    refreshNow(true);
  }

  async function cancelJob(b, several, bookedDriver, btn) {
    var msg = several && !bookedDriver ? 'Cancel this request? Every driver on it is told at once.'
      : 'Cancel this booking? ' + (b.driver || 'The driver') + ' is told at once.';
    if (bookedDriver) msg += ' ' + (bookedDriver.driver || 'Your driver') + ' is already coming, so this counts as a late cancellation on your SONKA record.';
    if (!window.confirm(msg)) return;
    busy(btn, 'Cancelling…');
    try {
      var r = await tool('cancel_booking', { booking_ref: b.booking_ref }, true);
      if (r.cancelled) notice('Cancelled. The driver has been told.', 'good');
      else notice(r._text || 'That could not be cancelled.', 'bad');
    } catch (err) {
      notice(friendly(err), 'bad');
    } finally {
      idle(btn);
    }
    refreshNow(true);
  }

  var timer = null;
  var loadingList = false;
  var lastLoad = 0;
  function startPolling() {
    stopPolling();
    refreshNow(false);
    timer = window.setInterval(function () { if (!document.hidden) refreshNow(true); }, POLL_MS);
  }
  function stopPolling() {
    if (timer) window.clearInterval(timer);
    timer = null;
  }

  function draw(box, jobs, empty, open) {
    box.textContent = '';
    if (!jobs.length) {
      box.appendChild(el('p', { className: 'card', text: empty }));
      return;
    }
    jobs.forEach(function (bs) { box.appendChild(jobCard(bs)); });
    box.appendChild(el('p', { className: 'updated', text: 'Updated ' + clock(new Date()) + (open ? ' · updates by itself' : '') }));
  }

  async function refreshNow(quiet) {
    if (loadingList || (current !== 'job' && current !== 'mine')) return;
    loadingList = true;
    var onJob = current === 'job';
    var box = onJob ? $('#job') : $('#mine');
    if (!quiet && !box.childNodes.length) box.appendChild(el('p', { className: 'muted', text: 'Loading…' }));
    try {
      var r = await tool('my_bookings', {}, true);
      var list = r.bookings || [];
      lastLoad = Date.now();
      jobTaken(list);
      if ((current === 'job') !== onJob) return;
      if (onJob) {
        var mine = list.filter(function (b) { return job && job.refs.indexOf(b.booking_ref) >= 0; });
        var openJob = mine.some(isOpen);
        draw(box, mine.length ? groupJobs(mine) : [], 'This request is not in your recent bookings. Open My bookings to see them all.', openJob);
        if (!openJob) stopPolling();
      } else {
        var openAny = list.some(isOpen);
        draw(box, groupJobs(list), 'No bookings yet.', openAny);
        if (!openAny) stopPolling();
      }
    } catch (err) {
      if (err.signIn) {
        stopPolling();
        box.textContent = '';
        box.appendChild(el('div', { className: 'card' }, [
          el('p', { text: 'Please sign in to see your bookings.' }),
          el('button', { type: 'button', className: 'btn', text: 'Sign in', onclick: function () { signIn(onJob ? 'job' : 'mine'); } })
        ]));
      } else if (!quiet) {
        notice(friendly(err), 'bad');
      }
    } finally {
      loadingList = false;
    }
  }

  // SONKA's texts ("Kofi accepted, confirm him within 5 minutes") link to this
  // page. If she is signed in and something is waiting for her, open it rather
  // than an empty search. Never if she has already started typing.
  async function openWaiting() {
    if (!getPass()) return;
    var before = $('#pickup').value;
    try {
      var list = (await tool('my_bookings', {}, true)).bookings || [];
      var recent = function (b) { return Date.now() - new Date(b.created_at).getTime() < 2 * 3600 * 1000; };
      var act = list.some(function (b) { return b.needs_confirmation; });
      var open = list.some(isOpen);
      var missed = list.length > 0 && list[0].closed_reason === 'no_answer' && recent(list[0]);
      if (!act && !open && !missed) return;
      if (current !== 'find' || $('#pickup').value !== before || document.activeElement === $('#pickup')) return;
      go('mine');
      if (act) notice('A driver accepted. Confirm him below before the 5 minutes end.', 'good');
    } catch (e) { /* she can still open My bookings herself */ }
  }

  // ── Start ─────────────────────────────────────────────────────────────────
  async function boot() {
    loadDraft();
    job = read(JOB_KEY, 'session');
    $('#pickup').value = draft.pickup || '';
    renderVehicles();
    renderWhen();
    updateNav();

    $('#find-form').addEventListener('submit', onFind);
    $('#details-form').addEventListener('submit', onDetails);
    $('#details-form').addEventListener('input', function (e) {
      var t = e.target;
      if (FIELDS[t.id]) draft[FIELDS[t.id]] = t.value;
      else if (t.id === 'riding' || t.id === 'loading') draft[t.id] = t.checked;
      saveDraft();
    });
    $('#to-details').addEventListener('click', function () { if (draft.chosen.length) { clearNotice(); go('details'); } });
    $('#signin').addEventListener('click', function () { signIn('review'); });
    $('#send').addEventListener('click', onSend);
    $('#nav-mine').addEventListener('click', function () {
      clearNotice();
      if (getPass()) go('mine'); else signIn('mine');
    });
    $('#nav-out').addEventListener('click', signOut);
    Array.prototype.forEach.call(document.querySelectorAll('[data-go]'), function (b) {
      b.addEventListener('click', function () { clearNotice(); go(b.getAttribute('data-go')); });
    });
    window.addEventListener('popstate', function () { go(location.hash.slice(1) || 'find', true); });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && timer && Date.now() - lastLoad > 5000) refreshNow(true);
    });

    var next = await finishSignIn();

    // Arriving from the homepage's "Where are the goods?" box (or "Book this
    // on SONKA"): ?pickup=...&vehicle=... start the search straight away.
    // Values go only into the input and the search; never into the page as HTML.
    if (!next) {
      var q = new URLSearchParams(location.search);
      var qPickup = String(q.get('pickup') || '').trim().replace(/\s+/g, ' ').slice(0, 80);
      var qVehicle = String(q.get('vehicle') || '');
      if (qPickup || qVehicle) {
        try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ }
        // "Any vehicle" (empty) or an unknown value clears an older choice.
        if (q.has('vehicle')) draft.vehicle = VEHICLES.some(function (v) { return v.id === qVehicle; }) ? qVehicle : '';
        if (qPickup) { draft.pickup = qPickup; $('#pickup').value = qPickup; }
        saveDraft();
        renderVehicles();
        go('find', true);
        if (qPickup.length >= 2) onFind({ preventDefault: function () {} });
        else $('#pickup').focus();
        return;
      }
    }
    go(next || location.hash.slice(1) || 'find', true);
    if (!next && current === 'find') openWaiting();
  }

  boot();
})();
