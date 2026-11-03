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

  // Only ever redirect to a path on our own origin. One leading slash, and
  // NOT followed by another slash or a BACKSLASH: browsers read "/\evil.com"
  // as "//evil.com", another site, so "/(?!\/)" alone was an open redirect.
  // No whitespace or control characters either (they disguise the target).
  function isSamePath(p) {
    return typeof p === 'string' && /^\/(?![\/\\])/.test(p) && !/[\s\x00-\x1f\x7f]/.test(p);
  }

  /* The account's own address and the public shop's, from the page
     (siteConfig.LINKS via data-link-*), so nothing here is hardcoded. */
  var card = document.querySelector('[data-link-account]');
  var ACCOUNT = (card && card.getAttribute('data-link-account')) || '/account';
  var SHOP = (card && card.getAttribute('data-link-shop')) || '/store';
  /* A screen inside the account, as the account's router writes it:
     "#/order/EBS-K7M2QP". Nothing else is carried. */
  var ACCOUNT_HASH = /^#\/[a-z-]+(?:\/[A-Za-z0-9-]+)?$/;

  /* A GUEST WHO OPENED THE SHOP INSIDE THE ACCOUNT. /account is gated on the
     server, which cannot see "#/shop" (the browser never sends it), so the
     gate sends them here with the hash still on the address. The shop is
     open to them at /shop: forward them there, at the same screen. */
  (function shopIsOpen() {
    if (!qs('loginForm')) return;
    var p = new URLSearchParams(location.search).get('next');
    if (p && p !== ACCOUNT) return;
    // #/shop is the store's old address (EBUTECH STORE): carried across as #/store.
    if (/^#\/(?:shop|store|cart|product\/[a-z0-9-]+)$/.test(location.hash)) location.replace(SHOP + location.hash.replace(/^#\/shop$/, '#/store'));
  })();

  function safeNext(fallback) {
    var p = new URLSearchParams(location.search).get('next');
    if (!isSamePath(p)) return fallback || ACCOUNT;
    /* An emailed or bookmarked account link ("/account#/order/EBS-…") reaches
       here as next=/account with the screen on OUR hash. Carry it through, so
       signing in lands on the screen that was asked for. */
    if (p === ACCOUNT && ACCOUNT_HASH.test(location.hash)) p += location.hash;
    return p;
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
  // for humans ("Incorrect email or password."). Fall back to a status map so
  // a bare 500 or a network drop never surfaces a raw code to the user.
  function friendlyError(res, fallback) {
    var msg = res && res.data && res.data.message;
    if (msg && !/^request failed/i.test(msg)) return msg;
    var s = res && res.status;
    // Short, the app's words (src/errors.ts): offline, not answering, busy, fault.
    if (s === 0 || s == null) {
      return navigator.onLine === false ? "You're offline. Check your connection." : "Can't reach EBUTECH. Please try again.";
    }
    if (s === 429) return 'Too many attempts. Please wait a moment.';
    if (s >= 500) return 'Something went wrong. Please try again shortly.';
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

  // Show/hide password toggles (shared across the forms). An eye, not the
  // words Show and Hide: the button carries both icons and the state picks one.
  document.querySelectorAll('.auth-pw-toggle').forEach(function (t) {
    t.addEventListener('click', function () {
      var input = qs(t.dataset.toggle);
      if (!input) return;
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      t.classList.toggle('is-on', show);
      t.setAttribute('aria-pressed', show ? 'true' : 'false');
      t.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    });
  });

  /* THE FIELD THAT IS WRONG, NOT ONLY A SENTENCE ABOVE THE FORM. A refusal
     outlines its own box and puts the cursor there; typing in it clears the
     mark. */
  function markBad(id) {
    var input = qs(id);
    if (!input) return;
    var box = input.closest('.auth-box') || input;
    box.classList.add('is-bad');
    input.setAttribute('aria-invalid', 'true');
    input.focus();
  }
  document.querySelectorAll('.auth-input').forEach(function (input) {
    input.addEventListener('input', function () {
      var box = input.closest('.auth-box') || input;
      box.classList.remove('is-bad');
      input.removeAttribute('aria-invalid');
    });
  });
  // The password rule turns gold the moment it is met, before submitting.
  var pwRule = qs('createPwRule');
  if (pwRule && qs('createPassword')) {
    qs('createPassword').addEventListener('input', function () {
      pwRule.classList.toggle('is-ok', this.value.length >= 8);
    });
  }

  // Wire the "Continue with Google" button on any page that has one. The server
  // runs the whole OAuth flow and lands the browser back on `next` already
  // signed in (the cjwt cookie is set on the callback).
  var googleBtn = qs('googleBtn');
  if (googleBtn) {
    googleBtn.addEventListener('click', function () {
      location.href = API + '/google/start?redirect=' + encodeURIComponent(safeNext(ACCOUNT));
    });
  }

  // Carry the intended destination through the sign-in ↔ create-account ↔ forgot
  // links, so "sign in to continue to X" survives a detour.
  (function threadNext() {
    var next = safeNext('');
    if (!next) return;
    var later = qs('verifyLater');
    if (later) later.href = next;
    ['toCreate', 'toLogin', 'forgotLink'].forEach(function (id) {
      var a = qs(id);
      if (a) a.href += (a.href.indexOf('?') === -1 ? '?' : '&') + 'next=' + encodeURIComponent(next);
    });
  })();

  function goNext(fallback) { location.href = safeNext(fallback || ACCOUNT); }

  // ── LOGIN ───────────────────────────────────────────────────────────────
  var loginForm = qs('loginForm');
  if (loginForm) {
    // The Google callback bounces failures back here as ?error=…
    var err = new URLSearchParams(location.search).get('error');
    if (err) showAlert(err);
    /* From Create account with an email that is already registered: carried
       here so only the password is left to type, as in the app. */
    var carried = new URLSearchParams(location.search).get('email');
    if (carried && emailValid(carried) && qs('loginEmail') && !qs('loginEmail').value) {
      qs('loginEmail').value = carried;
      if (qs('loginPassword')) qs('loginPassword').focus();
    }

    loginForm.addEventListener('submit', function (e) {
      e.preventDefault();
      clearAlert();
      var email = qs('loginEmail').value.trim().toLowerCase();
      var password = qs('loginPassword').value;
      if (!emailValid(email)) { markBad('loginEmail'); return showAlert('Enter a valid email address.'); }
      if (!password) { markBad('loginPassword'); return showAlert('Enter your password.'); }

      var btn = qs('loginSubmit');
      busy(btn, true, 'Signing in…');
      var startedAt = Date.now();
      post('/login', { email: email, password: password })
        .then(function (res) {
          if (!res.ok) { showAlert(friendlyError(res, 'Incorrect email or password.')); busy(btn, false); return; }
          /* THE SIGN-IN COVER (partials/ebu-open.ejs): the mark and the
             EBUTECH loader for at least 3.5 s from the tap, the app's hold;
             the account page then opens without a second one. */
          var cover = document.getElementById('ebuOpen');
          if (cover) cover.hidden = false;
          try { sessionStorage.setItem('ebu_open_at', String(Date.now())); } catch (e) { /* fine */ }
          setTimeout(function () { goNext(ACCOUNT); }, Math.max(0, 3500 - (Date.now() - startedAt)));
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
      var name = qs('createName').value.trim().replace(/\s+/g, ' ');
      var email = qs('createEmail').value.trim().toLowerCase();
      var password = qs('createPassword').value;
      /* Two names at least, the rule a bank transfer is checked against. The
         server stays lenient (an older app sends none); the form asks. */
      if (name.split(' ').filter(function (w) { return w.length > 1; }).length < 2) {
        markBad('createName');
        return showAlert('Enter your first and last name.');
      }
      if (!emailValid(email)) { markBad('createEmail'); return showAlert('Enter a valid email address.'); }
      if (password.length < 8) { markBad('createPassword'); return showAlert('Your password must be at least 8 characters.'); }

      var btn = qs('createSubmit');
      busy(btn, true, 'Creating account…');
      post('/register', { email: email, password: password, fullName: name })
        .then(function (res) {
          /* ALREADY REGISTERED: say so in one line and take them to sign in
             with the email filled in, the app's behaviour (and X's, and
             Facebook's). Where they were going goes with them. */
          if (res.status === 409) {
            showAlert('This email is already registered. Taking you to sign in.');
            var nx409 = safeNext('');
            setTimeout(function () {
              location.replace('/login?email=' + encodeURIComponent(email) +
                (nx409 ? '&next=' + encodeURIComponent(nx409) : ''));
            }, 1200);
            return;
          }
          if (!res.ok) { showAlert(friendlyError(res, 'Could not create your account.')); busy(btn, false); return; }
          // Signed in immediately but unverified — send them to confirm their
          // email, exactly like the app does on sign-up. Where they were going
          // (a basket's checkout) goes with them.
          var nx = safeNext('');
          location.href = '/verify-email' + (nx ? '?next=' + encodeURIComponent(nx) : '');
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
          goNext(ACCOUNT);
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
        if (c.emailVerified) { location.replace(safeNext(ACCOUNT)); return; }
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
          location.href = safeNext(ACCOUNT);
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
