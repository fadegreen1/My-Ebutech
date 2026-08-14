/* account-page.js — the signed-in client account dashboard.
 *
 * A self-contained app: fetches /auth/me on load (the httpOnly cjwt cookie
 * authenticates the same-origin request); a missing/expired session bounces to
 * /login. A left menu switches panels — Bookings, Profile, Saved addresses,
 * Security — one at a time (deep-linked via the URL hash), so there is no long
 * scroll through every section. Editing hits the same /api/client endpoints the
 * mobile app uses. */
(function () {
  'use strict';

  var AUTH = '/api/client/auth';
  var CLIENT = '/api/client';
  var PANELS = ['bookings', 'profile', 'addresses', 'security'];

  function qs(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function req(method, url, body) {
    var opts = { method: method, credentials: 'same-origin', headers: {} };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    return fetch(url, opts).then(function (r) {
      return r.text().then(function (t) {
        var data = null; try { data = t ? JSON.parse(t) : null; } catch (e) {}
        return { ok: r.ok, status: r.status, data: data };
      });
    });
  }

  function friendlyError(res, fallback) {
    var msg = res && res.data && res.data.message;
    if (msg && !/^request failed/i.test(msg)) return msg;
    var s = res && res.status;
    if (s === 0 || s == null) return 'No connection. Check your internet and try again.';
    if (s === 429) return 'Too many attempts. Please wait a moment and try again.';
    if (s >= 500) return 'Something went wrong on our end. Please try again shortly.';
    return fallback || 'Something went wrong. Please try again.';
  }

  var msgEl = qs('accountMsg');
  var msgTimer = null;
  function flash(text, kind) {
    if (!msgEl) return;
    msgEl.textContent = text;
    msgEl.className = 'acct-msg' + (kind ? ' is-' + kind : '');
    msgEl.hidden = !text;
    if (msgTimer) clearTimeout(msgTimer);
    if (text) msgTimer = setTimeout(function () { msgEl.hidden = true; }, 4000);
  }

  function initialsOf(name, email) {
    var base = (name || '').trim();
    if (base) return base.split(/\s+/).slice(0, 2).map(function (p) { return p.charAt(0).toUpperCase(); }).join('');
    return (email || '?').charAt(0).toUpperCase();
  }

  // ── Menu / panel switching ─────────────────────────────────────────────────
  function activate(target) {
    if (PANELS.indexOf(target) === -1) target = 'bookings';
    document.querySelectorAll('.acct-menu-item').forEach(function (b) {
      b.classList.toggle('is-active', b.dataset.target === target);
    });
    document.querySelectorAll('.acct-panel').forEach(function (p) {
      p.classList.toggle('is-active', p.dataset.panel === target);
    });
    if (('#' + target) !== location.hash) {
      history.replaceState(null, '', '#' + target);
    }
    // Jump back to the top when switching, so a long bookings list doesn't leave
    // the next panel scrolled halfway down.
    if (window.scrollY > 0) window.scrollTo({ top: 0 });
  }

  function wireMenu() {
    document.querySelectorAll('.acct-menu-item').forEach(function (b) {
      b.addEventListener('click', function () { activate(b.dataset.target); });
    });
    window.addEventListener('hashchange', function () { activate(location.hash.slice(1)); });
  }

  // ── State ───────────────────────────────────────────────────────────────────
  var client = null;

  function renderProfile() {
    qs('accountInitials').textContent = initialsOf(client.fullName, client.email);
    qs('accountName').textContent = client.fullName || 'Your account';
    qs('accountEmail').textContent = client.email || '';
    qs('profileName').value = client.fullName || '';
    qs('profilePhone').value = client.phone || '';
    qs('profileEmail').value = client.email || '';

    var verified = !!client.emailVerified;
    qs('accountVerified').hidden = !verified;
    qs('accountUnverified').hidden = verified;
    qs('verifyBanner').hidden = verified;

    var pwEmail = encodeURIComponent(client.email || '');
    if (client.hasPassword) {
      qs('passwordHint').textContent = 'Change the password you sign in with.';
      qs('passwordAction').textContent = 'Change';
      qs('passwordAction').href = '/forgot-password?email=' + pwEmail;
    } else {
      qs('passwordHint').textContent = 'Not set. Add one to sign in with your email too.';
      qs('passwordAction').textContent = 'Set';
      qs('passwordAction').href = '/forgot-password?mode=set&email=' + pwEmail;
    }
    qs('googleRow').hidden = !client.hasGoogle;
  }

  function renderAddresses() {
    var list = qs('addressList');
    var addrs = client.addresses || [];
    if (!addrs.length) {
      list.innerHTML = '<li class="acct-row-hint" style="padding:4px 0 8px">No saved addresses yet. Add one below.</li>';
      return;
    }
    list.innerHTML = addrs.map(function (a) {
      return '<li class="acct-address" data-id="' + esc(a.id) + '">' +
        '<div class="acct-address-body">' +
          '<span class="acct-address-label">' + esc(a.label || 'Address') +
            (a.isDefault ? '<span class="acct-address-default">Default</span>' : '') + '</span>' +
          '<span class="acct-address-line">' + esc(a.address) + (a.state ? ', ' + esc(a.state) : '') + '</span>' +
        '</div>' +
        '<div class="acct-address-actions">' +
          (a.isDefault ? '' : '<button type="button" class="acct-mini" data-act="default" data-id="' + esc(a.id) + '">Make default</button>') +
          '<button type="button" class="acct-mini acct-mini-danger" data-act="delete" data-id="' + esc(a.id) + '">Remove</button>' +
        '</div>' +
      '</li>';
    }).join('');
  }

  var STAGE = {
    requested: { label: 'Requested', kind: 'pending' },
    pending: { label: 'Requested', kind: 'pending' },
    assigned: { label: 'Professional assigned', kind: 'active' },
    en_route: { label: 'On the way', kind: 'active' },
    arrived: { label: 'Arrived', kind: 'active' },
    in_progress: { label: 'In progress', kind: 'active' },
    completed: { label: 'Completed', kind: 'done' },
    awaiting_payment: { label: 'Awaiting payment', kind: 'active' },
    paid: { label: 'Paid', kind: 'done' },
    closed: { label: 'Completed', kind: 'done' },
    cancelled: { label: 'Cancelled', kind: 'cancelled' },
  };

  function fmtDate(iso) {
    if (!iso) return '';
    try { return new Date(iso).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' }); }
    catch (e) { return ''; }
  }

  function renderBookings(bookings) {
    var wrap = qs('bookingList');
    var count = qs('bookingCount');
    if (count) { count.textContent = bookings.length; count.hidden = bookings.length === 0; }
    if (!bookings.length) {
      wrap.innerHTML =
        '<div class="acct-empty">' +
          '<div class="acct-empty-title">No bookings yet</div>' +
          '<p>When you book a service it will show up here, and you can track it live.</p>' +
          '<a class="btn btn-primary" href="/book-a-service">Book a service</a>' +
        '</div>';
      return;
    }
    wrap.innerHTML = bookings.map(function (b) {
      var s = STAGE[b.stage] || STAGE[b.status] || { label: b.status || 'Requested', kind: 'pending' };
      var title = b.service || b.serviceCategory || 'Service request';
      return '<a class="acct-booking" href="/track?code=' + encodeURIComponent(b.code) + '">' +
        '<div class="acct-booking-main">' +
          '<span class="acct-booking-title">' + esc(title) + '</span>' +
          '<span class="acct-booking-meta">' + esc(b.code) +
            (b.state ? ' &middot; ' + esc(b.state) : '') +
            (b.createdAt ? ' &middot; ' + esc(fmtDate(b.createdAt)) : '') + '</span>' +
        '</div>' +
        '<span class="acct-status acct-status-' + s.kind + '">' + esc(s.label) + '</span>' +
      '</a>';
    }).join('');
  }

  function loadBookings() {
    req('GET', CLIENT + '/bookings').then(function (res) {
      if (!res.ok) { qs('bookingList').innerHTML = '<div class="acct-empty"><p>Could not load your bookings. Please refresh.</p></div>'; return; }
      renderBookings((res.data && res.data.data) || []);
    }).catch(function () {
      qs('bookingList').innerHTML = '<div class="acct-empty"><p>Could not load your bookings. Please refresh.</p></div>';
    });
  }

  // ── Editing ──────────────────────────────────────────────────────────────────
  function wire() {
    qs('nameForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var name = qs('profileName').value.trim();
      var phone = qs('profilePhone').value.trim();
      var btn = qs('saveNameBtn');
      btn.disabled = true;
      req('PATCH', CLIENT + '/me', { fullName: name, phone: phone }).then(function (res) {
        btn.disabled = false;
        if (!res.ok) { flash(friendlyError(res, 'Could not save your details.'), 'error'); return; }
        client = (res.data && res.data.data && res.data.data.client) || client;
        renderProfile();
        flash('Saved.', 'ok');
      }).catch(function () { btn.disabled = false; flash(friendlyError({ status: 0 }), 'error'); });
    });

    qs('addressForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var line = qs('addrLine').value.trim();
      if (!line) { flash('Enter the address.', 'error'); return; }
      var body = {
        label: qs('addrLabel').value.trim() || undefined,
        address: line,
        state: qs('addrState').value.trim() || undefined,
      };
      var btn = qs('addAddrBtn');
      btn.disabled = true;
      req('POST', CLIENT + '/addresses', body).then(function (res) {
        btn.disabled = false;
        if (!res.ok) { flash(friendlyError(res, 'Could not save the address.'), 'error'); return; }
        client.addresses = (res.data && res.data.data) || client.addresses;
        renderAddresses();
        qs('addrLabel').value = ''; qs('addrLine').value = ''; qs('addrState').value = '';
        flash('Address saved.', 'ok');
      }).catch(function () { btn.disabled = false; flash(friendlyError({ status: 0 }), 'error'); });
    });

    qs('addressList').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-act]');
      if (!btn) return;
      var id = btn.dataset.id, act = btn.dataset.act;
      if (act === 'delete') {
        if (!window.confirm('Remove this address?')) return;
        req('DELETE', CLIENT + '/addresses/' + encodeURIComponent(id)).then(function (res) {
          if (!res.ok) { flash(friendlyError(res, 'Could not remove the address.'), 'error'); return; }
          client.addresses = (res.data && res.data.data) || [];
          renderAddresses();
        }).catch(function () { flash(friendlyError({ status: 0 }), 'error'); });
      } else if (act === 'default') {
        req('PATCH', CLIENT + '/addresses/' + encodeURIComponent(id) + '/default').then(function (res) {
          if (!res.ok) { flash(friendlyError(res, 'Could not update the address.'), 'error'); return; }
          client.addresses = (res.data && res.data.data) || client.addresses;
          renderAddresses();
        }).catch(function () { flash(friendlyError({ status: 0 }), 'error'); });
      }
    });

    // Auto-hide the mobile top bar on scroll down, reveal on scroll up — so a
    // long bookings list gets the full screen and the bar returns the moment
    // the user reaches for it. (Desktop has no top bar; this is a no-op there.)
    var bar = document.querySelector('.acct-topbar');
    if (bar) {
      var lastY = window.scrollY || 0, ticking = false;
      window.addEventListener('scroll', function () {
        if (ticking) return;
        ticking = true;
        window.requestAnimationFrame(function () {
          var y = window.scrollY || 0;
          if (y < 40) bar.classList.remove('is-hidden');
          else if (y > lastY + 6) bar.classList.add('is-hidden');
          else if (y < lastY - 6) bar.classList.remove('is-hidden');
          lastY = y;
          ticking = false;
        });
      }, { passive: true });
    }

    // Sign out — the sidebar and the mobile top bar both carry a button.
    document.querySelectorAll('[data-signout]').forEach(function (b) {
      b.addEventListener('click', function () {
        document.querySelectorAll('[data-signout]').forEach(function (x) { x.disabled = true; });
        req('POST', AUTH + '/logout', {}).then(function () { location.href = '/home'; })
          .catch(function () { location.href = '/home'; });
      });
    });
  }

  // ── Boot ─────────────────────────────────────────────────────────────────────
  // The server is on a free tier that can cold-start slowly, so the boot request
  // must never leave the spinner running forever. A real 401 means "not signed
  // in" → go to sign in. Anything else (timeout, network, 5xx) shows a retry
  // instead of a silent, endless "Loading…" — and never bounces a possibly
  // signed-in user to /login on a transient blip.
  var BOOT_TIMEOUT_MS = 30000;

  function bootError(message) {
    var el = qs('accountLoading');
    if (!el) return;
    el.innerHTML =
      '<div class="acct-empty" style="max-width:360px">' +
        '<div class="acct-empty-title">' + esc(message || 'We couldn’t load your account') + '</div>' +
        '<p>Your connection or our server may be waking up. This can take up to a minute on the first try.</p>' +
        '<div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:16px">' +
          '<button type="button" class="btn btn-primary" id="bootRetry">Try again</button>' +
          '<a class="btn btn-outline-dark" href="/login?next=/account">Sign in</a>' +
        '</div>' +
      '</div>';
    var r = qs('bootRetry');
    if (r) r.addEventListener('click', function () { location.reload(); });
  }

  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var t = setTimeout(function () { reject(new Error('timeout')); }, ms);
      promise.then(function (v) { clearTimeout(t); resolve(v); },
                   function (e) { clearTimeout(t); reject(e); });
    });
  }

  function boot() {
    withTimeout(req('GET', AUTH + '/me'), BOOT_TIMEOUT_MS).then(function (res) {
      if (res.status === 401) { location.replace('/login?next=/account'); return; }
      if (!res.ok) { bootError(); return; }
      client = (res.data && res.data.data && res.data.data.client) || (res.data && res.data.data) || null;
      if (!client) { location.replace('/login?next=/account'); return; }

      qs('accountLoading').hidden = true;
      qs('accountBody').hidden = false;
      renderProfile();
      renderAddresses();
      wire();
      loadBookings();
    }).catch(function () {
      bootError();
    });
  }

  wireMenu();
  activate(location.hash.slice(1) || 'bookings');
  boot();
})();
