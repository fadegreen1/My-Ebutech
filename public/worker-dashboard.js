/* worker-dashboard.js — the EBUTECH worker portal.
 *
 * A small single-page app that mirrors the mobile app's worker section:
 *
 *   Home      what do I do right now — the job waiting on a decision, the job
 *             under way, today's load, standing and next payout
 *   Jobs      the full list, with the lifecycle actions on each
 *   Earnings  USD earnings and payout history
 *   Account   photo, standing, details, support, theme, sign out
 *   ID        the EBUTECH credential shown at a client's door
 *
 * Deliberate constraints, all of them load-bearing:
 *
 *  • No framework and no build step. This file is served straight off disk by
 *    express.static, the same as the admin portal.
 *  • Money shown to a worker is USD only. The earnings endpoint also returns
 *    naira "value generated" totals; those are payout-engine internals and are
 *    never rendered here.
 *  • No URL is hardcoded. Support and legal destinations come from
 *    /api/app-config, which is the same source the mobile app reads.
 *  • Everything interpolated into HTML goes through esc(). Job fields carry
 *    client-supplied text (names, addresses, free-text notes), so this is the
 *    only thing standing between a booking note and script execution.
 */
(function () {
  'use strict';

  // Shell behaviour shared with the customer account — the rail, the keyboard
  // plumbing, and the pieces a conversation is drawn from. See portal-chrome.js.
  var P = window.EbuPortal;

  var TOKEN_KEY = 'ebutech_worker_token';
  var RAIL_KEY = 'ebutech_worker_rail';

  var token = null;
  try { token = localStorage.getItem(TOKEN_KEY); } catch (e) {}

  var viewEl = document.getElementById('view');
  var toastHost = document.getElementById('toastHost');
  var photoInput = document.getElementById('photoInput');
  var hasScanner = ('BarcodeDetector' in window);

  // ── State ────────────────────────────────────────────────────────────────
  var state = {
    // EBUTECH Support: Help Center articles, conversations, the open chat.
    support: { meta: null, articles: null, convs: null, unread: 0, chat: null, q: '', timer: null, entering: 0 },
    /* WHAT THE WORKER HAS TYPED INTO A PRICE FORM, keyed by job id. In state
       rather than read off the DOM at submit time, because #view is replaced
       wholesale on every render — including the background refresh that fires
       on every tab-return — and the field most likely to be half-filled is the
       one that decides what a client is charged. */
    priceDraft: {},
    billStep: {},
    view: 'home',
    worker: null,
    jobs: null,        // null = not loaded yet, [] = loaded and empty
    earnings: null,
    config: null,
    jobsError: null,
    earningsError: null,
    uploading: false,
    // ── Payout account ──
    payout: null,        // null = not loaded
    payoutError: null,
    banks: null,         // Paystack's bank list, fetched once per session
    payoutForm: null,    // { open, bankCode, accountNumber, accountName, matchesYou, error, busy }
    // Job threads, keyed by job id. Opened on demand rather than fetched for
    // every job in the list: a worker with eight jobs does not want eight
    // conversations loaded to look at one of them.
    // ── EBUCHAT ──
    param: null,           // job id, when the view is one conversation
    conversations: null,   // null = not loaded
    convError: null,
    unreadById: {},        // job id -> unread, for badges outside the inbox
    threads: {},           // id -> { messages: [...] }
    clientAsked: {},       // id -> true once the client page fetched the thread
    threadError: null,
    sending: false,
    threadTimer: null,
    liveTimer: null,
    dutySaving: false,
    dutyMenu: false,       // the status menu under the name, open or not
    // How many screens deep inside the portal we are — see goBack().
    depth: 0,
    // The screens behind this one, as hashes; see NO LOOPS by goBack.
    stack: [],
    // ── The notification feed ──
    // The record of what EBUTECH told this worker. `notifUnread` is loaded
    // separately from the list, because checking the badge must not clear it.
    notifications: null,
    notifUnread: 0,
    notifError: null,
    /* ── One job, on its own screen ──
       `job` is the freshly fetched copy, keyed by id — the list's copy is a
       summary written for a list, and a worker who has opened one job is
       asking the most specific question they can ask, so it is answered from
       the server rather than from whatever was in memory.
       `jobBusy` is the loader, and it has a FLOOR (see openJob). */
    job: {},
    jobBusy: {},
    jobError: null,
  };

  // The inbox. One call for every conversation, so a list does not cost a
  // request per row.
  function loadConversations() {
    return api('/api/worker/conversations', 'GET')
      .then(function (d) {
        state.conversations = (d && d.data) || [];
        state.convError = null;
        state.unreadById = {};
        state.conversations.forEach(function (c) { state.unreadById[c.id] = c.unread || 0; });
      })
      .catch(function (err) {
        // Keep whatever is listed. An emptied inbox reads as "your
        // conversations are gone", which is worse than saying the network failed.
        state.convError = err.message;
      });
  }

  function stopThreadPoll() {
    if (state.threadTimer) { clearInterval(state.threadTimer); state.threadTimer = null; }
  }

  function startThreadPoll(id) {
    stopThreadPoll();
    state.threadTimer = setInterval(function () {
      // Only while this conversation is on screen, and never on top of a
      // message being typed — a re-render mid-sentence would lose it.
      if (state.view !== 'chat' || state.param !== id) { stopThreadPoll(); return; }
      var box = document.getElementById('chatBox');
      if (box && box.value.trim()) return;
      loadThread(id).then(function () { render(); P.scrollToEnd(); });
    }, 12000);
  }

  function loadThread(id) {
    return api('/api/worker/jobs/' + encodeURIComponent(id) + '/messages', 'GET')
      .then(function (d) {
        state.threads[id] = (d && d.data) || { messages: [] };
        state.threadError = null;
      })
      .catch(function (err) {
        // Keep whatever is on screen. An emptied thread reads as lost
        // messages, which is a far worse thing to tell someone than that the
        // network is unhappy.
        state.threadError = err.message;
      });
  }

  function toLogin() { location.href = '/worker'; }
  if (!token) return toLogin();

  // ── Helpers ──────────────────────────────────────────────────────────────
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function usd(n) {
    return '$' + Number(n || 0).toLocaleString('en-US', {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    });
  }

  function naira(n) { return '₦' + Number(n || 0).toLocaleString('en-NG'); }

  // "23 Mbaise Road, Imo" — or just "Imo", or "Remote, delivered online".
  // Built by joining what exists rather than concatenating around a comma,
  // because a remote job has no address and the old form of this rendered a
  // bare ", Imo" on the worker's home screen.
  function placeLine(j) {
    if (j && j.isRemote) {
      return 'Remote, delivered online' + (j.state ? ' · client in ' + j.state : '');
    }
    return [j && j.address, j && j.state].filter(Boolean).join(', ');
  }

  function fmtDate(iso) {
    try {
      return new Date(iso).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
    } catch (e) { return ''; }
  }

  // Used where a worker needs the hour as well as the day — a payout hold
  // lifting "on Tuesday" is not enough to plan around.
  function fmtDateTime(iso) {
    try {
      return new Date(iso).toLocaleString('en-NG', {
        day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
      });
    } catch (e) { return ''; }
  }

  function isToday(iso) {
    if (!iso) return false;
    try { return new Date(iso).toDateString() === new Date().toDateString(); } catch (e) { return false; }
  }


  /** "Mar 2026" — how long they have been with EBUTECH, short enough for a
   *  stat tile. Em dash when the server did not send a joining date. */
  function sinceMonth(iso) {
    if (!iso) return '';
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return '';
      return d.toLocaleDateString('en-NG', { month: 'short', year: 'numeric' });
    } catch (e) { return ''; }
  }

  function firstName(full) {
    return String(full || '').trim().split(/\s+/)[0] || 'there';
  }

  function initials(full) {
    return String(full || '').trim().split(/\s+/).slice(0, 2)
      .map(function (p) { return (p[0] || '').toUpperCase(); }).join('') || '·';
  }

  /** An <svg> referencing the sprite in the page. */
  function icon(id, cls) {
    return '<svg class="' + (cls || '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<use href="#' + id + '" /></svg>';
  }

  function avatarHtml(url, name, cls) {
    var c = 'avatar ' + (cls || 'avatar-sm');
    return url
      ? '<span class="' + c + '"><img src="' + esc(url) + '" alt="" /></span>'
      : '<span class="' + c + '">' + esc(initials(name)) + '</span>';
  }

  // ── Toast ────────────────────────────────────────────────────────────────
  function toast(msg, kind) {
    var el = document.createElement('div');
    el.className = 'toast' + (kind ? ' toast-' + kind : '');
    el.textContent = msg;
    toastHost.appendChild(el);
    setTimeout(function () {
      el.style.transition = 'opacity .25s ease';
      el.style.opacity = '0';
      setTimeout(function () { el.remove(); }, 260);
    }, 3200);
  }

  /* ── API ──────────────────────────────────────────────────────────────────
     Every failure here ends in a sentence a worker can act on, and — when the
     server did not give us one — in something SUPPORT can act on.

     This used to collapse every unexplained failure to "Request failed.",
     which is the worst possible message: it tells the worker nothing, and it
     tells whoever they report it to nothing either. It cost a real debugging
     session on the payout screen, where "Request failed." could equally have
     meant a wrong account number, an expired session, a rate limit, or our
     Paystack account not being allowed to check accounts at all.

     Three cases the old version got wrong:
       • a body that is not JSON at all (a gateway or proxy error page) threw
         a raw "Unexpected token '<'" at the worker
       • a JSON body with no `message` produced the useless generic
       • the HTTP status — the single most diagnostic fact — was discarded

     The status is now always carried, on the error and in the text of last
     resort, so a screenshot of the failure is enough to place it. */
  function api(path, method, body) {
    // A photo goes as multipart FormData, and the browser writes the boundary.
    var form = typeof FormData !== 'undefined' && body instanceof FormData;
    return fetch(path, {
      method: method || 'GET',
      headers: Object.assign(
        { 'Authorization': 'Bearer ' + token },
        body && !form ? { 'Content-Type': 'application/json' } : {},
      ),
      body: form ? body : body ? JSON.stringify(body) : undefined,
    }).then(function (res) {
      /* A 401 MEANS THE SESSION IS GONE, and a wrong PIN does not. This line
         used to sign a worker out for mistyping their own PIN while pointing
         their earnings at a bank account: they were told their session had
         expired and had to log back in to try again. The server answers 403
         with code PIN_WRONG for that now (workerPayoutAccountController), and
         a 401 carrying a PIN code is caught here as well, because the cost of
         getting this wrong is somebody's session and the cost of the guard is
         one string comparison. */
      if (res.status === 401) {
        return res.text().then(function (raw) {
          var d = null;
          try { d = raw ? JSON.parse(raw) : null; } catch (e) { /* not JSON */ }
          var code = d && d.code;
          if (code === 'PIN_WRONG' || code === 'PIN_LOCKED' || code === 'PIN_REQUIRED') {
            throw new Error((d && d.message) || 'That PIN is not correct.');
          }
          signOutLocal();
          throw new Error('Your session has expired.');
        });
      }
      // Read as text first: a proxy, a gateway timeout or a crash returns HTML,
      // and res.json() on that rejects with a parser error nobody can read.
      return res.text().then(function (raw) {
        var d = null;
        try { d = raw ? JSON.parse(raw) : null; } catch (e) { /* not JSON */ }
        if (res.ok) return d;

        /* THE STATUS CODE IS NOT SHOWN TO ANYBODY. These two lines used to be:
             'That request was refused (error ' + res.status + '). Please try again.'
           and that is what a worker who mistyped a client's arrival code was
           actually reading: "error 403", where the server had written "That
           code does not match. Please check with the client and try again."
           Nobody outside this repo knows what 403 means, and being shown one
           reads as the app having broken rather than as having typed something
           wrong. The number was in the sentence so support could read it off a
           screenshot; `err.status` below still carries it for that.

           P.failureMessage is shared with the customer account and worded the
           same as the app's messageForStatus, so the same failure reads the
           same on a phone and on a laptop. */
        var err = new Error(P.failureMessage(d, res.status));
        err.status = res.status;
        err.body = raw ? String(raw).slice(0, 300) : '';
        // The server's own code (request_open, bill_open, ...): what a screen branches on.
        err.code = (d && d.code) || null;
        throw err;
      });
    }, function (netErr) {
      // fetch itself rejected: no connection, DNS, or the request was cut off.
      // In a few words, the app's table (P.networkError): offline or not answering.
      var err = P.networkError(false);
      err.cause = netErr && netErr.message;
      throw err;
    });
  }

  /* ONE SIGN-OUT, reachable from the drawer and from Settings. Two copies of
     "ask, clear the session, send them to the login page" is how one of them
     ends up forgetting the last step, and the last step is the one that
     matters. */
  /* The earnings page's currency: written at once, put back on failure. */
  function setCurrency(code) {
    var w = state.worker;
    if (!w || w.displayCurrency === code) return;
    var before = w.displayCurrency || 'NGN';
    w.displayCurrency = code;
    state.weShow = null; // a saved choice wins over a flip on Earnings
    render();
    api('/api/worker/me/preferences', 'PATCH', { displayCurrency: code }).then(function (d) {
      if (d && d.data && d.data.worker) state.worker = Object.assign({}, state.worker, d.data.worker);
      render();
    }, function (err) {
      w.displayCurrency = before;
      render();
      toast(err.message || 'Could not change that. Try again.', 'error');
    });
  }

  /* ── Change PIN: the requests (views are viewChangePin / viewSecurity) ── */
  function loadPinOpts() {
    return api('/api/worker/me/pin').then(function (d) {
      state.pinOpts = (d && d.data) || { email: null, canUseEmail: false };
    }, function () { state.pinOpts = { email: null, canUseEmail: false }; });
  }
  var pinTimer = null;
  function sendPinCode() {
    var f = pinState();
    if (f.sending || f.wait > 0) return;
    f.sending = true; f.error = null; render();
    api('/api/worker/me/pin/code', 'POST').then(function (d) {
      f.sending = false;
      f.sentTo = (d && d.data && d.data.email) || (state.pinOpts && state.pinOpts.email) || 'your email';
      f.wait = 60;
      clearInterval(pinTimer);
      /* The countdown updates the button in place, not by re-rendering the
         page every second under somebody typing a code. */
      pinTimer = setInterval(function () {
        f.wait = Math.max(0, f.wait - 1);
        var b = viewEl.querySelector('[data-pin-send]');
        if (b) { b.textContent = f.wait ? 'Send again in ' + f.wait + 's' : 'Send again'; b.disabled = f.wait > 0; }
        if (!f.wait) clearInterval(pinTimer);
      }, 1000);
      render();
    }, function (err) {
      f.sending = false; f.error = err.message || 'Could not send a code. Try again.'; render();
    });
  }
  function pinErr(m) { pinState().error = m; render(); }
  function submitPinChange(btn) {
    var f = pinState();
    var val = function (n) {
      var el = viewEl.querySelector('[data-pinf="' + n + '"]');
      return el ? String(el.value || '').trim() : '';
    };
    var next = val('next');
    var again = val('confirm');
    var body = { method: f.method, newPin: next, confirmPin: again };
    if (f.method === 'pin') {
      body.currentPin = f.current || val('current');
      if (!body.currentPin) return pinErr('Enter your current PIN.');
    } else {
      body.code = f.code || val('code');
      if (!/^\d{6}$/.test(body.code)) return pinErr(f.sentTo ? 'Enter the 6-digit code we emailed you.' : 'Send yourself a code first.');
    }
    if (!PIN_RE_WEB.test(next)) return pinErr('Your new PIN must be 4 to 12 numbers.');
    if (next !== again) return pinErr('The two new PINs do not match.');
    f.error = null;
    P.btnState(btn, 'working');
    api('/api/worker/me/pin', 'POST', body).then(function (d) {
      /* THE NEW SESSION. Every older token, this browser's included, is now
         refused; without storing this one the next request signs them out. */
      if (d && d.token) {
        token = d.token;
        try { localStorage.setItem(TOKEN_KEY, d.token); } catch (e) { /* private mode */ }
      }
      clearInterval(pinTimer);
      f.done = true;
      render();
      loadWorker().then(render, function () {});
    }, function (err) {
      P.btnState(btn, 'idle');
      pinErr(err.message || 'Could not change your PIN. Try again.');
    });
  }
  /* FORGOT: no WhatsApp. The request goes to a PERSON at EBUTECH through
     Support (the server opens it already handed to the team, reason
     pin_reset), and the worker lands in that conversation. */
  function askPinReset() {
    sheet({
      title: 'Forgot your PIN?',
      text: 'A person at EBUTECH will check it is you, then send a link to set a new PIN to your email.',
      confirm: 'Ask EBUTECH',
    }).then(function (ok) {
      if (ok === null) return;
      api('/api/worker/me/pin/forgot', 'POST').then(function (d) {
        var c = d && d.data && d.data.conversation;
        if (c && c.id) go('support-chat', String(c.id));
      }, function (err) { toast(err.message || 'Could not send that. Try again.', 'error'); });
    });
  }

  function confirmSignOut() {
    return sheet({
      title: 'Sign out?',
      text: 'You will need your Worker Number and PIN to sign back in.',
      confirm: 'Sign out', danger: true,
    }).then(function (ok) {
      if (ok === null) return;
      api('/api/worker/auth/logout', 'POST').catch(function () {}).then(signOutLocal, signOutLocal);
    });
  }

  function signOutLocal() {
    try { localStorage.removeItem(TOKEN_KEY); } catch (e) {}
    toLogin();
  }

  /* THE THEME IS THE APP'S: Light, Dark or Match my phone, chosen under
     Settings → Appearance (EbuPortal.themePicker, shared with the client
     account) and applied by the shell before first paint. The app's worker
     Settings carries the same control. */

  // ── Sheets (confirm / prompt), replacing window.confirm and prompt ───────
  function closeSheet(el) {
    el.remove();
    sheetOpen = false;
    document.body.style.overflow = '';
  }

  /**
   * A bottom sheet with a confirm and a cancel.
   * @returns {Promise<string|null>} the input value ('' when there is no
   *   input) on confirm, or null on cancel.
   */
  var sheetOpen = false;

  function sheet(opts) {
    // A second sheet stacked on the first leaves the page scroll-locked when
    // one of them closes, and lets a double-tap confirm the same action twice.
    if (sheetOpen) return Promise.resolve(null);
    sheetOpen = true;
    return new Promise(function (resolve) {
      var back = document.createElement('div');
      back.className = 'sheet-backdrop';
      back.innerHTML =
        '<div class="sheet" role="dialog" aria-modal="true">' +
          '<div class="sheet-head">' +
            '<span class="sheet-title">' + esc(opts.title) + '</span>' +
            '<button class="icon-btn" data-x aria-label="Close">' + icon('i-close') + '</button>' +
          '</div>' +
          (opts.text ? '<p class="hint">' + esc(opts.text) + '</p>' : '') +
          (opts.input
            ? '<div style="margin-top:14px"><input class="field" data-in placeholder="' +
              esc(opts.placeholder || '') + '" maxlength="300" /></div>'
            : '') +
          '<div class="sheet-actions">' +
            '<button class="btn' + (opts.danger ? ' btn-ghost' : '') + '" data-ok>' + esc(opts.confirm || 'Confirm') + '</button>' +
            '<button class="btn btn-quiet" data-x>' + esc(opts.cancel || 'Cancel') + '</button>' +
          '</div>' +
        '</div>';
      document.body.appendChild(back);
      document.body.style.overflow = 'hidden';

      var input = back.querySelector('[data-in]');
      if (input) setTimeout(function () { input.focus(); }, 60);

      function done(v) { closeSheet(back); resolve(v); }
      back.querySelectorAll('[data-x]').forEach(function (b) {
        b.addEventListener('click', function () { done(null); });
      });
      back.querySelector('[data-ok]').addEventListener('click', function () {
        done(input ? String(input.value || '').trim() : '');
      });
      back.addEventListener('click', function (e) { if (e.target === back) done(null); });
      back.addEventListener('keydown', function (e) { if (e.key === 'Escape') done(null); });
    });
  }

  // ── Data loading ─────────────────────────────────────────────────────────
  function loadWorker() {
    return api('/api/worker/auth/me').then(function (d) {
      state.worker = (d.data && d.data.worker) || null;
    });
  }

  function loadJobs() {
    return api('/api/worker/jobs').then(function (d) {
      state.jobs = d.data || [];
      state.jobsError = null;
    }).catch(function (err) {
      state.jobs = state.jobs || [];
      state.jobsError = err.message;
    });
  }

  function loadEarnings() {
    // Earnings are secondary: a failure here must not blank a screen whose
    // primary job is showing the worker their next action. But it must not be
    // swallowed either — silently leaving the Earnings tab on its loading
    // skeleton forever reads as a broken app, not as a failed request.
    return api('/api/worker/earnings').then(function (d) {
      state.earnings = d.data || null;
      state.earningsError = null;
    }).catch(function (err) {
      state.earningsError = err.message || 'Could not load your earnings.';
    });
  }

  // ── Payout account ─────────────────────────────────────────────────────
  function loadPayout() {
    return api('/api/worker/payout').then(function (d) {
      state.payout = (d.data && d.data.payout) || null;
      state.payoutError = null;
    }).catch(function (err) {
      state.payoutError = err.message || 'Could not load your payout account.';
    });
  }

  function loadBanks() {
    if (state.banks) return Promise.resolve();
    return api('/api/worker/payout/banks').then(function (d) {
      state.banks = d.data || [];
    }).catch(function () {
      // Not fatal on its own: the form renders and says so when they try.
      state.banks = null;
    });
  }

  /** Read whatever is in the form's fields right now, before a re-render. */
  function readPayoutForm() {
    var f = state.payoutForm || {};
    var bank = document.getElementById('pyBank');
    var acct = document.getElementById('pyAcct');
    if (bank) f.bankCode = bank.value;
    if (acct) f.accountNumber = acct.value.replace(/\D/g, '');
    return f;
  }

  /* Ask the bank whose account this is. Nothing is saved here — this exists so
     the worker looks at a real name and confirms it before any money is ever
     pointed at the account. */
  function checkPayoutAccount() {
    var f = readPayoutForm();
    f.error = null;
    f.accountName = null;
    if (!f.bankCode) { f.error = 'Choose your bank first.'; render(); return; }
    if (!/^\d{10}$/.test(f.accountNumber || '')) {
      f.error = 'A Nigerian account number is 10 digits.'; render(); return;
    }
    f.busy = true;
    render();
    api('/api/worker/payout/resolve', 'POST', { bankCode: f.bankCode, accountNumber: f.accountNumber })
      .then(function (d) {
        f.accountName = (d.data && d.data.accountName) || null;
        f.matchesYou = !!(d.data && d.data.matchesYou);
      })
      .catch(function (err) { f.error = err.message || 'We could not check that account.'; })
      .then(function () { f.busy = false; render(); });
  }

  function savePayoutAccount() {
    var f = readPayoutForm();
    var pinEl = document.getElementById('pyPin');
    var pin = pinEl ? pinEl.value : '';
    f.error = null;
    if (!pin) { f.error = 'Enter your PIN to confirm.'; render(); return; }
    f.busy = true;
    render();
    api('/api/worker/payout', 'POST', {
      bankCode: f.bankCode, accountNumber: f.accountNumber, pin: pin,
    }).then(function (d) {
      state.payout = (d.data && d.data.payout) || state.payout;
      state.payoutForm = null;
      toast(d.message || 'Payout account saved.', 'ok');
      render();
    }).catch(function (err) {
      f.error = err.message || 'We could not save that account.';
      f.busy = false;
      render();
    });
  }

  function loadConfig() {
    return fetch('/api/app-config')
      .then(function (r) { return r.json(); })
      .then(function (d) { state.config = (d && d.data) || null; })
      .catch(function () {});
  }

  /* ── The price a worker is building ──────────────────────────────────────
     THE PERCENTAGES ARE NOT IN THIS FILE. They come from /api/app-config,
     which is the same source utils/platformFee.js computes from on the server
     — two copies of a percentage is how a worker is shown one figure and their
     client is charged another.

     AND THIS IS ONLY EVER A PREVIEW. The server recomputes the fee and the
     total from the two figures actually submitted and stores its own answer,
     so a stale config shows a stale preview and still bills correctly. */
  /* The fee on a subtotal, in whole naira: the config's `platformFee` rule
     (1% of service fee + materials + equipment, capped), in integer kobo as
     the server does it. A config from before the rule falls back to the old
     bands on the service fee, which is still only a preview. */
  function platformFeeFor(service, subtotal) {
    var cfg = state.config && state.config.pricing;
    var rule = cfg && cfg.platformFee;
    if (rule && rule.rate != null) {
      var bps = Math.round(rule.rate * 10000);
      var capKobo = rule.capNaira != null ? Math.round(rule.capNaira * 100) : Infinity;
      var feeKobo = Math.min(Math.floor((subtotal * 100 * bps + 5000) / 10000), capKobo);
      return Math.floor((feeKobo + 50) / 100);
    }
    var bands = (cfg && cfg.platformRates) || [];
    if (!bands.length) return null;
    var rate = bands[bands.length - 1].rate;
    for (var i = 0; i < bands.length; i++) {
      if (service >= bands[i].from) { rate = bands[i].rate; break; }
    }
    return Math.round(service * rate);
  }

  function moneyOf(raw) {
    var t = String(raw == null ? '' : raw).trim();
    return t === '' ? 0 : Number(t);
  }

  /** "Hinges, bolts" → ["Hinges", "bolts"]; the server tidies the rest. */
  function listOf(raw) {
    return String(raw || '').split(/[,\n;]+/)
      .map(function (x) { return x.trim(); }).filter(Boolean);
  }

  /** `{ service, materials, equipment, platform, total }` in whole naira, or
   *  null while the service fee is empty or nonsense. */
  function previewPrice(serviceRaw, materialsRaw, equipmentRaw) {
    var service = Number(String(serviceRaw == null ? '' : serviceRaw).trim());
    var materials = moneyOf(materialsRaw);
    var equipment = moneyOf(equipmentRaw);
    if (!isFinite(service) || service <= 0) return null;
    if (!isFinite(materials) || materials < 0) return null;
    if (!isFinite(equipment) || equipment < 0) return null;
    service = Math.round(service);
    materials = Math.round(materials);
    equipment = Math.round(equipment);
    var platform = platformFeeFor(service, service + materials + equipment);
    if (platform == null) return null;
    return {
      service: service, materials: materials, equipment: equipment, platform: platform,
      total: service + materials + equipment + platform,
    };
  }

  /** The live "What the client pays" block, one source for first paint and typing. */
  function priceSumHtml(p, remote) {
    return '<div class="eyebrow" style="margin-bottom:12px">What the client pays</div>' +
      moneyRow('Service fee', p ? naira(p.service) : naira(0)) +
      moneyRow(remote ? 'Services' : 'Material used', p ? naira(p.materials) : naira(0)) +
      moneyRow(remote ? 'Software' : 'Equipment used', p ? naira(p.equipment) : naira(0)) +
      moneyRow('Platform', p ? naira(p.platform) : naira(0),
               '1% of the bill, never more than ₦1,000') +
      '<div class="rule"></div>' +
      moneyRow('Total', p ? naira(p.total) : naira(0), null, true);
  }

  // ── Derived ──────────────────────────────────────────────────────────────
  var ACTIVE_STAGES = ['assigned', 'en_route', 'arrived', 'in_progress'];

  var STAGE_LABEL = {
    assigned: 'New', en_route: 'On the way', arrived: 'Arrived', in_progress: 'In progress',
    completed: 'Completed', awaiting_payment: 'Payment', paid: 'Paid', closed: 'Closed',
    cancelled: 'Cancelled',
  };

  /* NEXT_ACTION lived here. Its only reader was Home's job hero, which is
     gone: the instruction belongs on the job screen, where the control that
     carries it out is. */

  function derived() {
    var all = state.jobs || [];
    var active = all.filter(function (j) { return ACTIVE_STAGES.indexOf(j.stage) !== -1; });
    return {
      all: all,
      active: active,
      // Accepting is a timestamp, not a stage — an assigned job stays
      // `assigned` whether or not it has been accepted, so `accepted` is what
      // decides whether it still needs a decision.
      needsDecision: active.filter(function (j) { return j.stage === 'assigned' && !j.accepted; })[0] || null,
      inProgress: active.filter(function (j) { return j.stage !== 'assigned' || j.accepted; })[0] || null,
      todayCount: all.filter(function (j) { return isToday(j.preferredDate) || isToday(j.createdAt); }).length,
    };
  }

  function stagePill(stage) {
    return '<span class="pill pill-stage" data-stage="' + esc(stage) + '" ' +
      'style="--stage-c: var(--stage-' + esc(stage) + ', var(--text-dim))">' +
      esc(STAGE_LABEL[stage] || stage) + '</span>';
  }

  // ── Views ────────────────────────────────────────────────────────────────
  /* ── HOME: THE APP'S, PART FOR PART ─────────────────────────────────────
     The owner's redesign (the app's app/(worker)/(tabs)/index.tsx), built
     from the client Home's own pieces, which portal.css already draws: the
     live card (.lv, its chip, its thread, one gold capsule), the job rows
     (.lrow), the liquid beads (.bead) and their grid (.cats). Under it:

       the duty capsule, a card with the switch in it;
       the job that needs the worker most, then up to three more as rows;
       the payout estimate as its own card (USD only, as everywhere here);
       where you stand, four figures in ONE card;
       shortcuts to what is not in the tab bar: ID, payout, Support, Settings.

     Every button opens something; the lifecycle stays on the job screen.
     The blocks settle in once on arrival (.lq-pour), not on every poll. */
  /* THE LIQUID BEAD, the account page's (account-page.js beadHtml, the app's
     LiquidIcon), so the worker's Home draws the same bead the client's does.
     Same list and order as the app's `glyphKind`. */
  function glyphKind(name) {
    var n = String(name || '').toLowerCase();
    if (/cctv|camera|surveillan/.test(n)) return 'cctv';
    if (/security|guard|alarm|access control/.test(n)) return 'security';
    if (/solar|photovolt/.test(n)) return 'solar';
    if (/automation|instrumentation|plc|control system/.test(n)) return null;
    if (/furnitur|carpent|joiner|uphols/.test(n)) return null;
    if (/electric|wiring|invert/.test(n)) return 'electrical';
    if (/plumb|water|borehole|drain|sanitary/.test(n)) return 'plumbing';
    if (/air cond|hvac|refrigerat|cooling|\bac\b/.test(n)) return 'ac';
    if (/clean|fumig|laundry|janitor/.test(n)) return 'cleaning';
    if (/interior|paint|finish|decor|pop\b/.test(n)) return 'interior';
    return null;
  }
  var BEAD_GLYPHS = {
    electrical: '<path class="b-glow" d="M13 2 4.5 13.5h6.5l-1 8.5 8.5-11.5H12z"/><path d="M13 2 4.5 13.5h6.5l-1 8.5 8.5-11.5H12z"/>',
    plumbing: '<path class="b-duo" d="M2.5 6.5h8.5a5 5 0 0 1 5 5v1.5h-4v-1.5a1 1 0 0 0-1-1H2.5z"/><path d="M6.5 3.5h4M8.5 3.5v3"/>' +
      '<path class="b-drip b-solid" d="M14 15.2c.9 1.2 1.6 2.1 1.6 2.9a1.6 1.6 0 0 1-3.2 0c0-.8.7-1.7 1.6-2.9z"/><ellipse class="b-ripple" cx="14" cy="21.6" rx="3.6" ry="1"/>',
    ac: '<g class="b-flake"><path d="M12 2.5v19M3.8 7.2l16.4 9.6M3.8 16.8l16.4-9.6"/><path d="M9.5 3.9 12 5.8l2.5-1.9M9.5 20.1 12 18.2l2.5 1.9M3.6 10.4l2.8-.6-.6-2.8M20.4 13.6l-2.8.6.6 2.8M5.8 16.8l.6-2.8-2.8-.6M18.2 7.2l-.6 2.8 2.8.6"/></g>',
    cleaning: '<path class="b-spark b-duo" d="M10 3.5 11.6 9 17 10.5 11.6 12 10 17.5 8.4 12 3 10.5 8.4 9z"/><path class="b-spark b-s2" d="M18 14.5l.8 2.4 2.4.8-2.4.8-.8 2.4-.8-2.4-2.4-.8 2.4-.8z"/><path class="b-spark b-s3" d="M18.5 3l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6z"/>',
    cctv: '<path d="M3 15v6M3 18h4.5v-4"/><g class="b-cam"><rect class="b-duo" x="4" y="6" width="14" height="7" rx="2"/><path d="M18 8l3-1.5v6L18 11"/><circle class="b-rec b-solid" cx="7" cy="9.5" r="1"/></g>',
    solar: '<g class="b-rays"><path d="M12 2.2v1.6M12 16.2v1.6M4.2 10H5.8M18.2 10h1.6M6.5 4.5l1.1 1.1M16.4 14.4l1.1 1.1M6.5 15.5l1.1-1.1M16.4 5.6l1.1-1.1"/></g><circle class="b-duo" cx="12" cy="10" r="3.6"/><path d="M5 22l2-4h10l2 4z"/>',
    interior: '<path class="b-paint" d="M5 11v10"/><g class="b-roller"><rect class="b-duo" x="3" y="3" width="14" height="5" rx="1.6"/><path d="M17 5.5h2.5v4H11v3M11 12.5v3"/></g>',
    security: '<path class="b-pulse" d="M12 2.8 19.5 6v5.4c0 4.6-3.2 8.4-7.5 9.8-4.3-1.4-7.5-5.2-7.5-9.8V6z"/><path class="b-duo" d="M12 2.8 19.5 6v5.4c0 4.6-3.2 8.4-7.5 9.8-4.3-1.4-7.5-5.2-7.5-9.8V6z"/><path class="b-tick" d="m8.6 12 2.4 2.4 4.6-4.8"/>',
    more: '<rect x="4" y="4" width="6" height="6" rx="1.8"/><rect x="14" y="4" width="6" height="6" rx="1.8"/><rect x="4" y="14" width="6" height="6" rx="1.8"/><rect x="14" y="14" width="6" height="6" rx="1.8"/>'
  };
  function beadHtml(kind, fallbackIcon) {
    var wave = function (cls, d) {
      return '<svg class="bead-wave ' + cls + '" viewBox="0 0 120 60" preserveAspectRatio="none"><path d="' + d + '"/></svg>';
    };
    return '<span class="bead' + (kind ? ' is-' + kind : '') + '" aria-hidden="true">' +
      '<span class="bead-liquid">' +
        wave('is-back', 'M0 6 Q15 0 30 6 T60 6 T90 6 T120 6 V60 H0Z') +
        wave('is-front', 'M0 6 Q15 12 30 6 T60 6 T90 6 T120 6 V60 H0Z') +
      '</span>' +
      (kind
        ? '<svg class="bead-glyph" viewBox="0 0 24 24">' + BEAD_GLYPHS[kind] + '</svg>'
        : '<span class="bead-glyph is-icon">' + icon(fallbackIcon) + '</span>') +
    '</span>';
  }

  var WH_REST = 3;
  function whUrgency(j) {
    if (j.stage === 'assigned' && !j.accepted) return 0;
    return ({ arrived: 1, en_route: 2, in_progress: 3, assigned: 4 })[j.stage] || 9;
  }
  function whChip(j) {
    if (j.stage === 'assigned') return j.accepted ? 'Accepted' : 'New job';
    return ({ en_route: 'On the way', arrived: 'At the door', in_progress: 'Working' })[j.stage] || 'Live';
  }
  function whService(j) { return (j.service && (j.service.specific || j.service.category)) || 'Job'; }
  function whFirst(n) { return String(n || '').trim().split(/\s+/)[0] || 'the client'; }
  function whWorked(iso) {
    if (!iso) return null;
    var mins = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
    if (!isFinite(mins)) return null;
    var h = Math.floor(mins / 60);
    return h ? h + 'h ' + (mins % 60) + 'm' : mins + 'm';
  }
  var WH_ONSITE = ['requested', 'assigned', 'en_route', 'arrived', 'in_progress', 'awaiting_payment'];
  var WH_REMOTE = ['requested', 'assigned', 'in_progress', 'awaiting_payment'];

  function whCard(j) {
    var who = whFirst(j.client && j.client.name);
    var place = j.isRemote ? 'Online job' : (j.address || j.state || '');
    var waiting = j.stage === 'assigned' && !j.accepted;
    var big = '', small = '', fig = null;
    if (j.stage === 'assigned') {
      if (waiting) { big = 'Waiting on your answer'; small = who + ' booked you. Accept or decline it.'; }
      else if (j.isRemote) { big = 'Ready to start'; small = 'Ask ' + who + ' for the start code when you begin.'; }
      else { big = 'Set off when you are ready'; small = 'Tap On my way as you leave for ' + who + '.'; }
    } else if (j.stage === 'en_route') {
      big = 'Heading to ' + who; small = place || 'Travelling to the client';
    } else if (j.stage === 'arrived') {
      big = 'Ask ' + who + ' for the code'; small = 'Scan or enter it to start the work.';
    } else {
      fig = whWorked((j.times && j.times.startedAt) || (j.stageTimes && j.stageTimes.startedAt));
      big = 'Working'; small = 'On ' + who + "'s job. Finish it when you are done.";
    }
    var stops = j.isRemote ? WH_REMOTE : WH_ONSITE;
    var at = Math.max(0, stops.indexOf(j.stage));
    var pct = Math.round(at / (stops.length - 1) * 100);
    var nodes = stops.map(function (_, i) {
      return '<span class="tk' + (i < at ? ' on' : i === at ? ' now' : '') + '"></span>';
    }).join('');
    var unread = j.unreadMessages || 0;
    return '<div class="lv wh-lv" data-stage="' + esc(j.stage) + '">' +
      '<div class="lv-top"><span class="lv-svc">' + esc(whService(j)) + '</span>' +
        '<span class="lv-chip"><i></i>' + esc(whChip(j)) + '</span></div>' +
      '<div class="lv-thread" aria-hidden="true"><div class="lv-track"><div class="lv-fill" style="width:' + pct + '%"></div></div>' +
        '<div class="lv-stops">' + nodes + '</div></div>' +
      '<div class="lv-hero">' +
        '<div>' + (fig
          ? '<div class="lv-timer">' + esc(fig) + '</div>'
          : '<div class="lv-big">' + esc(big) + '</div>') +
          '<div class="lv-small">' + esc(small) + '</div></div>' +
        (place && j.stage !== 'en_route'
          ? '<div class="wh-place">' + icon(j.isRemote ? 'i-globe' : 'i-pin') + '<span>' + esc(place) + '</span></div>'
          : '') +
        '<div class="lv-acts wh-acts">' +
          '<button class="lv-go" data-job-open="' + esc(j.id) + '"><span>' +
            (waiting ? 'Review the job' : 'Open the job') + '</span></button>' +
          '<button class="lv-chat wh-chat" data-chat="' + esc(j.id) + '" aria-label="' +
            esc('Message ' + who + (unread ? ', ' + unread + ' unread' : '')) + '">' + icon('i-chat') +
            (unread ? '<span class="dot"></span>' : '') + '</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  function whRow(j) {
    var cat = j.service && j.service.category;
    return '<button class="lrow" data-job-open="' + esc(j.id) + '">' +
      beadHtml(glyphKind(cat), 'i-jobs') +
      '<span class="row-body">' +
        '<span class="lrow-n">' + esc(whService(j)) + '</span>' +
        '<span class="lrow-m">' + esc(whFirst(j.client && j.client.name) +
          (j.isRemote ? ' · Online' : j.address ? ' · ' + j.address : '')) + '</span>' +
      '</span>' +
      '<span class="lv-chip is-still"><i></i>' + esc(whChip(j)) + '</span>' +
    '</button>';
  }

  function viewHome() {
    var d = derived();
    var w = state.worker || {};
    var e = state.earnings || {};
    var on = w.isAvailable !== false;
    var hasRating = !!(w.rating && w.rating.count);
    var live = d.active.slice().sort(function (a, b) { return whUrgency(a) - whUrgency(b); });
    var waiting = live.filter(function (j) { return j.stage === 'assigned' && !j.accepted; }).length;
    var moving = live.filter(function (j) { return ['en_route', 'arrived', 'in_progress'].indexOf(j.stage) !== -1; }).length;
    var blocks = [];

    /* THE GREETING, AND NOTHING ELSE. The portrait and the bell are in the
       top bar above this, on every screen. */
    /* THE NAME, AND UNDER IT THE STATUS (the owner's second pass: the
       sliding duty capsule "looked generic and took up space"). The app's
       twin is DutyPill in src/components/DutyCard.tsx. */
    var mast = '<div class="wmast">' +
      '<h1 class="wmast-title">' + esc(firstName(w.fullName)) + '</h1>' +
      dutyPill() +
    '</div>';

    if (state.jobsError) {
      var jc = P.failureCopy(state.jobsError) || P.ERROR_COPY.other;
      blocks.push('<div class="empty">' +
        '<div class="empty-title">' + esc(jc.title) + '</div>' +
        '<p class="empty-text">' + esc(jc.line) + '</p>' +
        '<button class="btn btn-quiet btn-auto" data-action="reload">Try again</button>' +
      '</div>');
    } else {
      var head = waiting
        ? (waiting === 1 ? 'Needs your answer' : waiting + ' need your answer')
        : live.length > 1 ? live.length + ' live jobs' : 'Live now';
      var l = '<div class="sec wh-sec">' + (moving ? '<span class="dot"></span>' : '') +
        '<span class="eyebrow' + (live.length ? ' is-accent' : '') + '">' + esc(head) + '</span></div>';
      if (live.length) {
        l += whCard(live[0]);
        l += live.slice(1, 1 + WH_REST).map(whRow).join('');
        if (live.length > 1) {
          l += '<button class="more" data-go="jobs"><span>See all ' + live.length + ' in Jobs</span>' + icon('i-arrow') + '</button>';
        }
      } else {
        /* NOTHING LIVE is a state, not a blank. */
        l += '<button class="wh-flat wh-empty" data-go="jobs">' +
          beadHtml(null, on ? 'i-jobs' : 'i-moon') +
          '<span class="lv-big">' + (on ? 'No live jobs right now' : 'You are off duty') + '</span>' +
          '<span class="lv-small">' + esc(on
            ? 'New work in ' + (w.state || 'your area') + ' lands here.'
            : 'Set yourself available above to get jobs.') + '</span>' +
        '</button>';
      }
      blocks.push('<div>' + l + '</div>');
    }

    /* WHAT IS OWED LEFT HOME (the owner: the next payout "should only be on
       the earnings"). */
    blocks.push('<div class="wh-gap"></div>');

    /* THE THIRD PASS ("a flow, not everything on one page"): the four
       figures left (Earnings has jobs done and the rating, Jobs what is
       active) and so did the photo prompt (the profile carries it). */
    /* SHORTCUTS: the client's Browse beads, for what is NOT in the tab bar. */
    var sc = function (go, ic, label) {
      return '<button class="cat" data-go="' + go + '" aria-label="' + esc(label) + '">' +
        beadHtml(null, ic) + '<span class="cat-t">' + esc(label) + '</span></button>';
    };
    blocks.push('<div><div class="sec"><span class="eyebrow">Shortcuts</span></div>' +
      '<div class="cats wh-cats">' +
        sc('id', 'i-id', 'My ID') + sc('payout', 'i-card', 'Payout') +
        sc('support', 'i-help', 'Support') + sc('settings', 'i-gear', 'Settings') +
      '</div></div>');

    /* THE ARRIVAL, ONCE: the first paint with jobs in it settles; every
       re-render after that (a poll, the earnings landing) is in place. */
    var settle = state.jobs && !state.homeSettled;
    if (settle) state.homeSettled = true;
    return mast + '<div class="wh' + (settle ? ' lq-pour' : '') + '">' + blocks.join('') + '</div>';
  }

  /* `homeLead` and `homeSecond` lived here and are gone. Home no longer
     reproduces the live job: it reports how many there are and whether any is
     waiting on an answer, and Jobs does the rest. See the note above the
     live card in viewHome. */

  /* THE STATUS UNDER THE NAME: "● Available" or "Off duty · 3h" with a
     chevron, and a tap opens a small menu with the two answers. A choice,
     not a slider. */
  function dutyPill() {
    var w = state.worker || {};
    var on = w.isAvailable !== false;
    var since = !on && w.availabilityChangedAt ? sinceLabel(w.availabilityChangedAt) : '';
    var opt = function (val, label, hint) {
      var cur = val === on;
      return '<button type="button" class="duty-opt' + (cur ? ' is-on' : '') + '" role="menuitemradio" aria-checked="' + cur + '" ' +
        'data-action="duty-set" data-on="' + (val ? '1' : '0') + '">' +
        '<span class="duty-opt-l">' + esc(label) + '</span><span class="duty-opt-h">' + esc(hint) + '</span></button>';
    };
    return '<div class="wduty">' +
      '<button type="button" class="wduty-pill' + (on ? ' is-on' : '') + '" data-action="duty-menu" ' +
        'aria-haspopup="menu" aria-expanded="' + (state.dutyMenu ? 'true' : 'false') + '"' +
        (state.dutySaving ? ' disabled' : '') + ' aria-label="Status: ' + (on ? 'available for work' : 'off duty') + '. Change it">' +
        (on ? '<span class="dot"></span>' : icon('i-moon')) +
        '<span class="wduty-t">' + (on ? 'Available' : 'Off duty' + (since ? ' · ' + esc(since) : '')) + '</span>' +
        '<span class="wduty-chev" aria-hidden="true">' + icon('i-down') + '</span>' +
      '</button>' +
      (state.dutyMenu
        ? '<div class="wduty-menu" role="menu" aria-label="Your status">' +
            opt(true, 'Available for work', 'First in line for new jobs') +
            opt(false, 'Off duty', 'EBUTECH looks elsewhere first') +
          '</div>'
        : '') +
    '</div>';
  }

  /** "20m", "3h", "2d" — how long it has been in this state. */
  function sinceLabel(iso) {
    try {
      var mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
      if (mins < 1) return '';   // just now: no duration worth showing
      if (mins < 60) return mins + 'm';
      if (mins < 60 * 24) return Math.round(mins / 60) + 'h';
      return Math.round(mins / (60 * 24)) + 'd';
    } catch (e) { return ''; }
  }

  function toggleDuty(want) {
    if (state.dutySaving) return;
    var now = !!(state.worker && state.worker.isAvailable !== false);
    var next = typeof want === 'boolean' ? want : !now;
    state.dutyMenu = false;
    if (next === now) { render(); return; }
    state.dutySaving = true;
    render();
    api('/api/worker/me/availability', 'PATCH', { isAvailable: next })
      .then(function (d) {
        if (d && d.data && d.data.worker) state.worker = d.data.worker;
        toast(next ? "You're available for work." : "You're off duty.", 'ok');
      })
      .catch(function (err) { toast(err.message, 'error'); })
      .then(function () { state.dutySaving = false; render(); });
  }

  // ── The notification feed ─────────────────────────────────────────────────
  // Push was the only way anyone found out a job had moved, and a push that is
  // missed is gone — phone off, notification swiped, battery dead on the way to
  // the job. This is the record, so "nobody told me" has an answer.
  function loadNotifUnread() {
    return api('/api/worker/notifications/unread', 'GET')
      .then(function (d) { state.notifUnread = (d && d.data && d.data.unread) || 0; })
      .catch(function () { /* a badge is a nicety; never fail a screen over one */ });
  }

  function loadNotifications() {
    return api('/api/worker/notifications', 'GET')
      .then(function (d) {
        state.notifications = (d && d.data) || [];
        // The count the server reports is the one it is about to clear, so the
        // screen can still say "2 new" on the load that reads them.
        state.notifNew = (d && d.unread) || 0;
        state.notifUnread = 0;
        state.notifError = null;
      })
      .catch(function (err) { state.notifError = err.message; });
  }

  function viewNotifications() {
    // Its own way out, because it belongs to no tab — there is no lit tab to
    // press to leave.
    var h = '<div class="detail-head">' +
      '<button class="icon-btn" data-action="back" data-fallback="home" aria-label="Back">' +
        icon('i-back') + '</button>' +
      '<div><div class="h1">Notifications</div>' +
      '<div class="small faint">What we have told you</div></div>' +
    '</div>';

    if (state.notifError && !(state.notifications || []).length) {
      return h + '<div class="card"><p class="hint hint-error">' + esc(state.notifError) + '</p>' +
        '<button class="btn btn-quiet" data-action="retry-notifs" style="margin-top:12px">Try again</button></div>';
    }
    if (!state.notifications) return h + '<div class="card"><p class="hint">Loading…</p></div>';

    if (!state.notifications.length) {
      return h + '<div class="empty">' +
        '<div class="empty-title">Nothing yet</div>' +
        '<p class="empty-text">Anything EBUTECH tells you about a job is kept here, ' +
          'so you can find it again even if you missed the alert.</p>' +
      '</div>';
    }

    if (state.notifNew) {
      h += '<p class="hint" style="margin:-6px 0 12px">' +
        esc(state.notifNew === 1 ? '1 new' : state.notifNew + ' new') + '</p>';
    }

    h += '<div class="notif-list">' + state.notifications.map(function (n) {
      return '<div class="notif' + (n.read ? '' : ' is-new') + '">' +
        '<span class="notif-icon">' + icon(notifIcon(n.type)) + '</span>' +
        '<button class="notif-main" data-notif-open="' + esc(n.id) + '" ' +
          'data-notif-type="' + esc(n.type || '') + '" ' +
          'data-notif-job="' + esc(n.jobId || '') + '">' +
          '<span class="notif-title">' + esc(n.title || 'EBUTECH') + '</span>' +
          '<span class="notif-body">' + esc(n.body || '') + '</span>' +
          '<span class="notif-when">' + esc(P.shortWhen(n.createdAt)) + '</span>' +
        '</button>' +
        '<button class="notif-x" data-notif-del="' + esc(n.id) + '" aria-label="Remove">' +
          icon('i-close') + '</button>' +
      '</div>';
    }).join('') + '</div>';

    return h;
  }

  /** Which glyph a notification gets. Falls back rather than rendering nothing. */
  function notifIcon(type) {
    if (type === 'job_message') return 'i-chat';
    if (type === 'payout' || type === 'payment') return 'i-wallet';
    if (String(type || '').indexOf('job') === 0) return 'i-jobs';
    return 'i-bell';
  }

  /**
   * Tapping a row lands on the thing it is about.
   *
   * THIS USED TO BE TWO BRANCHES WITH ONE DESTINATION:
   *
   *     if (jobId && jobs.some(…)) { go('jobs'); return; }
   *     go('jobs');
   *
   * so every notification a worker could receive put them on the job list. A
   * client's message, a cancelled job, a payout that had just landed: all of
   * them, the list, and then go and find it yourself. The comment above it
   * said "lands where tapping the push would have", which made it read as
   * finished work rather than as a stub.
   *
   * The table is P.notifRoute in portal-chrome.js, shared with the client
   * portal and matching the app's src/pushRoutes.ts type for type.
   */
  function openNotification(n) {
    var r = P.notifRoute(n, 'worker');
    // Jobs is the fallback, not the answer: a row with nothing routable on it
    // is about work by elimination, and it is the worker's own list.
    go(r ? r.view : 'jobs', r ? r.param : undefined);
  }

  /**
   * Put a booking code on the clipboard, and say so on the button that did it.
   *
   * NOT A TOAST. A toast would cover the card the worker just looked at, and
   * the confirmation belongs on the control that did the work — which is what
   * makes it obvious WHICH of several codes on a jobs list was taken.
   *
   * The DOM is written directly rather than through render(): re-rendering the
   * whole view to show a two-second state would throw away anything half-typed
   * elsewhere on the screen, and the arrival-code field is exactly the thing
   * that must survive (see the in-flight value carrying above).
   *
   * `navigator.clipboard` needs a secure context, which the portal always has,
   * but a browser can still refuse. A code that will not copy is not something
   * the worker can act on and it is still legible on screen, so the failure is
   * silent rather than an error thrown at somebody who wanted eight characters.
   */
  function copyCode(btn) {
    var value = btn.getAttribute('data-copy') || '';
    if (!value) return;
    var label = btn.querySelector('.code-copy-t');
    var show = function () {
      if (!label || btn.dataset.copied) return;
      var was = label.textContent;
      btn.dataset.copied = '1';
      btn.classList.add('is-copied');
      label.textContent = 'Copied';
      setTimeout(function () {
        // The card may have been re-rendered underneath us in the meantime,
        // in which case this element is no longer on the page and there is
        // nothing to put back.
        if (!btn.isConnected) return;
        label.textContent = was;
        btn.classList.remove('is-copied');
        delete btn.dataset.copied;
      }, 2000);
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(show).catch(function () {});
      return;
    }
    /* The fallback for a browser without the async clipboard API. A
       position:fixed, opacity:0 textarea rather than an off-screen one: moving
       focus to something at left:-9999px scrolls the page sideways on iOS. */
    try {
      var ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      show();
    } catch (err) { /* nothing the worker can do about it */ }
  }

  function deleteNotification(id) {
    state.notifications = (state.notifications || []).filter(function (n) {
      return String(n.id) !== String(id);
    });
    render();
    api('/api/worker/notifications/' + encodeURIComponent(id), 'DELETE')
      .catch(function (err) {
        toast(err.message, 'error');
        loadNotifications().then(render);
      });
  }

  /* ── JOBS, the app's (app/(worker)/(tabs)/jobs.tsx) ──────────────────────
     The client's Bookings list seen from the other end of the same job, made
     of the same parts as account-page.js draws it (.gseg, .bkc, .bkp, .bkl):
     the glass segmented control, Active or History, a dot on Active while a
     client waits on an answer; an active job as a card with the trade's bead,
     the service and the client it is for, a status chip that blinks while
     something moves or waits on them, the agreed price and the thread; and
     the history by month, two-line rows, a status word, the amount. Every row
     opens the job; the lifecycle stays on the job screen. */
  var WJ_PAST = { completed: 'Completed', awaiting_payment: 'Payment due', paid: 'Paid', closed: 'Closed', cancelled: 'Cancelled' };

  function wjStamp(j) {
    var t = j.times || {};
    var last = Object.keys(t).map(function (k) { return t[k]; }).filter(Boolean).sort().pop();
    return last || j.createdAt || '';
  }
  function wjMonth(iso) {
    var d = new Date(iso || '');
    if (isNaN(d.getTime())) return 'Earlier';
    try {
      return d.toLocaleDateString('en-NG', d.getFullYear() === new Date().getFullYear()
        ? { month: 'long' } : { month: 'long', year: 'numeric' });
    } catch (e) { return 'Earlier'; }
  }

  /** The glass segmented control (account-page.js gseg): the lens is drawn
      where it was last and slideSegs moves it, so a redraw can animate. */
  function gseg(key, opts, at, cls) {
    state.gsegAt = state.gsegAt || {};
    var from = typeof state.gsegAt[key] === 'number' ? state.gsegAt[key] : at;
    state.gsegAt[key] = at;
    return '<div class="gseg' + (cls ? ' ' + cls : '') + '" role="tablist" ' +
        'style="--n:' + opts.length + ';--i:' + from + '" data-gseg-to="' + at + '">' +
      '<span class="gseg-lens" aria-hidden="true"></span>' +
      opts.map(function (o, i) {
        var on = i === at;
        return '<button type="button" class="gseg-btn' + (on ? ' is-on' : '') + '" ' +
            'role="tab" aria-selected="' + (on ? 'true' : 'false') + '" ' + (o.attrs || '') + '>' +
          esc(o.label) +
          (typeof o.count === 'number' ? '<span class="gseg-count">' + o.count + '</span>' : '') +
          (o.dot ? '<span class="gseg-dot" aria-label="a client is waiting"></span>' : '') +
        '</button>';
      }).join('') +
    '</div>';
  }
  function slideSegs() {
    var segs = viewEl.querySelectorAll('.gseg[data-gseg-to]');
    if (!segs.length) return;
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        Array.prototype.forEach.call(segs, function (el) {
          el.style.setProperty('--i', el.getAttribute('data-gseg-to'));
        });
      });
    });
  }

  function wjCard(j) {
    var moving = ['en_route', 'arrived', 'in_progress'].indexOf(j.stage) !== -1;
    var waitingOn = j.stage === 'assigned' && !j.accepted;
    var live = moving || waitingOn;
    var cat = (j.service && j.service.category) || whService(j);
    var where = j.isRemote ? 'Online' : (j.address || j.state || '');
    var unread = (state.unreadById && state.unreadById[j.id]) || j.unreadMessages || 0;
    var stops = j.isRemote ? WH_REMOTE : WH_ONSITE;
    var at = Math.max(0, stops.indexOf(j.stage));
    var pct = Math.round(at / (stops.length - 1) * 100);
    var nodes = stops.map(function (_, i) {
      return '<span class="tk' + (i < at ? ' on' : i === at ? ' now' : '') + '"></span>';
    }).join('');
    return '<button type="button" class="bkc' + (live ? '' : ' is-still') + '" data-job-open="' + esc(j.id) + '" ' +
        'aria-label="' + esc(whService(j) + ' for ' + whFirst(j.client && j.client.name) + ', ' + whChip(j) +
          (unread ? ', ' + unread + ' unread' : '')) + '">' +
      '<span class="bkc-top">' + beadHtml(glyphKind(cat), 'i-jobs') +
        '<span class="bkc-b"><span class="bkc-t">' + esc(whService(j)) + '</span>' +
          '<span class="bkc-s">' + esc([whFirst(j.client && j.client.name), where].filter(Boolean).join(' · ')) + '</span></span>' +
        '<span class="bkc-chev">' + icon('i-arrow') + '</span></span>' +
      '<span class="bkc-mid"><span class="wj-chips"><span class="lv-chip' + (live ? '' : ' is-quiet') + '"><i></i>' + esc(whChip(j)) + '</span>' +
          (unread ? '<span class="wj-unread">' + icon('i-chat') + esc(String(unread > 9 ? '9+' : unread)) + '</span>' : '') +
        '</span>' +
        (j.quotedAmount ? '<span class="bkc-money">' + esc(naira(j.quotedAmount)) + '</span>' : '') +
      '</span>' +
      '<span class="lv-thread is-compact' + (live ? '' : ' is-still') + '" aria-hidden="true">' +
        '<span class="lv-track"><span class="lv-fill" style="width:' + pct + '%"></span></span>' +
        '<span class="lv-stops">' + nodes + '</span></span>' +
    '</button>';
  }

  function wjPast(j) {
    var gone = j.stage === 'cancelled';
    var due = j.stage === 'awaiting_payment' || j.stage === 'completed';
    var word = WJ_PAST[j.stage] || j.stage;
    var cat = (j.service && j.service.category) || whService(j);
    var when = weDay(wjStamp(j));
    return '<button type="button" class="bkp" data-job-open="' + esc(j.id) + '" ' +
        'aria-label="' + esc(whService(j) + ', ' + word + (j.quotedAmount ? ', ' + naira(j.quotedAmount) : '') + ', ' + when) + '">' +
      '<span class="bkp-bead">' + beadHtml(glyphKind(cat), 'i-jobs') + '</span>' +
      '<span class="bkp-l"><span class="bkp-t">' + esc(whService(j)) + '</span>' +
        '<span class="bkp-w' + (gone ? ' is-gone' : '') + (due ? ' wj-due' : '') + '">' +
          esc(word + ' · ' + whFirst(j.client && j.client.name)) + '</span></span>' +
      '<span class="bkp-r">' +
        (j.quotedAmount && !gone ? '<span class="bkp-a">' + esc(naira(j.quotedAmount)) + '</span>' : '') +
        '<span class="bkp-d">' + esc(when) + '</span></span>' +
    '</button>';
  }

  function viewJobs() {
    var d = derived();
    var tab = state.jobsTab === 'history' ? 'history' : 'active';
    var active = d.active.slice().sort(function (a, b) { return wjStamp(b).localeCompare(wjStamp(a)); });
    var history = d.all.filter(function (j) { return ACTIVE_STAGES.indexOf(j.stage) === -1; })
      .sort(function (a, b) { return wjStamp(b).localeCompare(wjStamp(a)); });
    var live = d.active.filter(function (j) {
      return ['en_route', 'arrived', 'in_progress'].indexOf(j.stage) !== -1;
    }).length;
    var waiting = d.all.filter(function (j) { return j.stage === 'assigned' && !j.accepted; }).length;
    // No counts we do not have: a failed load is not "0 active".
    var unknown = !!state.jobsError && !d.all.length;
    var w = state.worker || {};

    /* The masthead the app's has: the title, who you are as one quiet line,
       and what is moving, beside the segmented control rather than in it. */
    var h = '<div class="wmast">' +
      '<h1 class="wmast-title">Jobs</h1>' +
      '<p class="wmast-meta">' +
        (live ? '<span class="mast-live"><span class="dot"></span>' + esc(live + ' live now') + '</span> · ' : '') +
        '<span class="nobreak">' + esc([w.workerNumber, w.profession].filter(Boolean).join(' · ')) + '</span></p>' +
    '</div>';
    h += gseg('wjobs', [
      { label: 'Active', count: unknown ? undefined : active.length, dot: waiting > 0, attrs: 'data-wseg="active"' },
      { label: 'History', count: unknown ? undefined : history.length, attrs: 'data-wseg="history"' },
    ], tab === 'history' ? 1 : 0, 'bk-seg wj-seg');

    var list = tab === 'active' ? active : history;
    var body;
    if (!list.length) {
      var jc = state.jobsError ? (P.failureCopy(state.jobsError) || P.ERROR_COPY.other) : null;
      body = '<div class="wj-empty">' +
        beadHtml(null, jc ? 'i-close' : tab === 'active' ? 'i-jobs' : 'i-clock') +
        '<div class="empty-title">' + esc(jc ? jc.title : tab === 'active' ? 'No active jobs' : 'Nothing finished yet') + '</div>' +
        '<p class="empty-text">' + esc(jc ? jc.line : tab === 'active'
          ? 'New assignments appear here the moment EBUTECH gives you one, and you are told about it.'
          : 'Completed jobs are kept here for your records.') + '</p>' +
        (jc ? '<button class="btn btn-auto" data-action="reload">Try again</button>' : '') +
      '</div>';
    } else if (tab === 'active') {
      body = '<div class="bkl">' + list.map(wjCard).join('') + '</div>';
    } else {
      var groups = [];
      list.forEach(function (j) {
        var g = wjMonth(wjStamp(j));
        var last = groups[groups.length - 1];
        if (last && last.t === g) last.rows.push(j); else groups.push({ t: g, rows: [j] });
      });
      body = '<div class="bkl">' + groups.map(function (g) {
        return '<div class="bkl-month">' + esc(g.t) + '</div>' +
          '<div class="bkl-group">' + g.rows.map(wjPast).join('') + '</div>';
      }).join('') + '</div>';
    }

    /* THE ARRIVAL, ONCE per visit: a poll redraws in place. */
    var settle = state.jobs && !state.jobsSettled;
    if (settle) state.jobsSettled = true;
    return h + '<div class="wj' + (settle ? ' lq-pour' : '') + '">' + body + '</div>';
  }

  /* ── HAS THE CLIENT PAID? ─────────────────────────────────────────────────
   *
   * `stageTimes.paidAt` IS THE ONLY PROOF, and getting this wrong in either
   * direction is the kind of mistake that ends a working relationship.
   *
   * The obvious rule is `stage === 'paid' || stage === 'closed'`, and it is
   * WRONG. `closed` is set by the CLIENT RATING the job
   * (contactController.submitRating), and that path has one guard on it:
   * `if (stage !== 'cancelled')`. A client who rates a job they have not paid
   * for moves it straight from `completed` to `closed` — so reading `closed`
   * as proof of payment would tell a worker their money had arrived on the one
   * job where it had not. `paidAt` is written in exactly one place,
   * `settleJobAsPaid`, which is the single way a job becomes paid whichever
   * rail the money came down.
   *
   * So: paid is paid, and everything else says what is actually true rather
   * than guessing. A `closed` job with no `paidAt` gets its own sentence,
   * because that is a real state and a worker needs to chase it.
   */
  function paymentState(j) {
    var t = j.times || {};
    var paidAt = t.paidAt || null;

    if (paidAt || j.stage === 'paid') {
      return {
        tone: 'ok',
        title: 'The client has paid',
        note: paidAt
          ? 'Received ' + fmtDate(paidAt) + '. Your earnings for it appear under Earnings.'
          : 'Your earnings for it appear under Earnings.',
      };
    }
    if (j.stage === 'cancelled') {
      return { tone: 'off', title: 'Cancelled', note: 'Nothing is owed on this job.' };
    }
    if (j.stage === 'closed') {
      /* Rated but never paid. Rare, and the one case a worker must not be left
         to discover for themselves. */
      return {
        tone: 'warn',
        title: 'Closed without a recorded payment',
        note: 'This job was closed but no payment is recorded against it. '
          + 'Message EBUTECH with the booking code above.',
      };
    }
    if (j.stage === 'awaiting_payment') {
      return {
        tone: 'wait',
        title: 'Waiting for the client to pay',
        note: 'EBUTECH has sent them the amount and the account. You will see '
          + 'this change here when it lands.',
      };
    }
    if (j.stage === 'completed') {
      return {
        tone: 'wait',
        title: 'Not billed yet',
        note: 'The work is marked done. EBUTECH raises the payment request; '
          + 'nothing here is for you to do.',
      };
    }
    // Anything earlier: the work is not finished, so there is nothing to pay.
    return {
      tone: 'off',
      title: 'Nothing to pay yet',
      note: 'The client is billed once you mark the work complete.',
    };
  }

  /* The payment answer as a block. NEVER the worker's payout: that is USD, on
     Earnings, and is a different number for a good reason. This is the naira
     the CLIENT was billed, which is the figure the worker typed themselves. */
  function paymentBlock(j) {
    var p = paymentState(j);
    return '<div class="sec"><span class="eyebrow">Payment</span></div>' +
      '<div class="jpay jpay-' + p.tone + '">' +
        '<span class="jpay-t">' + esc(p.title) + '</span>' +
        (j.quotedAmount
          ? '<span class="jpay-amt">' + esc(naira(j.quotedAmount)) + '</span>'
          : '') +
        '<span class="jpay-n">' + esc(p.note) + '</span>' +
      '</div>';
  }

  /* ── ONE JOB, ON ITS OWN SCREEN ───────────────────────────────────────────
   *
   * The Jobs screen used to render every job as a full card: category, code,
   * five labelled rows, the stage actions, the price form and a message
   * button, for each of them, stacked. Four jobs was a screen you scrolled
   * through rather than read, and the answer to "what is happening with the
   * solar job" was somewhere in the middle of it.
   *
   * So Jobs is a list of jobs now and this is a job. Same split the client's
   * account already has (bookings → one booking), and the app's.
   *
   * THE ORDER CHANGES WITH THE STAGE, because the question changes with it.
   * While the work is live the worker came here to DO something, so the action
   * is first. Once it is finished the only question left is whether the money
   * arrived, so payment is first and the actions are a line of history.
   */
  function viewJob(id) {
    var j = state.job[id]
      || (state.jobs || []).filter(function (x) { return String(x.id) === String(id); })[0];

    var h = '<div class="jdet-top">' +
      '<button class="icon-btn" data-action="back" data-fallback="jobs" aria-label="Back to jobs">' +
        icon('i-back') + '</button>' +
    '</div>';

    if (state.jobBusy[id] || (!j && !state.jobError)) {
      /* THE LOADER, with a one-second floor — the same pause the app takes and
         the same one the client's Status ledger takes. It is not theatre: the
         job is REFETCHED on the way in, because somebody who opens one job is
         asking the most specific question they can ask and the list's copy may
         be minutes old. The floor is what stops the spinner flashing on a fast
         connection, which reads worse than no spinner at all. */
      return h + '<div class="jdet-wait"><span class="status-spin"></span></div>';
    }

    if (!j) {
      return h + '<div class="empty">' +
        '<div class="empty-title">Could not open this job</div>' +
        '<p class="empty-text">' + esc(state.jobError || 'It may no longer be assigned to you.') + '</p>' +
        '<button class="btn btn-quiet btn-auto" data-action="back" data-fallback="jobs">Back to jobs</button>' +
      '</div>';
    }

    var live = ACTIVE_STAGES.indexOf(j.stage) !== -1;
    var cat = (j.service && j.service.category) || '';
    var title = (j.service && (j.service.specific || j.service.category)) || 'Service';
    var moving = ['en_route', 'arrived', 'in_progress'].indexOf(j.stage) !== -1;
    var due = j.stage === 'completed' || j.stage === 'awaiting_payment';
    var done = j.stage === 'paid' || j.stage === 'closed';
    var cancelled = j.stage === 'cancelled';
    var also = ((j.service && j.service.all) || []).slice(1);

    /* THE OWNER'S REDESIGN: THE CLIENT'S BOOKING PAGE, FROM THE OTHER END
       (the app's job/[id].tsx). The masthead is the client's (the bead, the
       service, the chip, the agreed price, the code), and the status is the
       client's Now card with the thread; a tap opens every step on its own
       page (#/jobstatus/<id>, viewJobStatus), both read workerJourney. Then
       what to do, the way to ask for money, the client with three round
       actions, what they asked for. Nothing boxed but the Now card. */
    h += '<div class="jd-head">' +
      '<div class="bk-headrow' + (moving ? '' : ' is-still') + '">' + beadHtml(glyphKind(cat || title), 'i-jobs') +
        '<div class="bk-headtext">' +
          (cat ? '<span class="jd-cat">' + esc(cat) + '</span>' : '') +
          '<h1 class="jd-title">' + esc(title) + '</h1>' +
        '</div>' +
      '</div>' +
      (also.length ? '<p class="jd-also">and ' + esc(also.join(', ')) + '. ' + esc(String(j.service.count || also.length + 1)) + ' in one visit.</p>' : '') +
      '<div class="jd-status">' +
        '<span class="lv-chip' + ((moving || due) ? '' : ' is-quiet') + '"><i></i>' + esc(JD_TAG[j.stage] || STAGE_LABEL[j.stage] || j.stage) + '</span>' +
        (j.quotedAmount ? '<span class="jd-amt">' + esc(naira(j.quotedAmount)) + '</span>' : '') +
        (j.trackingCode
          ? '<button class="code-copy is-inline jd-code" data-copy="' + esc(j.trackingCode) + '" ' +
              'aria-label="Copy booking code ' + esc(j.trackingCode) + '">' +
              '<span class="code-copy-t">' + esc(j.trackingCode) + '</span>' + icon('i-copy') +
            '</button>'
          : '') +
      '</div>' +
    '</div>';

    // Not before the worker has said yes (the app's job/[id].tsx).
    if (!cancelled && !(j.stage === 'assigned' && !j.accepted)) {
      var jy = workerJourney(j);
      /* WHILE THERE IS SOMETHING TO DO the action below is the one big thing:
         the card drops its title and is the count and the thread (the app's
         `acting` in job/[id].tsx). Waiting or done, the full card. */
      var acting = ['assigned', 'en_route', 'arrived', 'in_progress'].indexOf(j.stage) >= 0;
      var stepLine = esc(done ? 'All steps complete'
        : (j.stage === 'en_route' && j.travel && j.travel.line) ? 'Your client sees: ' + j.travel.line
        : 'Step ' + (jy.at + 1) + ' of ' + jy.total);
      h += '<div class="jd-nowwrap"><button type="button" class="bk-journey bk-now' + (acting ? ' is-slim' : '') + '" data-job-status="' + esc(j.id) + '" ' +
          'aria-label="Now: ' + esc(jy.current) + ', step ' + (jy.at + 1) + ' of ' + jy.total + '. Open every step.">' +
        (acting
          ? '<span class="bk-now-top"><span class="bk-journey-step">' + stepLine + '</span>' +
              '<span class="bk-now-more">Every step ' + icon('i-arrow') + '</span></span>'
          : '<span class="bk-now-top"><span class="bk-now-l">' + (done ? 'Done' : 'Now') + '</span>' +
              '<span class="bk-now-more">Every step ' + icon('i-arrow') + '</span></span>' +
            '<span class="bk-journey-now">' + esc(jy.current) + '</span>' +
            '<span class="bk-journey-step">' + stepLine + '</span>') +
        jdThread(j.stage, !!j.isRemote, done) +
      '</button></div>';
    }

    /* WAITING ON MATERIALS IS THE HEADLINE, not a footnote: the most common
       reason a worker is standing in a compound doing nothing. */
    if (j.awaitingMaterials) {
      h += '<div class="jdet-block">Waiting for the client to pay for materials. ' +
        'You can start as soon as they do. We will let you know.</div>';
    }

    /* `job-actions` AS WELL AS the screen's own padding class: the spacing
       between two stacked actions is styled on `.job-actions`. */
    var actions = '<div class="job-actions jdet-act">' + jobActions(j) +
      '<p class="job-msg" data-msg="' + esc(j.id) + '"></p></div>';

    /* Live: what to do first. Finished: whether the money arrived first. */
    if (live) h += actions;
    else h += paymentBlock(j);

    h += moneyActions(j);
    h += jdPlaces(j);
    h += moneyAsked(j);

    // A live job has nothing to pay yet; the bill is its own flow (#/bill).
    if (!live) h += '<div class="sec"><span class="eyebrow">This job</span></div>' + actions;

    h += '<p class="jd-foot">Never take cash. EBUTECH collects every payment.</p>';
    return h;
  }

  /* The chip's words: the app's TAG_LABEL (job/[id].tsx). */
  var JD_TAG = {
    assigned: 'New', en_route: 'On the way', arrived: 'Arrived', in_progress: 'Working',
    completed: 'Completed', awaiting_payment: 'Payment due', paid: 'Paid', closed: 'Closed',
    cancelled: 'Cancelled',
  };

  /* ── THE SAME JOURNEY, FROM THE WORKER'S END ─────────────────────────────
     The app's workerJourneyOf (src/bookingSteps.ts), step for step: keyed by
     stage for the icon, with the time the server stamped on each transition,
     and the note on the current step saying what is now the worker's to do. */
  var WJ_STEPS = [
    ['assigned', 'Assigned to you', 'assignedAt', ['assigned']],
    ['en_route', 'On your way', 'enRouteAt', ['en_route']],
    ['arrived', 'Arrived on site', 'arrivedAt', ['arrived']],
    ['in_progress', 'Work started', 'startedAt', ['in_progress']],
    ['completed', 'Job completed', 'completedAt', ['completed', 'awaiting_payment']],
    ['paid', 'Client paid', 'paidAt', ['paid', 'closed']],
  ];
  var WJ_STEPS_REMOTE = [
    ['assigned', 'Assigned to you', 'assignedAt', ['assigned']],
    ['accepted', 'You accepted', 'acceptedAt', []],
    ['in_progress', 'Work started', 'startedAt', ['in_progress']],
    ['completed', 'Job completed', 'completedAt', ['completed', 'awaiting_payment']],
    ['paid', 'Client paid', 'paidAt', ['paid', 'closed']],
  ];
  var WJ_NOTE = {
    en_route: 'Tap arrived when you get there. The client is sent a code to check you with.',
    arrived: 'Ask the client for their 6-digit code, or scan the QR in their message.',
    in_progress: 'When the work is finished, enter your service fee and any materials.',
    completed: 'EBUTECH has sent the client the payment details. Nothing more to do here.',
    awaiting_payment: 'EBUTECH has sent the client the payment details. Nothing more to do here.',
    paid: 'Settled. It counts toward your next payout.',
    closed: 'Settled. It counts toward your next payout.',
  };
  var WJ_ICON = {
    assigned: 'i-person', accepted: 'i-check', en_route: 'i-truck', arrived: 'i-home',
    in_progress: 'i-hammer', completed: 'i-check', paid: 'i-card',
  };
  function workerNote(j) {
    if (j.stage === 'assigned') {
      if (!j.accepted) return 'Accept it so the client knows you are coming.';
      return j.isRemote ? 'Ask the client for their start code, then enter it to begin.'
        : "Tap I'm on my way when you set off.";
    }
    return WJ_NOTE[j.stage] || '';
  }
  function workerJourney(j) {
    var remote = !!j.isRemote;
    var defs = remote ? WJ_STEPS_REMOTE : WJ_STEPS;
    var t = j.times || {};
    var at = -1;
    if (remote && j.stage === 'assigned' && j.accepted) at = 1;
    if (at < 0) defs.forEach(function (d, i) { if (at < 0 && d[3].indexOf(j.stage) !== -1) at = i; });
    if (at < 0) { at = 0; defs.forEach(function (d, i) { if (t[d[2]]) at = i; }); }
    var note = j.stage === 'en_route' && j.travel && j.travel.line ? 'Your client sees: ' + j.travel.line : workerNote(j);
    return { defs: defs, at: at, current: defs[at][1], total: defs.length, note: note, times: t };
  }
  /* The live card's thread (the app's LiveCard Thread / threadOf). */
  function jdThread(stage, remote, settled) {
    var stops = remote ? WH_REMOTE : WH_ONSITE;
    var at = Math.max(0, stops.indexOf(stage === 'completed' ? 'awaiting_payment' : stage));
    if (settled) at = stops.length - 1;
    var pct = stops.length > 1 ? Math.round(at / (stops.length - 1) * 100) : 0;
    var nodes = stops.map(function (_, i) {
      return '<span class="tk' + (i < at ? ' on' : i === at ? ' now' : '') + '"></span>';
    }).join('');
    var still = ['en_route', 'arrived', 'in_progress'].indexOf(stage) < 0;
    return '<span class="lv-thread' + (settled ? ' is-settled' : '') + (still ? ' is-still' : '') + '" aria-hidden="true">' +
      '<span class="lv-track"><span class="lv-fill" style="width:' + pct + '%"></span></span>' +
      '<span class="lv-stops">' + nodes + '</span></span>';
  }

  /* EVERYTHING ELSE IS A PLACE, ONE TAP IN (the app's job/[id].tsx): the
     client (who, where, call, map, what they asked for) on a page of its own,
     the conversation, and asking for money. A row each, no box round them. */
  function jdPlaces(j) {
    var id = esc(j.id);
    var name = (j.client && j.client.name) || 'The client';
    var unread = (state.unreadById && state.unreadById[j.id]) || j.unreadMessages || 0;
    var canSend = !j.chat || j.chat.canSend !== false;
    // Where the server accepts one: from arrival, never while the bill is out.
    var canAsk = ['arrived', 'in_progress', 'paid'].indexOf(j.stage) !== -1;
    var oq = j.openRequest;
    var deciding = j.stage === 'assigned' && !j.accepted;
    return '<div class="wc-plain jd-places">' +
      wcRow({ ic: 'i-person', label: name, value: j.isRemote ? 'Online job' : (j.address || j.state || ''), attrs: 'data-job-client="' + id + '"' }) +
      // Not before the worker has said yes: only what is needed to decide.
      (deciding ? '' : wcRow({ ic: 'i-chat', label: canSend ? 'Message' : 'Messages', badge: unread, attrs: 'data-action="chat" data-id="' + id + '"' })) +
      (canAsk || oq ? wcRow({ ic: 'i-card', label: 'Request a payment',
        value: oq ? (oq.status === 'pending_admin' ? 'EBUTECH checking' : 'Waiting for the client') : '',
        tone: oq ? 'accent' : '', attrs: 'data-pay-start="' + id + '"' }) : '') +
    '</div>';
  }

  /* ── #/jobclient/<id>: who the job is for (the app's client/[id].tsx) ──
     Who, where, when, the three round actions a phone's contact card has,
     and what they asked for. */
  function viewJobClient(id) {
    var j = state.job[id]
      || (state.jobs || []).filter(function (x) { return String(x.id) === String(id); })[0];
    var h = '<div class="jdet-top">' +
      '<button class="icon-btn" data-job-open="' + esc(id) + '" aria-label="Back to the job">' + icon('i-back') + '</button>' +
      '<span class="jd-bar">The client</span></div>';
    if (!j) return h + '<div class="jdet-wait"><span class="status-spin"></span></div>';
    var name = (j.client && j.client.name) || 'Client';
    var first = String(name).split(' ')[0];
    /* The client's profile rides on the thread's first page (the server's
       jobMessageController.clientProfile): since when, jobs done, with you,
       the photo large. Fetched once if this page is opened before the chat. */
    var t = state.threads[id];
    if (!t && !state.clientAsked[id]) {
      state.clientAsked[id] = true;
      loadThread(id).then(function () { if (state.view === 'jobclient' && state.param === id) render(); });
    }
    var who = (t && t.client) || {};
    var since = who.since ? new Date(who.since) : null;
    var sinceLine = since && !isNaN(since.getTime())
      ? 'On EBUTECH since ' + since.toLocaleDateString('en-NG', { month: 'long', year: 'numeric' }) : '';
    var face = who.photoLarge || who.photoUrl;
    var phone = j.client && j.client.phone;
    var unread = (state.unreadById && state.unreadById[j.id]) || j.unreadMessages || 0;
    var canSend = !j.chat || j.chat.canSend !== false;
    // On an online job the date is the client's deadline, so it says so.
    var meta = [!j.isRemote ? j.propertyType : '', j.preferredDate ? (j.isRemote ? 'Needed by ' : '') + fmtDate(j.preferredDate) : ''].filter(Boolean).join(' · ');
    var round = function (tag, attrs, ic, label, badge) {
      return '<' + tag + ' class="jd-round" ' + attrs + '>' +
        '<span class="jd-well">' + icon(ic) + (badge ? '<b class="jd-badge">' + esc(String(badge > 9 ? '9+' : badge)) + '</b>' : '') + '</span>' +
        '<span class="jd-rl">' + esc(label) + '</span></' + tag + '>';
    };
    return h + '<div class="jc-head">' +
        /* The initials under the photo: a photo that fails to load is
           removed (P.bindAvatars) and the initials show, never an empty
           circle. */
        '<span class="jc-face' + (face ? ' has-photo' : '') + '">' + esc(initialsOf(name)) +
          (face ? '<img class="chat-photo" src="' + esc(face) + '" alt="" />' : '') + '</span>' +
        '<span class="jc-name">' + esc(name) + '</span>' +
        (sinceLine ? '<span class="jc-meta">' + esc(sinceLine) + '</span>' : '') +
        '<span class="jc-where">' + esc(placeLine(j) || 'Address not given') + '</span>' +
        (meta ? '<span class="jc-meta">' + esc(meta) + '</span>' : '') +
      '</div>' +
      (typeof who.jobsDone === 'number'
        ? '<div class="jc-stats">' +
            '<span class="jc-stat"><b>' + esc(String(who.jobsDone)) + '</b><small>Jobs done</small></span>' +
            '<span class="jc-stat"><b>' + esc(String(who.withYou || 0)) + '</b><small>With you</small></span>' +
          '</div>'
        : '') +
      '<div class="jd-actions">' +
        (phone ? round('a', 'href="tel:' + esc(phone) + '" aria-label="Call ' + esc(first) + '"', 'i-phone', 'Call') : '') +
        round('button', 'type="button" data-action="chat" data-id="' + esc(j.id) + '" aria-label="Message ' + esc(first) + '"',
          'i-chat', canSend ? 'Message' : 'Messages', unread) +
        (!j.isRemote && j.address
          ? round('a', 'href="https://maps.google.com/?q=' + encodeURIComponent((j.address || '') + ' ' + (j.state || '')) + '" target="_blank" rel="noopener" aria-label="Open in maps"', 'i-pin', 'Map')
          : '') +
      '</div>' +
      (j.message
        ? '<div class="sec"><span class="eyebrow">What they asked for</span></div><p class="jd-brief">' + esc(j.message) + '</p>'
        : '');
  }
  function initialsOf(n) {
    return String(n || '').trim().split(/\s+/).slice(0, 2).map(function (p) { return p.charAt(0); }).join('').toUpperCase() || 'C';
  }

  /* ── #/jobstatus/<id>: where one job has got to, from the worker's end ──
     The client's Status page (account-page.js viewStatus, the app's
     status/[id].tsx): the bead beside what the job is and where it stands,
     what is now the worker's to do, a chip, then every step in a card with
     the time each happened. */
  function viewJobStatus(id) {
    var j = state.job[id]
      || (state.jobs || []).filter(function (x) { return String(x.id) === String(id); })[0];
    var h = '<div class="jdet-top">' +
      '<button class="icon-btn" data-job-open="' + esc(id) + '" aria-label="Back to the job">' + icon('i-back') + '</button>' +
      '<span class="jd-bar">Status</span>' +
    '</div>';
    if (!j) {
      return h + (state.jobError
        ? '<div class="empty"><div class="empty-title">The status did not load</div><p class="empty-text">' + esc(state.jobError) + '</p></div>'
        : '<div class="jdet-wait"><span class="status-spin"></span></div>');
    }
    var cancelled = j.stage === 'cancelled';
    var finished = j.stage === 'paid' || j.stage === 'closed';
    var owed = j.stage === 'completed' || j.stage === 'awaiting_payment';
    var moving = ['en_route', 'arrived', 'in_progress'].indexOf(j.stage) !== -1;
    var cat = (j.service && j.service.category) || '';
    var what = (j.service && (j.service.specific || j.service.category)) || 'This job';
    var jy = workerJourney(j);
    h += '<div class="js-head">' +
      '<div class="bk-headrow' + (moving ? '' : ' is-still') + '">' + beadHtml(glyphKind(cat || what), 'i-jobs') +
        '<div class="bk-headtext">' +
          '<div class="js-what">' + esc(what) + '</div>' +
          '<div class="js-now">' + esc(cancelled ? 'Cancelled' : jy.current) + '</div>' +
        '</div>' +
      '</div>' +
      (!cancelled && jy.note ? '<p class="js-note">' + esc(jy.note) + '</p>' : '') +
      (!cancelled && (owed || moving || finished)
        ? '<span class="lv-chip bk-chip js-chip' + (finished ? ' is-quiet' : '') + '"><i></i>' +
            esc(owed ? 'Payment due' : moving ? 'Live' : 'Complete') + '</span>'
        : '') +
    '</div>';
    var live = moving || owed;
    h += '<div class="js-body"><div class="js-card">' + (cancelled
      ? '<p class="hint">This job was cancelled. Nothing further will happen on it.</p>'
      : '<div class="tl jy">' + jy.defs.map(function (d, i) {
          var done = i < jy.at || (finished && i === jy.at);
          var now = i === jy.at && !finished;
          var last = i === jy.defs.length - 1;
          var when = i <= jy.at && jy.times[d[2]] ? fmtDate(jy.times[d[2]]) : '';
          return '<div class="jy-row' + (done ? ' is-done' : '') + (now ? ' is-now' : '') + '">' +
            '<span class="jy-rail"><span class="jy-mark' + (now && live ? ' is-live' : '') + '">' +
              icon(done ? 'i-tick' : (WJ_ICON[d[0]] || 'i-check')) + '</span>' +
              (last ? '' : '<span class="jy-stem"></span>') + '</span>' +
            '<span class="jy-body"><span class="jy-label">' + esc(d[1]) + '</span>' +
              (now ? '<span class="jy-now">Now</span>' : when ? '<span class="jy-time">' + esc(when) + '</span>' : '') +
            '</span></div>';
        }).join('') + '</div>') +
    '</div></div>';
    return h;
  }

  /* ── A JOB IN THE LIST IS A SUMMARY ───────────────────────────────────────
   *
   * This used to be the whole job: five labelled rows, the stage actions, the
   * price form and a message button, repeated for every job on the screen.
   * Four jobs was something you scrolled through rather than read.
   *
   * What a list is for is CHOOSING, so a row carries only what you choose on:
   * what the job is, who it is for, where it got to, and what it is worth. The
   * rest is one tap away on its own screen (viewJob).
   *
   * The whole row is the target, not a chevron: a 44px-wide hit area on a card
   * this size is a smaller thing to aim at than the card itself.
   */
  function jobActions(j) {
    var id = esc(j.id);

    // A remote job has nowhere to travel to, so it has no travel buttons.
    // Accept, take the client's start code, do the work, done. The server
    // refuses the travel steps on these jobs anyway; this is the half that
    // stops a worker being shown a button that cannot work.
    if (j.isRemote) return remoteJobActions(j, id);

    switch (j.stage) {
      case 'assigned':
        /* ONE QUESTION AT A TIME, the app's job page: take it or not first;
           only once accepted does "I'm on my way" appear. */
        if (!j.accepted) {
          return '<button class="btn" data-action="accept" data-id="' + id + '">Accept this job</button>' +
                 '<button class="btn btn-ghost" data-action="decline" data-id="' + id + '">Can\'t take this job</button>';
        }
        return '<button class="btn" data-action="on-my-way" data-id="' + id + '">' +
                 "I'm on my way " + icon('i-arrow') + '</button>' +
               '<button class="btn btn-ghost" data-action="decline" data-id="' + id + '">Can\'t take this job</button>' +
               '<p class="hint">The client sees a distance, never your location.</p>';
      case 'en_route':
        // Show the worker the SAME line the client is reading. If the client
        // has been told "about 18 min away", the worker needs to know that is
        // the number they are being measured against — and if it is wrong,
        // that they should say so in the chat rather than be surprised at the
        // gate. Never a coordinate: this is the derived line and nothing else.
        return (j.travel && j.travel.line
                 ? '<p class="hint">Your client is seeing: <strong>' + esc(j.travel.line) + '</strong></p>'
                 : '') +
               '<button class="btn" data-action="arrived" data-id="' + id + '">I\'ve arrived at the location</button>' +
               '<p class="hint">The client gets a code to check it is you.</p>';
      case 'arrived':
        return (hasScanner
                 ? '<button class="btn btn-quiet" data-action="scan" data-id="' + id + '">' +
                   icon('i-qr') + ' Scan the client\'s QR code</button>'
                 : '') +
               '<div class="inline-form">' +
                 '<input class="field" type="text" inputmode="numeric" maxlength="6" ' +
                   'placeholder="6-digit code" data-code="' + id + '" aria-label="Client\'s 6-digit arrival code" />' +
                 '<button class="btn" data-action="validate" data-id="' + id + '">Validate</button>' +
               '</div>' +
               '<p class="hint">Scan their QR or type their 6-digit code.</p>';
      case 'in_progress':
        return billButton(id, j);
      default:
        return '<p class="hint hint-ok">✓ Completed' +
                 (j.quotedAmount ? ' · ' + naira(j.quotedAmount) : '') + '</p>';
    }
  }

  /* ── FINISH AND BILL, AS A FLOW (#/bill/<id>) ────────────────────────────
     The owner's call: "from this page to this page, not everything on one
     page". The app's bill/[id].tsx: one question per step (your fee, any
     materials, any equipment, the bill), then Job done. The drafts live in
     state.priceDraft as before, so the input handler and the complete action
     are unchanged; the platform fee is worked out, never typed. */
  function billButton(id, j) {
    /* ONE QUESTION ABOUT MONEY AT A TIME (server rule): with a request still
       waiting, the bill waits too, and the button opens that request. */
    var o = j && j.openRequest;
    if (o) {
      return '<p class="hint">' + esc(o.status === 'pending_admin'
          ? 'EBUTECH is checking your request. You can bill once it is answered.'
          : 'The client has not paid ' + naira(o.amount) + ' yet. You can bill once they do.') + '</p>' +
        '<button class="btn btn-quiet" data-pay-start="' + id + '">See the request</button>';
    }
    return '<p class="hint">Enter your fee and anything you supplied.</p>' +
      '<button class="btn" data-bill-open="' + id + '">' + icon('i-card') + ' Enter the bill</button>';
  }
  var BILL_ORDER = ['fee', 'materials', 'equipment', 'review'];
  /* AN ONLINE JOB has nothing installed: one step for what was paid for on
     the client's behalf, no equipment step (the app's ORDER_REMOTE). */
  var BILL_ORDER_REMOTE = ['fee', 'materials', 'equipment', 'review'];
  /* An online job buys no material: SERVICES that keep running and SOFTWARE
     bought once, each with quick picks (the app's REMOTE_COPY in bill/[id].tsx;
     the server names the groups the same way, pricing.parts.*.label). */
  var BILL_REMOTE = {
    materials: { lede: 'Any services?', sub: 'What you pay for that keeps running.', picks: ['Domain name', 'Hosting', 'SSL certificate', 'Business email', 'App store fee'], ph: 'Domain, 1 year' },
    equipment: { lede: 'Any software?', sub: 'What you bought once for the project.', picks: ['Premium theme', 'Plugin', 'Fonts', 'Stock photos', 'Icon set'], ph: 'Theme licence' },
  };
  function togglePick(list, pick) {
    var items = String(list || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
    var at = -1;
    items.forEach(function (x, i) { if (x.toLowerCase() === pick.toLowerCase()) at = i; });
    if (at >= 0) items.splice(at, 1); else items.push(pick);
    return items.join(', ');
  }
  var BILL_LEDE = { fee: 'Your fee', materials: 'Any materials?', equipment: 'Any equipment?', review: 'Check the bill' };
  function jobRemote(id) {
    var j = state.job[id] || (state.jobs || []).filter(function (x) { return String(x.id) === String(id); })[0];
    return !!(j && j.isRemote);
  }
  function billOrder(id) { return jobRemote(id) ? BILL_ORDER_REMOTE : BILL_ORDER; }
  function viewBill(id) {
    var step = state.billStep[id] || 'fee';
    var remote = jobRemote(id);
    var ORDER = billOrder(id);
    var at = ORDER.indexOf(step);
    var d = state.priceDraft[id] || {};
    var p = previewPrice(d.service, d.materials, d.equipment);
    var eid = esc(id);
    var h = '<div class="jdet-top">' +
      '<button class="icon-btn" data-bill-back="' + eid + '" aria-label="Back">' + icon('i-back') + '</button>' +
      '<span class="jd-bar">Finish and bill</span></div>' +
      '<div class="bill-dots" aria-hidden="true">' + ORDER.map(function (s, i) {
        return '<span class="' + (i <= at ? 'is-on' : '') + '"></span>';
      }).join('') + '</div>' +
      '<div class="bill price-form">' +
      '<h1 class="bill-lede">' + esc(remote && BILL_REMOTE[step] ? BILL_REMOTE[step].lede : BILL_LEDE[step]) + '</h1>';
    if (step === 'fee') {
      h += '<p class="bill-sub">' + (remote ? 'Your work, in naira.' : 'Your labour, in naira.') + '</p>' +
        '<input class="field bill-big" type="number" min="1" step="1" inputmode="numeric" data-service="' + eid + '" ' +
          'placeholder="0" aria-label="Your service fee in naira" value="' + esc(d.service || '') + '" autofocus />' +
        '<button class="btn" data-bill-next="' + eid + '">Next</button>';
    } else if (step === 'materials' || step === 'equipment') {
      var mat = step === 'materials';
      var amt = mat ? d.materials : d.equipment;
      var noteNow = (mat ? d.note : d.eqNote) || '';
      h += '<p class="bill-sub">' + (remote ? BILL_REMOTE[step].sub
        : mat ? 'Parts you supplied for the job.' : 'Equipment you supplied and installed.') + '</p>' +
        (remote ? '<div class="bill-picks">' + BILL_REMOTE[step].picks.map(function (pk) {
          var on = noteNow.split(',').map(function (x) { return x.trim().toLowerCase(); }).indexOf(pk.toLowerCase()) >= 0;
          return '<button type="button" class="bill-pick' + (on ? ' is-on' : '') + '" role="checkbox" aria-checked="' + on + '" ' +
            'data-bill-pick="' + eid + '" data-pick-step="' + step + '" data-pick="' + esc(pk) + '">' + esc(pk) + '</button>';
        }).join('') + '</div>' : '') +
        '<label class="field-label">Cost</label>' +
        '<input class="field" type="number" min="0" step="1" inputmode="numeric" ' + (mat ? 'data-materials' : 'data-equipment') + '="' + eid + '" ' +
          'placeholder="0" aria-label="' + (mat ? 'Cost of materials in naira' : 'Cost of equipment in naira') + '" value="' + esc(amt || '') + '" />' +
        '<label class="field-label" style="margin-top:14px">What was it</label>' +
        '<input class="field" type="text" maxlength="600" ' + (mat ? 'data-materials-note' : 'data-equipment-note') + '="' + eid + '" ' +
          'placeholder="' + (remote ? BILL_REMOTE[step].ph : mat ? 'Hinges, bolts, washers' : '200W solar panel, 500L tank') + '" ' +
          'aria-label="' + (mat ? 'What the materials were' : 'What the equipment was') + '" value="' + esc((mat ? d.note : d.eqNote) || '') + '" />' +
        '<button class="btn" data-bill-next="' + eid + '">' + (Number(amt) > 0 || noteNow.trim() ? 'Next' : 'None, next') + '</button>';
    } else {
      h += '<div class="price-sum" aria-live="polite">' + priceSumHtml(p, remote) + '</div>' +
        '<p class="bill-sub">EBUTECH collects this. Never take cash.</p>' +
        '<button class="btn" data-action="complete" data-id="' + eid + '"' + (p ? '' : ' disabled') + '>Job done</button>';
    }
    return h + '<p class="job-msg" data-msg="' + eid + '"></p></div>';
  }

  /** One line of the breakdown. `total` makes it the last one: heavier, larger,
   *  and the only figure anyone is actually asked to pay. */
  function moneyRow(label, value, note, total) {
    return '<div class="money-row' + (total ? ' is-total' : '') + '">' +
      '<span class="money-label">' + esc(label) +
        (note ? '<span class="money-note">' + esc(note) + '</span>' : '') +
      '</span>' +
      '<span class="money-value">' + esc(value) + '</span>' +
    '</div>';
  }

  // Remote jobs: accept → the client is sent a start code → enter it → done.
  // No QR either: a QR exists so a worker can scan rather than type at a
  // client's gate, and there is no gate.
  function remoteJobActions(j, id) {
    switch (j.stage) {
      case 'assigned':
        if (!j.accepted) {
          return '<button class="btn" data-action="accept" data-id="' + id + '">Accept this job</button>' +
                 '<button class="btn btn-ghost" data-action="decline" data-id="' + id + '">Can\'t take this job</button>' +
                 '<p class="hint">Done online. Accepting sends the client a start code.</p>';
        }
        return '<p class="hint hint-ok">✓ You accepted this job.</p>' +
               '<div class="inline-form">' +
                 '<input class="field" type="text" inputmode="numeric" maxlength="6" ' +
                   'placeholder="6-digit code" data-code="' + id + '" aria-label="Client\'s 6-digit start code" />' +
                 '<button class="btn" data-action="validate" data-id="' + id + '">Start work</button>' +
               '</div>' +
               '<p class="hint">Ask the client for their start code to begin.</p>';
      case 'in_progress':
        return billButton(id, j);
      default:
        return '<p class="hint hint-ok">✓ Completed' +
                 (j.quotedAmount ? ' · ' + naira(j.quotedAmount) : '') + '</p>';
    }
  }


  // ── EBUCHAT ──────────────────────────────────────────────────────────────
  // The same surface the client account and both app sides use. A worker
  // talking to their client and a client talking to their professional are one
  // conversation, so they are drawn by one set of rules — portal.css for the
  // look, portal-chrome.js for the pieces.
  //
  // The list and the conversation are ONE view: a phone shows whichever you
  // are in, a desktop shows both. CSS decides, not JS.
  function viewChats() { return chatArea(null); }
  function viewChat() { return chatArea(state.param); }

  function chatArea(openId) {
    var thread = openId ? threadPane(openId) : null;
    // Same heading treatment as every other screen in the portal. It used a
    // `.sub` class that portal.css does not define, so the line rendered as
    // unstyled body copy.
    // EBUCHAT at the top centre and nothing under it (the owner's call).
    var head = openId ? '' : '<div class="wmast is-center">' +
      '<h1 class="wmast-title">EBUCHAT</h1>' +
    '</div>';
    return head + P.chatShell({
      list: chatList(openId),
      thread: thread,
      blankIcon: icon('i-chat'),
      blankTitle: 'Your conversations',
      blankText: 'Pick a job on the left to read it, or send the client a message.',
    });
  }

  /** Redraw the list in place — a full render() would replace #view and take
   *  the caret with it on every keystroke. */
  function paintChatList() {
    var list = document.querySelector('.chat-list');
    if (!list) { render(); return; }
    var next = document.createElement('div');
    next.innerHTML = chatList(state.view === 'chat' ? state.param : null);
    var replacement = next.firstElementChild;
    if (!replacement) { render(); return; }
    var box = list.querySelector('#chatQ');
    var caret = box ? box.selectionStart : null;
    list.replaceWith(replacement);
    var again = document.getElementById('chatQ');
    if (again && caret !== null) {
      again.focus();
      try { again.setSelectionRange(caret, caret); } catch (e) { /* type=search */ }
    }
  }

  function chatList(openId) {
    if (!state.conversations && !state.convError) {
      return '<div class="chat-list"><div class="skeleton skeleton-card"></div>' +
        '<div class="skeleton skeleton-card"></div></div>';
    }
    /* Shared with the client account (EbuPortal.inbox) and drawn like the
       app's: search, All / Unread / Open, the EBUTECH Assistant pinned with
       the gold tick, Today and Earlier. A failed load keeps the Assistant on
       screen, so the worker can still ask for help. */
    return P.inbox({
      conversations: state.conversations || [],
      side: 'worker',
      openId: openId,
      query: state.chatQuery,
      filter: state.chatFilter,
      pin: supportPin(),
      errorHtml: state.convError && !(state.conversations || []).length
        ? '<div class="card"><p class="hint hint-error">' + esc(state.convError) + '</p>' +
          '<button class="btn btn-quiet" data-action="retry-chats" style="margin-top:12px">Try again</button></div>'
        : '',
    });
  }

  /** The pinned Assistant: the same thread as Support's "Chat with EBUTECH",
   *  the newest one if it is open, a new one if not. */
  function supportPin() {
    var s = state.support;
    if (s.convsError && !s.convs) return null;
    var latest = (s.convs || [])[0];
    var open = latest && latest.status === 'open' ? latest : null;
    return {
      id: open ? open.id : 'new',
      preview: open ? open.lastPreview : '',
      when: open ? open.lastMessageAt : '',
      unread: open ? open.unread || 0 : 0,
    };
  }

  function threadPane(id) {
    var t = state.threads[id];
    var conv = (state.conversations || []).filter(function (c) { return c.id === id; })[0];
    var cp = (conv && conv.counterpart) || {};
    // The thread carries its own client now, so a conversation opened straight
    // from a job card has a header before the inbox has landed.
    var cl = (t && t.client) || {};
    var job = (state.jobs || []).filter(function (j) { return String(j.id) === String(id); })[0];
    var who = cl.name || cp.name || (job && job.client && job.client.name) || 'Client';
    var phone = cl.phone || cp.phone || (job && job.client && job.client.phone) || '';
    var photo = cl.photoUrl || cp.photoUrl || null;
    var service = (conv && conv.service)
      || (job && job.service && (job.service.specific || job.service.category)) || '';
    var code = (conv && conv.code) || (job && job.code) || '';
    var canSend = t && t.canSend !== undefined
      ? t.canSend
      : (conv ? conv.canSend : !(job && ['closed', 'cancelled'].indexOf(job.stage) !== -1));

    var h = '<section class="chat-thread">' +
      '<div class="chat-head">' +
        '<button class="icon-btn chat-back" data-action="back" data-fallback="chats" aria-label="Back to conversations">' +
          icon('i-back') + '</button>' +
        /* WHO YOU ARE TALKING TO OPENS THEIR PAGE (WhatsApp's contact info):
           the client's photo, since when, jobs done, with you. Under the name
           only the service, nothing else. The app's twin is chat/[id].tsx. */
        '<button type="button" class="chat-head-who" data-job-client="' + esc(id) + '" aria-label="About ' + esc(who) + '">' +
        P.avatar(who, photo, { small: true }) +
        '<span class="chat-head-body">' +
          '<span class="chat-head-name">' + esc(who) + '</span>' +
          (service ? '<span class="chat-head-job"><span>' + esc(service) + '</span></span>' : '') +
        '</span></button>' +
        (phone ? '<a class="icon-btn" href="tel:' + esc(phone) + '" aria-label="Call ' + esc(who) + '">' +
          icon('i-phone') + '</a>' : '') +
      '</div>';

    if (state.threadError && !t) {
      return h + '<div class="card"><p class="hint hint-error">' + esc(state.threadError) + '</p>' +
        '<button class="btn btn-quiet" data-action="retry-chat" style="margin-top:12px">Try again</button>' +
        '</div></section>';
    }
    if (!t) {
      return h + '<div class="chat-body"><p class="hint">Loading…</p></div></section>';
    }

    var msgs = t.messages || [];
    h += '<div class="chat-body" id="chatBody" role="log" aria-live="polite" aria-label="Messages">';
    if (!msgs.length) {
      h += '<div class="empty">' +
        '<div class="empty-title">No messages yet</div>' +
        '<p class="empty-text">' +
          (canSend
            ? 'Say hello to ' + esc(String(who).split(' ')[0]) + '.'
            : 'Nothing was sent on this job.') +
        '</p></div>';
    } else {
      h += P.messages(msgs, 'worker');
    }
    h += '</div>';

    /* The countdown, while the thread is still open. A composer that quietly
       vanishes is worse than one that says when it will. */
    if (canSend && t && t.closesAt) {
      var closing = P.closesLine(t.closesAt);
      if (closing) h += '<div class="chat-closing">' + esc(closing) + '</div>';
    }

    if (canSend) {
      h += P.composerHtml({ sending: state.sending, photoUrl: state.chatPhoto && state.chatPhoto.url });
    } else {
      /* WHY it is read-only, not just that it is. "This job is finished" was
         true of a closed job and is now also true four hours after a completed
         one — two different things a reader would want told apart. */
      /* The THREAD's stage first. A conversation opened from a notification
         has no job loaded beside it, and `job.stage` is then undefined — which
         happens to fall through to the four-hour sentence, so a cancelled
         booking would have been told the wrong reason with nothing to show
         for it. The thread response carries its own stage; the job is the
         fallback for a build that has not deployed yet. */
      h += '<div class="chat-closed-bar">' +
        esc(P.closedReason((t && t.stage) || (job && job.stage))) + '</div>';
    }

    return h + '</section>';
  }

  /* ── EARNINGS, the app's (app/(worker)/(tabs)/earnings.tsx) ────────────
     USD only: the payout engine's naira internals are company-confidential.
     The same blocks as the app: what is owed as Home's card with the figure
     as the design; where you stand as four figures in one card; where the
     money lands as a row naming the bank; and the payout history BY MONTH,
     a month then its payouts in one card, each with its amount and a chip.
     Gold only on money still moving. */
  var WE_STATUS = { processing: 'On its way', pending: 'Scheduled', paid: 'Paid', cancelled: 'Cancelled', failed: 'Not sent' };

  function weMonth(iso) {
    if (!iso) return 'Scheduled';
    try { return new Date(iso).toLocaleDateString('en-NG', { month: 'long', year: 'numeric' }); } catch (e) { return 'Scheduled'; }
  }
  function weDay(iso) {
    if (!iso) return '';
    try { return new Date(iso).toLocaleDateString('en-NG', { day: 'numeric', month: 'short' }); } catch (e) { return ''; }
  }

  /* ── EARNINGS IN NAIRA, WITH THE DOLLAR AS A CONVERSION ─────────────────
     The app's src/money.ts. The owner's second pass: naira is the main
     currency and the US dollar is there for a worker who wants to see it that
     way (euro and pound are gone for now). The figures are still worked out
     and owed in US dollars on the server (rule 3); the naira is that figure at
     the public market rate the server sends (app config `currencies`,
     utils/fxRates.js), never the payout engine's own rate, so only the
     headline wears "≈" and the page says "at today's rate".

     The saved choice (Settings, Earnings currency) is what every page opens
     in; the ₦ / $ switch on Earnings flips the view for now without saving
     (state.weShow). With no naira rate today, everything is in dollars. */
  var USD_CUR = { code: 'USD', symbol: '$', name: 'US dollar', rate: 1 };
  function curOptions() {
    var opts = (((state.config || {}).currencies) || {}).options || [];
    return opts.filter(function (c) { return c.code === 'NGN' || c.code === 'USD'; });
  }
  function curByCode(code) {
    return curOptions().filter(function (c) { return c.code === code; })[0] || null;
  }
  /** The saved choice, naira by default; the dollar when naira has no rate. */
  function savedCur() {
    return curByCode((state.worker || {}).displayCurrency || 'NGN') || curByCode('NGN') || USD_CUR;
  }
  /** What the earnings figures are drawn in right now. */
  function earnCur() {
    return (state.weShow && curByCode(state.weShow)) || savedCur();
  }
  function money(usdAmt, c, approx) {
    c = c || USD_CUR;
    var v = Number(usdAmt || 0) * (c.rate || 1);
    var dp = c.code === 'NGN' ? 0 : 2;
    var t = c.symbol + v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
    return c.code !== 'USD' && approx ? '≈ ' + t : t;
  }
  function currencyWord(c) {
    return ({ USD: 'US dollars', NGN: 'naira' })[c.code] || c.name;
  }
  /** A long figure steps down a size rather than being cut (".is-l1" to ".is-l3"). */
  function figLen(t) {
    var n = String(t).length;
    return n > 12 ? ' is-l3' : n > 9 ? ' is-l2' : n > 7 ? ' is-l1' : '';
  }

  /* The chart: the last 6 or 12 months of payouts, as bars to tap. The one
     surface on the page (the app's src/components/EarningsChart.tsx). */
  function earnMonths(payouts, n) {
    var now = new Date();
    var out = [];
    for (var i = n - 1; i >= 0; i -= 1) {
      var d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      out.push({
        key: d.getFullYear() + '-' + d.getMonth(),
        short: d.toLocaleDateString('en-NG', { month: 'short' }),
        long: d.toLocaleDateString('en-NG', { month: 'long', year: 'numeric' }),
        usd: 0,
      });
    }
    (payouts || []).forEach(function (p) {
      if (p.status === 'cancelled' || p.status === 'failed') return;
      var d = new Date(p.paidAt || p.createdAt);
      if (isNaN(d.getTime())) return;
      var k = d.getFullYear() + '-' + d.getMonth();
      out.forEach(function (m) { if (m.key === k) m.usd += Number(p.amountUsd || 0); });
    });
    return out;
  }
  function earnChartHtml(months, cur, range) {
    var at = -1;
    months.forEach(function (m, i) { if (m.key === state.weAt) at = i; });
    if (at < 0) {
      // The latest month with money in it: not "$0.00" on the 1st of a month.
      at = months.length - 1;
      for (var i = months.length - 1; i >= 0; i -= 1) { if (months[i].usd > 0) { at = i; break; } }
    }
    var max = Math.max.apply(null, months.map(function (m) { return m.usd; }).concat([0]));
    var total = months.reduce(function (s, m) { return s + m.usd; }, 0);
    var chosen = months[at];
    var fig = money(chosen.usd, cur);
    return '<div class="ec">' +
      '<div class="ec-top">' +
        '<div class="ec-head"><span class="ec-month">' + esc(chosen.long) + '</span>' +
          '<span class="ec-fig' + figLen(fig) + '">' + esc(fig) + '</span></div>' +
        '<div class="ec-pills" role="group" aria-label="Range">' +
          [6, 12].map(function (r) {
            return '<button type="button" class="ec-pill' + (range === r ? ' is-on' : '') + '" data-we-range="' + r + '" aria-pressed="' + (range === r) + '">' + (r === 6 ? '6M' : '1Y') + '</button>';
          }).join('') +
        '</div>' +
      '</div>' +
      '<div class="ec-bars">' + months.map(function (m, i) {
        var h = max > 0 ? Math.max(6, Math.round((m.usd / max) * 132)) : 6;
        return '<button type="button" class="ec-col' + (i === at ? ' is-on' : '') + '" data-we-month="' + esc(m.key) + '" ' +
            'aria-label="' + esc(m.long + ': ' + money(m.usd, cur)) + '" aria-pressed="' + (i === at) + '">' +
          '<span class="ec-track"><span class="ec-bar' + (m.usd > 0 ? ' is-full' : '') + '" style="height:' + h + 'px;--i:' + i + '"></span></span>' +
          '<span class="ec-lab">' + esc(months.length > 6 ? m.short.charAt(0) : m.short) + '</span>' +
        '</button>';
      }).join('') + '</div>' +
      '<p class="ec-foot">' + esc(money(total, cur)) + ' paid to you in the last ' + (range === 6 ? 'six months' : 'twelve months') + '</p>' +
    '</div>';
  }

  /* The ₦ / $ switch at the top of Earnings: two segments, the one shown
     raised. Neutral, not gold: gold is for what is live and what is owed. */
  function curSwitch(cur) {
    var opts = curOptions();
    if (opts.length < 2) return '';
    return '<div class="we-cur" role="group" aria-label="Show earnings in">' + ['NGN', 'USD'].map(function (code) {
      var c = curByCode(code);
      var on = cur.code === code;
      return '<button type="button" class="we-cur-o' + (on ? ' is-on' : '') + '" data-we-show="' + code + '" aria-pressed="' + on + '" aria-label="' + esc(c.name) + '">' + esc(c.symbol) + '</button>';
    }).join('') + '</div>';
  }

  /* ── EARNINGS: the owner's second pass ("too many curved boxes") ──────────
     As the app's earnings.tsx: the owed figure as the page's headline with the
     currency pill, the chart as the ONE surface, three figures with no box,
     the payout account as one row with the gold arrow disc, and the history
     by month as rows on the page. */
  function viewEarnings() {
    var e = state.earnings;
    var cur = earnCur();
    var h = '<div class="wmast">' +
      '<h1 class="wmast-title">Earnings</h1>' +
      '<div class="wmast-meta">' + esc(cur.code === 'USD' ? 'In US dollars' : "In naira at today's rate") + '</div>' +
    '</div>';
    if (!e) {
      if (state.earningsError) {
        return h + '<div class="empty">' +
          '<div class="empty-title">Could not load your earnings</div>' +
          '<p class="empty-text">' + esc(state.earningsError) + '</p>' +
          '<button class="btn btn-quiet btn-auto" data-retry-earnings>Try again</button>' +
        '</div>';
      }
      return h + '<div class="skeleton skeleton-card"></div>';
    }

    var payouts = e.payouts || [];
    var moving = function (p) { return p.status === 'processing' || p.status === 'pending'; };
    var processing = payouts.filter(moving);
    var procTotal = processing.reduce(function (s, p) { return s + (p.amountUsd || 0); }, 0);
    var paidTotal = payouts.filter(function (p) { return p.status === 'paid'; })
      .reduce(function (s, p) { return s + (p.amountUsd || 0); }, 0);
    var hasRating = !!(e.rating && e.rating.count);
    var owed = money(e.estimatedNextPayoutUsd, cur, true);
    var dot = owed.lastIndexOf('.');
    var whole = dot > 0 ? owed.slice(0, dot) : owed;
    var cents = dot > 0 ? owed.slice(dot + 1) : '';
    var range = state.weRange === 12 ? 12 : 6;
    var blocks = [];

    // WHAT IS OWED: the headline, on the page.
    blocks.push('<div class="we-hero">' +
      '<div class="we-top"><span class="eyebrow is-accent is-sm">Next payout · estimated</span>' +
        curSwitch(cur) + '</div>' +
      '<span class="we-fig' + figLen(whole) + '">' + esc(whole) + (cents ? '<small>.' + esc(cents) + '</small>' : '') + '</span>' +
      '<span class="lv-small">' + (e.estimatedFromJobs
        ? 'From ' + e.estimatedFromJobs + ' paid job' + (e.estimatedFromJobs === 1 ? '' : 's') + ' waiting for payout'
        : 'Complete a job to start earning') + '</span>' +
      (procTotal > 0
        ? '<span class="we-proc"><span class="lv-chip"><i></i>On its way</span>' +
            '<span>' + esc(money(procTotal, cur)) + ' in ' + processing.length + ' payout' + (processing.length === 1 ? '' : 's') + '</span></span>'
        : '') +
      (state.earningsError ? '<span class="we-stale">Showing the last figures. Try again in a moment.</span>' : '') +
    '</div>');

    blocks.push(earnChartHtml(earnMonths(payouts, range), cur, range));

    // Three figures, no boxes.
    var paidText = money(paidTotal, cur);
    blocks.push('<div class="we-figs">' +
      '<span class="we-f"><b class="' + figLen(paidText).trim() + '">' + esc(paidText) + '</b><span>Paid so far</span></span>' +
      '<span class="we-f"><b>' + esc(String(e.jobsCompleted || 0)) + '</b><span>Jobs done</span></span>' +
      '<span class="we-f"><b>' + esc(hasRating ? e.rating.avg.toFixed(1) : 'New') + '</b><span>' + (hasRating ? 'Rating' : 'No reviews yet') + '</span></span>' +
    '</div>');

    /* EVERYTHING ELSE IS A PLACE, ONE TAP IN (the app's earnings.tsx): the
       payout account, and every payout by month on its own page (#/payouts). */
    var py = state.payout;
    var bank = py && py.isSetUp && py.bankName ? py.bankName + ' •••• ' + (py.accountLast4 || '') : '';
    blocks.push(wcSection('', wcPlain([
      wcRow({ ic: 'i-card', label: 'Payout account', value: bank || 'Add your bank account', tone: bank ? '' : 'accent', attrs: 'data-go="payout"' }),
      wcRow({ ic: 'i-clock', label: 'Payout history', value: payouts.length ? payouts.length + ' payout' + (payouts.length === 1 ? '' : 's') : 'None yet', attrs: 'data-go="payouts"' }),
    ])));

    var settle = !state.earningsSettled;
    state.earningsSettled = true;
    return h + '<div class="wc we' + (settle ? ' lq-pour' : '') + '">' + blocks.join('') + '</div>';
  }

  /* ── PAYOUT HISTORY (#/payouts), the app's payouts.tsx ──────────────────
     Every payout by month, a row each with a status chip, gold only while
     money is moving. It was the bottom half of Earnings. */
  function viewPayouts() {
    var e = state.earnings;
    var cur = earnCur();
    var h = wcTop('Payout history', 'earnings');
    if (!e) return h + '<div class="jdet-wait"><span class="status-spin"></span></div>';
    var payouts = e.payouts || [];
    var moving = function (p) { return p.status === 'processing' || p.status === 'pending'; };
    var months = [];
    payouts.forEach(function (p) {
      var key = weMonth(p.paidAt || p.createdAt);
      var last = months[months.length - 1];
      if (last && last.key === key) last.items.push(p);
      else months.push({ key: key, items: [p] });
    });
    if (!months.length) {
      return h + '<div class="we-empty">' +
        '<span class="we-empty-ic">' + icon('i-clock') + '</span>' +
        '<span class="lv-big">No payouts yet</span>' +
        '<span class="lv-small">A paid job joins your next payout.</span></div>';
    }
    return h + '<div class="wc">' + months.map(function (m) {
      return wcSection(m.key, '<div class="wc-plain">' + m.items.map(function (p) {
        var live = moving(p);
        var label = WE_STATUS[p.status] || p.status || '';
        return '<div class="wc-row is-static we-row">' +
          '<span class="wc-well' + (live ? ' is-accent' : '') + '">' +
            icon(p.status === 'paid' ? 'i-tick' : live ? 'i-in' : 'i-close') + '</span>' +
          '<span class="wc-b"><span class="wc-l">' + (esc(weDay(p.paidAt || p.createdAt)) || 'Scheduled') + '</span>' +
            '<span class="wc-h">' + (p.jobs || 0) + ' job' + (p.jobs === 1 ? '' : 's') + '</span>' +
            '<span class="lv-chip we-chip-under' + (live ? '' : ' is-quiet') + '"><i></i>' + esc(label) + '</span>' +
          '</span>' +
          '<span class="we-right"><span class="we-amt' + (live ? ' is-live' : '') + '">' + esc(money(p.amountUsd, cur)) + '</span>' +
            '<span class="lv-chip we-chip' + (live ? '' : ' is-quiet') + '"><i></i>' + esc(label) + '</span></span>' +
        '</div>';
      }).join('') + '</div>');
    }).join('') +
      '<div class="we-foot"><p>Payouts land within two business days.</p>' +
      '<button class="more we-ask" data-go="support"><span>A question about a payout?</span>' + icon('i-arrow') + '</button></div>' +
    '</div>';
  }

  /* ── EARNINGS CURRENCY (#/currency), the app's currency.tsx ──────────── */
  function viewCurrency() {
    var cur = savedCur();
    var opts = curOptions().length ? curOptions() : [USD_CUR];
    return wcTop('Earnings currency', 'settings') +
      '<div class="wc' + settleOnce('currencySettled') + '">' + wcSection('',
        '<div class="wc-plain" role="radiogroup" aria-label="Earnings currency">' + opts.map(function (c) {
          var on = c.code === cur.code;
          return '<button type="button" class="wc-row cu-row" role="radio" aria-checked="' + on + '" data-currency="' + esc(c.code) + '">' +
            '<span class="cu-coin' + (on ? ' is-on' : '') + '">' + esc(c.symbol) + '</span>' +
            '<span class="wc-b"><span class="wc-l">' + esc(c.name) + '</span>' +
              '<span class="wc-h">' + esc(c.code === 'NGN' ? 'Your earnings, at today\'s rate' : '$1 is about ' + money(1, curByCode('NGN') || USD_CUR)) + '</span></span>' +
            '<span class="cu-mark' + (on ? ' is-on' : '') + '" aria-hidden="true"></span>' +
          '</button>';
        }).join('') + '</div>') +
      '<p class="wp-note">Earnings open in the currency you choose here. On Earnings, tap ₦ or $ to see the other one. Naira is shown at today\'s market rate, so it is close, not exact.</p>' +
      '</div>';
  }

  /* ── THE PROFILE: the record, and nothing else ──────────────────────────
     This was the Account view and it was doing three jobs at once: who you
     are, the menu to everywhere else, and the settings screen. The menu moved
     to the drawer behind the portrait and the settings to their own view,
     which leaves this one thing — what EBUTECH holds on this professional,
     and the photo that record hangs on. It is what a worker opens to check
     that what a client sees is right.

     Still reachable at #/account as well as #/profile: links to it are loose
     in the world and a renamed path must never dead-end (see the URL rule). */
  function viewProfile() {
    var w = state.worker || {};
    var hasRating = !!(w.rating && w.rating.count);
    /* THE SAME PROFILE THE CUSTOMER ACCOUNT HAS, and the app has
       (src/components/ProfilePhoto.tsx): the cover, the face centred over its
       edge (tap it to see it whole), the name with the seal, the credential,
       the figures. The seal here is EBUTECH's vetting, the whole proposition,
       and tapping it says so. The worker's ID CARD photo stays square: there
       it is the photograph on a credential rather than a portrait of you. */
    /* The way out and the way to Settings, floating over the cover the way
       the app draws them: back on the left, the gear on the right. The shell
       has no top bar here (portal-chrome.js marks profile `off`), so without
       these the page was a dead end. */
    var h = '<div class="wp-top">' +
      '<button class="icon-btn wp-glass" data-action="back" data-fallback="home" aria-label="Back">' + icon('i-back') + '</button>' +
      '<button class="icon-btn wp-glass" data-go="settings" aria-label="Settings">' + icon('i-gear') + '</button>' +
    '</div>';
    h += P.profileHero({
      name: w.fullName || 'Professional',
      sub: [w.profession || 'Professional', w.state].filter(Boolean).join(' \u00b7 '),
      credential: w.workerNumber || '',
      thumb: w.photoThumbUrl || w.photoUrl || null,
      full: w.photoFullUrl || w.photoUrl || null,
      preview: state.photoPreview,
      progress: state.uploading ? (state.photoProgress || 0) : null,
      verified: true,
      verifiedLabel: 'Verified by EBUTECH',
      verifiedNote: 'EBUTECH checked who you are before your first job. Clients see this mark next to your name.',
      editable: true,
      figures: [
        { v: hasRating ? w.rating.avg.toFixed(1) : 'New',
          l: hasRating ? w.rating.count + ' review' + (w.rating.count === 1 ? '' : 's') : 'No reviews' },
        { v: String(w.jobsCompleted || 0), l: 'Jobs done' },
        { v: sinceMonth(w.createdAt), l: 'Joined', small: true },
      ],
    });

    /* THE OWNER'S REDESIGN, last of the five, as the app's profile.tsx:
       below the hero the record is made of the panel's cards. A missing
       photo is Home's nudge card (it opens the picker here); the details are
       facts in one card; the ID and Settings are rows in another. The id
       stays photoPrompt, which the picker is wired to. */
    var blocks = [];
    if (!w.photoUrl && !state.photoPreview) {
      blocks.push('<button class="wh-card wh-nudge wp-nudge" id="photoPrompt">' +
        '<span class="prompt-ic">' + icon('i-camera') + '</span>' +
        '<span class="prompt-b">' +
          '<span class="prompt-t">Add your profile photo</span>' +
          '<span class="prompt-s">Clients see it before they open the door.</span>' +
        '</span>' +
        '<span class="row-chev">' + icon('i-down') + '</span>' +
      '</button>');
    }

    /* NO SECOND STAT STRIP. Rating and jobs-completed are in the band above,
       and the same number twice on one screen reads as two facts.

       Read-only, because these are EBUTECH's record of this worker and are
       changed by EBUTECH. A row that looks tappable and is not is a worse
       answer than a row that plainly states a fact. The email's own status:
       the worker proved this inbox to open the worker side. */
    /* THE OWNER'S SECOND PASS, as the app's profile.tsx: the record and
       nothing else. Settings is the GEAR at the top right (above), not a row
       here; the ID a worker opens at a client's door comes first; the Worker
       Number is not repeated (it is under the name, in gold). */
    blocks.push(wcSection('', wcPlain([
      wcRow({ ic: 'i-qr', label: 'My EBUTECH ID', tone: 'accent', attrs: 'data-go="id"' }),
    ])));

    var cfg = state.config || {};
    var wa = (cfg.support || {}).whatsapp;
    var ask = (cfg.features || {}).support === false && wa
      ? '<a class="wp-fix" href="' + esc(wa) + '" target="_blank" rel="noopener noreferrer">'
      : '<button class="wp-fix" data-go="support">';
    blocks.push(wcSection('Details', wcPlain([
      w.email ? wcFact('i-mail', 'Email', w.email, w.emailVerified ? 'Verified' : '') : '',
      w.phone ? wcFact('i-phone', 'Phone', w.phone) : '',
      w.state ? wcFact('i-pin', 'Area', w.state) : '',
    ]) + ask + 'Something wrong? <b>Ask EBUTECH Support</b>' + (ask.charAt(1) === 'a' ? '</a>' : '</button>')));

    var settle = !state.profileSettled;
    state.profileSettled = true;
    h += '<div class="wc wp' + (settle ? ' lq-pour' : '') + '">' + blocks.join('') + '</div>';

    return h;
  }

  /* ── SETTINGS: a short list of places ──────────────────────────────────
     THE OWNER'S SECOND PASS, as the app's settings.tsx: "arrange it the way
     modern apps do". The top level is a short list of PLACES, the way Apple's
     Settings and X's "Settings and privacy" are, and the detail lives one tap
     in:

       the face        opens the profile (the record)
       Account         Payout account, My EBUTECH ID
       Preferences     Notifications (#/notification-settings), PIN and security (#/security)
       Help            EBUTECH Support, Terms and policies (#/legal)
       Sign out        a red row at the foot

     WHAT LEFT: Available to work (Home's control), Earnings (a tab), the
     three switches (Notifications), WhatsApp (a PIN is changed here now, and
     help is EBUTECH Support), and the paragraph at the foot. A row says its
     name and, where there is one, its state on the right. */
  function wcTop(title, fallback) {
    /* THE ONLY WAY OUT on a screen with no shell (P.chrome marks these `off`,
       portal-chrome.js). A screen that hides the navigation and does not
       replace it is a trap. */
    return '<div class="jdet-top wc-top">' +
      '<button class="icon-btn" data-action="back" data-fallback="' + esc(fallback) + '" aria-label="Back">' +
        icon('i-back') + '</button>' +
      '<h1 class="wc-title">' + esc(title) + '</h1>' +
    '</div>';
  }

  /** "All on", "2 of 3 on", "Off": the Notifications row at a glance. */
  function prefsSummary(prefs) {
    var keys = ['newJobs', 'payouts', 'messages'];
    var on = keys.filter(function (k) { return (prefs || {})[k] !== false; }).length;
    return on === keys.length ? 'All on' : on === 0 ? 'Off' : on + ' of ' + keys.length + ' on';
  }

  /** Help: EBUTECH Support, or WhatsApp when the server has Support off. */
  function helpRow(label, ic) {
    var cfg = state.config || {};
    var feats = cfg.features || {};
    var wa = (cfg.support || {}).whatsapp;
    return feats.support === false && wa
      ? wcRow({ ic: ic || 'i-help', label: label, href: wa })
      : wcRow({ ic: ic || 'i-help', label: label, attrs: 'data-go="support"' });
  }

  function settleOnce(key) {
    var settle = !state[key];
    state[key] = true;
    return settle ? ' lq-pour' : '';
  }

  function viewSettings() {
    var w = state.worker || {};
    var py = state.payout;
    var blocks = [];

    blocks.push('<button class="wc-me" data-go="profile" aria-label="' + esc((w.fullName || 'Your profile') + '. Open your profile') + '">' +
      '<span class="wc-face">' + avatarHtml(w.photoThumbUrl || w.photoUrl, w.fullName, 'wc-av') + '</span>' +
      '<span class="wc-me-b">' +
        '<span class="wc-me-n"><span>' + esc(w.fullName || 'Your profile') + '</span>' + P.tick() + '</span>' +
        '<span class="wc-me-m">' + esc(w.profession || '') + (w.profession && w.workerNumber ? ' · ' : '') +
          '<span class="nobreak">' + esc(w.workerNumber || '') + '</span></span>' +
      '</span>' +
      '<span class="wc-go">' + icon('i-arrow') + '</span>' +
    '</button>');

    blocks.push(wcSection('Account', wcPlain([
      wcRow({ ic: 'i-card', label: 'Payout account',
        value: py ? (py.isSetUp && py.bankName ? py.bankName + ' •••• ' + (py.accountLast4 || '') : 'Not set up') : '',
        attrs: 'data-go="payout"' }),
      wcRow({ ic: 'i-qr', label: 'My EBUTECH ID', attrs: 'data-go="id"' }),
    ])));

    blocks.push(wcSection('Preferences', wcPlain([
      wcRow({ ic: 'i-bell', label: 'Notifications', value: prefsSummary(w.notificationPrefs), attrs: 'data-go="notification-settings"' }),
      wcRow({ ic: 'i-wallet', label: 'Earnings currency', value: savedCur().code === 'USD' ? 'US dollar' : 'Naira', attrs: 'data-go="currency"' }),
      wcRow({ ic: 'i-lock', label: 'PIN and security', attrs: 'data-go="security"' }),
    ])));

    blocks.push(wcSection('Help', wcPlain([
      helpRow('EBUTECH Support'),
      wcRow({ ic: 'i-doc', label: 'Terms and policies', attrs: 'data-go="legal"' }),
    ])));

    /* LEAVING: a red row on its own, the way every phone's settings end. The
       question it asks says what signing back in needs. */
    blocks.push(wcSection('', '<div class="wc-plain"><button class="wc-row is-danger" data-signout>' +
      '<span class="wc-well is-danger">' + icon('i-logout') + '</span>' +
      '<span class="wc-b"><span class="wc-l">Sign out</span></span></button></div>'));

    return wcTop('Settings', 'home') +
      '<div class="wc' + settleOnce('settingsSettled') + '">' + blocks.join('') + '</div>';
  }

  /* ── NOTIFICATIONS: the three switches, on their own page ──────────────
     The switches are enforced server-side at send time, so off really stops
     the push. The app's notification-settings.tsx. */
  function viewNotifSettings() {
    var prefs = (state.worker || {}).notificationPrefs || {};
    return wcTop('Notifications', 'settings') +
      '<div class="wc' + settleOnce('notifSettled') + '">' +
        wcSection('Tell me about', wcPlain([
          wcSwitch('newJobs', 'i-jobs', 'New job assignments', 'When one is yours', prefs.newJobs !== false),
          wcSwitch('payouts', 'i-wallet', 'Payouts', 'Sent and landed', prefs.payouts !== false),
          wcSwitch('messages', 'i-chat', 'Messages', 'From your clients', prefs.messages !== false),
        ])) +
      '</div>';
  }

  /* ── PIN AND SECURITY ──────────────────────────────────────────────────
     A worker changes their own PIN here (#/change-pin), and a forgotten one
     goes to a person at EBUTECH through Support ([data-pin-forgot]). No
     WhatsApp. The safety line lives here rather than at the foot of Settings. */
  function viewSecurity() {
    return wcTop('PIN and security', 'settings') +
      '<div class="wc' + settleOnce('securitySettled') + '">' +
        wcSection('Your PIN', wcPlain([
          wcRow({ ic: 'i-lock', label: 'Change PIN', attrs: 'data-go="change-pin"' }),
          wcRow({ ic: 'i-help', label: 'Forgot your PIN?', attrs: 'data-pin-forgot' }),
        ]) + '<p class="wp-note">EBUTECH will never ask for your PIN. Never take money from a client.</p>') +
      '</div>';
  }

  /* ── TERMS AND POLICIES ────────────────────────────────────────────────
     Read once and rarely again, so one tap in, the way a phone keeps Legal
     under About. */
  function viewLegal() {
    var legal = (state.config || {}).legal || [];
    var pick = function (key) { return legal.filter(function (d) { return d.key === key; })[0]; };
    var rows = [[pick('worker_agreement'), 'Worker Agreement', 'i-doc'],
      [pick('terms'), 'Terms of service', 'i-doc'],
      [pick('privacy'), 'Privacy policy', 'i-shield']]
      .filter(function (r) { return r[0]; })
      .map(function (r) { return wcRow({ ic: r[2], label: r[1], href: r[0].url }); });
    return wcTop('Terms and policies', 'settings') +
      '<div class="wc' + settleOnce('legalSettled') + '">' + wcSection('', wcPlain(rows)) + '</div>';
  }

  /* ── CHANGE PIN ────────────────────────────────────────────────────────
     The app's change-pin.tsx. Prove it is you with the PIN you have now, or
     a code sent to your email; type the new one twice. The server signs every
     other device out and answers with a NEW session for this one, which is
     stored here, or the next request would sign this browser out too. */
  var PIN_RE_WEB = /^[A-Za-z0-9]{4,12}$/;
  function pinState() {
    if (!state.pinForm) state.pinForm = { method: 'pin', step: 'prove', current: '', code: '', sentTo: null, wait: 0, sending: false, error: null, done: false };
    return state.pinForm;
  }
  function viewChangePin() {
    var f = pinState();
    var opts = state.pinOpts;
    if (f.done) {
      return wcTop('Change PIN', 'security') +
        '<div class="cp-done">' +
          '<span class="cp-disc">' + icon('i-check') + '</span>' +
          '<h2 class="cp-done-t">PIN changed</h2>' +
          '<p class="cp-done-s">Other devices were signed out.</p>' +
          '<button class="btn" data-action="back" data-fallback="security">Done</button>' +
        '</div>';
    }
    var canEmail = !!(opts && opts.canUseEmail);
    var input = function (name, ph, extra) {
      return '<input class="field cp-in" data-pinf="' + name + '" type="password" inputmode="numeric" ' +
        'autocomplete="off" maxlength="12" placeholder="' + esc(ph) + '" aria-label="' + esc(ph) + '"' + (extra || '') + ' />';
    };
    var proof;
    if (f.method === 'pin') {
      proof = input('current', 'Current PIN', ' autocomplete="current-password"');
    } else {
      proof = '<p class="cp-lead">' + esc(f.sentTo ? 'Sent to ' + f.sentTo : 'A code goes to ' + ((opts && opts.email) || 'your email')) + '</p>' +
        (f.sentTo
          ? '<input class="field cp-in cp-code" data-pinf="code" type="text" inputmode="numeric" autocomplete="one-time-code" ' +
            'maxlength="6" placeholder="6-digit code" aria-label="Code from your email" />'
          : '') +
        '<button class="btn ' + (f.sentTo ? 'btn-quiet' : 'btn-ghost') + ' cp-send" data-pin-send' +
          (f.sending || f.wait > 0 ? ' disabled' : '') + '>' +
          esc(f.sending ? 'Sending' : f.sentTo ? (f.wait ? 'Send again in ' + f.wait + 's' : 'Send again') : 'Send code') +
        '</button>';
    }
    /* TWO STEPS (the owner's "a flow, not everything on one page"): is it
       you, then the new PIN. No boxes round the fields. */
    var dots = '<div class="bill-dots" aria-hidden="true"><span class="is-on"></span><span class="' + (f.step === 'new' ? 'is-on' : '') + '"></span></div>';
    var err = f.error ? '<p class="cp-err" role="alert">' + esc(f.error) + '</p>' : '';
    if (f.step === 'new') {
      return '<div class="jdet-top"><button class="icon-btn" data-pin-back aria-label="Back">' + icon('i-back') + '</button>' +
        '<span class="jd-bar">Change PIN</span></div>' + dots +
        '<div class="bill">' +
          '<h1 class="bill-lede">Your new PIN</h1>' +
          '<p class="bill-sub">4 to 12 numbers. Other devices are signed out.</p>' +
          input('next', 'New PIN', ' autocomplete="new-password"') +
          input('confirm', 'Type it again', ' autocomplete="new-password"') +
          err + '<button class="btn" data-pin-submit>Change PIN</button>' +
        '</div>';
    }
    return wcTop('Change PIN', 'security') + dots +
      '<div class="bill">' +
        '<h1 class="bill-lede">Is it you?</h1>' +
        (canEmail
          ? '<div class="cp-seg">' + gseg('pinMethod', [
              { label: 'Current PIN', attrs: 'data-pin-method="pin"' },
              { label: 'Email code', attrs: 'data-pin-method="email"' },
            ], f.method === 'pin' ? 0 : 1) + '</div>'
          : '') +
        proof + err +
        '<button class="btn" data-pin-next>Next</button>' +
        '<button class="cp-forgot" data-pin-forgot>Forgot your PIN?</button>' +
      '</div>';
  }

  /* ── The worker panel's cards (the app's src/components/CardList.tsx) ────
     A section is an eyebrow over a block with air above it, never a line. A
     card is inset, the xl curve, raised. A row sits inside it: a round
     neutral well, the label, a hint, a value, the 60-degree arrow. Rows are
     separated by space; a press lights a rounded patch inside the card. */
  function wcSection(title, inner) {
    // No title still means air above, as the app's headless Section has.
    return '<div>' + (title ? '<div class="sec"><span class="eyebrow">' + esc(title) + '</span></div>' : '<div class="wc-air"></div>') + inner + '</div>';
  }

  /* The same rows with NO container (the app's <Card plain>): the owner's
     call on the worker side, where every section in a curved card read as a
     stack of boxes. A screen keeps a surface for its one main object. */
  function wcPlain(rows) {
    var body = (rows || []).filter(Boolean).join('');
    return body ? '<div class="wc-plain">' + body + '</div>' : '';
  }

  function wcCard(rows) {
    var body = (rows || []).filter(Boolean).join('');
    return body ? '<div class="wc-card">' + body + '</div>' : '';
  }

  /** o: { ic, label, hint, value, attrs, href, tone, badge }. A long value
      ("Guaranty Trust Bank •••• 4821") goes under the label, as on a phone. */
  function wcRow(o) {
    var under = o.value && String(o.value).length > 16;
    var inner =
      '<span class="wc-well' + (o.tone ? ' is-' + o.tone : '') + '">' + icon(o.ic) + '</span>' +
      '<span class="wc-b"><span class="wc-l">' + esc(o.label) + '</span>' +
        (o.hint ? '<span class="wc-h">' + esc(o.hint) + '</span>' : '') +
        (o.value && under ? '<span class="wc-vu">' + esc(o.value) + '</span>' : '') +
      '</span>' +
      (o.badge ? '<span class="wc-badge">' + (o.badge > 9 ? '9+' : o.badge) + '</span>'
        : o.value && !under ? '<span class="wc-v">' + esc(o.value) + '</span>' : '');
    if (o.href) {
      return '<a class="wc-row" href="' + esc(o.href) + '" target="_blank" rel="noopener noreferrer">' +
        inner + '<span class="wc-go">' + icon('i-arrow') + '</span></a>';
    }
    if (o.attrs) {
      return '<button class="wc-row" ' + o.attrs + '>' + inner + '<span class="wc-go">' + icon('i-arrow') + '</span></button>';
    }
    return '<div class="wc-row is-static">' + inner + '</div>';
  }

  /** A row that IS a setting. A real checkbox, so it is keyboard reachable
      and announced correctly; the [data-pref] handler saves it. */
  function wcSwitch(key, ic, label, hint, on) {
    return '<label class="wc-row">' +
      '<span class="wc-well">' + icon(ic) + '</span>' +
      '<span class="wc-b"><span class="wc-l">' + esc(label) + '</span>' +
        (hint ? '<span class="wc-h">' + esc(hint) + '</span>' : '') + '</span>' +
      '<span class="switch">' +
        '<input type="checkbox" data-pref="' + esc(key) + '"' + (on ? ' checked' : '') + ' aria-label="' + esc(label) + '" />' +
        '<span class="switch-track"><span class="switch-thumb"></span></span>' +
      '</span>' +
    '</label>';
  }

  /** A fact on the record: the label small above, the value as the line. */
  function wcFact(ic, label, value, mark) {
    /* The mark is drawn in both places and CSS shows one: beside the value,
       or under it on a narrow phone, where beside it broke an email address
       mid-word to make room for "Verified". */
    var m = mark ? icon('i-tick') + esc(mark) : '';
    return '<div class="wc-row is-static">' +
      '<span class="wc-well">' + icon(ic) + '</span>' +
      '<span class="wc-b"><span class="wc-fl">' + esc(label) + '</span>' +
        '<span class="wc-fv">' + esc(value) + '</span>' +
        (m ? '<span class="wc-mark is-under" aria-hidden="true">' + m + '</span>' : '') + '</span>' +
      (m ? '<span class="wc-mark is-side">' + m + '</span>' : '') +
    '</div>';
  }

  function group(title, rows) {
    var body = rows.filter(Boolean).join('');
    if (!body) return '';
    return '<div class="group"><div class="group-title">' + esc(title) + '</div>' +
      '<div class="group-body">' + body + '</div></div>';
  }

  function rowBtn(ic, label, hint, attrs) {
    return '<button class="row" ' + (attrs || '') + '>' +
      '<span class="row-icon">' + icon(ic) + '</span>' +
      '<span class="row-body"><span class="row-label">' + esc(label) + '</span>' +
      (hint ? '<span class="row-hint">' + esc(hint) + '</span>' : '') + '</span>' +
      '<span class="row-chev">' + icon('i-down') + '</span>' +
    '</button>';
  }

  /* ══════════════════════════════════════════════════════════════════════
     PAYOUT ACCOUNT — where the worker's money lands
     ══════════════════════════════════════════════════════════════════════
     Three screens in one view, because they are one task:

       nothing set up   → explain, then "Add your bank account"
       the form         → pick bank, type the 10 digits, CONFIRM THE NAME
       set up           → what is on file, and how to change it

     The middle screen is the point of the whole feature. A ten-digit account
     number with one transposed digit is a valid account belonging to a
     stranger, and a transfer to it is gone for good. So nothing is saved
     until the worker has SEEN the real account holder's name — asked of the
     bank, not typed by them — and said yes, that is me.

     NOTHING ON THIS SCREEN SHOWS AN AMOUNT. It is about where money goes,
     never how much or how it is worked out (standing rule 3). Earnings live
     on their own screen, in USD.
     ══════════════════════════════════════════════════════════════════════ */
  function viewPayout() {
    var p = state.payout;
    var f = state.payoutForm;
    /* The shared pushed-screen header, so this owns the same gutter every
       other screen does. It was a bare flex row with no padding, which put the
       title hard against the left edge. */
    var h = '<div class="detail-head">' +
        '<button class="icon-btn" data-action="back" data-fallback="earnings" aria-label="Back">' +
          icon('i-back') + '</button>' +
        '<h1 class="h1" style="flex:1;min-width:0">Payout account</h1>' +
      '</div>' +
      '<div class="rule is-strong"></div>';

    if (!p) {
      if (state.payoutError) {
        return h + '<div class="empty">' +
          '<div class="empty-title">Could not load your payout account</div>' +
          '<p class="empty-text">' + esc(state.payoutError) + '</p>' +
          '<button class="btn btn-quiet btn-sm" style="margin-top:16px" data-retry-payout>Try again</button>' +
        '</div>';
      }
      return h + '<div class="skeleton skeleton-card"></div>';
    }

    // ── The form (adding or changing) ─────────────────────────────────────
    if (f && f.open) {
      h += '<div class="group"><div class="group-body" style="padding:16px 15px">';

      h += '<label class="field-label" for="pyBank">Your bank</label>';
      if (!state.banks) {
        h += '<div class="skeleton" style="height:44px;border-radius:10px"></div>';
      } else {
        h += '<select class="field" id="pyBank"><option value="">Choose your bank</option>' +
          state.banks.map(function (b) {
            return '<option value="' + esc(b.code) + '"' + (f.bankCode === b.code ? ' selected' : '') + '>' + esc(b.name) + '</option>';
          }).join('') + '</select>';
      }

      h += '<label class="field-label" for="pyAcct" style="margin-top:14px">Account number</label>' +
        '<input class="field" id="pyAcct" inputmode="numeric" autocomplete="off" maxlength="10" ' +
          'placeholder="10 digits" value="' + esc(f.accountNumber || '') + '" data-payout-acct />';

      if (f.error) h += '<p class="py-err">' + esc(f.error) + '</p>';

      // The confirmation. This is the safety step, so it does not look like a
      // detail — it looks like the decision it is.
      if (f.accountName) {
        h += '<div class="py-confirm">' +
          '<div class="py-confirm-label">This account belongs to</div>' +
          '<div class="py-confirm-name">' + esc(f.accountName) + '</div>' +
          (f.matchesYou
            ? '<div class="py-confirm-ok">' + icon('i-check') + ' Matches your name</div>'
            : '<div class="py-confirm-warn">This is not your name. That is fine for your own ' +
              'account under a different spelling, or a family account. We check it before ' +
              'your first payout.</div>') +
        '</div>';

        h += '<label class="field-label" for="pyPin" style="margin-top:14px">Enter your PIN to confirm</label>' +
          '<input class="field" id="pyPin" type="password" inputmode="numeric" autocomplete="off" ' +
            'maxlength="12" placeholder="Your worker PIN" data-payout-pin />' +
          '<p class="hint">We ask for your PIN because this decides where your money goes.</p>';
      }

      h += '<div style="display:flex;gap:10px;margin-top:16px">' +
        '<button class="btn btn-quiet" data-payout-cancel>Cancel</button>' +
        (f.accountName
          ? '<button class="btn btn-primary" style="flex:1" data-payout-save' + (f.busy ? ' disabled' : '') + '>' +
            (f.busy ? 'Saving…' : 'Save this account') + '</button>'
          : '<button class="btn btn-primary" style="flex:1" data-payout-check' + (f.busy ? ' disabled' : '') + '>' +
            (f.busy ? 'Checking…' : 'Check this account') + '</button>') +
      '</div>';

      h += '</div></div>';
      h += '<p class="hint" style="text-align:center">EBUTECH will never ask for your PIN.</p>';
      return h;
    }

    // ── Nothing set up yet ────────────────────────────────────────────────
    if (!p.isSetUp) {
      h += '<div class="py-intro">' +
        '<div class="py-intro-icon">' + icon('i-wallet') + '</div>' +
        '<div class="py-intro-title">Set up where you get paid</div>' +
        '<p class="py-intro-text">Add the bank account your payouts should go to. ' +
          'We check the account with your bank first, so your money never goes to the wrong place.</p>' +
      '</div>';
      h += '<button class="btn btn-primary btn-block" data-payout-open>Add your bank account</button>';
      h += '<p class="hint" style="text-align:center;margin-top:14px">' +
        'You can keep working before this is set up. Your earnings are already counting. ' +
        'They just cannot be sent until we know where to send them.</p>';
      return h;
    }

    // ── Set up ────────────────────────────────────────────────────────────
    var STATUS = {
      verified: ['Ready', 'var(--success)'],
      pending_review: ['Being checked', 'var(--gold-deep)'],
      on_hold: ['On hold', 'var(--gold-deep)'],
      rejected: ['Not accepted', 'var(--danger, #c62828)'],
      not_started: ['Not set up', 'var(--text-faint)'],
    };
    var st = STATUS[p.status] || STATUS.not_started;

    h += '<div class="py-card">' +
      '<div class="py-card-bank">' + esc(p.bankName || 'Bank') + '</div>' +
      '<div class="py-card-acct">&bull;&bull;&bull;&bull;&nbsp;&bull;&bull;&bull;&bull;&nbsp;&bull;&bull;&nbsp;' + esc(p.accountLast4 || '') + '</div>' +
      (p.accountName ? '<div class="py-card-name">' + esc(p.accountName) + '</div>' : '') +
      '<div class="py-card-status" style="color:' + st[1] + '">' + esc(st[0]) + '</div>' +
    '</div>';

    // A hold is explained, never silent. Being paid late without knowing why
    // is worse than the delay.
    if (p.holdUntil) {
      h += '<div class="notice">' +
        '<span class="notice-icon">' + icon('i-shield') + '</span>' +
        '<span class="notice-text">Payouts are paused until <strong>' + esc(fmtDateTime(p.holdUntil)) + '</strong> ' +
          'because these details changed recently. This protects you if someone else ever gets into your account. ' +
          'Nothing is lost. Your earnings are still counting.</span>' +
      '</div>';
    }
    if (p.status === 'pending_review') {
      h += '<div class="notice">' +
        '<span class="notice-icon">' + icon('i-shield') + '</span>' +
        '<span class="notice-text">The name on this account is different from yours, so someone at EBUTECH ' +
          'is checking it. You do not need to do anything.</span>' +
      '</div>';
    }

    h += '<button class="btn btn-quiet btn-block" style="margin-top:14px" data-payout-open>Change this account</button>';
    h += '<p class="hint" style="text-align:center;margin-top:14px">' +
      'Whenever this changes we email and text you, and pause payouts for 48 hours. ' +
      'If you ever get that message and it was not you, contact EBUTECH straight away.</p>';
    return h;
  }

  /* ── MY EBUTECH ID, the app's (src/components/IdCard.tsx) ──────────────
     THE OWNER'S REDESIGN: a professional, standard company ID that prints,
     and one line of words, not three paragraphs. The card is drawn in the
     proportions of a real one (CR80, 54 x 85.6 mm, portrait): the emblem and
     EBUTECH on a black band with the VERIFIED seal; the photograph square in a
     gold frame (on a credential it is evidence, never the circle a face is
     elsewhere); the name, the trade; Worker Number, area, issued, status; the
     verification code as the largest figure, because it is what the client
     checks at the door; and the black band again with where to check it.

     IT IS THE SAME IN BOTH THEMES, being an object rather than a page, and
     the print style (portal.css, @media print) prints only this card at its
     real size. Every size on it is a multiple of --u, one 320th of the card's
     width, so the screen and the paper are the same drawing. */
  function idIssued(w) {
    var d = new Date(w.createdAt || '');
    if (isNaN(d.getTime())) return '';
    try { return d.toLocaleDateString('en-NG', { month: 'short', year: 'numeric' }); } catch (e) { return ''; }
  }
  function idSite() {
    var links = (state.config && state.config.links) || {};
    var u = links.home || (state.config && state.config.origin) || location.origin;
    return String(u).replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
  }
  function idCardHtml(w) {
    /* BLACK AND GOLD, the brand's colours (the owner's second pass: the
       first card read generic). A black card with a fine gold frame inset all
       round; the emblem, EBUTECH and the tagline centred; the photograph in a
       gold frame with a gold tick; the name and the trade; Worker No., area,
       issued, three across; and the verification code in black on a curved
       panel of metallic gold at the foot, with the site to check it. */
    var photo = w.photoFullUrl || w.photoUrl || w.photoThumbUrl;
    var f = function (l, v) {
      return '<div class="idc-f"><div class="idc-l">' + l + '</div><div class="idc-v">' + (esc(v) || '&nbsp;') + '</div></div>';
    };
    return '<div class="idc" role="img" aria-label="' + esc('EBUTECH ID. ' + (w.fullName || '') + ', ' + (w.profession || '') +
        '. Worker Number ' + (w.workerNumber || '') + '. Verification code ' + (w.verificationCode || 'not issued')) + '">' +
      '<div class="idc-frame" aria-hidden="true"></div>' +
      '<div class="idc-brand"><img src="/images/logo36.png" alt="">' +
        '<div class="idc-wd">EBUTECH</div><div class="idc-tg">GLOBAL HUB INNOVATION</div></div>' +
      '<div class="idc-p">' +
        '<div class="idc-fr">' + (photo
          ? '<img class="idc-ph" src="' + esc(photo) + '" alt="">'
          : '<div class="idc-ph is-ini">' + esc(initials(w.fullName)) + '</div>') +
          '<span class="idc-tick">' + icon('i-tick') + '</span></div>' +
        '<div class="idc-n">' + esc((w.fullName || 'Professional').toUpperCase()) + '</div>' +
        '<div class="idc-r">' + esc((w.profession || 'Verified professional').toUpperCase()) + '</div>' +
        '<div class="idc-g">' + f('WORKER NO.', w.workerNumber || '') + (w.state ? f('AREA', w.state) : '') + f('ISSUED', idIssued(w)) + '</div>' +
      '</div>' +
      '<div class="idc-foot"><div class="idc-l">VERIFICATION CODE</div>' +
        '<div class="idc-cv">' + esc(w.verificationCode || 'Not issued') + '</div>' +
        '<div class="idc-site">' + esc(idSite()) + '</div></div>' +
    '</div>';
  }

  function viewId() {
    var w = state.worker || {};
    return '<div class="detail-head">' +
        '<button class="icon-btn" data-action="back" data-fallback="home" aria-label="Back">' +
          icon('i-back') + '</button>' +
        '<h1 class="h1" style="flex:1;min-width:0">My EBUTECH ID</h1>' +
      '</div>' +
      '<div class="idc-wrap">' + idCardHtml(w) + '</div>' +
      '<p class="idc-line">Show this card at the client’s door.</p>' +
      '<button class="more idc-print" data-action="print-id"><span>Print ID</span>' + icon('i-arrow') + '</button>';
  }

  // ── Render ───────────────────────────────────────────────────────────────

  /* ══════════════════════════════════════════════════════════════════════════
     ASK THE CLIENT FOR MONEY — one question per screen.
     ══════════════════════════════════════════════════════════════════════════

     A worker who arrives at a solar job and finds no inverter on the wall needs
     ₦180,000 of hardware before anything can start. They cannot buy a client's
     battery out of their own pocket, and the only route open to them was to
     telephone the client and ask for a transfer — the one act every client is
     warned never to perform.

     WHY THIS IS A FLOW AND NOT A FORM. The request carries a purpose, an
     itemised list, a figure and a written reason. All four on one screen is a
     wall of inputs on a phone, held in one hand, in somebody's compound, often
     with the client standing there. So: one question per screen, a visible
     back, and nothing sent until a review step that shows exactly what the
     client will see.

     The last screen matters most and is the easiest to skimp. It has to say
     which of two things happened — the client has it, or EBUTECH is checking
     it first — because a worker who thinks they have billed a client and then
     hears nothing stops using this and picks the phone back up.

     STATE LIVES IN `state.pay`, not in the DOM, because render() replaces #view
     wholesale on every background poll. Anything held in an input would be gone
     at the next tick. */

  var PAY_STEPS = ['purpose', 'items', 'amount', 'reason', 'review', 'done'];

  function payReset(jobId) {
    state.pay = {
      jobId: jobId,
      step: 'purpose',
      purpose: null,
      items: [],
      amount: '',
      reason: '',
      options: null,
      loading: true,
      error: null,
      sending: false,
      result: null,
    };
  }

  function paySpec() {
    var p = state.pay;
    if (!p || !p.options) return null;
    return (p.options.purposes || []).filter(function (x) {
      return x.purpose === p.purpose;
    })[0] || null;
  }

  /** The steps THIS request actually needs. Items only where items are. */
  function payPath() {
    var spec = paySpec();
    var out = ['purpose'];
    if (spec && spec.needsItems) out.push('items');
    out.push('amount');
    if (!spec || spec.reasonRequired) out.push('reason');
    out.push('review');
    return out;
  }

  function payStepIndex() {
    var path = payPath();
    var i = path.indexOf(state.pay.step);
    return i === -1 ? 0 : i;
  }

  function payAdvance(dir) {
    var path = payPath();
    var i = payStepIndex() + dir;
    if (i < 0) { go('job', state.pay.jobId); return; }
    if (i >= path.length) return;
    state.pay.step = path[i];
    state.pay.error = null;
    render();
    window.scrollTo(0, 0);
  }

  /** The figure the items add up to, where every line carries one. */
  function payItemsTotal() {
    var items = (state.pay && state.pay.items) || [];
    var withPrice = items.filter(function (i) { return Number(i.amount) > 0; });
    if (!withPrice.length || withPrice.length !== items.length) return null;
    return items.reduce(function (t, i) {
      return t + (Number(i.amount) * (Number(i.qty) || 1));
    }, 0);
  }

  function loadPayOptions() {
    var p = state.pay;
    if (!p) return Promise.resolve();
    return api('/api/worker/jobs/' + encodeURIComponent(p.jobId) + '/payment-purposes')
      .then(function (d) {
        if (!state.pay || state.pay.jobId !== p.jobId) return;
        state.pay.options = (d && d.data) || { purposes: [] };
        state.pay.loading = false;
      })
      .catch(function (err) {
        if (!state.pay || state.pay.jobId !== p.jobId) return;
        state.pay.loading = false;
        state.pay.error = err.message || 'Could not load this.';
      });
  }

  function payProgress() {
    var path = payPath();
    var n = path.length;
    var at = payStepIndex();
    return '<div class="payf-prog" role="progressbar" aria-valuemin="1" ' +
      'aria-valuemax="' + n + '" aria-valuenow="' + (at + 1) + '" ' +
      'aria-label="Step ' + (at + 1) + ' of ' + n + '">' +
      '<span class="payf-prog-bar" style="width:' + Math.round(((at + 1) / n) * 100) + '%"></span>' +
    '</div>';
  }

  function payHead(title, sub) {
    return '<div class="payf-top">' +
      '<button class="icon-btn" data-pay-back aria-label="Back">' + icon('i-back') + '</button>' +
    '</div>' +
    payProgress() +
    '<h1 class="payf-title">' + esc(title) + '</h1>' +
    (sub ? '<p class="payf-sub">' + esc(sub) + '</p>' : '');
  }

  function payError() {
    var p = state.pay;
    return p && p.error
      ? '<p class="payf-err" role="alert">' + esc(p.error) + '</p>'
      : '';
  }

  function viewPayRequest() {
    var p = state.pay;
    if (!p) return '<div class="payf"><div class="jdet-wait"><span class="status-spin"></span></div></div>';

    if (p.loading) {
      return '<div class="payf">' +
        '<div class="payf-top"><button class="icon-btn" data-pay-back aria-label="Back">' +
          icon('i-back') + '</button></div>' +
        '<div class="jdet-wait"><span class="status-spin"></span></div></div>';
    }

    if (p.error && !p.options) {
      return '<div class="payf">' +
        '<div class="payf-top"><button class="icon-btn" data-pay-back aria-label="Back">' +
          icon('i-back') + '</button></div>' +
        '<div class="empty"><div class="empty-title">Could not open this</div>' +
        '<p class="empty-text">' + esc(p.error) + '</p>' +
        '<button class="btn btn-quiet btn-auto" data-pay-back>Back to the job</button></div></div>';
    }

    /* ONE OPEN REQUEST AT A TIME (paymentRequestController openRequest /
       billOpen): with one waiting, or the bill out, there is no form, only
       what is waiting and the way to cancel it (the app's pay-request). */
    var po = p.options || {};
    if ((po.openRequest || po.billOpen) && p.step !== 'done') {
      var orq = po.openRequest;
      return '<div class="payf"><div class="payf-top"><button class="icon-btn" data-pay-back aria-label="Back">' + icon('i-back') + '</button></div>' +
        (orq
          ? '<h1 class="payf-title">' + esc(orq.status === 'pending_admin' ? 'EBUTECH is checking it' : 'Waiting for the client') + '</h1>' +
            '<p class="payf-sub">You can ask again once this is paid.</p>' +
            '<div class="payf-review"><div class="payf-rev-row"><span class="lbl">' + esc(orq.label || orq.purpose) + '</span>' +
              '<span class="val is-big">' + naira(orq.amount) + '</span></div></div>' +
            payError() +
            '<button class="btn payf-next" data-pay-done>Back to the job</button>' +
            '<button class="btn btn-ghost payf-next" data-pay-cancel="' + esc(orq.id) + '"' + (p.sending ? ' disabled' : '') + '>Cancel this request</button>'
          : '<h1 class="payf-title">The bill is with the client</h1>' +
            '<p class="payf-sub">You can ask for more once it is paid.</p>' +
            '<button class="btn payf-next" data-pay-done>Back to the job</button>') +
      '</div>';
    }

    var body = '';
    if (p.step === 'purpose') body = payStepPurpose();
    else if (p.step === 'items') body = payStepItems();
    else if (p.step === 'amount') body = payStepAmount();
    else if (p.step === 'reason') body = payStepReason();
    else if (p.step === 'review') body = payStepReview();
    else if (p.step === 'done') body = payStepDone();

    return '<div class="payf">' + body + '</div>';
  }

  function payStepPurpose() {
    var o = state.pay.options || {};
    var list = o.purposes || [];

    if (!list.length) {
      return '<div class="payf-top"><button class="icon-btn" data-pay-back aria-label="Back">' +
          icon('i-back') + '</button></div>' +
        '<div class="empty"><div class="empty-title">Nothing to ask for yet</div>' +
        '<p class="empty-text">Materials open once you have arrived.</p>' +
        '<button class="btn btn-quiet btn-auto" data-pay-back>Back to the job</button></div>';
    }

    /* The ceiling, said BEFORE a figure is typed. A worker who finds out after
       submitting that it went to a desk assumes the feature is broken. */
    return payHead('What is it for?', '') +
      '<div class="payf-opts">' +
        list.map(function (x) {
          var off = x.blocked;
          return '<button class="payf-opt' + (off ? ' is-off' : '') + '"' +
            (off ? ' disabled' : '') +
            ' data-pay-purpose="' + esc(x.purpose) + '">' +
            '<span class="payf-opt-t">' + esc(x.label) +
              (x.urgent ? '<span class="payf-tag">urgent</span>' : '') +
            '</span>' +
          '</button>';
        }).join('') +
      '</div>' + payError();
  }

  function payStepItems() {
    var items = state.pay.items || [];
    var total = payItemsTotal();

    return payHead('What are you buying?', 'The client sees this list.') +
      '<div class="payf-items">' +
        (items.length
          ? items.map(function (i, n) {
            return '<div class="payf-item">' +
              '<span class="payf-item-q">' + esc(String(i.qty || 1)) + '×</span>' +
              '<span class="payf-item-n">' + esc(i.name) + '</span>' +
              '<span class="payf-item-a">' + (Number(i.amount) > 0 ? naira(i.amount) : '-') + '</span>' +
              '<button class="payf-item-x" data-pay-item-del="' + n + '" ' +
                'aria-label="Remove ' + esc(i.name) + '">' + icon('i-close') + '</button>' +
            '</div>';
          }).join('')
          : '<p class="payf-empty">Nothing added yet.</p>') +
      '</div>' +
      '<div class="payf-add">' +
        '<input class="field payf-qty" id="payItemQty" type="number" min="1" step="1" ' +
          'value="1" inputmode="numeric" aria-label="How many" />' +
        '<input class="field payf-name" id="payItemName" type="text" ' +
          'placeholder="' + (p.jobId && jobRemote(p.jobId) ? 'e.g. Domain, 1 year' : 'e.g. 200Ah battery') + '" aria-label="What it is" />' +
        '<input class="field payf-amt" id="payItemAmount" type="text" ' +
          'inputmode="numeric" placeholder="₦ each" aria-label="Price each, if you know it" />' +
        '<button class="btn btn-quiet payf-additem" data-pay-item-add>Add</button>' +
      '</div>' +
      (total ? '<p class="payf-note">These add up to <strong>' + naira(total) + '</strong>.</p>' : '') +
      payError() +
      '<button class="btn payf-next" data-pay-next>Next</button>';
  }

  function payStepAmount() {
    var spec = paySpec() || {};
    var o = state.pay.options || {};
    var suggested = payItemsTotal();

    return payHead('How much?', '') +
      '<div class="payf-money">' +
        '<span class="payf-money-sym">₦</span>' +
        '<input class="payf-money-in" id="payAmount" type="text" inputmode="numeric" ' +
          'placeholder="0" value="' + esc(String(state.pay.amount || '')) + '" ' +
          'aria-label="Amount in naira" />' +
      '</div>' +
      (suggested
        ? '<button class="payf-chip" data-pay-use="' + suggested + '">Use ' + naira(suggested) + ' from your list</button>'
        : '') +
      (Number(o.goesToAdminAbove) > 0
        ? '<p class="payf-note">Over ' + naira(o.goesToAdminAbove) + ': EBUTECH checks it first.</p>'
        : '') +
      payError() +
      '<button class="btn payf-next" data-pay-next>Next</button>';
  }

  function payStepReason() {
    var spec = paySpec() || {};
    var second = spec.timesRaised > 0;
    return payHead(second ? 'Why another one?' : 'Why is it needed?', 'The client reads this.') +
      '<textarea class="field payf-text" id="payReason" rows="5" ' +
        'placeholder="' + esc(second
          ? 'e.g. Took the wall down and the old wiring behind it is perished'
          : 'e.g. Two days of work on the rewiring, as we agreed') + '" ' +
        'aria-label="Reason">' + esc(state.pay.reason || '') + '</textarea>' +
      payError() +
      '<button class="btn payf-next" data-pay-next>Next</button>';
  }

  function payStepReview() {
    var spec = paySpec() || {};
    var p = state.pay;
    var items = p.items || [];
    var o = p.options || {};
    var overCeiling = Number(o.goesToAdminAbove) > 0
      && Number(p.amount) > Number(o.goesToAdminAbove);

    return payHead('Check and send', '') +
      '<div class="payf-review">' +
        '<div class="payf-rev-row"><span class="lbl">What for</span>' +
          '<span class="val">' + esc(spec.label || p.purpose) + '</span></div>' +
        '<div class="payf-rev-row"><span class="lbl">Amount</span>' +
          '<span class="val is-big">' + naira(p.amount) + '</span></div>' +
        (items.length
          ? '<div class="payf-rev-items">' +
            items.map(function (i) {
              return '<div class="payf-rev-item"><span>' +
                (Number(i.qty) > 1 ? esc(String(i.qty)) + '× ' : '') + esc(i.name) +
                '</span><span>' + (Number(i.amount) > 0 ? naira(i.amount) : '') + '</span></div>';
            }).join('') + '</div>'
          : '') +
        (p.reason
          ? '<div class="payf-rev-why"><span class="lbl">Why</span>' +
            '<p>' + esc(p.reason) + '</p></div>'
          : '') +
      '</div>' +
      /* Rule 3, at the moment it matters most. */
      '<p class="payf-note">' + (overCeiling ? 'EBUTECH checks this first. ' : '') + 'The client pays EBUTECH. Never take cash.</p>' +
      payError() +
      '<button class="btn payf-next" data-pay-send' + (p.sending ? ' disabled' : '') + '>' +
        (p.sending ? 'Sending' : (overCeiling ? 'Send to EBUTECH' : 'Send to the client')) + '</button>';
  }

  function payStepDone() {
    var r = (state.pay && state.pay.result) || {};
    var toDesk = !r.sentToClient;
    return '<div class="payf-done">' +
      '<div class="payf-done-ic' + (toDesk ? ' is-wait' : '') + '">' +
        icon(toDesk ? 'i-clock' : 'i-check') + '</div>' +
      '<h1 class="payf-title">' +
        (toDesk ? 'With EBUTECH' : 'Sent to the client') + '</h1>' +
      '<p class="payf-sub">' + esc(toDesk ? 'You will be told what is decided.' : 'You will be told when they pay.') + '</p>' +
      '<button class="btn" data-pay-done>Back to the job</button>' +
    '</div>';
  }

  function sendPayRequest() {
    var p = state.pay;
    if (!p || p.sending) return;
    var amount = Number(String(p.amount).replace(/[^\d]/g, ''));
    if (!(amount > 0)) { p.step = 'amount'; p.error = 'Enter the amount first.'; render(); return; }

    p.sending = true;
    p.error = null;
    render();

    api('/api/worker/jobs/' + encodeURIComponent(p.jobId) + '/payment-requests', 'POST', {
      purpose: p.purpose,
      amount: amount,
      reason: p.reason || undefined,
      items: (p.items || []).length ? p.items : undefined,
    }).then(function (d) {
      if (!state.pay || state.pay.jobId !== p.jobId) return;
      state.pay.sending = false;
      state.pay.result = {
        message: (d && d.message) || '',
        sentToClient: !!(d && d.data && d.data.sentToClient),
      };
      state.pay.step = 'done';
      /* The job is refetched QUIETLY — no spinner, because the worker is
         looking at a confirmation screen, not at the job. It means they land
         back on a screen that already shows the request rather than one that
         looks unchanged. */
      refreshJobQuietly(p.jobId);
      render();
      window.scrollTo(0, 0);
    }).catch(function (err) {
      if (!state.pay || state.pay.jobId !== p.jobId) return;
      state.pay.sending = false;
      state.pay.error = err.message || 'Could not send that.';
      if (err.code === 'request_open' || err.code === 'bill_open') {
        state.pay.step = 'purpose';
        loadPayOptions().then(render);
      }
      render();
    });
  }

  /* Cancel the request that is waiting, so a new one (or the bill) can go. */
  function cancelPayRequest(reqId) {
    var p = state.pay;
    if (!p || p.sending) return;
    sheet({ title: 'Cancel this request?', text: 'The client will no longer be asked to pay it.', confirm: 'Cancel it', danger: true })
      .then(function (ok) {
        if (ok === null) return;
        p.sending = true; p.error = null; render();
        api('/api/worker/jobs/' + encodeURIComponent(p.jobId) + '/payment-requests/' + encodeURIComponent(reqId) + '/cancel', 'POST')
          .then(function () {
            p.sending = false;
            p.step = 'purpose'; p.purpose = null; p.items = []; p.amount = ''; p.reason = '';
            refreshJobQuietly(p.jobId);
            return loadPayOptions();
          }, function (err) { p.sending = false; p.error = err.message || 'Could not cancel it.'; })
          .then(render);
      });
  }

  /* ══════════════════════════════════════════════════════════════════════════
     "This job is smaller than the trip to it" — the capped adjustment.
     Two screens, because it is two questions and a cap to explain.
     ══════════════════════════════════════════════════════════════════════════ */

  function adjReset(jobId) {
    state.adj = { jobId: jobId, step: 'amount', amount: '', reason: '', sending: false, error: null, done: false };
  }

  function viewAdjust() {
    var a = state.adj;
    if (!a) return '<div class="payf"><div class="jdet-wait"><span class="status-spin"></span></div></div>';

    if (a.done) {
      return '<div class="payf"><div class="payf-done">' +
        '<div class="payf-done-ic is-wait">' + icon('i-clock') + '</div>' +
        '<h1 class="payf-title">Sent to the client</h1>' +
        '<p class="payf-sub">Wait for them to accept before you set off. They are deciding on ' +
          'your reason, so nothing happens until they answer.</p>' +
        '<button class="btn" data-adj-done>Back to the job</button>' +
      '</div></div>';
    }

    var head = '<div class="payf-top">' +
        '<button class="icon-btn" data-adj-back aria-label="Back">' + icon('i-back') + '</button>' +
      '</div>';

    if (a.step === 'amount') {
      return '<div class="payf">' + head +
        '<h1 class="payf-title">How much more does this job need?</h1>' +
        '<p class="payf-sub">Up to ₦10,000. The client decides, and you do not set off until ' +
          'they have.</p>' +
        '<div class="payf-money">' +
          '<span class="payf-money-sym">₦</span>' +
          '<input class="payf-money-in" id="adjAmount" type="text" inputmode="numeric" ' +
            'placeholder="0" value="' + esc(String(a.amount || '')) + '" ' +
            'aria-label="Amount in naira" />' +
        '</div>' +
        '<div class="payf-chips">' +
          [1000, 2000, 3000, 5000].map(function (n) {
            return '<button class="payf-chip" data-adj-use="' + n + '">' + naira(n) + '</button>';
          }).join('') +
        '</div>' +
        (a.error ? '<p class="payf-err" role="alert">' + esc(a.error) + '</p>' : '') +
        '<button class="btn payf-next" data-adj-next>Continue</button>' +
      '</div>';
    }

    return '<div class="payf">' + head +
      '<h1 class="payf-title">Why?</h1>' +
      '<p class="payf-sub">The client reads this, and it is the only thing they are deciding on. ' +
        'Be specific. "40 minutes out for one socket" works; "small job" does not.</p>' +
      '<textarea class="field payf-text" id="adjReason" rows="4" ' +
        'placeholder="e.g. This is 40 minutes away and the job is one socket" ' +
        'aria-label="Reason">' + esc(a.reason || '') + '</textarea>' +
      (a.error ? '<p class="payf-err" role="alert">' + esc(a.error) + '</p>' : '') +
      '<button class="btn payf-next" data-adj-send' + (a.sending ? ' disabled' : '') + '>' +
        (a.sending ? 'Sending…' : 'Ask the client') + '</button>' +
      '<p class="payf-note">You can only ask once on a job. If they say no, the original price ' +
        'stands and you can still take it, or decline it and we will find somebody else.</p>' +
    '</div>';
  }

  function cancelPaymentRequest(requestId, jobId) {
    if (!requestId || !jobId) return;
    sheet({
      title: 'Withdraw this request?',
      text: 'The client will no longer be asked to pay it. You can send a new one.',
      confirm: 'Withdraw it', danger: true,
    }).then(function (yes) {
      if (yes === null) return;
      api('/api/worker/jobs/' + encodeURIComponent(jobId) + '/payment-requests/'
        + encodeURIComponent(requestId) + '/cancel', 'POST')
        .then(function () {
          toast('Withdrawn.');
          return refreshJobQuietly(jobId);
        })
        .then(render)
        .catch(function (err) { toast(err.message || 'Could not withdraw that.', 'bad'); });
    });
  }

  /* ── WHAT HAS BEEN ASKED FOR, ON THE JOB ITSELF ───────────────────────────
     A worker who sends a request and then sees nothing on the job assumes the
     channel does not work and telephones the client — which is the behaviour
     this whole feature replaces. So the state of every request lives here, on
     the screen they are already looking at, not only in a push they may have
     missed.

     No checkout link, deliberately: the server withholds it from the worker's
     payload. They can see that EBUTECH asked, which is what lets them stop
     chasing; a link is a way to chase. */
  function moneyAsked(j) {
    var reqs = (j.paymentRequests || []);
    var adj = j.priceAdjustment;
    if (!reqs.length && !adj) return '';

    var STATUS = {
      pending_admin: ['With EBUTECH', 'is-wait'],
      awaiting_payment: ['Waiting for the client', 'is-wait'],
      paid: ['Paid', 'is-ok'],
      rejected: ['Not approved', 'is-no'],
    };

    var h = '<div class="sec"><span class="eyebrow">Money asked for</span></div>';

    if (adj && adj.status) {
      var aLabel = adj.status === 'proposed' ? 'Waiting for the client'
        : adj.status === 'accepted' ? 'Client agreed' : 'Client said no';
      var aCls = adj.status === 'proposed' ? 'is-wait'
        : adj.status === 'accepted' ? 'is-ok' : 'is-no';
      h += '<div class="req">' +
        '<div class="req-top"><span class="req-what">Added to the price</span>' +
          '<span class="req-amt">' + naira(adj.amount) + '</span></div>' +
        '<div class="req-foot"><span class="req-st ' + aCls + '">' + esc(aLabel) + '</span></div>' +
        (adj.reason ? '<p class="req-why">' + esc(adj.reason) + '</p>' : '') +
        (adj.status === 'proposed'
          ? '<p class="req-note">Do not set off until they answer.</p>' : '') +
      '</div>';
    }

    h += reqs.map(function (r) {
      var st = STATUS[r.status] || [r.status, ''];
      return '<div class="req">' +
        '<div class="req-top">' +
          '<span class="req-what">' + esc(r.label || r.purpose) + '</span>' +
          '<span class="req-amt">' + naira(r.amount) + '</span>' +
        '</div>' +
        '<div class="req-foot">' +
          '<span class="req-st ' + st[1] + '">' + esc(st[0]) + '</span>' +
          (r.status === 'awaiting_payment' || r.status === 'pending_admin'
            ? '<button class="req-x" data-req-cancel="' + esc(r.id) + '" ' +
              'data-job-id="' + esc(j.id) + '">Withdraw</button>'
            : '') +
        '</div>' +
        ((r.items || []).length
          ? '<div class="req-items">' + r.items.map(function (i) {
            return '<span>' + (Number(i.qty) > 1 ? esc(String(i.qty)) + '× ' : '') +
              esc(i.name) + '</span>';
          }).join('') + '</div>'
          : '') +
        (r.reason ? '<p class="req-why">' + esc(r.reason) + '</p>' : '') +
        (r.reviewNote ? '<p class="req-note">EBUTECH: ' + esc(r.reviewNote) + '</p>' : '') +
        (r.blocksWork && r.status !== 'paid'
          ? '<p class="req-note">Work starts once this is paid.</p>' : '') +
      '</div>';
    }).join('');

    return h;
  }

  /** The two buttons that start the flows, where the stage allows them. */
  function moneyActions(j) {
    var out = '';
    /* ASK ABOUT THE PRICE only at `assigned`, and only once. After setting off
       the client has already agreed to travel on a figure. */
    if (j.stage === 'assigned' && !(j.priceAdjustment && j.priceAdjustment.status)) {
      out += '<button class="btn btn-quiet" data-adj-start="' + esc(j.id) + '">' +
        'This job is too small for the trip</button>';
    }
    /* REQUEST A PAYMENT from `arrived` onward — the server decides exactly
       what applies, and the flow's first screen asks it. Offering the button
       on a job nobody has reached yet would open a flow with nothing in it. */
    return out ? '<div class="job-actions jdet-act">' + out + '</div>' : '';
  }

  function sendAdjustment() {
    var a = state.adj;
    if (!a || a.sending) return;
    var amount = Number(String(a.amount).replace(/[^\d]/g, ''));
    if (!(amount > 0)) { a.step = 'amount'; a.error = 'Enter the amount first.'; render(); return; }

    a.sending = true;
    a.error = null;
    render();

    api('/api/worker/jobs/' + encodeURIComponent(a.jobId) + '/adjustment', 'POST', {
      amount: amount, reason: a.reason,
    }).then(function () {
      if (!state.adj || state.adj.jobId !== a.jobId) return;
      state.adj.sending = false;
      state.adj.done = true;
      refreshJobQuietly(a.jobId);
      render();
      window.scrollTo(0, 0);
    }).catch(function (err) {
      if (!state.adj || state.adj.jobId !== a.jobId) return;
      state.adj.sending = false;
      state.adj.error = err.message || 'Could not send that.';
      /* Back to the amount screen when the amount is what was wrong, so the
         fix is on the screen the message is about. */
      if (/most you can add|amount/i.test(state.adj.error)) state.adj.step = 'amount';
      render();
    });
  }

  /* ── EBUTECH Support ───────────────────────────────────────────────────────
   *
   * The professional's EBUTECH Support: the client account's screens
   * (account-page.js, "EBUTECH Support") with the worker's API, topics and
   * quick replies. It replaces the WhatsApp row that used to be the only way
   * to reach the team (docs/SUPPORT-PLAN.md).
   *
   *   #/support            the Help Center: what you are asking about, the
   *                        chat, and the help topics as tiles (search on top)
   *   #/support-topic/<c>  one topic's questions, each a tap to open
   *   #/support-chat/<id>  a conversation; `new` starts one
   *
   * THE ANSWERS COME FROM THE SERVER (GET /api/support/articles), the same
   * ones the app and the assistant use, so a fact is edited in one place.
   * The search is the server's own scoring (utils/supportKnowledge), copied
   * below so it runs as you type without a request per key.
   *
   * THE CHAT IS POLLED, like EBUCHAT: every 2 seconds while the assistant is
   * typing, every 6 while the screen is open, never while you are typing.
   */
  var SUPPORT = '/api/worker/me/support';
  /* The account page's api(method, url, body), on this portal's api(url, method, body). */
  function sapi(method, url, body) { return api(url, method, body); }
  /* The support chat scrolls the PAGE (its composer is sticky), not a pane
     like EBUCHAT's, so it has its own way to the newest message. */
  function supScrollEnd() {
    requestAnimationFrame(function () { window.scrollTo(0, document.documentElement.scrollHeight); });
  }
  var SUP_TOPICS = [
    { key: 'jobs', title: 'Jobs and arrival', icon: 'i-jobs' },
    { key: 'earnings', title: 'Earnings and payouts', icon: 'i-wallet' },
    { key: 'account', title: 'Your account', icon: 'i-person' },
    { key: 'safety', title: 'Safety', icon: 'i-shield' },
  ];
  var SUP_WELCOME_CHIPS = ['When do I get paid?', 'How do I get jobs?', 'How do I change my payout account?', 'Ask a team member'];

  /* utils/supportKnowledge.searchArticles, word for word in ES5. */
  /** `badge`: markup after the title (the gold tick on a Support chat). */
  function subHead(title, sub, back, badge) {
    return '<div class="detail-head">' +
      '<button class="icon-btn" data-action="back" data-fallback="' + esc(back || 'settings') + '" aria-label="Back">' + icon('i-back') + '</button>' +
      '<div style="flex:1;min-width:0"><h1 class="h1' + (badge ? ' h1-badged' : '') + '">' + esc(title) + (badge || '') + '</h1>' +
      (sub ? '<div class="small faint">' + esc(sub) + '</div>' : '') + '</div></div>';
  }
  function errorBlock(msg, attrs) {
    return '<div class="empty"><div class="empty-title">Could not load this</div><p class="empty-text">' + esc(msg) + '</p>' +
      '<button class="btn btn-quiet btn-sm" style="margin-top:16px" ' + attrs + '>Try again</button></div>';
  }

  var SUP_STOP = ('a|an|and|are|as|at|be|but|by|can|could|did|do|does|for|from|get|got|has|have|how|i|if|in|is|it|its|me|my|no|not|of|on|or|our|so|than|that|the|their|them|then|there|they|this|to|up|us|was|we|what|when|where|which|who|why|will|with|would|you|your|im|ive|dont|cant|please|hi|hello|hey|thanks|thank|pls|abeg|sir|ma').split('|');
  function supTokens(text) {
    return String(text || '').toLowerCase().replace(/[^a-z0-9₦\s]/g, ' ').split(/\s+/)
      .filter(function (w) { return w && w.length > 1 && SUP_STOP.indexOf(w) === -1; })
      .map(function (w) { return w.replace(/(ing|ed|es|s)$/, function (s) { return w.length - s.length >= 3 ? '' : s; }); });
  }
  function supSearch(articles, query) {
    var q = supTokens(query);
    if (!q.length) return [];
    var phrase = String(query || '').toLowerCase().trim();
    var out = [];
    (articles || []).forEach(function (a) {
      var qs = supTokens(a.question), ks = supTokens((a.keywords || []).join(' ')), as = supTokens(a.answer);
      var score = 0, covered = 0;
      q.forEach(function (w) {
        if (qs.indexOf(w) !== -1) score += 3;
        else if (ks.indexOf(w) !== -1) score += 2;
        else if (as.indexOf(w) !== -1) score += 1;
        if (qs.indexOf(w) !== -1 || ks.indexOf(w) !== -1 || as.indexOf(w) !== -1) covered += 1;
      });
      if (phrase.length > 6 && String(a.question || '').toLowerCase().indexOf(phrase) !== -1) score += 6;
      score *= 0.5 + (covered / q.length) / 2;
      if (score >= 2) out.push({ a: a, score: score });
    });
    return out.sort(function (x, y) { return y.score - x.score; }).slice(0, 6).map(function (r) { return r.a; });
  }

  /* Entering EBUTECH Support: the EBUTECH loader over the page, "Opening
     EBUTECH Support" with the building dots, for SUPPORT_HOLD_MS (the app's
     SupportHome and the account page do the same). Moving between the Help
     Center, a topic and a chat does not show it again. */
  var SUPPORT_HOLD_MS = 2000;
  function supportEntering() { state.support.entering = Date.now(); }

  /* THE OWNER'S TWO TIERS, the app's src/components/PageCover.tsx: the
     EBUTECH loader over a page that matters, held on every arrival.
       2.6 s  the ID, Earnings, the payout account (who they are, their money)
       1.2 s  a job, the profile, Change PIN
     The page renders and loads underneath; a refresh or a poll does not
     bring the cover back, only arriving does. */
  var PAGE_HOLD = {
    id: [2600, 'Opening your EBUTECH ID'],
    earnings: [2600, 'Loading your earnings'],
    payout: [2600, 'Opening your payout account'],
    job: [1200, 'Opening the job'],
    profile: [1200, 'Opening your profile'],
    account: [1200, 'Opening your profile'],
    'change-pin': [1200, 'Opening Change PIN'],
  };
  function armCover(view) {
    var c = PAGE_HOLD[view];
    if (!c) { state.cover = null; return; }
    var at = Date.now();
    state.cover = { view: view, at: at, label: c[1] };
    setTimeout(function () {
      if (!state.cover || state.cover.at !== at) return;
      state.cover = null;
      render();
    }, c[0]);
  }
  function pageCoverHtml(label) {
    return '<div class="ld-cover" role="status" aria-live="polite">' + ebuLoader(80) +
      '<div class="pc-title">' + esc(label) + '<span class="pc-dots" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span></div></div>';
  }
  /* The EBUTECH loader, the account page's ebuLoader() (portal.css .ebu-loader). */
  var EBU_WAVE = 'M0 8 C10 2 20 2 30 8 S50 14 60 8 S80 2 90 8 S110 14 120 8 V60 H0 Z';
  function ebuLoader(size) {
    var w = function (cls) {
      return '<svg class="ebu-w ' + cls + '" viewBox="0 0 120 60" preserveAspectRatio="none" aria-hidden="true">' +
        '<path d="' + EBU_WAVE + '"/></svg>';
    };
    return '<span class="ebu-loader" role="progressbar" aria-label="Loading" style="--s:' + (size || 64) + 'px">' +
      '<span class="ebu-lv">' + w('is-back') + w('is-front') + '</span></span>';
  }

  function loadSupportMeta() {
    return sapi('GET', '/api/support/meta').then(function (d) { state.support.meta = (d && d.data) || null; }).catch(function () {});
  }
  function loadSupportArticles() {
    if (state.support.articles) return Promise.resolve();
    return sapi('GET', '/api/support/articles?audience=worker')
      .then(function (d) { state.support.articles = (d && d.data) || []; state.support.articlesError = null; })
      .catch(function (err) { state.support.articlesError = err.message; });
  }
  function loadSupportConvs() {
    return sapi('GET', SUPPORT + '/conversations')
      .then(function (d) {
        state.support.convs = (d && d.data && d.data.conversations) || [];
        state.support.unread = (d && d.data && d.data.unread) || 0;
        state.support.convsError = null;
      })
      .catch(function (err) { state.support.convsError = err.message; });
  }
  function loadSupportChat(id) {
    if (!id || id === 'new') return Promise.resolve();
    var cur = state.support.chat && state.support.chat.id === id ? state.support.chat : null;
    var last = cur && cur.messages.length ? cur.messages[cur.messages.length - 1].createdAt : null;
    return sapi('GET', SUPPORT + '/conversations/' + encodeURIComponent(id) + '/messages' + (last ? '?after=' + encodeURIComponent(last) : ''))
      .then(function (d) {
        var data = (d && d.data) || {};
        var msgs = cur ? cur.messages.concat(data.messages || []) : (data.messages || []);
        state.support.chat = { id: id, conversation: data.conversation, messages: msgs };
        state.support.chatError = null;
        if (data.conversation && data.conversation.unread) {
          sapi('POST', SUPPORT + '/conversations/' + encodeURIComponent(id) + '/read').catch(function () {});
        }
      })
      .catch(function (err) { state.support.chatError = err.message; });
  }
  function stopSupportPoll() { if (state.support.timer) { clearTimeout(state.support.timer); state.support.timer = null; } }
  function startSupportPoll(id) {
    stopSupportPoll();
    var c = state.support.chat;
    var typing = c && c.conversation && c.conversation.typing;
    state.support.timer = setTimeout(function () {
      if (state.view !== 'support-chat' || state.param !== id) return;
      var box = document.getElementById('supBox');
      if (box && box.value.trim()) { startSupportPoll(id); return; }
      var before = c ? c.messages.length : 0;
      loadSupportChat(id).then(function () {
        var now = state.support.chat;
        if (!now || now.messages.length !== before || (now.conversation && now.conversation.typing) !== typing) { render(); supScrollEnd(); }
        startSupportPoll(id);
      });
    }, typing ? 2000 : 6000);
  }

  /** What the person most likely needs help with: their newest order or booking. */
  /** Workers start from the topics; there is no order or booking card. */
  function supContextCandidate() { return null; }

  function viewSupport() {
    var s = state.support;
    var c = state.worker || {};
    var first = String(c.fullName || '').trim().split(/\s+/)[0];
    var meta = s.meta || {};
    var open = (s.convs || []).filter(function (x) { return x.status === 'open'; });
    var latest = (s.convs || [])[0] || null;
    var ctx = supContextCandidate();
    var h = subHead('EBUTECH Support', '', 'home');
    if (s.entering) {
      h += '<div class="ld-cover" role="status" aria-live="polite">' + ebuLoader(80) +
        '<div class="pc-title">Opening EBUTECH Support<span class="pc-dots" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span></div></div>';
    }

    h += '<div class="spt-hero">' +
      '<h2 class="spt-hi">' + esc(first ? 'Hi ' + first + ', how can we help?' : 'How can we help?') + '</h2>' +
      '<label class="spt-search">' + icon('i-search') +
        '<input id="supQ" type="search" autocomplete="off" placeholder="Search for help" value="' + esc(s.q || '') + '" aria-label="Search for help" />' +
      '</label>' +
    '</div>';

    h += '<div id="supResults">' + supResultsHtml() + '</div>';

    h += '<div id="supHome"' + (s.q && s.q.trim() ? ' hidden' : '') + '>';
    if (ctx) {
      h += '<div class="spt-sec"><div class="eyebrow">Get help with</div>' +
        '<button class="spt-ctx" data-sup-ctx="' + esc(ctx.kind + ':' + ctx.ref) + '">' +
          '<span class="spt-ctx-ic">' + icon(ctx.kind === 'order' ? 'i-box' : 'i-calendar') + '</span>' +
          '<span class="spt-ctx-b"><span class="spt-ctx-t">' + esc(ctx.title) + '</span>' +
          '<span class="spt-ctx-s">' + esc(ctx.ref + (ctx.status ? ' · ' + ctx.status : '')) + '</span></span>' +
          icon('i-chev', 'spt-chev') +
        '</button></div>';
    }

    var unread = latest && latest.unread ? latest.unread : 0;
    h += '<div class="spt-sec">' +
      '<button class="spt-chat" data-sup-chat="' + esc(latest && latest.status === 'open' ? latest.id : 'new') + '">' +
        '<span class="spt-mark">' + icon('i-chat') + '</span>' +
        '<span class="spt-chat-b"><span class="spt-chat-t">Chat with EBUTECH' + P.tick() + '</span>' +
        '<span class="spt-chat-s">' + esc(latest && latest.status === 'open' && latest.lastPreview
          ? latest.lastPreview : (meta.line || 'Our assistant answers first. Ask for a team member any time.')) + '</span></span>' +
        (unread ? '<span class="spt-badge">' + unread + '</span>' : icon('i-chev', 'spt-chev')) +
      '</button>' +
      // The hours line goes under the card once the card shows the last message instead.
      (latest && latest.status === 'open' && latest.lastPreview && meta.line ? '<p class="spt-line">' + esc(meta.line) + '</p>' : '') +
    '</div>';

    h += '<div class="spt-sec"><div class="eyebrow">Browse help topics</div><div class="spt-tiles">' +
      SUP_TOPICS.map(function (t) {
        return '<button class="spt-tile' + '' + '" data-sup-open-topic="' + esc(t.key) + '">' +
          '<span class="spt-tile-ic">' + icon(t.icon) + '</span><span class="spt-tile-t">' + esc(t.title) + '</span></button>';
      }).join('') + '</div></div>';

    if ((s.convs || []).length > 1 || (latest && latest.status !== 'open')) {
      h += '<div class="spt-sec"><div class="eyebrow">Your conversations</div><div class="spt-convs">' +
        s.convs.slice(0, 6).map(function (x) {
          return '<button class="spt-conv" data-sup-chat="' + esc(x.id) + '">' +
            '<span class="spt-conv-b"><span class="spt-conv-t">' + esc(x.context ? x.context.ref : supTopicWord(x.topic)) + '</span>' +
            '<span class="spt-conv-s">' + esc(x.lastPreview || '') + '</span></span>' +
            '<span class="spt-conv-r"><span class="spt-conv-time">' + esc(P.shortWhen(x.lastMessageAt)) + '</span>' +
            (x.unread ? '<span class="spt-badge">' + x.unread + '</span>' : (x.status === 'resolved' ? '<span class="spt-done">Resolved</span>' : '')) +
            '</span></button>';
        }).join('') + '</div></div>';
    }
    h += '<p class="spt-safe">EBUTECH never asks for your card details, PIN or password.</p>';
    h += '</div>';
    return h;
  }

  function supTopicWord(t) {
    return { booking: 'A booking', payment: 'Payments', shop: 'An order', account: 'Account', safety: 'Safety', other: 'Chat with EBUTECH' }[t] || 'Chat with EBUTECH';
  }

  function supAnswerHtml(a, i) {
    return '<details class="faq spt-faq" id="supA-' + esc(a.slug || i) + '">' +
      '<summary class="faq-q">' + esc(a.question) + '<span class="faq-chev">' + icon('i-chev') + '</span></summary>' +
      '<div class="faq-a">' + esc(a.answer) + '</div></details>';
  }

  function supResultsHtml() {
    var s = state.support;
    var q = String(s.q || '').trim();
    if (!q) return '';
    var hits = supSearch(s.articles, q);
    return '<div class="spt-sec"><div class="eyebrow">' + (hits.length ? 'Answers' : 'No answer found') + '</div>' +
      (hits.length ? '<div class="spt-faqs">' + hits.map(supAnswerHtml).join('') + '</div>' : '') +
      '<button class="spt-ask" data-sup-ask="1">' + icon('i-chat') + '<span>Ask EBUTECH: ' + esc(q.length > 40 ? q.slice(0, 40) + '…' : q) + '</span></button></div>';
  }
  function paintSupportResults() {
    var box = document.getElementById('supResults');
    var home = document.getElementById('supHome');
    if (box) box.innerHTML = supResultsHtml();
    if (home) home.hidden = !!String(state.support.q || '').trim();
  }

  function viewSupportTopic() {
    var t = SUP_TOPICS.filter(function (x) { return x.key === state.param; })[0] || SUP_TOPICS[0];
    var s = state.support;
    var h = subHead(t.title, '', 'support');
    if (!s.articles && !s.articlesError) return h + '<div class="skeleton skeleton-card" style="margin:16px var(--sp-wrap-x)"></div><div class="skeleton skeleton-card" style="margin:0 var(--sp-wrap-x)"></div>';
    if (s.articlesError && !s.articles) return h + errorBlock(s.articlesError, 'data-sup-open-topic="' + esc(t.key) + '"');
    var rows = s.articles.filter(function (a) { return a.category === t.key; });
    h += '<div class="spt-faqs spt-pad">' + (rows.map(supAnswerHtml).join('') || '<p class="hint">Nothing here yet.</p>') + '</div>';
    h += '<div class="spt-pad"><button class="spt-ask" data-sup-chat="new" data-sup-topic="' + esc(t.key) + '">' + icon('i-chat') + '<span>Still need help? Chat with EBUTECH</span></button></div>';
    return h;
  }

  function supBubble(m) {
    var who = m.from === 'agent' ? (m.name ? m.name + ' · EBUTECH' : 'EBUTECH') : m.from === 'ai' ? 'EBUTECH Assistant' : '';
    var arts = (m.articles || []).map(function (a) {
      return '<details class="spt-card"><summary>' + esc(a.question) + icon('i-chev', 'spt-chev') + '</summary><p>' + esc(a.answer) + '</p></details>';
    }).join('');
    var last = state.support.chat && state.support.chat.messages[state.support.chat.messages.length - 1];
    var chips = m === last && (m.actions || []).length
      ? '<div class="spt-chips">' + m.actions.map(function (x) { return '<button class="spt-chip" data-sup-chip="' + esc(x) + '">' + esc(x) + '</button>'; }).join('') + '</div>' : '';
    return '<div class="spt-msg is-' + esc(m.from) + '">' +
      (who ? '<span class="spt-who">' + (m.from === 'ai' ? icon('i-spark') : '') + esc(who) + P.tick() + '</span>' : '') +
      '<div class="spt-bubble">' + esc(m.body || '').replace(/\n/g, '<br>') + arts + '</div>' +
      (m.redacted ? '<span class="spt-red">For your safety we removed a card number or PIN.</span>' : '') +
      chips + '</div>';
  }

  function viewSupportChat() {
    var s = state.support;
    var id = state.param;
    var c = id !== 'new' && s.chat && s.chat.id === id ? s.chat : null;
    var conv = c && c.conversation;
    var first = String((state.worker || {}).fullName || '').trim().split(/\s+/)[0];
    var meta = s.meta || {};
    /* The header names WHO IS ANSWERING, not the department: the assistant,
       the person who took over, or Support while it waits for one. With the
       top bar and tabs gone (portal-chrome.js) it is the only chrome left. */
    var title = !conv || conv.with === 'assistant' ? 'EBUTECH Assistant'
      : conv.with === 'team' ? (conv.agentName ? conv.agentName + ', EBUTECH' : 'EBUTECH team')
      : 'EBUTECH Support';
    var status = !conv || conv.with === 'assistant' ? 'Ask for a team member any time.'
      : conv.with === 'team' ? 'Here to help you.'
      : 'Waiting for a team member. ' + (meta.line || '');
    var h = '<div class="spt-chat-wrap">' + subHead(title, status, 'support', P.tick());
    h += '<div class="spt-thread" id="supThread">';
    if (id !== 'new' && !c && !s.chatError) h += '<div class="skeleton skeleton-card"></div>';
    else if (s.chatError && !c) h += errorBlock(s.chatError, 'data-sup-chat="' + esc(id) + '"');
    else {
      // The welcome is drawn, not stored: the first thing on a new chat.
      h += '<div class="spt-msg is-ai"><span class="spt-who">' + icon('i-spark') + 'EBUTECH Assistant' + P.tick() + '</span>' +
        '<div class="spt-bubble">' + esc((first ? 'Hi ' + first + '. ' : 'Hi. ') + 'What can we help you with today?') + '</div>' +
        (!c || !c.messages.length ? '<div class="spt-chips">' + SUP_WELCOME_CHIPS.map(function (x) { return '<button class="spt-chip" data-sup-chip="' + esc(x) + '">' + esc(x) + '</button>'; }).join('') + '</div>' : '') +
      '</div>';
      if (c) h += c.messages.map(supBubble).join('');
      if (conv && conv.typing) h += '<div class="spt-msg is-ai"><div class="spt-typing" aria-label="EBUTECH Assistant is typing"><i></i><i></i><i></i></div></div>';
      if (s.pendingText) h += '<div class="spt-msg is-customer is-pending"><div class="spt-bubble">' + esc(s.pendingText) + '</div><span class="spt-red">Sending…</span></div>';
    }
    h += '</div>';
    var lastMsg = c && c.messages[c.messages.length - 1];
    // 'Talk to a person' is the chip a thread from before the rename still carries.
    var chipOffersPerson = lastMsg && (lastMsg.actions || []).some(function (a) { return a === 'Ask a team member' || a === 'Talk to a person'; });
    // The button, unless the newest answer already offers the same thing as a chip.
    var canHuman = conv && conv.with === 'assistant' && conv.status === 'open' && !chipOffersPerson;
    h += '<form class="spt-compose" id="supForm">' +
      (canHuman ? '<button type="button" class="spt-human" data-sup-human="1">Ask a team member</button>' : '') +
      '<div class="spt-compose-row"><textarea id="supBox" rows="1" maxlength="2000" placeholder="Write a message" aria-label="Message"></textarea>' +
      '<button type="submit" class="spt-send" aria-label="Send"' + (s.sending ? ' disabled' : '') + '>' + icon('i-send') + '</button></div>' +
    '</form></div>';
    return h;
  }

  function supSend(text) {
    var s = state.support;
    var body = String(text || '').trim();
    if (!body || s.sending) return;
    var id = state.param;
    var cmid = 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    s.sending = true;
    s.pendingText = body;
    render(); supScrollEnd();
    var req = id === 'new'
      ? sapi('POST', SUPPORT + '/conversations', { body: body, clientMsgId: cmid, topic: s.draftTopic || undefined, context: s.draftContext || undefined })
      : sapi('POST', SUPPORT + '/conversations/' + encodeURIComponent(id) + '/messages', { body: body, clientMsgId: cmid });
    req.then(function (d) {
      var conv = d && d.data && d.data.conversation;
      s.sending = false;
      s.pendingText = '';
      s.draftContext = null; s.draftTopic = null;
      s.convs = null;
      if (id === 'new' && conv) {
        s.chat = null;
        location.replace('#/support-chat/' + conv.id);
        return;
      }
      return loadSupportChat(id).then(function () { render(); supScrollEnd(); startSupportPoll(id); });
    }).catch(function (err) {
      s.sending = false;
      s.pendingText = '';
      render();
      var box = document.getElementById('supBox');
      if (box) { box.value = body; box.focus(); }
      toast(err.message, 'error');
    });
  }

  viewEl.addEventListener('click', function (e) {
    var t = e.target.closest('[data-sup-chat], [data-sup-chip], [data-sup-ctx], [data-sup-human], [data-sup-ask], [data-sup-open-topic]');
    if (!t) return;
    var s = state.support;
    if (t.dataset.supOpenTopic) { if (!s.articles) s.articlesError = null; go('support-topic', t.dataset.supOpenTopic); return; }
    if (t.dataset.supChip) { supSend(t.dataset.supChip); return; }
    if (t.dataset.supHuman) {
      var id = state.param;
      sapi('POST', SUPPORT + '/conversations/' + encodeURIComponent(id) + '/human')
        .then(function () { return loadSupportChat(id); })
        .then(function () { render(); supScrollEnd(); startSupportPoll(id); })
        .catch(function (err) { toast(err.message, 'error'); });
      return;
    }
    if (t.dataset.supAsk) {
      var q = String(s.q || '').trim();
      s.draftContext = null; s.draftTopic = null;
      go('support-chat', 'new');
      if (q) setTimeout(function () { supSend(q); }, 0);
      return;
    }
    if (t.dataset.supCtx) {
      var parts = t.dataset.supCtx.split(':');
      var ctx = { kind: parts[0], ref: parts.slice(1).join(':') };
      var existing = (s.convs || []).filter(function (x) { return x.status === 'open' && x.context && x.context.ref === ctx.ref; })[0];
      if (existing) { go('support-chat', existing.id); return; }
      s.draftContext = ctx; s.draftTopic = ctx.kind === 'order' ? 'shop' : 'booking';
      go('support-chat', 'new');
      return;
    }
    if (t.dataset.supChat) {
      if (t.dataset.supChat === 'new') { s.draftContext = null; s.draftTopic = t.dataset.supTopic ? ({ jobs: 'jobs', earnings: 'earnings', account: 'account', safety: 'safety' })[t.dataset.supTopic] : null; }
      go('support-chat', t.dataset.supChat);
    }
  });
  viewEl.addEventListener('submit', function (e) {
    if (e.target.id !== 'supForm') return;
    e.preventDefault();
    var box = document.getElementById('supBox');
    var text = box ? box.value : '';
    if (box) box.value = '';
    supSend(text);
  });
  viewEl.addEventListener('keydown', function (e) {
    if (e.target && e.target.id === 'supBox' && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      var f = document.getElementById('supForm');
      if (f) f.requestSubmit ? f.requestSubmit() : f.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    }
  });
  viewEl.addEventListener('input', function (e) {
    if (e.target.id === 'supQ') { state.support.q = e.target.value; paintSupportResults(); }
  });



  var VIEWS = {
    home: viewHome, jobs: viewJobs, earnings: viewEarnings,
    /* BOTH NAMES RESOLVE. `account` was the old path and links to it are loose
       in the world; the URL rule says a renamed path must never dead-end, so
       the old one keeps working rather than 404ing into Home. */
    profile: viewProfile, account: viewProfile,
    settings: viewSettings,
    // Settings' own pages, one tap in (the owner's second pass).
    'notification-settings': viewNotifSettings, security: viewSecurity,
    'change-pin': viewChangePin, legal: viewLegal,
    currency: viewCurrency,
    id: viewId, chats: viewChats, chat: viewChat, notifications: viewNotifications,
    payout: viewPayout,
    // EBUTECH Support: the Help Center, one topic, a conversation.
    support: viewSupport, 'support-topic': viewSupportTopic, 'support-chat': viewSupportChat,
    /* One job on its own screen. Jobs is the list; this is the job. */
    job: function () { return viewJob(state.param); },
    /* Every step of one job, the client's Status page from the other end. */
    jobstatus: function () { return viewJobStatus(state.param); },
    jobclient: function () { return viewJobClient(state.param); },
    payouts: viewPayouts,
    bill: function () { return viewBill(state.param); },
    /* Asking the client for money, and asking about the price. Both are flows
       rather than screens — see the note above viewPayRequest. */
    payreq: viewPayRequest,
    adjust: viewAdjust,
  };

  /**
   * Re-rendering replaces #view wholesale, which throws away anything the
   * worker has typed but not yet submitted. That is not theoretical: the
   * screen refreshes on every tab-return, and the field most likely to be
   * half-filled is the client's 6-digit arrival code — typed while standing at
   * the door, often after glancing at another app to read it. Losing it there
   * is the worst possible moment.
   *
   * So the in-flight values (and the caret) are carried across the render.
   */
  // Fields whose contents must survive a re-render. The list and the key
  // function are stated once, because capture and restore disagreeing about
  // which fields count is a bug that only shows up as "it lost what I typed".
  //
  // The background refresh runs on a timer, so anything a worker is halfway
  // through typing — an arrival code, an amount, a message to the client — is
  // in the path of it.
  /* `data-amount` is gone — the price form keeps its VALUES in
     state.priceDraft, which survives a render outright. These are listed
     anyway so the CARET survives too: a background refresh fires on every
     tab-return, and being sent back to the start of a half-typed figure is
     how a transposed digit gets billed. */
  var KEEP_INPUTS = '#chatQ, input[data-code], input[data-service], input[data-materials], '
    + 'input[data-materials-note], input[data-equipment], input[data-equipment-note], input[data-payout-acct], input[data-payout-pin], input[data-pinf], #chatBox';
  function inputKey(el) {
    if (el.hasAttribute('data-code')) return 'c:' + el.getAttribute('data-code');
    if (el.id === 'chatQ') return 'chatq';
    if (el.hasAttribute('data-service')) return 's:' + el.getAttribute('data-service');
    if (el.hasAttribute('data-materials')) return 'm:' + el.getAttribute('data-materials');
    if (el.hasAttribute('data-materials-note')) return 'n:' + el.getAttribute('data-materials-note');
    if (el.hasAttribute('data-equipment')) return 'e:' + el.getAttribute('data-equipment');
    if (el.hasAttribute('data-equipment-note')) return 'en:' + el.getAttribute('data-equipment-note');
    // The payout form. The background refresh fires on a timer, and a
    // half-typed account number or PIN is squarely in the path of it.
    if (el.hasAttribute('data-payout-acct')) return 'py-acct';
    if (el.hasAttribute('data-payout-pin')) return 'py-pin';
    // Change PIN: the background refresh must not eat a half-typed PIN.
    if (el.hasAttribute('data-pinf')) return 'pf:' + el.getAttribute('data-pinf');
    // The EBUCHAT composer. There is only ever one on screen, and a half-typed
    // message is exactly what the background refresh would otherwise eat.
    return 'chat';
  }

  function captureInputs() {
    var saved = { values: {}, focusKey: null, start: null, end: null };
    var active = document.activeElement;
    viewEl.querySelectorAll(KEEP_INPUTS).forEach(function (el) {
      var key = inputKey(el);
      if (el.value) saved.values[key] = el.value;
      if (el === active) {
        saved.focusKey = key;
        try { saved.start = el.selectionStart; saved.end = el.selectionEnd; } catch (e) {}
      }
    });
    return saved;
  }

  function restoreInputs(saved) {
    viewEl.querySelectorAll(KEEP_INPUTS).forEach(function (el) {
      var key = inputKey(el);
      if (saved.values[key] !== undefined) el.value = saved.values[key];
      if (saved.focusKey === key) {
        el.focus();
        // A number input rejects setSelectionRange in some browsers.
        try { if (saved.start != null) el.setSelectionRange(saved.start, saved.end); } catch (e) {}
      }
    });
  }

  function render() {
    var fn = VIEWS[state.view] || viewHome;
    var saved = captureInputs();
    viewEl.innerHTML = fn() +
      (state.cover && state.cover.view === state.view ? pageCoverHtml(state.cover.label) : '');
    restoreInputs(saved);
    slideSegs();

    // THE RULE, which is what every app with a tab bar does: a tab lights only
    // when the screen is INSIDE that tab's stack. The ID card is reached from
    // Account, so Account stays lit; a conversation is about a job, so EBUCHAT
    // sits with Jobs.
    //
    // The notification feed is reached from the BELL in the top bar, so it is
    // inside no tab and lights none — `null`, not a fallback. Lighting an
    // arbitrary tab tells someone they are somewhere they never went.
    /* EBUCHAT IS A TAB NOW, so a conversation lights EBUCHAT rather than Jobs:
       it used to sit with the jobs it was about, which meant the tab that
       answers a message was not the one that lit up while you answered it.

       Everything reached from the DRAWER lights nothing, and that is the
       right answer rather than a gap. The drawer is not a tab, so a screen
       opened from it is inside no tab's stack; lighting an arbitrary one
       would tell somebody they are somewhere they never went. The notification
       feed has always worked this way, for the same reason. */
    var navView = ['notifications', 'id', 'profile', 'account', 'settings',
      'notification-settings', 'security', 'change-pin', 'legal', 'currency']
      .indexOf(state.view) !== -1
      ? null
      // The payout account is reached from Earnings and from Settings; from
      // Earnings it is a detour, so Earnings stays lit.
      : (state.view === 'payout' || state.view === 'payouts' ? 'earnings'
      // One job is inside Jobs, so Jobs stays lit while it is open. A detail
      // view keeps its parent lit; that is the whole rule.
      /* The money flows belong to a job, so Jobs stays lit — a detail view
         keeps its parent lit, which is the rule written above. */
      : (state.view === 'job' || state.view === 'jobstatus' || state.view === 'jobclient' || state.view === 'bill' || state.view === 'payreq' || state.view === 'adjust' ? 'jobs'
      : (state.view === 'chat' ? 'chats' : state.view)));
    document.querySelectorAll('.tab').forEach(function (t) {
      t.setAttribute('aria-selected', String(!!navView && t.dataset.view === navView));
    });

    /* A badge means "something needs you". Unread messages are waiting on a
       reply; a count of jobs you already know about is not.

       IT IS ON EBUCHAT NOW. It used to be on Jobs, which announced somebody
       waiting on a reply by lighting a different destination to the one that
       answers them. */
    var badge = document.getElementById('chatsBadge');
    if (badge) {
      var n = (state.conversations || []).reduce(function (t, c) {
        return t + (c.unread || 0);
      }, 0);
      badge.hidden = !n;
      badge.textContent = n > 9 ? '9+' : String(n);
      badge.setAttribute('aria-label', n === 1 ? '1 unread message' : n + ' unread messages');
    }

    var bell = document.getElementById('bellBadge');
    if (bell) {
      bell.hidden = !state.notifUnread;
      bell.textContent = state.notifUnread > 9 ? '9+' : String(state.notifUnread);
    }

    /* Play the arrival animation once, then take the attribute off so the next
       poll's re-render does not replay it. Read before it is cleared, because
       render() is what wrote the new #view. */
    if (state.animate) { viewEl.setAttribute('data-anim', ''); state.animate = false; }
    else viewEl.removeAttribute('data-anim');

    syncPortrait();

    // A conversation owns the screen on a phone: no top bar, no tab bar.
    P.chatMode(['chats', 'chat'].indexOf(state.view) !== -1,
              state.view === 'chat' && !!state.param);

    /* ── AND WHAT THE SHELL SHOULD DO ABOUT THIS SCREEN ────────────────────
     *
     * One call, one table (EbuPortal.CHROME), shared with the client account.
     * This used to be `classList.toggle('bare', view === 'settings')` — one
     * screen, named here, while the account decided the same question with
     * `body[data-view="…"]` rules in the stylesheet and the conversation
     * decided it a third way. Three mechanisms, three answers, and the worker
     * came off worst: theirs was the one conversation in the product that kept
     * BOTH bars, so the composer and the tab bar stacked on the bottom edge.
     *
     * Settings, the payout account and the ID card join it. The argument is
     * the same one that was written here for settings: everything the shell
     * offers is a way to LEAVE, and somebody who has opened one of these has
     * arrived. On settings it is also the screen where a mis-tap costs the
     * most — duty, payouts, sign out — and the tab bar sat directly under the
     * sign-out row. */
    P.chrome('worker', state.view);
    P.bindAvatars(viewEl);
    var form = document.getElementById('chatForm');
    if (form) P.composer(form, function () { sendChat(form); });
  }

  /**
   * Go back, or to a sensible parent if there is nowhere back to go.
   *
   * `depth` counts how many screens deep inside the portal we are, not
   * history.length — that counts the page the worker arrived from, so on a
   * cold open history.back() would leave the site, which a back button inside
   * a screen must never do.
   */
  function goBack(fallback) {
    if (state.depth > 0) { history.back(); return; }
    /* Nowhere inside the portal to go back to (a cold open, a link): the
       parent REPLACES this screen rather than being pushed on top of it, or
       the browser's own back would bring the worker straight back here. */
    go(fallback || 'home', null, { replace: true });
  }

  /* ── NO LOOPS ──────────────────────────────────────────────────────────
     The owner reported the worker panel "takes me in a loop based on how I
     reached the page". Two causes, both fixed here:

       * back buttons that went FORWARD to a fixed screen (Settings,
         Account, Earnings) instead of back, which pushed another entry on
         every tap, so the browser's back and the screen's back took turns;
       * screens that point at each other (Settings opens the profile, the
         profile opens Settings) stacking a fresh copy each time.

     So the portal keeps the list of screens in its own history (`stack`,
     index in `history.state.i`). Every back button goes back. Opening a
     screen that is already behind you goes BACK to it (history.go) instead of
     adding a copy, which is what the app's `openOnce` (router.dismissTo)
     does. */
  function hashOf(view, param) {
    return '#/' + view + (param ? '/' + encodeURIComponent(param) : '');
  }

  /* ── Routing ───────────────────────────────────────────────────────────────
     The portal had NO history: every view was in memory only. Three things
     followed, and all three are things people notice —

       • Android's back button left the site instead of going up a screen. On a
         phone that is the single most-used control there is.
       • A refresh always dumped the worker back on Home, mid-job.
       • Nothing could be linked to — not a conversation, not a job.

     The customer account already did this; the worker portal is the half that
     never got it. Same shape, so there is one pattern to learn. */

  function writeHash(view, param, replace) {
    var h = hashOf(view, param);
    if (replace) {
      history.replaceState({ i: state.depth }, '', h);
      state.stack[state.depth] = h;
      return;
    }
    if (location.hash !== h) {
      state.depth += 1;
      state.stack.length = state.depth;
      state.stack.push(h);
      history.pushState({ i: state.depth }, '', h);
    }
  }

  function readHash() {
    var parts = String(location.hash || '').replace(/^#\/?/, '').split('/');
    var v = parts[0] || 'home';
    if (!VIEWS[v]) v = 'home';
    var p = parts[1] ? decodeURIComponent(parts[1]) : null;
    // A job id is the only parameter this portal takes, so anything that is not
    // one is dropped rather than passed into a request.
    if (v === 'chat' && !/^[a-f0-9]{24}$/i.test(String(p || ''))) { v = 'chats'; p = null; }
    if (v === 'support-chat' && !/^([a-f0-9]{24}|new)$/.test(String(p || ''))) { v = 'support'; p = null; }
    if (v === 'support-topic' && ['jobs', 'earnings', 'account', 'safety'].indexOf(String(p)) === -1) { v = 'support'; p = null; }
    return { view: v, param: p };
  }

  window.addEventListener('popstate', function (e) {
    /* The entry's own index, so a jump of several screens (history.go(-3))
       lands on the right depth, and forward works too. An entry from before
       this page loaded has none: that is the bottom of the portal. */
    var i = e.state && typeof e.state.i === 'number' ? e.state.i : 0;
    state.depth = Math.max(0, i);
    state.stack[state.depth] = location.hash || hashOf('home');
    var r = readHash();
    go(r.view, r.param, { fromHash: true });
  });

  function go(view, param, opts) {
    /* Already behind us? Go back to it rather than stack another copy. Only
       for a real navigation (not one the browser's own back is replaying). */
    if (!(opts && (opts.fromHash || opts.replace))) {
      var target = hashOf(view, param);
      var at = state.stack.lastIndexOf(target, state.depth - 1);
      if (at >= 0 && at < state.depth) { history.go(at - state.depth); return; }
    }
    // Home settles in again the next time it is arrived at.
    if (view !== 'home') state.homeSettled = false;
    if (view !== 'settings') state.settingsSettled = false;
    if (view !== 'notification-settings') state.notifSettled = false;
    if (view !== 'security') state.securitySettled = false;
    if (view !== 'legal') state.legalSettled = false;
    if (view !== 'currency') state.currencySettled = false;
    if (view !== 'earnings') state.earningsSettled = false;
    if (view !== 'jobs') state.jobsSettled = false;
    if (view !== 'profile' && view !== 'account') state.profileSettled = false;
    // Arriving at EBUTECH Support from elsewhere: the loader covers the page.
    if (view === 'support' && !/^support/.test(String(state.view || ''))) supportEntering();
    state.view = view;
    state.param = param || null;
    if (!(opts && opts.fromHash)) writeHash(view, param, opts && opts.replace);
    /* ARRIVING IS ANIMATED; REFRESHING IS NOT.
       #view is replaced wholesale on every render, so a CSS animation on it
       would restart on every background poll — a screen that twitches every
       few seconds while somebody reads it. The flag is set here, on a real
       navigation, and render() clears it once it has played. */
    // The EBUTECH loader on arriving at a page that matters (PAGE_HOLD).
    if (view !== state.view || param !== state.param) armCover(view);
    state.animate = true;
    render();
    // Scroll to the top only when the worker actually moves to another view.
    // Doing it inside render() yanked the page back up on every background
    // refresh, including the one that fires on every tab-return.
    window.scrollTo(0, 0);
    enterView(view, param);
  }

  /**
   * Whatever a view needs fetching when it becomes the visible one.
   *
   * Extracted from go() because BOOT does not call go() — it sets state and
   * renders directly. The account page learned this one the hard way: a booking
   * opened from a link got none of this and simply never loaded. Anything that
   * loads on arrival belongs here, where both paths reach it.
   */
  function enterView(view, param) {
    stopThreadPoll();
    stopSupportPoll();
    if (view === 'support') {
      var entry = state.support.entering;
      Promise.all([loadSupportMeta(), loadSupportArticles(), loadSupportConvs()]).then(function () {
        if (!entry || state.support.entering !== entry) { render(); return; }
        // The cover holds for SUPPORT_HOLD_MS from arrival, and until the
        // answers are in: whichever is later.
        setTimeout(function () {
          if (state.support.entering !== entry) return;
          state.support.entering = 0;
          render();
        }, Math.max(0, SUPPORT_HOLD_MS - (Date.now() - entry)));
      });
    }
    if (view === 'support-topic') loadSupportArticles().then(render);
    if (view === 'change-pin') {
      clearInterval(pinTimer);
      state.pinForm = null;
      loadPinOpts().then(render);
    }
    if (view === 'support-chat') {
      if (!state.support.meta) loadSupportMeta().then(render);
      if (param && param !== 'new') {
        if (!state.support.chat || state.support.chat.id !== param) state.support.chat = null;
        loadSupportChat(param).then(function () { render(); supScrollEnd(); startSupportPoll(param); });
      }
    }
    /* BOOT does not call go(), so anything that loads on arrival belongs here
       — see the note above. A deep link straight into the flow needs its own
       state, because `state.pay` only exists if the job screen set it up. */
    if (view === 'payreq') {
      if (!state.pay || state.pay.jobId !== param) payReset(param);
      loadPayOptions().then(render);
    }
    if (view === 'adjust') {
      if (!state.adj || state.adj.jobId !== param) adjReset(param);
    }
    // Settings names the bank the payout lands in, as the app does.
    if (view === 'settings' || view === 'earnings') loadPayout().then(render);
    if (view === 'payout') {
      loadPayout().then(render);
      // The bank list is only needed if they open the form, but fetching it
      // now means the select is populated the instant they tap Add, rather
      // than showing a spinner where the first field should be.
      loadBanks().then(render);
    }
    if (view === 'chats') {
      loadConversations().then(render);
      // The pinned Assistant's line and count.
      loadSupportConvs().then(render);
    }
    // A photo picked in one conversation never follows you into another.
    if (view !== 'chat' || param !== state.chatPhotoFor) { clearChatPhoto(); state.chatPhotoFor = param; }
    if (view === 'notifications') {
      state.notifications = null;
      loadNotifications().then(render);
    }
    if (view === 'chat' && param) {
      // The conversations may not be loaded if this was opened from a job card
      // or a link, and the header reads the client's details from them.
      if (!state.conversations) loadConversations().then(render);
      loadThread(param).then(function () { render(); P.scrollToEnd(); });
      startThreadPoll(param);
      /* OPENING THE CONVERSATION IS READING WHAT YOU WERE TOLD ABOUT IT.
         The thread marks the other side's MESSAGES read by itself; the
         notification feed is a separate record and was only ever cleared by
         opening the feed, so the bell kept a dot for a message that had been
         read. Best-effort: a badge is never a reason to break a chat. */
      api('/api/worker/notifications/read', 'POST', { jobId: param })
        .then(function (d) {
          state.notifUnread = (d && d.data && d.data.unread) || 0;
          render();
        })
        .catch(function () {});
    }
    /* ARRIVING AT JOBS ABOUT ONE JOB, from a notification: put that card on
       screen rather than leaving somebody to find it in a list, which is the
       whole complaint this change answers. Nothing else passes a param to
       Jobs, so this only ever runs on that path.

       Twice, because the list may not have arrived yet: once now for a warm
       navigation, and once when loadJobs resolves on a cold open. `scrollTo`
       is idempotent, so running it twice costs nothing. */
    if (view === 'jobs' && param) {
      focusJobCard(param);
      if (!state.jobs) loadJobs().then(function () { render(); focusJobCard(param); });
    }
    if ((view === 'job' || view === 'jobstatus' || view === 'jobclient') && param) openJob(param);
  }

  /* ── Opening one job ──────────────────────────────────────────────────────
   *
   * REFETCHED, ALWAYS, and with a one-second floor under the loader.
   *
   * The list's copy of a job is a summary and it can be minutes old; somebody
   * who has opened one job is asking the most specific question they can ask,
   * and the payment answer on that screen has to be current or it is worse
   * than no answer. So the wait is real work rather than an animation.
   *
   * The floor is what stops the spinner flashing on a fast connection, which
   * reads as a glitch rather than as loading. Same second the app takes and
   * the same one the client's Status ledger takes.
   */
  var JOB_LOAD_FLOOR_MS = 1000;

  /**
   * Refetch one job WITHOUT the loader.
   *
   * `openJob` shows a spinner and holds it for a second, which is right when
   * somebody is waiting to read the job. It is wrong after a flow's final
   * screen: the worker is reading a confirmation, and putting a spinner on the
   * screen behind it would make the job flash when they tap back.
   */
  function refreshJobQuietly(id) {
    return api('/api/worker/jobs/' + encodeURIComponent(id), 'GET')
      .then(function (d) { cacheJob(id, (d && d.data) || null); })
      .catch(function () { /* the next open refetches anyway */ });
  }

  function openJob(id) {
    state.jobBusy[id] = true;
    state.jobError = null;
    render();

    var started = Date.now();
    var settle = function () {
      var left = Math.max(0, JOB_LOAD_FLOOR_MS - (Date.now() - started));
      setTimeout(function () {
        // Only if they are still on this job — a worker who tapped back before
        // it landed must not have the screen change under whatever they opened
        // next.
        if (['job', 'jobstatus', 'jobclient'].indexOf(state.view) < 0 || String(state.param) !== String(id)) return;
        state.jobBusy[id] = false;
        render();
      }, left);
    };

    api('/api/worker/jobs/' + encodeURIComponent(id), 'GET')
      .then(function (d) {
        cacheJob(id, (d && d.data) || null);
        state.jobError = null;
      })
      .catch(function (err) { state.jobError = err.message; })
      .then(settle, settle);
  }

  /** Scroll the card for one job into view, if it is on the page. */
  function focusJobCard(id) {
    requestAnimationFrame(function () {
      var card = viewEl.querySelector('[data-job="' + cssEscape(id) + '"]');
      if (card && card.scrollIntoView) {
        card.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    });
  }

  /* ══ THE DRAWER ═══════════════════════════════════════════════════════
     The account, as a side sheet behind the worker's own portrait.

     WHY IT IS NOT A TAB. Account held a quarter of the bar and it was the
     screen a worker opened least; a bar should spend its quarters on the
     places you WORK. Moving it here freed the slot for EBUCHAT, which a
     worker genuinely does open all day.

     IT COVERS THE BAR AND THE RAIL, deliberately: a panel that leaves the
     navigation showing reads as one that failed to open, and it puts two
     navigations on screen at once.

     THREE WAYS OUT, because a panel you can only close one way is a trap: the
     scrim, Escape, and picking anything inside it. The `hidden` attribute is
     removed one frame BEFORE `.is-open` goes on, because a transition cannot
     run on an element that was `display:none` in the same frame — without the
     double rAF the panel appears without sliding. */
  var drawerEl = document.getElementById('wdrawer');
  var drawerPanel = document.getElementById('wdrawerPanel');
  var drawerBtn = document.getElementById('drawerBtn');

  function drawerHtml() {
    var w = state.worker || {};

    // The face-cropped 160px copy (NEW-49), not the stored original.
    var face = w.photoUrl
      ? '<span class="wd-face" style="background-image:url(' + esc(w.photoThumbUrl || w.photoUrl) + ')"></span>'
      : '<span class="wd-face">' + esc(initials(w.fullName)) + '</span>';
    var name = w.fullName || 'Professional';

    /* THE OWNER'S SECOND PASS, as the app's src/components/WorkerDrawer.tsx:
       fewer words. One card for who you are (the face, the name on up to two
       lines, a step smaller when it is long, and the credential), then the
       two places, with no hints. The trade is on the profile, the safety line
       on PIN and security. The blocks settle in after the panel (.wd-in). */
    var h = '<button class="wd-idbtn wd-in" data-go="profile" aria-label="' + esc(name + '. Open your profile') + '">' +
        face +
        '<span class="wd-idbody">' +
          '<span class="wd-name' + (name.length > 26 ? ' is-longer' : name.length > 20 ? ' is-long' : '') + '"><span>' + esc(name) + '</span>' + P.tick() + '</span>' +
          (w.workerNumber ? '<span class="wd-cred">' + esc(w.workerNumber) + '</span>' : '') +
        '</span>' +
        '<span class="wc-go">' + icon('i-arrow') + '</span>' +
      '</button>';

    /* TWO PLACES, AND THAT IS THE WHOLE LIST. Everything else is in the bar,
       on Home or in Settings; a drawer that repeats them is a second place to
       keep the same answers up to date. */
    h += '<div class="wd-in wd-rows">' + wcPlain([
      wcRow({ ic: 'i-qr', label: 'My EBUTECH ID', tone: 'accent', attrs: 'data-go="id"' }),
      wcRow({ ic: 'i-gear', label: 'Settings', attrs: 'data-go="settings"' }),
    ]) + '</div>';
    return h;
  }

  function openDrawer() {
    if (!drawerEl) return;
    drawerPanel.innerHTML = drawerHtml();
    drawerEl.hidden = false;
    if (drawerBtn) drawerBtn.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { drawerEl.classList.add('is-open'); });
    });
  }

  function closeDrawer() {
    if (!drawerEl || drawerEl.hidden) return;
    drawerEl.classList.remove('is-open');
    if (drawerBtn) drawerBtn.setAttribute('aria-expanded', 'false');
    // Hidden only once it has finished leaving, or the exit is cut off.
    setTimeout(function () {
      if (!drawerEl.classList.contains('is-open')) drawerEl.hidden = true;
    }, 220);
  }

  if (drawerBtn) drawerBtn.addEventListener('click', openDrawer);
  var scrim = document.getElementById('wdrawerScrim');
  if (scrim) scrim.addEventListener('click', closeDrawer);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeDrawer();
  });
  /* Anything picked inside the drawer closes it. A panel left open behind the
     screen it just opened is the commonest bug in this pattern. */
  if (drawerPanel) {
    drawerPanel.addEventListener('click', function (e) {
      var goEl = e.target.closest('[data-go]');
      if (goEl) { closeDrawer(); go(goEl.dataset.go); return; }
      /* No [data-signout] branch: the drawer does not carry a sign-out row any
         more, it is in Settings with everything else a worker can change. The
         `a[href]` line below still earns its place because the profile button
         and any future link inside the panel need the panel to close. */
      if (e.target.closest('a[href]')) closeDrawer();
    });
  }

  /** The portrait in the top bar, kept in step with the worker record. */
  function syncPortrait() {
    var w = state.worker || {};
    var faceEl = document.getElementById('drawerFace');
    var dotEl = document.getElementById('drawerDot');
    if (faceEl) {
      if (w.photoUrl) {
        faceEl.style.backgroundImage = 'url(' + (w.photoThumbUrl || w.photoUrl) + ')';
        faceEl.textContent = '';
      } else {
        faceEl.style.backgroundImage = '';
        faceEl.textContent = initials(w.fullName);
      }
    }
    /* The drawer's badge. Anything waiting inside it has no other way to
       announce itself now that Account is not a tab. */
    if (dotEl) dotEl.hidden = !(state.notifUnread || 0);
  }

  document.querySelectorAll('.tab').forEach(function (t) {
    t.addEventListener('click', function () { go(t.dataset.view); });
  });

  var bellBtn = document.getElementById('bellBtn');
  if (bellBtn) bellBtn.addEventListener('click', function () { go('notifications'); });

  viewEl.addEventListener('submit', function (e) {
    if (e.target.id !== 'chatForm') return;
    e.preventDefault();
    sendChat(e.target);
  });

  function sendChat(form) {
    var box = form.querySelector('#chatBox');
    var body = String(box.value || '').trim();
    var photo = state.chatPhoto;
    if ((!body && !photo) || state.sending) return;
    var id = state.param;
    state.sending = true;
    form.querySelector('.chat-send').disabled = true;

    /* A photo goes as multipart (`photo`, and the caption as `body`); text
       alone is still JSON. NEW-46. */
    var payload = { body: body };
    if (photo) {
      payload = new FormData();
      payload.append('photo', photo.blob, 'photo.jpg');
      if (body) payload.append('body', body);
    }
    api('/api/worker/jobs/' + encodeURIComponent(id) + '/messages', 'POST', payload)
      .then(function () {
        // Cleared only once it is stored. Losing what someone wrote because the
        // network blinked is the one thing a chat must never do.
        box.value = '';
        clearChatPhoto();
        return loadThread(id);
      })
      .then(function () {
        state.sending = false;
        render();
        P.scrollToEnd();
        var next = document.getElementById('chatBox');
        if (next) next.focus();
      })
      .catch(function (err) {
        state.sending = false;
        render();
        var restored = document.getElementById('chatBox');
        if (restored) { restored.value = body; restored.focus(); }
        toast(err.message, 'error');
      });
  }

  /** Hold a picked photo, made small, until it is sent or removed. The
   *  draft survives the redraw that shows it. */
  function pickChatPhoto(input) {
    var file = input.files && input.files[0];
    if (!file) return;
    var box = document.getElementById('chatBox');
    var draft = box ? box.value : '';
    P.shrinkPhoto(file).then(function (blob) {
      clearChatPhoto();
      state.chatPhoto = { blob: blob, url: URL.createObjectURL(blob) };
      render();
      var again = document.getElementById('chatBox');
      if (again) { again.value = draft; again.focus(); }
    });
  }
  function clearChatPhoto() {
    if (state.chatPhoto && state.chatPhoto.url) URL.revokeObjectURL(state.chatPhoto.url);
    state.chatPhoto = null;
  }

  // ── Job actions ──────────────────────────────────────────────────────────
  function setJobMsg(id, text, kind) {
    var el = viewEl.querySelector('[data-msg="' + cssEscape(id) + '"]');
    if (el) { el.textContent = text || ''; el.className = 'job-msg' + (kind ? ' ' + kind : ''); }
  }

  // Job ids are Mongo ObjectIds, but a selector built from any server value
  // should still be escaped rather than trusted to be selector-safe.
  function cssEscape(v) {
    if (window.CSS && CSS.escape) return CSS.escape(String(v));
    return String(v).replace(/["\\\]\[]/g, '\\$&');
  }

  // Toggling writes immediately. On failure the switch is put back where it
  // was and the reason is shown — a settings screen with a Save button invites
  // people to leave without pressing it.
  /* Editing the bank or the number after a name came back INVALIDATES that
     name. Without this, someone can confirm "CHIDI OKONKWO", change a digit,
     and hit Save while the screen still shows the name they agreed to — the
     server re-resolves so the wrong account could never actually be saved
     under the right name, but the screen would be lying about what is
     happening, and on this screen the screen is the safeguard. */
  viewEl.addEventListener('input', function (e) {
    var f = state.payoutForm;
    if (!f || !f.open) return;
    if (!e.target.closest('[data-payout-acct], #pyBank')) return;
    if (!f.accountName) return;
    f.accountName = null;
    f.matchesYou = false;
    f.error = null;
    render();
  });

  viewEl.addEventListener('change', function (e) {
    // EBUCHAT: a photo picked with the +.
    if (e.target.id === 'chatFile') { pickChatPhoto(e.target); return; }
    var f = state.payoutForm;
    if (f && f.open && e.target.id === 'pyBank' && f.accountName) {
      f.accountName = null; f.matchesYou = false; f.error = null;
      render();
      return;
    }

    var box = e.target.closest('input[data-pref]');
    if (!box) return;
    var key = box.dataset.pref;
    var next = box.checked;
    box.disabled = true;
    var patch = {};
    patch[key] = next;
    api('/api/worker/me/notifications', 'PATCH', patch).then(function (d) {
      if (d.data && d.data.worker) state.worker = d.data.worker;
      box.disabled = false;
      toast(next ? 'Notifications on.' : 'Notifications off.', 'ok');
    }).catch(function (err) {
      box.checked = !next;                       // put it back
      box.disabled = false;
      toast(err.message || 'Could not save that.', 'error');
    });
  });

  /* `focusJob` lived here, with a `data-job-focus` handler above it. Both are
     gone with Home's job hero: nothing emits the attribute any more, because
     Home reports a COUNT and Jobs is where the work is. Left as a note rather
     than as dead code, so the next person does not go looking for the caller. */

  /* Typing in a price field updates the draft and repaints THE SUM ONLY.
     A full render() would replace #view and take the caret with it, which on a
     numeric keypad means the next digit lands at the start of the number. */
  viewEl.addEventListener('input', function (e) {
    var el = e.target;
    if (el && el.id === 'chatQ') {
      state.chatQuery = el.value;
      paintChatList();
      return;
    }
    if (!el || !el.dataset) return;
    var id = el.dataset.service || el.dataset.materials || el.dataset.materialsNote
      || el.dataset.equipment || el.dataset.equipmentNote;
    if (!id) return;

    var d = state.priceDraft[id] || (state.priceDraft[id] = {});
    if (el.dataset.service != null) d.service = el.value;
    if (el.dataset.materials != null) d.materials = el.value;
    if (el.dataset.materialsNote != null) d.note = el.value;
    if (el.dataset.equipment != null) d.equipment = el.value;
    if (el.dataset.equipmentNote != null) d.eqNote = el.value;

    var form = el.closest('.price-form');
    if (!form) return;
    var sum = form.querySelector('.price-sum');
    var done = form.querySelector('[data-action="complete"]');
    var p = previewPrice(d.service, d.materials, d.equipment);
    if (sum) sum.innerHTML = priceSumHtml(p);
    // Nothing to bill until there is a service fee, so the button says so.
    if (done) done.disabled = !p;
  });

  viewEl.addEventListener('click', function (e) {
    var goEl = e.target.closest('[data-go]');
    if (goEl) { go(goEl.dataset.go); return; }

    if (e.target.closest('[data-retry-earnings]')) {
      state.earningsError = null;
      render();                                  // show the skeleton again
      loadEarnings().then(render);
      return;
    }

    // ── Payout account ──
    if (e.target.closest('[data-retry-payout]')) {
      state.payoutError = null;
      render();
      loadPayout().then(render);
      return;
    }
    if (e.target.closest('[data-payout-open]')) {
      // Starts empty even when changing: re-entering the number is the point.
      // Pre-filling it would let someone confirm an account they never read.
      state.payoutForm = { open: true, bankCode: '', accountNumber: '' };
      loadBanks().then(render);
      render();
      return;
    }
    if (e.target.closest('[data-payout-cancel]')) {
      state.payoutForm = null;
      render();
      return;
    }
    if (e.target.closest('[data-payout-check]')) { checkPayoutAccount(); return; }
    if (e.target.closest('[data-payout-save]')) { savePayoutAccount(); return; }

    if (e.target.closest('[data-signout]')) { confirmSignOut(); return; }

    // ── Earnings: the chart's range and month, and the currency ──
    var weR = e.target.closest('[data-we-range]');
    if (weR) { state.weRange = Number(weR.getAttribute('data-we-range')); state.weAt = null; render(); return; }
    var weS = e.target.closest('[data-we-show]');
    if (weS) { state.weShow = weS.getAttribute('data-we-show'); render(); return; }
    var weM = e.target.closest('[data-we-month]');
    if (weM) { state.weAt = weM.getAttribute('data-we-month'); render(); return; }
    var cuR = e.target.closest('[data-currency]');
    if (cuR) { setCurrency(cuR.getAttribute('data-currency')); return; }

    // ── Change PIN (#/change-pin) and Forgot your PIN? ──
    var pinM = e.target.closest('[data-pin-method]');
    if (pinM) { pinState().method = pinM.getAttribute('data-pin-method'); pinState().error = null; render(); return; }
    if (e.target.closest('[data-pin-send]')) { sendPinCode(); return; }
    if (e.target.closest('[data-pin-next]')) {
      var pf = pinState();
      var pv = function (n) { var el = viewEl.querySelector('[data-pinf="' + n + '"]'); return el ? String(el.value || '').trim() : ''; };
      if (pf.method === 'pin') {
        pf.current = pv('current');
        if (pf.current.length < 4) return pinErr('Enter your current PIN.');
      } else {
        pf.code = pv('code');
        if (!/^\d{6}$/.test(pf.code)) return pinErr(pf.sentTo ? 'Enter the 6-digit code we emailed you.' : 'Send yourself a code first.');
      }
      pf.error = null; pf.step = 'new'; render(); return;
    }
    if (e.target.closest('[data-pin-back]')) { pinState().step = 'prove'; pinState().error = null; render(); return; }
    var pinS = e.target.closest('[data-pin-submit]');
    if (pinS) { submitPinChange(pinS); return; }
    if (e.target.closest('[data-pin-forgot]')) { askPinReset(); return; }

    if (e.target.closest('#photoBtn, #photoPrompt')) { photoInput.click(); return; }

    if (e.target.closest('[data-chat-clear]')) {
      state.chatQuery = '';
      paintChatList();
      var qBox = document.getElementById('chatQ');
      if (qBox) qBox.focus();
      return;
    }

    /* Copying the booking code.
       BEFORE the [data-chat] and [data-job] rows below, because the button
       sits inside a job card and a click that fell through to the card would
       navigate away from the thing somebody was trying to copy. */
    var copyBtn = e.target.closest('[data-copy]');
    if (copyBtn) { copyCode(copyBtn); return; }

    /* ── Asking the client for money ────────────────────────────────────
       Every one of these reads the inputs into `state.pay` BEFORE navigating,
       because render() replaces #view wholesale: a value left sitting in an
       input is gone at the next background poll, and this flow is used while
       standing in somebody's compound with one hand free. */
    var payStart = e.target.closest('[data-pay-start]');
    if (payStart) { payReset(payStart.dataset.payStart); go('payreq', payStart.dataset.payStart); return; }

    var purpose = e.target.closest('[data-pay-purpose]');
    if (purpose) {
      state.pay.purpose = purpose.dataset.payPurpose;
      state.pay.items = [];
      state.pay.error = null;
      payAdvance(1);
      return;
    }

    if (e.target.closest('[data-pay-item-add]')) {
      var nameEl = document.getElementById('payItemName');
      var qtyEl = document.getElementById('payItemQty');
      var amtEl = document.getElementById('payItemAmount');
      var nm = (nameEl && nameEl.value || '').trim();
      if (!nm) {
        state.pay.error = 'What is it? A name is what the client reads.';
        render();
        return;
      }
      state.pay.items.push({
        name: nm.slice(0, 120),
        qty: Math.max(1, Math.min(9999, parseInt((qtyEl && qtyEl.value) || '1', 10) || 1)),
        amount: Number(String((amtEl && amtEl.value) || '').replace(/[^\d]/g, '')) || undefined,
      });
      state.pay.error = null;
      render();
      /* Straight back into the name field: adding five items is five taps and
         five words, not five taps and five hunts for the right box. */
      var again = document.getElementById('payItemName');
      if (again) again.focus();
      return;
    }

    var itemDel = e.target.closest('[data-pay-item-del]');
    if (itemDel) {
      state.pay.items.splice(Number(itemDel.dataset.payItemDel), 1);
      render();
      return;
    }

    var payUse = e.target.closest('[data-pay-use]');
    if (payUse) { state.pay.amount = payUse.dataset.payUse; render(); return; }

    var payCancel = e.target.closest('[data-pay-cancel]');
    if (payCancel) { cancelPayRequest(payCancel.dataset.payCancel); return; }

    if (e.target.closest('[data-pay-next]')) {
      var step = state.pay.step;
      if (step === 'items') {
        // What is typed but not yet added counts: Next adds it.
        var nEl = document.getElementById('payItemName');
        var qEl = document.getElementById('payItemQty');
        var aEl = document.getElementById('payItemAmount');
        var nTyped = (nEl && nEl.value || '').trim();
        if (nTyped) {
          state.pay.items.push({
            name: nTyped.slice(0, 120),
            qty: Math.max(1, Math.min(9999, parseInt((qEl && qEl.value) || '1', 10) || 1)),
            amount: Number(String((aEl && aEl.value) || '').replace(/[^\d]/g, '')) || undefined,
          });
        }
        if (!state.pay.items.length) { state.pay.error = 'Add what you are buying.'; render(); return; }
      }
      if (step === 'amount') {
        var amtIn = document.getElementById('payAmount');
        state.pay.amount = String((amtIn && amtIn.value) || '').replace(/[^\d]/g, '');
        if (!(Number(state.pay.amount) > 0)) {
          state.pay.error = 'How much is this payment for?';
          render();
          return;
        }
      }
      if (step === 'reason') {
        var reasonIn = document.getElementById('payReason');
        state.pay.reason = String((reasonIn && reasonIn.value) || '').trim();
        if (state.pay.reason.length < 5) {
          state.pay.error = 'A sentence or two. The client reads this.';
          render();
          return;
        }
      }
      payAdvance(1);
      return;
    }

    if (e.target.closest('[data-pay-back]')) {
      /* Carry whatever is typed BACKWARDS too. Stepping back to fix a figure
         and finding the reason you already wrote has gone is the thing that
         makes somebody abandon a flow. */
      if (state.pay && state.pay.step === 'amount') {
        var b1 = document.getElementById('payAmount');
        if (b1) state.pay.amount = String(b1.value || '').replace(/[^\d]/g, '');
      }
      if (state.pay && state.pay.step === 'reason') {
        var b2 = document.getElementById('payReason');
        if (b2) state.pay.reason = String(b2.value || '').trim();
      }
      if (!state.pay) { go('jobs'); return; }
      payAdvance(-1);
      return;
    }

    if (e.target.closest('[data-pay-send]')) { sendPayRequest(); return; }
    if (e.target.closest('[data-pay-done]')) {
      var backTo = state.pay && state.pay.jobId;
      state.pay = null;
      go('job', backTo);
      return;
    }

    /* ── The capped adjustment ──────────────────────────────────────────── */
    var adjStart = e.target.closest('[data-adj-start]');
    if (adjStart) { adjReset(adjStart.dataset.adjStart); go('adjust', adjStart.dataset.adjStart); return; }

    var adjUse = e.target.closest('[data-adj-use]');
    if (adjUse) { state.adj.amount = adjUse.dataset.adjUse; render(); return; }

    if (e.target.closest('[data-adj-next]')) {
      var aIn = document.getElementById('adjAmount');
      state.adj.amount = String((aIn && aIn.value) || '').replace(/[^\d]/g, '');
      if (!(Number(state.adj.amount) > 0)) {
        state.adj.error = 'How much more does this job need?';
        render();
        return;
      }
      if (Number(state.adj.amount) > 10000) {
        /* Said here as well as on the server. The server is the rule; this is
           so somebody finds out before writing a reason for a figure that
           cannot be sent. */
        state.adj.error = 'The most you can add is ₦10,000. If it needs more than that, decline '
          + 'the job and tell us why. We will reprice it.';
        render();
        return;
      }
      state.adj.step = 'reason';
      state.adj.error = null;
      render();
      window.scrollTo(0, 0);
      return;
    }

    if (e.target.closest('[data-adj-back]')) {
      if (!state.adj || state.adj.step === 'amount') {
        var aj = state.adj && state.adj.jobId;
        state.adj = null;
        go('job', aj);
        return;
      }
      var rIn = document.getElementById('adjReason');
      if (rIn) state.adj.reason = String(rIn.value || '').trim();
      state.adj.step = 'amount';
      state.adj.error = null;
      render();
      return;
    }

    if (e.target.closest('[data-adj-done]')) {
      var adjBack = state.adj && state.adj.jobId;
      state.adj = null;
      go('job', adjBack);
      return;
    }

    if (e.target.closest('[data-adj-send]')) {
      var rIn2 = document.getElementById('adjReason');
      state.adj.reason = String((rIn2 && rIn2.value) || '').trim();
      if (state.adj.reason.length < 5) {
        state.adj.error = 'Tell the client why. They see this, and it is what they decide on.';
        render();
        return;
      }
      sendAdjustment();
      return;
    }

    var reqCancel = e.target.closest('[data-req-cancel]');
    if (reqCancel) { cancelPaymentRequest(reqCancel.dataset.reqCancel, reqCancel.dataset.jobId); return; }

    var wseg = e.target.closest('[data-wseg]');
    if (wseg) { state.jobsTab = wseg.getAttribute('data-wseg'); render(); return; }

    var jobOpen = e.target.closest('[data-job-open]');
    if (jobOpen) { go('job', jobOpen.dataset.jobOpen); return; }
    var jobStatus = e.target.closest('[data-job-status]');
    if (jobStatus) { go('jobstatus', jobStatus.dataset.jobStatus); return; }
    var jobClient = e.target.closest('[data-job-client]');
    if (jobClient) { go('jobclient', jobClient.dataset.jobClient); return; }
    var billOpen = e.target.closest('[data-bill-open]');
    if (billOpen) { state.billStep[billOpen.dataset.billOpen] = 'fee'; go('bill', billOpen.dataset.billOpen); return; }
    var billPick = e.target.closest('[data-bill-pick]');
    if (billPick) {
      var pid = billPick.dataset.billPick;
      var pd = state.priceDraft[pid] = state.priceDraft[pid] || {};
      var key = billPick.dataset.pickStep === 'materials' ? 'note' : 'eqNote';
      /* THE LIVE FIELD IS THE TRUTH: render() carries a typed value across
         (KEEP_INPUTS), so a pick must start from what is in the field and
         write the result back into it, or the field restores the old list
         over the new one. */
      var live = viewEl.querySelector('input[' + (key === 'note' ? 'data-materials-note' : 'data-equipment-note') + '="' + pid + '"]');
      pd[key] = togglePick(live ? live.value : pd[key], billPick.dataset.pick);
      if (live) live.value = pd[key];
      render(); return;
    }
    var billNext = e.target.closest('[data-bill-next]');
    if (billNext) {
      var bid = billNext.dataset.billNext;
      var bstep = state.billStep[bid] || 'fee';
      var bd = state.priceDraft[bid] || {};
      if (bstep === 'fee' && !previewPrice(bd.service, bd.materials, bd.equipment)) {
        setJobMsg(bid, 'Enter your fee first.', 'error'); return;
      }
      /* Items named but no cost would bill them as free: ask for it. */
      var bnote = bstep === 'materials' ? bd.note : bstep === 'equipment' ? bd.eqNote : '';
      var bamt = bstep === 'materials' ? bd.materials : bd.equipment;
      if (String(bnote || '').trim() && !(Number(bamt) > 0)) {
        setJobMsg(bid, 'What did they cost? Add the cost, or clear the list.', 'error'); return;
      }
      state.billStep[bid] = billOrder(bid)[billOrder(bid).indexOf(bstep) + 1] || 'review';
      render(); return;
    }
    var billBack = e.target.closest('[data-bill-back]');
    if (billBack) {
      var kid = billBack.dataset.billBack;
      var ki = billOrder(kid).indexOf(state.billStep[kid] || 'fee');
      if (ki > 0) { state.billStep[kid] = billOrder(kid)[ki - 1]; render(); return; }
      go('job', kid); return;
    }

    var chatFilter = e.target.closest('[data-chat-filter]');
    if (chatFilter) { state.chatFilter = chatFilter.dataset.chatFilter; paintChatList(); return; }
    var chatPin = e.target.closest('[data-chat-pin]');
    if (chatPin) {
      state.support.draftContext = null; state.support.draftTopic = null;
      go('support-chat', chatPin.dataset.chatPin);
      return;
    }
    if (e.target.closest('[data-photo-clear]')) {
      var keep = document.getElementById('chatBox');
      var kept = keep ? keep.value : '';
      clearChatPhoto(); render();
      var back = document.getElementById('chatBox');
      if (back) back.value = kept;
      return;
    }

    var row = e.target.closest('[data-chat]');
    if (row) { go('chat', row.dataset.chat); return; }

    var del = e.target.closest('[data-notif-del]');
    if (del) { deleteNotification(del.dataset.notifDel); return; }
    var open = e.target.closest('[data-notif-open]');
    if (open) {
      openNotification({ type: open.dataset.notifType, jobId: open.dataset.notifJob });
      return;
    }

    var btn = e.target.closest('button[data-action]');
    if (!btn) return;
    handleAction(btn);
  });

  /* A press on a bead makes its liquid surge (.play, portal.css), as on the
     client's Home: on pointerdown, so it is the press being felt. */
  document.addEventListener('pointerdown', function (e) {
    var t = e.target.closest && e.target.closest('.wh .cat, .wh .lrow');
    var bead = t && t.querySelector('.bead');
    if (!bead) return;
    bead.classList.remove('play'); void bead.offsetWidth; bead.classList.add('play');
    clearTimeout(bead._play);
    bead._play = setTimeout(function () { bead.classList.remove('play'); }, 1100);
  });

  function handleAction(btn) {
    var id = btn.dataset.id;
    var action = btn.dataset.action;

    if (action === 'scan') { scanQr(id); return; }
    if (action === 'reload') {
      state.jobsError = null;
      render();                                  // show the skeleton again
      loadJobs().then(render);
      return;
    }
    if (action === 'duty') { toggleDuty(); return; }
    if (action === 'duty-menu') { state.dutyMenu = !state.dutyMenu; render(); return; }
    if (action === 'duty-set') { toggleDuty(btn.dataset.on === '1'); return; }
    if (action === 'back') { goBack(btn.dataset.fallback); return; }
    // The print style shows only the ID card, at its real size (portal.css).
    if (action === 'print-id') { window.print(); return; }
    if (action === 'retry-notifs') {
      state.notifError = null; render();
      loadNotifications().then(render);
      return;
    }

    // ── EBUCHAT ──
    if (action === 'chat') { go('chat', id); return; }
    if (action === 'chats') { go('chats'); return; }
    if (action === 'retry-chats') {
      state.convError = null; render();
      loadConversations().then(render);
      return;
    }
    if (action === 'retry-chat') {
      state.threadError = null; render();
      loadThread(state.param).then(function () { render(); P.scrollToEnd(); });
      return;
    }

    if (action === 'decline') {
      sheet({
        title: 'Decline this job?',
        text: 'It goes back to EBUTECH to be reassigned, and it will disappear from your list.',
        input: true, placeholder: "Briefly, why? (optional)",
        confirm: 'Decline job', danger: true,
      }).then(function (reason) {
        if (reason === null) return;
        run(btn, id, api('/api/worker/jobs/' + encodeURIComponent(id) + '/decline', 'PATCH',
          reason ? { reason: reason } : {}));
      });
      return;
    }

    if (action === 'validate') {
      var codeInput = viewEl.querySelector('[data-code="' + cssEscape(id) + '"]');
      var code = String((codeInput && codeInput.value) || '').trim();
      if (!/^\d{6}$/.test(code)) { setJobMsg(id, 'Enter the 6-digit code from the client.', 'error'); return; }
      run(btn, id, api('/api/worker/jobs/' + encodeURIComponent(id) + '/validate', 'POST', { code: code }));
      return;
    }

    if (action === 'complete') {
      var d = state.priceDraft[id] || {};
      var p = previewPrice(d.service, d.materials, d.equipment);
      /* An empty box is Number('') === 0, so "greater than zero" is the check
         that matters: without it a mis-tap completes the job at zero naira and
         the client is billed nothing. previewPrice() returns null for that and
         for anything else that is not money. */
      if (!p) { setJobMsg(id, 'Enter your service fee for this job.', 'error'); return; }
      if (p.service > 100000000 || p.materials > 100000000 || p.equipment > 100000000) {
        setJobMsg(id, 'That amount looks too large. Please check it.', 'error');
        return;
      }
      /* THE FIGURE, ONCE, FORMATTED, before it becomes a charge. ₦480,000 and
         ₦48,000 read almost the same in a text box; on a confirmation line
         they do not, and this is the last place a slipped digit can be caught. */
      sheet({
        title: 'Complete this job?',
        text: 'The client will be asked to pay ' + naira(p.total) + ': '
          + naira(p.service) + ' service'
          + (p.materials ? ' + ' + naira(p.materials) + ' materials' : '')
          + (p.equipment ? ' + ' + naira(p.equipment) + ' equipment' : '')
          + ' + ' + naira(p.platform) + ' platform. This cannot be undone.',
        confirm: 'Yes, job done',
      }).then(function (ok) {
        if (ok === null) return;
        /* The two figures, not the total. The server recomputes the fee and
           the sum from these and stores its own answer — a total that arrives
           pre-added is a total nobody checked against its parts. */
        run(btn, id, api('/api/worker/jobs/' + encodeURIComponent(id) + '/complete', 'POST', {
          serviceFee: p.service,
          materials: p.materials,
          materialItems: listOf(d.note),
          equipment: p.equipment,
          equipmentItems: listOf(d.eqNote),
        }).then(function (r) {
          delete state.priceDraft[id];
          delete state.billStep[id];
          if (state.view === 'bill') go('job', id);
          return r;
        }));
      });
      return;
    }

    if (action === 'on-my-way') {
      // Attach where they are setting off from, so the client gets a distance
      // rather than just "on the way". Best-effort in the strongest sense: the
      // request goes either way, and a worker who blocks the permission or has
      // no fix simply produces a booking with no estimate. Nothing here waits
      // on the browser for longer than five seconds — the job has to advance.
      btn.disabled = true;
      whereAmI().then(function (p) {
        btn.disabled = false;
        run(btn, id, api('/api/worker/jobs/' + encodeURIComponent(id) + '/on-my-way', 'PATCH', p || {}),
          { working: 'Telling the client', done: 'They know' });
      });
      return;
    }

    var paths = { accept: '/accept', arrived: '/arrived' };
    if (!paths[action]) return;
    /* The same words the app uses on the same two actions, because a worker
       who moves between the phone and the browser should not have to learn
       the product twice. */
    var say = action === 'accept'
      ? { working: 'Accepting', done: 'Accepted' }
      : { working: 'Telling the client', done: 'They know' };
    run(btn, id, api('/api/worker/jobs/' + encodeURIComponent(id) + paths[action], 'PATCH'), say);
  }

  /**
   * The browser's one-shot position, or null. Never rejects.
   *
   * getCurrentPosition has no timeout of its own worth trusting — on a desktop
   * with no GPS it can hang until the user answers a permission prompt they
   * have wandered away from. The wrapper below is what guarantees the tap does
   * something within five seconds.
   */
  function whereAmI() {
    return new Promise(function (resolve) {
      if (!navigator.geolocation) return resolve(null);
      var done = false;
      var finish = function (v) { if (!done) { done = true; resolve(v); } };
      setTimeout(function () { finish(null); }, 5000);
      try {
        navigator.geolocation.getCurrentPosition(
          function (pos) {
            finish({ latitude: pos.coords.latitude, longitude: pos.coords.longitude });
          },
          function () { finish(null); },
          { enableHighAccuracy: false, timeout: 5000, maximumAge: 60000 },
        );
      } catch (e) { finish(null); }
    });
  }

  /**
   * THE ONE FUNNEL FOR EVERY LIFECYCLE ACTION, which is what makes the button
   * sequence worth wiring here rather than at four call sites: accept, on my
   * way, arrived and anything added later all come through it.
   *
   * It used to go `disabled = true` and hand the answer to a toast, so a
   * worker who tapped "I'm on my way" watched the button grey out and then
   * come back looking identical, with the only confirmation a message already
   * fading in the corner. The client really is told the moment this lands, and
   * a worker needs to know that happened.
   */
  function run(btn, id, promise, labels) {
    labels = labels || {};
    P.btnState(btn, 'working', { working: labels.working || 'Working' });
    promise.then(function (d) {
      P.btnState(btn, 'done', { done: labels.done || 'Done' });
      setJobMsg(id, d.message || 'Done.', 'success');
      toast(d.message || 'Updated.', 'ok');
      /* TAKE THE NEW STAGE FROM THE ANSWER. Every lifecycle endpoint returns
         the job it just moved, and the detail view reads `state.job[id]` in
         preference to the list — so without this line the worker accepted a
         job, watched the button say Accepted, and then sat looking at "Accept
         this job" until they reloaded the page. `refresh()` below reloaded the
         LIST, which the detail view never looks at while it has a cached copy. */
      if (d && d.data) cacheJob(id, d.data);
      return refresh();
    }).catch(function (err) {
      setJobMsg(id, err.message, 'error');
      toast(err.message, 'error');
      /* `failed` stays pressable on purpose — it is the way to try again. */
      P.btnState(btn, 'failed');
    });
  }

  /**
   * The one writer for the per-job cache, and it keeps the list in step.
   *
   * `state.job[id]` is what the detail view draws; `state.jobs` is what the
   * list draws. They are two copies of the same record and every bug in this
   * area has been one of them moving without the other.
   */
  function cacheJob(id, job) {
    state.job[id] = job || null;
    if (job && state.jobs) {
      state.jobs = state.jobs.map(function (x) {
        return String(x.id) === String(id) ? job : x;
      });
    }
  }

  /**
   * The other direction. `loadJobs` replaces the list from the server, so any
   * cached job older than it is now the stale copy — and the detail view
   * prefers the cache. Reconciling here means no caller has to remember, which
   * is the half that was missing when a worker had to reload the page to see
   * the next button.
   *
   * It sits beside `cacheJob` on purpose: these two are the ONLY places
   * `state.job[...]` is written, and `scripts/check-job-freshness.js` fails on
   * an assignment anywhere else.
   */
  function syncJobCache() {
    (state.jobs || []).forEach(function (j) {
      if (state.job[j.id]) state.job[j.id] = j;
    });
  }

  function refresh() {
    return Promise.all([
      loadJobs(), loadEarnings(),
      loadConversations().catch(function () {}),
      loadNotifUnread(),
      loadWorker().catch(function () {}),
    ])
      .then(syncJobCache)
      .then(render);
  }

  // ── Profile photo ────────────────────────────────────────────────────────
  /* Cropped and shrunk in the browser first (EbuPortal.shrinkAvatar: a 640px
     JPEG, tens of KB), shown at once, sent with a ring that fills as it goes.
     The old path sent the camera's file as it came and read the answer with
     res.json(), so a proxy's HTML error page surfaced as "Unexpected token <"
     instead of a sentence. EbuPortal.sendPhoto always answers in words. */
  photoInput.addEventListener('change', function () {
    var file = photoInput.files && photoInput.files[0];
    photoInput.value = '';                    // let the same file be re-picked
    if (!file) return;
    P.shrinkAvatar(file).then(function (blob) {
      if (!blob) { toast('That photo could not be opened. Try a JPG or PNG.', 'error'); return null; }
      if (state.photoPreview) URL.revokeObjectURL(state.photoPreview);
      state.photoPreview = URL.createObjectURL(blob);
      state.uploading = true;
      state.photoProgress = 0;
      render();
      return P.sendPhoto({
        url: '/api/worker/me/photo',
        headers: token ? { Authorization: 'Bearer ' + token } : {},
        blob: blob,
        onProgress: function (f) {
          state.photoProgress = f;
          var c = document.querySelector('.ph-ring circle');
          if (c) {
            var C = parseFloat(c.getAttribute('stroke-dasharray')) || 0;
            c.setAttribute('stroke-dashoffset', String(C * (1 - Math.max(0.04, f))));
          }
        },
      }).then(function (d) {
        if (d && d.data && d.data.worker) state.worker = d.data.worker;
        toast('Photo updated.', 'ok');
      }, function (err) {
        if (state.photoPreview) URL.revokeObjectURL(state.photoPreview);
        state.photoPreview = null;
        toast(err.message || 'Could not update your photo.', 'error');
      });
    }).then(function () { state.uploading = false; state.photoProgress = null; render(); });
  });

  // ── QR scanning ──────────────────────────────────────────────────────────
  // Native BarcodeDetector (Chrome/Android). Where unsupported the button is
  // not rendered at all and the worker types the code.
  function scanQr(id) {
    if (!hasScanner) return;
    var detector = new window.BarcodeDetector({ formats: ['qr_code'] });
    var overlay = document.createElement('div');
    overlay.className = 'scan-overlay';
    overlay.innerHTML =
      '<video autoplay playsinline muted></video>' +
      '<div class="scan-frame"></div>' +
      '<p class="scan-tip">Point at the client\'s QR code</p>' +
      '<button class="scan-close">Cancel</button>';
    document.body.appendChild(overlay);

    var video = overlay.querySelector('video');
    var stream = null, stopped = false, raf = null;

    function stop() {
      stopped = true;
      if (raf) cancelAnimationFrame(raf);
      if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
      overlay.remove();
    }
    overlay.querySelector('.scan-close').addEventListener('click', stop);

    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
      .then(function (s) {
        stream = s; video.srcObject = s;
        (function loop() {
          if (stopped) return;
          detector.detect(video).then(function (codes) {
            for (var i = 0; i < codes.length; i++) {
              var v = String(codes[i].rawValue || '').trim();
              if (/^\d{6}$/.test(v)) {
                stop();
                var inp = viewEl.querySelector('[data-code="' + cssEscape(id) + '"]');
                if (inp) inp.value = v;
                var vbtn = viewEl.querySelector('button[data-action="validate"][data-id="' + cssEscape(id) + '"]');
                if (vbtn) vbtn.click();
                return;
              }
            }
            raf = requestAnimationFrame(loop);
          }).catch(function () { raf = requestAnimationFrame(loop); });
        })();
      })
      .catch(function () {
        stop();
        setJobMsg(id, 'Could not open the camera. Enter the code manually.', 'error');
      });
  }

  // ── Boot ─────────────────────────────────────────────────────────────────
  P.rail(RAIL_KEY);
  P.viewport();
  P.autoHideTabs();
  // The EBUCHAT splitter: delegated, so it survives every re-render.
  P.initChatGrip();

  var start = readHash();
  // The bottom of the portal's own history, so back from here leaves nothing behind.
  state.stack = [hashOf(start.view, start.param)];
  history.replaceState({ i: 0 }, '', location.hash || hashOf(start.view, start.param));
  loadWorker()
    .then(function () {
      if (start.view === 'support') supportEntering();
      armCover(start.view);
      state.view = start.view;
      state.param = start.param;
      render();                               // paint as soon as we know who they are
      // The arrival work go() does, because boot never calls it. Without this a
      // conversation opened from a link renders its shell and never loads.
      enterView(start.view, start.param);
      return Promise.all([
        loadJobs(), loadEarnings(), loadConfig(),
        loadConversations().catch(function () {}),
        loadNotifUnread(),
      ]);
    })
    .then(render)
    .then(startLivePoll)
    .catch(function () { signOutLocal(); });

  /* ── LIVE, WHILE THE TAB IS IN FRONT ──────────────────────────────────────
   *
   * Coming back to the tab already refreshed. Sitting ON it did not, so a
   * worker with the portal open watched a screen that could not move: a job
   * assigned to them, a client paying, a message arriving — none of it showed
   * until they switched away and back, or reloaded. Waiting for work is the
   * most common thing anybody does with this page, so the state where nothing
   * appears to happen is the one that most needs a clock.
   *
   * ALWAYS ON, unlike the client's. That is the difference between the two
   * audiences rather than an oversight: a client with no live booking has
   * nothing coming, while a worker with no jobs is precisely the person
   * waiting for one to arrive.
   *
   * It stops the moment the tab is hidden. A background tab's interval is
   * throttled by the browser rather than stopped, and a throttled request is
   * still a request on somebody's mobile data.
   */
  var LIVE_MS = 20000;

  function stopLivePoll() {
    if (state.liveTimer) { clearInterval(state.liveTimer); state.liveTimer = null; }
  }

  function startLivePoll() {
    stopLivePoll();
    if (document.visibilityState !== 'visible' || !state.worker) return;
    state.liveTimer = setInterval(function () {
      if (document.visibilityState !== 'visible' || !state.worker) { stopLivePoll(); return; }
      refresh().catch(function () {});
    }, LIVE_MS);
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') { stopLivePoll(); return; }
    if (!state.worker) return;
    // Once on the way back, then resume the clock.
    refresh().catch(function () {});
    startLivePoll();
  });
})();
