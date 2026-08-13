/* account-page.js — the signed-in client account area.
 *
 * Fetches /auth/me on load (the httpOnly cjwt cookie authenticates the
 * same-origin request); a missing/expired session bounces to /login. Renders
 * the profile, saved addresses and booking history, and wires editing them
 * against the same /api/client endpoints the mobile app uses. */
(function () {
  'use strict';

  var AUTH = '/api/client/auth';
  var CLIENT = '/api/client';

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
        var data = null;
        try { data = t ? JSON.parse(t) : null; } catch (e) {}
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
    msgEl.className = 'account-msg' + (kind ? ' is-' + kind : '');
    msgEl.hidden = !text;
    if (msgTimer) clearTimeout(msgTimer);
    if (text) msgTimer = setTimeout(function () { msgEl.hidden = true; }, 4000);
  }

  function initialsOf(name, email) {
    var base = (name || '').trim();
    if (base) {
      return base.split(/\s+/).slice(0, 2).map(function (p) { return p.charAt(0).toUpperCase(); }).join('');
    }
    return (email || '?').charAt(0).toUpperCase();
  }

  // ── State ────────────────────────────────────────────────────────────────
  var client = null;

  function renderProfile() {
    qs('accountInitials').textContent = initialsOf(client.fullName, client.email);
    qs('accountName').textContent = client.fullName || 'Your account';
    qs('accountEmail').textContent = client.email || '';
    qs('profileName').value = client.fullName || '';

    var verified = !!client.emailVerified;
    qs('accountVerified').hidden = !verified;
    qs('accountUnverified').hidden = verified;
    qs('verifyBanner').hidden = verified;

    // Security row: has a password vs Google-only (no password yet).
    var pwEmail = encodeURIComponent(client.email || '');
    if (client.hasPassword) {
      qs('passwordLabel').textContent = 'Password';
      qs('passwordHint').textContent = 'Change the password you sign in with.';
      qs('passwordAction').textContent = 'Change';
      qs('passwordAction').href = '/forgot-password?email=' + pwEmail;
    } else {
      qs('passwordLabel').textContent = 'Password';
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
      list.innerHTML = '<li class="account-empty">No saved addresses yet.</li>';
      return;
    }
    list.innerHTML = addrs.map(function (a) {
      return '<li class="account-address" data-id="' + esc(a.id) + '">' +
        '<div class="account-address-body">' +
          '<span class="account-address-label">' + esc(a.label || 'Address') +
            (a.isDefault ? '<span class="account-address-default">Default</span>' : '') +
          '</span>' +
          '<span class="account-address-line">' + esc(a.address) +
            (a.state ? ', ' + esc(a.state) : '') + '</span>' +
        '</div>' +
        '<div class="account-address-actions">' +
          (a.isDefault ? '' : '<button type="button" class="account-mini" data-act="default" data-id="' + esc(a.id) + '">Make default</button>') +
          '<button type="button" class="account-mini account-mini-danger" data-act="delete" data-id="' + esc(a.id) + '">Remove</button>' +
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
    if (!bookings.length) {
      wrap.innerHTML = '<p class="account-empty">No bookings yet. When you book a service it will appear here.</p>';
      return;
    }
    wrap.innerHTML = bookings.map(function (b) {
      var s = STAGE[b.stage] || STAGE[b.status] || { label: b.status || 'Requested', kind: 'pending' };
      var title = b.service || b.serviceCategory || 'Service request';
      return '<a class="account-booking" href="/track?code=' + encodeURIComponent(b.code) + '">' +
        '<div class="account-booking-main">' +
          '<span class="account-booking-title">' + esc(title) + '</span>' +
          '<span class="account-booking-meta">' + esc(b.code) +
            (b.state ? ' · ' + esc(b.state) : '') +
            (b.createdAt ? ' · ' + esc(fmtDate(b.createdAt)) : '') + '</span>' +
        '</div>' +
        '<span class="account-status account-status-' + s.kind + '">' + esc(s.label) + '</span>' +
      '</a>';
    }).join('');
  }

  function loadBookings() {
    req('GET', CLIENT + '/bookings').then(function (res) {
      if (!res.ok) { qs('bookingList').innerHTML = '<p class="account-empty">Could not load your bookings.</p>'; return; }
      renderBookings((res.data && res.data.data) || []);
    }).catch(function () {
      qs('bookingList').innerHTML = '<p class="account-empty">Could not load your bookings.</p>';
    });
  }

  // ── Wire up editing ────────────────────────────────────────────────────────
  function wire() {
    // Save name
    qs('nameForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var name = qs('profileName').value.trim();
      var btn = qs('saveNameBtn');
      btn.disabled = true;
      req('PATCH', CLIENT + '/me', { fullName: name }).then(function (res) {
        btn.disabled = false;
        if (!res.ok) { flash(friendlyError(res, 'Could not save your name.'), 'error'); return; }
        client = (res.data && res.data.data && res.data.data.client) || client;
        renderProfile();
        flash('Saved.', 'ok');
      }).catch(function () { btn.disabled = false; flash(friendlyError({ status: 0 }), 'error'); });
    });

    // Add address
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

    // Address row actions (delete / make default), delegated.
    qs('addressList').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-act]');
      if (!btn) return;
      var id = btn.dataset.id;
      var act = btn.dataset.act;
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

    // Sign out
    qs('signOutBtn').addEventListener('click', function () {
      var btn = qs('signOutBtn');
      btn.disabled = true;
      req('POST', AUTH + '/logout', {}).then(function () { location.href = '/home'; })
        .catch(function () { location.href = '/home'; });
    });
  }

  // ── Boot ───────────────────────────────────────────────────────────────────
  req('GET', AUTH + '/me').then(function (res) {
    if (!res.ok) { location.replace('/login?next=/account'); return; }
    client = (res.data && res.data.data && res.data.data.client) || (res.data && res.data.data) || null;
    if (!client) { location.replace('/login?next=/account'); return; }

    qs('accountLoading').hidden = true;
    qs('accountBody').hidden = false;
    renderProfile();
    renderAddresses();
    wire();
    loadBookings();
  }).catch(function () {
    location.replace('/login?next=/account');
  });
})();
