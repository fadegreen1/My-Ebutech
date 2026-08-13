/* client-auth.js — the website's email + password / Google client auth.
 *
 * One script for four pages (login, create-account, forgot-password,
 * verify-email); it wires up whichever form is present. Every request is
 * same-origin, so the httpOnly `cjwt` session cookie rides along automatically —
 * no token handling in the browser.
 *
 * Mirrors the mobile app: generic errors that never reveal whether an account
 * exists, friendly messages instead of raw status codes, and the same Google
 * browser flow (/api/client/auth/google/start?redirect=…). */
(function () {
  'use strict';

  var API = '/api/client/auth';

  // ── tiny helpers ──────────────────────────────────────────────────────────
  function qs(id) { return document.getElementById(id); }

  // Only ever redirect to a path on our own origin. A leading single slash
  // (not "//host", not "scheme:") can't be turned into an off-site redirect.
  function safeNext(fallback) {
    var p = new URLSearchParams(location.search).get('next');
    return (p && /^\/(?!\/)/.test(p)) ? p : (fallback || '/account');
  }

  function post(path, body) {
    return fetch(API + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body || {}),
    }).then(function (r) {
      return r.text().then(function (t) {
        var data = null;
        try { data = t ? JSON.parse(t) : null; } catch (e) { /* non-JSON */ }
        return { ok: r.ok, status: r.status, data: data };
      });
    });
  }

  // Prefer the server's own sentence when it sent one — they're already written
  // for humans ("Email or password is incorrect…"). Fall back to a status map so
  // a bare 500 or a network drop never surfaces a raw code to the user.
  function friendlyError(res, fallback) {
    var msg = res && res.data && res.data.message;
    if (msg && !/^request failed/i.test(msg)) return msg;
    var s = res && res.status;
    if (s === 0 || s == null) return 'No connection. Check your internet and try again.';
    if (s === 429) return 'Too many attempts. Please wait a moment and try again.';
    if (s >= 500) return 'Something went wrong on our end. Please try again shortly.';
    return fallback || 'Something went wrong. Please try again.';
  }

  var alertEl = qs('authAlert');
  var noteEl = qs('authNote');
  function showAlert(m) { if (alertEl) { alertEl.textContent = m; alertEl.hidden = !m; } if (noteEl) noteEl.hidden = true; }
  function clearAlert() { if (alertEl) alertEl.hidden = true; }
  function showNote(m) { if (noteEl) { noteEl.textContent = m; noteEl.hidden = !m; } clearAlert(); }

  function busy(btn, on, label) {
    if (!btn) return;
    if (on) {
      btn.dataset.label = btn.dataset.label || btn.textContent;
      btn.disabled = true;
      btn.textContent = label || 'Please wait…';
    } else {
      btn.disabled = false;
      if (btn.dataset.label) btn.textContent = btn.dataset.label;
    }
  }

  function emailValid(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v); }

  // Show/hide password toggles (shared across the forms).
  document.querySelectorAll('.auth-pw-toggle').forEach(function (t) {
    t.addEventListener('click', function () {
      var input = qs(t.dataset.toggle);
      if (!input) return;
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      t.textContent = show ? 'Hide' : 'Show';
      t.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    });
  });

  // Wire the "Continue with Google" button on any page that has one. The server
  // runs the whole OAuth flow and lands the browser back on `next` already
  // signed in (the cjwt cookie is set on the callback).
  var googleBtn = qs('googleBtn');
  if (googleBtn) {
    googleBtn.addEventListener('click', function () {
      location.href = API + '/google/start?redirect=' + encodeURIComponent(safeNext('/account'));
    });
  }

  // Carry the intended destination through the sign-in ↔ create-account ↔ forgot
  // links, so "sign in to continue to X" survives a detour.
  (function threadNext() {
    var next = new URLSearchParams(location.search).get('next');
    if (!next || !/^\/(?!\/)/.test(next)) return;
    ['toCreate', 'toLogin', 'forgotLink'].forEach(function (id) {
      var a = qs(id);
      if (a) a.href += (a.href.indexOf('?') === -1 ? '?' : '&') + 'next=' + encodeURIComponent(next);
    });
  })();

  function goNext(fallback) { location.href = safeNext(fallback || '/account'); }

  // ── LOGIN ───────────────────────────────────────────────────────────────
  var loginForm = qs('loginForm');
  if (loginForm) {
    // The Google callback bounces failures back here as ?error=…
    var err = new URLSearchParams(location.search).get('error');
    if (err) showAlert(err);

    loginForm.addEventListener('submit', function (e) {
      e.preventDefault();
      clearAlert();
      var email = qs('loginEmail').value.trim().toLowerCase();
      var password = qs('loginPassword').value;
      if (!emailValid(email)) return showAlert('Enter a valid email address.');
      if (!password) return showAlert('Enter your password.');

      var btn = qs('loginSubmit');
      busy(btn, true, 'Signing in…');
      post('/login', { email: email, password: password })
        .then(function (res) {
          if (!res.ok) { showAlert(friendlyError(res, 'Email or password is incorrect.')); busy(btn, false); return; }
          goNext('/account');
        })
        .catch(function () { showAlert(friendlyError({ status: 0 })); busy(btn, false); });
    });
  }

  // ── CREATE ACCOUNT ────────────────────────────────────────────────────────
  var createForm = qs('createForm');
  if (createForm) {
    createForm.addEventListener('submit', function (e) {
      e.preventDefault();
      clearAlert();
      var name = qs('createName').value.trim();
      var email = qs('createEmail').value.trim().toLowerCase();
      var password = qs('createPassword').value;
      if (!emailValid(email)) return showAlert('Enter a valid email address.');
      if (password.length < 8) return showAlert('Your password must be at least 8 characters.');

      var btn = qs('createSubmit');
      busy(btn, true, 'Creating account…');
      post('/register', { email: email, password: password, fullName: name || undefined })
        .then(function (res) {
          if (!res.ok) { showAlert(friendlyError(res, 'Could not create your account.')); busy(btn, false); return; }
          // Signed in immediately but unverified — send them to confirm their
          // email, exactly like the app does on sign-up.
          location.href = '/verify-email';
        })
        .catch(function () { showAlert(friendlyError({ status: 0 })); busy(btn, false); });
    });
  }

  // ── FORGOT / SET PASSWORD ───────────────────────────────────────────────────
  var forgotEmailForm = qs('forgotEmailForm');
  if (forgotEmailForm) {
    var params = new URLSearchParams(location.search);
    var isSet = params.get('mode') === 'set';
    var preEmail = params.get('email') || '';
    if (preEmail) qs('forgotEmail').value = preEmail;
    if (isSet) {
      qs('forgotEyebrow').textContent = 'Add a password';
      qs('forgotTitle').textContent = 'Set your password';
      qs('forgotLead').innerHTML =
        'We&rsquo;ll email a 6-digit code to confirm it&rsquo;s you, then you can pick a ' +
        'password and sign in with your email as well as Google.';
      qs('forgotPwLabel').textContent = 'Password';
      qs('forgotResetBtn').textContent = 'Set password';
    }

    function sendCode() {
      clearAlert();
      var email = qs('forgotEmail').value.trim().toLowerCase();
      if (!emailValid(email)) return showAlert('Enter a valid email address.');
      var btn = qs('forgotSendBtn');
      busy(btn, true, 'Sending…');
      post('/forgot-password', { email: email })
        .then(function (res) {
          busy(btn, false);
          if (!res.ok) { showAlert(friendlyError(res, 'Could not send the code.')); return; }
          // Always generic — never reveals whether the email has an account.
          forgotEmailForm.hidden = true;
          qs('forgotResetForm').hidden = false;
          clearAlert();
          qs('authNote').innerHTML = 'If that email has an account, we&rsquo;ve sent a 6-digit code. It expires in 15 minutes.';
          qs('authNote').hidden = false;
          var codeEl = qs('forgotCode');
          if (codeEl) codeEl.focus();
        })
        .catch(function () { busy(btn, false); showAlert(friendlyError({ status: 0 })); });
    }

    forgotEmailForm.addEventListener('submit', function (e) { e.preventDefault(); sendCode(); });
    var resend = qs('forgotResend');
    if (resend) resend.addEventListener('click', function () { sendCode(); });

    qs('forgotCode').addEventListener('input', function () {
      this.value = this.value.replace(/\D/g, '').slice(0, 6);
    });

    qs('forgotResetForm').addEventListener('submit', function (e) {
      e.preventDefault();
      clearAlert();
      var email = qs('forgotEmail').value.trim().toLowerCase();
      var code = qs('forgotCode').value.trim();
      var password = qs('forgotPassword').value;
      if (!/^\d{6}$/.test(code)) return showAlert('Enter the 6-digit code we emailed you.');
      if (password.length < 8) return showAlert('Your password must be at least 8 characters.');

      var btn = qs('forgotResetBtn');
      busy(btn, true, 'Saving…');
      post('/reset-password', { email: email, code: code, password: password })
        .then(function (res) {
          if (!res.ok) { showAlert(friendlyError(res, 'That code did not work.')); busy(btn, false); return; }
          goNext('/account');
        })
        .catch(function () { showAlert(friendlyError({ status: 0 })); busy(btn, false); });
    });
  }

  // ── VERIFY EMAIL (signed-in) ────────────────────────────────────────────────
  var verifyForm = qs('verifyForm');
  if (verifyForm) {
    var card = qs('verifyCard');
    var loading = qs('verifyLoading');

    // Resolve the session first: not signed in -> login; already verified ->
    // account. Only then reveal the form. A cold-starting free-tier server must
    // never leave this on "Loading…" forever, so the lookup is bounded: on a
    // real 401 we go to sign in, but on a timeout or transient error we reveal
    // the form anyway (the cjwt cookie still authenticates the confirm call).
    var reveal = function (email) {
      if (loading) loading.hidden = true;
      if (card) card.hidden = false;
      var emailEl = qs('verifyEmail');
      if (emailEl && email) emailEl.textContent = email;
    };
    var timer = setTimeout(reveal, 30000);
    fetch(API + '/me', { credentials: 'same-origin' })
      .then(function (r) {
        if (r.status === 401) { clearTimeout(timer); location.replace('/login?next=/verify-email'); return null; }
        return r.ok ? r.json() : {};
      })
      .then(function (body) {
        if (body === null) return;        // already redirecting
        clearTimeout(timer);
        var c = (body && body.data && body.data.client) || body.data || {};
        if (c.emailVerified) { location.replace('/account'); return; }
        reveal(c.email);
      })
      .catch(function () { clearTimeout(timer); reveal(); });

    verifyForm.addEventListener('submit', function (e) {
      e.preventDefault();
      clearAlert();
      var code = qs('verifyCode').value.trim();
      if (!/^\d{6}$/.test(code)) return showAlert('Enter the 6-digit code we emailed you.');
      var btn = qs('verifySubmit');
      busy(btn, true, 'Verifying…');
      post('/verify-email/confirm', { code: code })
        .then(function (res) {
          if (!res.ok) { showAlert(friendlyError(res, 'That code did not work.')); busy(btn, false); return; }
          location.href = '/account';
        })
        .catch(function () { showAlert(friendlyError({ status: 0 })); busy(btn, false); });
    });

    qs('verifyCode').addEventListener('input', function () {
      this.value = this.value.replace(/\D/g, '').slice(0, 6);
    });

    qs('verifyResend').addEventListener('click', function () {
      clearAlert();
      var btn = qs('verifyResend');
      btn.disabled = true;
      post('/verify-email/request', {})
        .then(function (res) {
          btn.disabled = false;
          if (!res.ok) { showAlert(friendlyError(res, 'Could not resend the code.')); return; }
          qs('authNote').textContent = 'A new code is on its way. It can take a minute to arrive.';
          qs('authNote').hidden = false;
          if (alertEl) alertEl.hidden = true;
        })
        .catch(function () { btn.disabled = false; showAlert(friendlyError({ status: 0 })); });
    });
  }
})();
