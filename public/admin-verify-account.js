// admin-verify-account.js — confirm a new company bank account.
//
// Reached from the email sent to ADMIN_EMAIL (a link with a one-time token)
// or from the dashboard (then the 6-digit code in that email is typed here).
// Either way the admin must be signed in as the MAIN admin: the server checks
// both the session and the code (controllers/adminPaymentSettingsController.js).
//
// THE TOKEN NEVER LINGERS. It is read from the address bar and the address is
// cleaned at once, so it is not left in the history or shown on screen. If a
// sign-in is needed first, it waits in this tab's sessionStorage, not in the
// login page's URL, and is used and dropped on the way back.

(function () {
  'use strict';

  var HOLD = 'ebutech_verify_account_token';
  var $ = function (id) { return document.getElementById(id); };

  /* 1. Take the token off the URL. */
  var token = null;
  try {
    var params = new URLSearchParams(window.location.search);
    var t = params.get('token');
    if (t && /^[a-f0-9]{64}$/.test(t)) token = t;
    if (params.has('token')) window.history.replaceState(null, '', window.location.pathname);
    if (!token) token = sessionStorage.getItem(HOLD) || null;
    sessionStorage.removeItem(HOLD);
  } catch (e) { /* storage blocked: the code still works */ }

  function api(method, path, body) {
    var opts = { method: method, credentials: 'include', headers: {} };
    if (body) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    var bearer = null;
    try { bearer = sessionStorage.getItem('ebutech_admin_token'); } catch (e) { /* none */ }
    if (bearer) opts.headers.Authorization = 'Bearer ' + bearer;
    return fetch('/api' + path, opts).then(function (res) {
      return res.text().then(function (text) {
        var data = {};
        try { data = text ? JSON.parse(text) : {}; } catch (e) { data = {}; }
        if (!res.ok) {
          var err = new Error(data.message || ('Something went wrong (' + res.status + ').'));
          err.status = res.status;
          throw err;
        }
        return data;
      });
    });
  }

  function show(which) {
    ['stateLoading', 'stateConfirm', 'stateDone', 'stateEmpty'].forEach(function (id) {
      $(id).classList.toggle('hidden', id !== which);
    });
  }
  function alertMsg(text) {
    var el = $('alert');
    el.textContent = text || '';
    el.classList.toggle('show', !!text);
  }
  function busy(on) {
    $('confirmBtn').disabled = on;
    $('confirmBtn').classList.toggle('loading', on);
    $('confirmBtn').querySelector('.btn-spinner').style.display = on ? 'inline-block' : '';
  }
  var grouped = function (n) {
    var d = String(n || '').replace(/\D/g, '');
    return d.length === 10 ? d.slice(0, 3) + ' ' + d.slice(3, 6) + ' ' + d.slice(6) : d;
  };
  function when(iso) {
    try { return new Date(iso).toLocaleString('en-NG', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }); } catch (e) { return ''; }
  }
  function minutesLeft(iso) {
    return Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 60000));
  }
  function row(label, value, cls) {
    var r = document.createElement('div'); r.className = 'va-row';
    var dt = document.createElement('dt'); dt.textContent = label;
    var dd = document.createElement('dd'); dd.textContent = value; if (cls) dd.className = cls;
    r.appendChild(dt); r.appendChild(dd);
    return r;
  }

  function empty(title, text) {
    $('title').textContent = title;
    $('subtitle').textContent = '';
    $('emptyText').textContent = text;
    show('stateEmpty');
  }

  function render(p) {
    $('title').textContent = 'Confirm the company account';
    $('subtitle').textContent = token
      ? 'You opened the link from the company email. Check the account below, then save it.'
      : 'Check the account below, then enter the 6-digit code sent to the company email.';
    $('vBank').textContent = p.bankName;
    $('vNumber').textContent = grouped(p.accountNumber);
    $('vName').textContent = p.accountName;
    var check = $('vBankCheck');
    if (p.bankVerified && p.resolvedName) {
      check.className = 'va-check ok';
      check.textContent = 'The bank confirmed this account belongs to ' + p.resolvedName + '.';
    } else {
      check.className = 'va-check warn';
      check.textContent = 'The bank could not be asked for the name (Paystack is not available). Check the number against your bank documents before saving.';
    }
    $('vMeta').textContent = 'Requested by ' + (p.requestedBy || 'an admin') + ' on ' + when(p.requestedAt)
      + '. This expires in ' + minutesLeft(p.expiresAt) + ' min' + (p.triesLeft < 5 ? ' (' + p.triesLeft + ' tries left)' : '') + '.';
    $('codeGroup').classList.toggle('hidden', !!token);
    $('confirmText').textContent = 'Confirm and save';
    show('stateConfirm');
    if (!token) setTimeout(function () { try { $('code').focus(); } catch (e) { /* fine */ } }, 50);
  }

  function load() {
    alertMsg('');
    show('stateLoading');
    api('GET', '/admin/payment-settings/pending').then(function (res) {
      var d = res.data || {};
      if (!d.pending) {
        empty(d.expired ? 'This confirmation has expired' : 'Nothing to confirm',
          d.expired
            ? 'Confirmations last 30 minutes. Enter the account again in Payment settings to get a new code.'
            : 'There is no company account waiting to be confirmed. It may already be saved, or the change was cancelled.');
        return;
      }
      render(d.pending);
    }).catch(function (e) {
      if (e.status === 401) {
        /* Sign in first, then come straight back here with the token. */
        try { if (token) sessionStorage.setItem(HOLD, token); } catch (x) { /* the code still works */ }
        window.location.href = '/admin?next=' + encodeURIComponent('/admin/payment-account/verify');
        return;
      }
      if (e.status === 403) {
        empty('Main admin only', 'Only the main admin can confirm where EBUTECH is paid. Sign in with that account.');
        return;
      }
      empty('This did not load', e.message);
    });
  }

  $('code').addEventListener('input', function () {
    this.value = this.value.replace(/\D/g, '').slice(0, 6);
  });

  $('codeForm').addEventListener('submit', function (ev) {
    ev.preventDefault();
    alertMsg('');
    var body;
    if (token) body = { token: token };
    else {
      var code = $('code').value.replace(/\D/g, '');
      if (code.length !== 6) { alertMsg('Enter the 6-digit code from the email.'); return; }
      body = { code: code };
    }
    busy(true);
    api('POST', '/admin/payment-settings/account/confirm', body).then(function (res) {
      token = null;
      var s = res.data || {};
      var a = s.account || {};
      var box = $('doneAccount');
      box.innerHTML = '';
      box.appendChild(row('Bank', a.bankName || ''));
      box.appendChild(row('Account number', grouped(a.accountNumber), 'va-number'));
      box.appendChild(row('Account name', a.accountName || ''));
      $('title').textContent = 'Saved';
      $('subtitle').textContent = '';
      $('doneText').textContent = s.paystackOn
        ? 'Paystack is on, so clients do not see this account yet. When you switch Paystack off in Payment settings, clients pay into this account and you confirm each transfer by hand.'
        : 'Paystack is off, so clients now pay into this account. Confirm each transfer in Bank transfers once the exact amount is in the account from the client\'s own name.';
      show('stateDone');
    }).catch(function (e) {
      busy(false);
      if (e.status === 410 || e.status === 429 || e.status === 404) {
        token = null;
        empty(e.status === 429 ? 'Too many wrong codes' : 'This cannot be confirmed', e.message);
        return;
      }
      if (token && e.status === 422) {
        /* A link that no longer matches (a newer request replaced it): fall back to the code. */
        token = null;
        alertMsg('That link is no longer valid. Enter the code from the latest email instead.');
        $('codeGroup').classList.remove('hidden');
        return;
      }
      alertMsg(e.message);
      $('code').value = '';
    }).then(function () { busy(false); });
  });

  $('cancelBtn').addEventListener('click', function () {
    if (!window.confirm('Cancel this change? The current company account stays as it is.')) return;
    api('DELETE', '/admin/payment-settings/account/pending').then(function () {
      token = null;
      empty('Change cancelled', 'Nothing was saved. The company account is as it was.');
    }).catch(function (e) { alertMsg(e.message); });
  });

  load();
})();
