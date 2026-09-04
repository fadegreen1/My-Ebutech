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
    /* WHAT THE WORKER HAS TYPED INTO A PRICE FORM, keyed by job id. In state
       rather than read off the DOM at submit time, because #view is replaced
       wholesale on every render — including the background refresh that fires
       on every tab-return — and the field most likely to be half-filled is the
       one that decides what a client is charged. */
    priceDraft: {},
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
    threadError: null,
    sending: false,
    threadTimer: null,
    dutySaving: false,
    // How many screens deep inside the portal we are — see goBack().
    depth: 0,
    // ── The notification feed ──
    // The record of what EBUTECH told this worker. `notifUnread` is loaded
    // separately from the list, because checking the badge must not clear it.
    notifications: null,
    notifUnread: 0,
    notifError: null,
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

  // "23 Mbaise Road, Imo" — or just "Imo", or "Remote — delivered online".
  // Built by joining what exists rather than concatenating around a comma,
  // because a remote job has no address and the old form of this rendered a
  // bare ", Imo" on the worker's home screen.
  function placeLine(j) {
    if (j && j.isRemote) {
      return 'Remote — delivered online' + (j.state ? ' · client in ' + j.state : '');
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

  function greeting() {
    var h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
  }

  /** "Mar 2026" — how long they have been with EBUTECH, short enough for a
   *  stat tile. Em dash when the server did not send a joining date. */
  function sinceMonth(iso) {
    if (!iso) return '—';
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return '—';
      return d.toLocaleDateString('en-NG', { month: 'short', year: 'numeric' });
    } catch (e) { return '—'; }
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
      'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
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
    return fetch(path, {
      method: method || 'GET',
      headers: Object.assign(
        { 'Authorization': 'Bearer ' + token },
        body ? { 'Content-Type': 'application/json' } : {},
      ),
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (res) {
      if (res.status === 401) { signOutLocal(); throw new Error('Your session has expired.'); }
      // Read as text first: a proxy, a gateway timeout or a crash returns HTML,
      // and res.json() on that rejects with a parser error nobody can read.
      return res.text().then(function (raw) {
        var d = null;
        try { d = raw ? JSON.parse(raw) : null; } catch (e) { /* not JSON */ }
        if (res.ok) return d;

        var msg = d && typeof d === 'object' && d.message;
        if (!msg) {
          // Nothing usable from the server. Say what we DO know, plainly, and
          // put the status where it can be read off a screenshot.
          msg = res.status >= 500
            ? 'Something went wrong on our side (error ' + res.status + '). Please try again in a moment.'
            : 'That request was refused (error ' + res.status + '). Please try again.';
        }
        var err = new Error(msg);
        err.status = res.status;
        err.body = raw ? String(raw).slice(0, 300) : '';
        throw err;
      });
    }, function (netErr) {
      // fetch itself rejected: no connection, DNS, or the request was cut off.
      var err = new Error('We could not reach EBUTECH. Check your connection and try again.');
      err.status = 0;
      err.cause = netErr && netErr.message;
      throw err;
    });
  }

  function signOutLocal() {
    try { localStorage.removeItem(TOKEN_KEY); } catch (e) {}
    toLogin();
  }

  /* THERE IS NO THEME SWITCH ANY MORE. The portal is dark, full stop, like
     the customer account and like the app — see the note in the <head> of
     worker-dashboard.html for why an outdoor worker is an argument FOR this
     ground rather than for a toggle. What used to be here: currentTheme(),
     applyTheme(), a top-bar button and an Appearance row in Preferences. */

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
  function platformRateFor(serviceFee) {
    var bands = (state.config && state.config.pricing && state.config.pricing.platformRates) || [];
    var n = Number(serviceFee);
    if (!bands.length || !isFinite(n) || n <= 0) return null;
    for (var i = 0; i < bands.length; i++) {
      if (n >= bands[i].from) return bands[i].rate;
    }
    return bands[bands.length - 1].rate;
  }

  /** `{ service, materials, platform, total }` in whole naira, or null while
   *  the service fee is empty or nonsense — there is nothing to preview yet. */
  function previewPrice(serviceRaw, materialsRaw) {
    var service = Number(String(serviceRaw == null ? '' : serviceRaw).trim());
    var matsTxt = String(materialsRaw == null ? '' : materialsRaw).trim();
    var materials = matsTxt === '' ? 0 : Number(matsTxt);
    if (!isFinite(service) || service <= 0) return null;
    if (!isFinite(materials) || materials < 0) return null;
    var rate = platformRateFor(service);
    if (rate == null) return null;
    service = Math.round(service);
    materials = Math.round(materials);
    var platform = Math.round(service * rate);
    return {
      service: service, materials: materials, platform: platform,
      total: service + materials + platform,
    };
  }

  // ── Derived ──────────────────────────────────────────────────────────────
  var ACTIVE_STAGES = ['assigned', 'en_route', 'arrived', 'in_progress'];

  var STAGE_LABEL = {
    assigned: 'New', en_route: 'On the way', arrived: 'Arrived', in_progress: 'In progress',
    completed: 'Completed', awaiting_payment: 'Payment', paid: 'Paid', closed: 'Closed',
    cancelled: 'Cancelled',
  };

  var NEXT_ACTION = {
    assigned: 'Accept or decline',
    en_route: "You're on the way",
    arrived: 'Validate the arrival code',
    in_progress: 'Finish and enter the amount',
  };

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
  function viewHome() {
    var d = derived();
    var w = state.worker || {};
    var e = state.earnings || {};
    var hasRating = !!(w.rating && w.rating.count);
    var h = '';

    /* THE MASTHEAD, built exactly like the customer account's: greeting, name,
       section rule. No avatar and no bell — the top bar above this carries the
       wordmark and the bell already, and rendering them here printed EBUTECH
       twice on one screen. The avatar that used to sit on the right was a
       46px initials block floating beside a 40px name with nothing to align
       to; Account is one tap away in the bar. */
    h += '<div class="mast">' +
      '<div class="mast-greet">' + esc(greeting()) + ',</div>' +
      '<h1 class="mast-title">' + esc(firstName(w.fullName)) + '</h1>' +
    '</div>';
    h += '<div class="rule is-strong"></div>';

    h += dutyToggle();
    h += '<div class="rule is-strong"></div>';

    if (state.jobsError) {
      h += '<div class="empty">' +
        '<div class="empty-title">Could not load your jobs</div>' +
        '<p class="empty-text">You are offline, or we could not reach EBUTECH. ' +
          'Anything assigned to you is still assigned.</p>' +
        '<button class="btn btn-quiet btn-auto" data-action="reload">Try again</button>' +
      '</div><div class="rule is-strong"></div>';
    }

    /* ONE LOUD THING, NEVER TWO. A job waiting on an answer outranks one
       already moving, so it leads; whichever is left becomes an ordinary row.
       Two blocks bracketed in gold would make neither of them the answer to
       "what do I do now". */
    var lead = d.needsDecision || d.inProgress;
    var second = d.needsDecision ? d.inProgress : null;

    if (lead) {
      h += '<div class="sec"><span class="eyebrow is-accent">' +
        (d.needsDecision ? 'Needs your answer' : 'Happening now') + '</span></div>';
      h += homeLead(lead, !!d.needsDecision);
      if (second) h += homeSecond(second);
      if (d.active.length > (second ? 2 : 1)) {
        h += '<button class="more" data-go="jobs">' +
          '<span>See all ' + d.active.length + ' active jobs</span>' + icon('i-arrow') +
        '</button>';
      }
      h += '<div class="rule is-strong"></div>';
    } else if (!state.jobsError) {
      /* LEFT ALIGNED, no medallion. A centred icon in a circle makes an
         ordinary quiet morning look like something has gone wrong. */
      h += '<div class="empty">' +
        '<div class="empty-title">Nothing needs you right now</div>' +
        '<p class="empty-text">New jobs in ' + esc(w.state || 'your area') +
          ' appear here as soon as EBUTECH assigns one to you' +
          (w.isAvailable === false ? ', though you are marked off duty' : '') + '.</p>' +
      '</div><div class="rule is-strong"></div>';
    }

    /* WHAT IS OWED — the second and last claim the accent has on this screen.
       A faint gold strip rather than a block between rules: the job above is
       what is LIVE and outranks it. */
    h += '<button class="prompt" data-go="earnings">' +
      '<span class="prompt-ic">' + icon('i-wallet') + '</span>' +
      '<span class="prompt-b">' +
        '<span class="eyebrow is-sm">Next payout · estimated</span>' +
        '<span class="prompt-s" style="margin-top:5px">' +
          (e.estimatedFromJobs
            ? 'From ' + e.estimatedFromJobs + ' paid job' + (e.estimatedFromJobs === 1 ? '' : 's') + ' awaiting payout'
            : 'Complete a job to start earning') +
        '</span>' +
      '</span>' +
      /* "—" when earnings have not loaded, never "$0.00". A real zero and a
         failed request are different facts, and printing money we are not
         sure about is how a worker concludes they have not been paid. */
      '<span class="prompt-amt">' +
        (state.earnings ? usd(e.estimatedNextPayoutUsd) : '—') +
      '</span>' +
    '</button>';

    h += '<div class="rule is-strong"></div>';

    h += '<div class="sec"><span class="eyebrow">Where you stand</span></div>';
    h += '<div class="tiles">' +
      tile(String(d.todayCount), 'Booked today') +
      tile(String(d.active.length), 'Active now') +
    '</div>';
    h += '<div class="tiles" style="margin-top:10px">' +
      tile(hasRating ? w.rating.avg.toFixed(1) : '—',
           hasRating ? w.rating.count + ' review' + (w.rating.count === 1 ? '' : 's') : 'No reviews yet') +
      tile(String(w.jobsCompleted || 0), 'Jobs completed') +
    '</div>';

    // A missing photo is a trust gap at the client's door, so it is nudged
    // here rather than left buried in the account tab.
    if (!w.photoUrl) {
      h += '<div class="rule is-strong" style="margin-top:22px"></div>' +
        '<button class="prompt" data-go="account">' +
          '<span class="prompt-ic">' + icon('i-camera') + '</span>' +
          '<span class="prompt-b">' +
            '<span class="prompt-t">Add your profile photo</span>' +
            '<span class="prompt-s">Clients see it before they open the door.</span>' +
          '</span>' +
          '<span class="row-chev">' + icon('i-chev') + '</span>' +
        '</button>';
    }

    return h;
  }

  /** The lead job, in the system's construction for the loudest thing on a
   *  screen: content on the ground under an accent eyebrow, closed by the one
   *  gold control. Same shape as the account's live booking. */
  function homeLead(j, needsDecision) {
    var name = (j.service && (j.service.specific || j.service.category)) || 'Service request';
    var who = [(j.client && j.client.name), placeLine(j)].filter(Boolean).join(' · ');
    var moving = ['en_route', 'arrived', 'in_progress'].indexOf(j.stage) !== -1;

    return '<div class="lv"><div class="lv-body">' +
      '<div class="lv-top">' +
        '<span class="tag' + (needsDecision ? ' is-accent' : '') + '">' +
          (moving ? '<span class="dot"></span>' : '') +
          esc(STAGE_LABEL[j.stage] || j.stage) +
        '</span>' +
        (j.trackingCode ? '<span class="lv-code">' + esc(j.trackingCode) + '</span>' : '') +
      '</div>' +
      '<div class="lv-head">' + esc(name) + '</div>' +
      (who ? '<div class="lv-sub">' + esc(who) + '</div>' : '') +
      // What to do next, in the worker's words rather than the state
      // machine's. "in_progress" is a stage; "finish and enter the amount" is
      // an instruction.
      /* The next step, in the worker's words rather than the state machine's:
         "in_progress" is a stage, "finish and enter the amount" is an
         instruction. NOT a control — the button under it is — and NOT shown
         on an unanswered job, where it would print "Accept or decline" twice,
         once as a line and once as the button directly beneath it. */
      (needsDecision ? '' :
        '<div class="lv-cue is-static">' +
          icon('i-arrow') + '<span>' + esc(NEXT_ACTION[j.stage] || 'Open the job') + '</span>' +
        '</div>') +
      '<button class="btn" style="margin-top:16px" data-job-focus="' + esc(j.id) + '">' +
        (needsDecision ? 'Accept or decline ' : 'Continue ') + icon('i-arrow') +
      '</button>' +
    '</div></div>';
  }

  /** The other live job, as a row. Countable and openable — it does not need
   *  to be readable from across the room. */
  function homeSecond(j) {
    var name = (j.service && (j.service.specific || j.service.category)) || 'Service request';
    return '<button class="row" data-job-focus="' + esc(j.id) + '">' +
      '<span class="row-body">' +
        '<span class="row-label">' + esc(name) + '</span>' +
        '<span class="row-hint">' + esc((j.client && j.client.name) || placeLine(j) || 'Assigned to you') + '</span>' +
      '</span>' +
      '<span class="tag">' + esc(STAGE_LABEL[j.stage] || j.stage) + '</span>' +
      '<span class="row-chev">' + icon('i-chev') + '</span>' +
    '</button>';
  }

  /* A figure and what it counts. NO ICON: a gold glyph above every figure is
     four accents on one screen (rule 4), and it says nothing the label
     underneath does not already say. */
  function tile(value, label) {
    return '<div class="tile">' +
      '<span class="tile-value">' + esc(value) + '</span>' +
      '<span class="tile-label">' + esc(label) + '</span>' +
    '</div>';
  }

  // ── Am I free today? ──────────────────────────────────────────────────────
  // The worker's own answer, distinct from the admin's roster flag. It informs
  // assignment rather than blocking it, so the copy says what it actually does:
  // EBUTECH can still ring you, they will just look elsewhere first.
  function dutyToggle() {
    var w = state.worker || {};
    var on = w.isAvailable !== false;
    var since = w.availabilityChangedAt ? sinceLabel(w.availabilityChangedAt) : '';

    return '<button class="duty' + (on ? ' is-on' : '') + '" data-action="duty" ' +
      'role="switch" aria-checked="' + (on ? 'true' : 'false') + '"' +
      (state.dutySaving ? ' disabled' : '') + '>' +
      '<span class="duty-dot"></span>' +
      '<span class="duty-body">' +
        '<span class="duty-label">' + (on ? 'Available for work' : 'Off duty') + '</span>' +
        '<span class="duty-hint">' +
          (on
            ? 'You are first in line when a job comes in.'
            : 'EBUTECH will look elsewhere first' + (since ? ' · off ' + esc(since) : '') + '.') +
        '</span>' +
      '</span>' +
      '<span class="duty-switch"><span class="duty-knob"></span></span>' +
    '</button>';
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

  function toggleDuty() {
    if (state.dutySaving) return;
    var next = !(state.worker && state.worker.isAvailable !== false);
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

  /** Tapping a row lands where tapping the push would have. */
  function openNotification(jobId) {
    if (jobId && (state.jobs || []).some(function (j) { return String(j.id) === String(jobId); })) {
      go('jobs');
      return;
    }
    go('jobs');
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

  function viewJobs() {
    var d = derived();
    var w = state.worker || {};
    var live = d.active.filter(function (j) {
      return ['en_route', 'arrived', 'in_progress'].indexOf(j.stage) !== -1;
    }).length;

    /* THE SAME MASTHEAD THE ACCOUNT USES — a 40px title and one line under it,
       and NO brand eyebrow: the sticky top bar above already carries EBUTECH,
       and printing it twice on one screen reads as a bug rather than as a
       system. `live` counts only what is genuinely MOVING — travelling, at
       the door, or being worked on. A job sitting in "payment due" is active
       but nothing is happening on it, and calling that live would make the
       number mean nothing within a week. */
    var h = '<div class="mast">' +
      '<h1 class="mast-title">Jobs</h1>' +
      '<p class="mast-meta">' +
        (live ? '<span class="mast-live"><span class="dot"></span>' + live + ' live now</span> · ' : '') +
        esc([w.profession, w.state, w.workerNumber].filter(Boolean).join(' · ')) +
      '</p>' +
    '</div>';
    h += '<div class="rule is-strong"></div>';

    if (state.jobsError) {
      h += '<div class="empty">' +
        '<div class="empty-title">Could not load your jobs</div>' +
        '<p class="empty-text">' + esc(state.jobsError) + ' Nothing has been lost — ' +
          'anything assigned to you is still assigned.</p>' +
        '<button class="btn btn-quiet btn-auto" data-action="reload">Try again</button>' +
      '</div>';
      if (!d.all.length) return h;
    }

    // EBUCHAT sits with the jobs it is about, above the list, where an unread
    // count is visible without opening anything. A ROW, not a full-width
    // button: it is a destination, and a gold-outlined block at the top of a
    // list competes with the job underneath it.
    if ((state.conversations || []).length) {
      var unread = (state.conversations || []).reduce(function (t, c) { return t + (c.unread || 0); }, 0);
      h += '<button class="row" data-action="chats" style="border-bottom:1px solid var(--hair)">' +
        '<span class="row-icon row-icon-gold">' + icon('i-chat') + '</span>' +
        '<span class="row-body">' +
          '<span class="row-label">EBUCHAT</span>' +
          '<span class="row-hint">' + esc(chatRowHint()) + '</span>' +
        '</span>' +
        (unread ? '<span class="chat-badge">' + esc(String(unread > 9 ? '9+' : unread)) + '</span>' : '') +
        '<span class="row-chev">' + icon('i-chev') + '</span>' +
      '</button>';
    }

    if (!d.all.length) {
      return h + '<div class="empty">' +
        '<div class="empty-title">No jobs yet</div>' +
        '<p class="empty-text">Jobs assigned to you appear here the moment EBUTECH ' +
          'gives you one, and you are told about it. Keep your phone nearby so you ' +
          'can accept quickly.</p>' +
      '</div>';
    }

    return h + d.all.map(jobCard).join('');
  }

  function jobCard(j) {
    var rows = '';
    function row(label, value, href) {
      if (!value) return '';
      var inner = href
        ? '<a href="' + esc(href) + '">' + esc(value) + '</a>'
        : esc(value);
      return '<div class="job-row"><span class="lbl">' + esc(label) + '</span><span class="val">' + inner + '</span></div>';
    }
    rows += row('Client', j.client && j.client.name);
    rows += row('Phone', j.client && j.client.phone, j.client && j.client.phone ? 'tel:' + j.client.phone : null);
    if (j.isRemote) {
      // Said, not left blank. A missing address row on a job reads as data
      // that failed to load; this reads as the fact it is.
      rows += row('Where', placeLine(j));
    } else {
      rows += row('Address', placeLine(j));
      rows += row('Property', j.propertyType);
    }
    rows += row('Details', j.message);

    /* THE GOLD GROUND GOES TO THE JOB THAT IS WAITING ON AN ANSWER, and to
       nothing else on this screen. A client is waiting on that one; the rest
       are a record. Accepting is a timestamp rather than a stage, so it is
       `accepted` that decides, not the stage name. */
    var waiting = j.stage === 'assigned' && !j.accepted;

    return '<div class="card' + (waiting ? ' card-gold' : '') + '" data-job="' + esc(j.id) + '">' +
      '<div class="job-head">' +
        '<div style="min-width:0">' +
          (j.service && j.service.category
            ? '<span class="eyebrow is-accent is-sm">' + esc(j.service.category) + '</span>'
            : '') +
          '<div class="job-service">' + esc(j.service && (j.service.specific || j.service.category) || 'Service') + '</div>' +
          (j.trackingCode ? '<div class="job-meta">' + esc(j.trackingCode) + '</div>' : '') +
        '</div>' +
        stagePill(j.stage) +
      '</div>' +
      '<div class="job-rows">' + rows + '</div>' +
      '<div class="job-actions">' + jobActions(j) + '</div>' +
      chatLink(j) +
      '<p class="job-msg" data-msg="' + esc(j.id) + '"></p>' +
    '</div>';
  }


  // ── EBUCHAT link ─────────────────────────────────────────────────────────
  // A link into the conversation rather than the conversation itself. On a job
  // card the thread competed with the stage actions, which are what a worker
  // opens this screen for, and a long one pushed them off the bottom.
  function chatLink(j) {
    var id = esc(j.id);
    var unread = (state.unreadById && state.unreadById[j.id]) || j.unreadMessages || 0;
    return '<button class="btn btn-quiet btn-sm btn-auto" data-action="chat" data-id="' + id + '" ' +
      'style="margin-top:14px">' + icon('i-chat') + ' Message ' +
      esc(String((j.client && j.client.name) || 'the client').split(' ')[0]) +
      (unread ? ' <span class="seg-count">' + esc(String(unread > 9 ? '9+' : unread)) + '</span>' : '') +
    '</button>';
  }

  function jobActions(j) {
    var id = esc(j.id);

    // A remote job has nowhere to travel to, so it has no travel buttons.
    // Accept, take the client's start code, do the work, done. The server
    // refuses the travel steps on these jobs anyway; this is the half that
    // stops a worker being shown a button that cannot work.
    if (j.isRemote) return remoteJobActions(j, id);

    switch (j.stage) {
      case 'assigned':
        return (j.accepted
                 ? '<p class="hint hint-ok">✓ You accepted this job.</p>'
                 : '<button class="btn" data-action="accept" data-id="' + id + '">Accept this job</button>') +
               '<button class="btn' + (j.accepted ? '' : ' btn-quiet') + '" data-action="on-my-way" data-id="' + id + '">' +
                 "I'm on my way " + icon('i-arrow') + '</button>' +
               '<button class="btn btn-ghost" data-action="decline" data-id="' + id + '">Can\'t take this job</button>' +
               '<p class="hint">Tap when you set off. Please do this quickly, or the job may be reassigned.</p>';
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
               '<p class="hint">The client will get a 6-digit code to confirm it\'s really you.</p>';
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
               '<p class="hint">Scan the QR in the client\'s message, or ask them for the 6-digit code, then validate before starting.</p>';
      case 'in_progress':
        return (j.arrivalValidated ? '<p class="hint hint-ok">✓ Arrival validated — work started</p>' : '') +
               priceForm(j, id);
      default:
        return '<p class="hint hint-ok">✓ Completed' +
                 (j.quotedAmount ? ' · ' + naira(j.quotedAmount) : '') + '</p>' +
               '<p class="hint">Payment is handled by EBUTECH. Your earnings appear under Earnings.</p>';
    }
  }

  /* ── What the client is asked to pay ─────────────────────────────────────
     TWO FIGURES, TYPED, and everything else worked out. A worker knows what
     their labour was worth and what they spent on parts; they do not know what
     EBUTECH's fee is on this particular job, and asking them to add three
     numbers on a phone in somebody's kitchen is how a client gets billed for a
     transposed digit.

     THE TOTAL ADDS UP AS THEY TYPE, in the client's own format, so the figure
     they are about to send is on screen before they send it. That is also what
     catches the transposed digit: ₦480,000 and ₦48,000 read almost the same in
     a text box and not at all the same on a total line.

     THE PLATFORM LINE IS NOT AN INPUT and is drawn as a fact, not a field. */
  function priceForm(j, id) {
    var draft = state.priceDraft[j.id] || {};
    var p = previewPrice(draft.service, draft.materials);

    return '<div class="price-form">' +
      '<label class="field-label" for="svc-' + id + '">Service fee (your labour)</label>' +
      '<input class="field" type="number" min="1" step="1" inputmode="numeric" ' +
        'id="svc-' + id + '" data-service="' + id + '" ' +
        'placeholder="0" aria-label="Your service fee in naira" ' +
        'value="' + esc(draft.service || '') + '" />' +

      '<label class="field-label" for="mat-' + id + '" style="margin-top:14px">' +
        // The same words the client is shown on their bill. A worker typing
        // under "Materials" and a client reading "Material used" is one figure
        // with two names, which is how a query starts.
        'Material used <span class="faint">— leave empty if none</span></label>' +
      '<input class="field" type="number" min="0" step="1" inputmode="numeric" ' +
        'id="mat-' + id + '" data-materials="' + id + '" ' +
        'placeholder="0" aria-label="Cost of materials in naira" ' +
        'value="' + esc(draft.materials || '') + '" />' +

      '<label class="field-label" for="note-' + id + '" style="margin-top:14px">' +
        'What were the materials? <span class="faint">— optional</span></label>' +
      '<input class="field" type="text" maxlength="200" ' +
        'id="note-' + id + '" data-materials-note="' + id + '" ' +
        'placeholder="Tap, washers, 2m of pipe" aria-label="What the materials were" ' +
        'value="' + esc(draft.note || '') + '" />' +

      /* The sum, live. Rendered even before anything is typed, so the shape of
         what the client will see is visible from the start rather than
         appearing only once it is too late to reconsider. */
      '<div class="price-sum" aria-live="polite">' +
        '<div class="eyebrow" style="margin-bottom:12px">What the client pays</div>' +
        moneyRow('Service fee', p ? naira(p.service) : '—') +
        moneyRow('Material used', p ? naira(p.materials) : '—') +
        moneyRow('Platform', p ? naira(p.platform) : '—',
                 "EBUTECH's fee for running the job") +
        '<div class="rule"></div>' +
        moneyRow('Total', p ? naira(p.total) : '—', null, true) +
      '</div>' +

      '<button class="btn" style="margin-top:16px" data-action="complete" data-id="' + id + '"' +
        (p ? '' : ' disabled') + '>Job done</button>' +
      '<p class="hint">EBUTECH collects this from the client and pays you ' +
        'afterwards — never take cash or a transfer into your own account.</p>' +
    '</div>';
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
                 '<p class="hint">This job is done remotely — nobody travels. When you accept, ' +
                 'the client is sent a start code. Ask them for it when you are ready to begin.</p>';
        }
        return '<p class="hint hint-ok">✓ You accepted this job.</p>' +
               '<div class="inline-form">' +
                 '<input class="field" type="text" inputmode="numeric" maxlength="6" ' +
                   'placeholder="6-digit code" data-code="' + id + '" aria-label="Client\'s 6-digit start code" />' +
                 '<button class="btn" data-action="validate" data-id="' + id + '">Start work</button>' +
               '</div>' +
               '<p class="hint">Message or call the client, agree what you are doing, then ask ' +
               'for their start code. Entering it starts the job.</p>';
      case 'in_progress':
        return '<p class="hint hint-ok">✓ Start code validated — work started</p>' +
               priceForm(j, id);
      default:
        return '<p class="hint hint-ok">✓ Completed' +
                 (j.quotedAmount ? ' · ' + naira(j.quotedAmount) : '') + '</p>' +
               '<p class="hint">Payment is handled by EBUTECH. Your earnings appear under Earnings.</p>';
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
    var head = openId ? '' : '<h1 class="screen-title">EBUCHAT</h1>' +
      '<p class="hint" style="margin:-8px 0 16px">Your conversations</p>';
    return head + P.chatShell({
      list: chatList(openId),
      thread: thread,
      blankIcon: icon('i-chat'),
      blankTitle: 'Your conversations',
      blankText: 'Pick a job on the left to read it, or send the client a message.',
    });
  }

  /** Everything about a conversation worth matching a search against. */
  function chatHaystack(c) {
    var cp = c.counterpart || {};
    return [cp.name, c.service, c.category, c.code]
      .filter(Boolean).join(' ').toLowerCase();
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
    if (state.convError && !(state.conversations || []).length) {
      return '<div class="card"><p class="hint hint-error">' + esc(state.convError) + '</p>' +
        '<button class="btn btn-quiet" data-action="retry-chats" style="margin-top:12px">Try again</button></div>';
    }
    if (!state.conversations) {
      return '<div class="card"><p class="hint">Loading…</p></div>';
    }
    if (!state.conversations.length) {
      return '<div class="empty">' +
        '<div class="empty-title">No conversations yet</div>' +
        '<p class="empty-text">When you are assigned a job, you can message the ' +
          'client here.</p>' +
      '</div>';
    }

    /* SEARCH — the client's name, the service, or the booking code. Filters
       what is already loaded (the whole inbox arrives in one call), so typing
       is instant. A worker with thirty jobs behind them cannot otherwise find
       the one they need to look back at. */
    var q = String(state.chatQuery || '').trim().toLowerCase();
    var shown = q ? state.conversations.filter(function (c) {
      return chatHaystack(c).indexOf(q) !== -1;
    }) : state.conversations;

    var box = '<div class="chat-search">' +
      icon('i-search') +
      '<input class="chat-search-in" id="chatQ" type="search" ' +
        'placeholder="Search a client, service or code" ' +
        'aria-label="Search your conversations" value="' + esc(state.chatQuery || '') + '" />' +
      (q ? '<button class="chat-search-x" data-chat-clear aria-label="Clear search">'
        + icon('i-close') + '</button>' : '') +
    '</div>';

    if (!shown.length) {
      return '<div class="chat-list">' + box +
        '<div class="empty" style="padding-top:32px">' +
          '<div class="empty-title">Nothing matches “' + esc(state.chatQuery) + '”</div>' +
          '<p class="empty-text">Search by the client\'s name, the service, or the ' +
            'booking code.</p>' +
        '</div></div>';
    }

    return '<div class="chat-list">' + box + shown.map(function (c) {
      var last = c.lastMessage;
      var mine = last && last.from === 'worker';
      var unread = c.unread > 0;
      var cp = c.counterpart || {};
      var who = cp.name || 'Client';
      return '<button class="chat-row' + (c.id === openId ? ' is-open' : '') +
        '" data-chat="' + esc(c.id) + '">' +
        P.avatar(who, cp.photoUrl, { dot: unread }) +
        '<span class="chat-main">' +
          '<span class="chat-top">' +
            '<span class="chat-name' + (unread ? ' is-unread' : '') + '">' + esc(who) + '</span>' +
            (last ? '<span class="chat-when">' + esc(P.shortWhen(last.createdAt)) + '</span>' : '') +
          '</span>' +
          '<span class="chat-preview' + (unread ? ' is-unread' : '') + '">' +
            (last ? (mine ? 'You: ' : '') + esc(last.body) : 'No messages yet') +
          '</span>' +
          '<span class="chat-bottom">' +
            '<span class="chat-service">' + (c.isRemote ? '🌐 ' : '') + esc(c.service) + '</span>' +
            (!c.canSend ? '<span class="chat-closed">Closed</span>' : '') +
            (unread ? '<span class="chat-badge">' + esc(String(c.unread > 9 ? '9+' : c.unread)) + '</span>' : '') +
          '</span>' +
        '</span>' +
      '</button>';
    }).join('') + '</div>';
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
        '<button class="icon-btn chat-back" data-action="chats" aria-label="Back to conversations">' +
          icon('i-back') + '</button>' +
        P.avatar(who, photo, { small: true }) +
        '<span class="chat-head-body">' +
          '<span class="chat-head-name">' + esc(who) + '</span>' +
          // NOT .chat-head-role. The client's side puts the worker's PROFESSION
          // there, and reusing the slot here put the service under the client's
          // name — so "Backend developer" read as the client's job title.
          // This is the job the conversation is about, and the icon and the
          // booking code are what make it read that way.
          (service
            ? '<span class="chat-head-job">' + icon('i-jobs') +
                '<span>' + esc(service) + (code ? ' · ' + esc(code) : '') + '</span>' +
              '</span>'
            : '') +
        '</span>' +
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
            ? 'Anything you agree with ' + esc(String(who).split(' ')[0]) +
              ' is worth putting in writing — this thread is the record if the ' +
              'job is ever queried.'
            : 'No messages were sent on this job.') +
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
      h += '<form class="chat-composer" id="chatForm">' +
        '<textarea class="chat-input" id="chatBox" rows="1" maxlength="2000" ' +
          'placeholder="Message" aria-label="Message"></textarea>' +
        '<button class="chat-send" type="submit" aria-label="Send"' +
          (state.sending ? ' disabled' : '') + '>' + icon('i-arrow') + '</button>' +
      '</form>';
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

  function viewEarnings() {
    var e = state.earnings;
    var h = '<h1 class="screen-title">Earnings</h1>';
    if (!e) {
      if (state.earningsError) {
        return h + '<div class="empty">' +
          '<div class="empty-title">Could not load your earnings</div>' +
          '<p class="empty-text">' + esc(state.earningsError) + ' Nothing has been ' +
            'lost — your payouts are recorded on your account whether or not this ' +
            'screen can reach them.</p>' +
          '<button class="btn btn-quiet btn-auto" data-retry-earnings>Try again</button>' +
        '</div>';
      }
      return h + '<div class="skeleton skeleton-card"></div>';
    }

    var payouts = e.payouts || [];
    var processing = payouts.filter(function (p) { return p.status === 'processing' || p.status === 'pending'; });
    var procTotal = processing.reduce(function (s, p) { return s + (p.amountUsd || 0); }, 0);
    var hasRating = !!(e.rating && e.rating.count);

    h += '<div class="earn-hero">' +
      '<span class="eyebrow is-accent is-sm">Next payout · estimated</span>' +
      '<span class="earn-amount">' + usd(e.estimatedNextPayoutUsd) + '</span>' +
      '<span class="earn-sub">From ' + (e.estimatedFromJobs || 0) + ' completed and paid job' +
        (e.estimatedFromJobs === 1 ? '' : 's') + ' awaiting payout.</span>' +
      (procTotal > 0
        ? '<div class="earn-processing">' +
            '<span class="tag is-accent"><span class="dot"></span>On its way</span>' +
            '<span>' + usd(procTotal) + ' across ' + processing.length + ' payout' +
              (processing.length === 1 ? '' : 's') + ' being processed</span>' +
          '</div>'
        : '') +
    '</div>';

    /* Three counts, on one row. The third used to sit alone underneath with a
       `grid-template-columns` override on a flex container, which does
       nothing — so it stretched the full width and left a hole beside it. */
    h += '<div class="sec"><span class="eyebrow">Where you stand</span></div>';
    h += '<div class="tiles">' +
      tile(String(e.jobsCompleted || 0), 'Jobs done') +
      tile(hasRating ? e.rating.avg.toFixed(1) : '—',
           hasRating ? e.rating.count + ' review' + (e.rating.count === 1 ? '' : 's') : 'No reviews yet') +
      tile(String(e.lifetimeJobsPaid || 0), 'Paid jobs') +
    '</div>';

    /* A RECORD, drawn the way the booking timeline is: an index column, a
       fixed date column, figures that line up. That is also what makes it
       checkable line by line against a bank statement, which is the only
       reason a worker opens it. */
    if (payouts.length) {
      h += '<div class="rule is-strong" style="margin-top:22px"></div>';
      h += '<div class="sec" style="display:flex;align-items:baseline;justify-content:space-between">' +
        '<span class="eyebrow">Payout history</span>' +
        (payouts.length > 12 ? '<span class="small faint">Last 12 of ' + payouts.length + '</span>' : '') +
      '</div>';
      h += payouts.slice(0, 12).map(function (p, i) {
        var done = p.status === 'paid';
        var moving = p.status === 'processing';
        return '<div class="payout-row' + (done ? ' is-done' : '') + '">' +
          '<span class="tl-index">' + (i + 1 < 10 ? '0' : '') + (i + 1) + '</span>' +
          '<span class="row-body">' +
            '<span class="row-label">' + (esc(fmtDate(p.paidAt || p.createdAt)) || 'Scheduled') + '</span>' +
            '<span class="row-hint">' + (p.jobs || 0) + ' job' + (p.jobs === 1 ? '' : 's') + '</span>' +
          '</span>' +
          '<span style="text-align:right;display:flex;flex-direction:column;align-items:flex-end;gap:6px">' +
            '<span class="payout-amt">' + usd(p.amountUsd) + '</span>' +
            '<span class="tag' + (done ? '' : ' is-accent') + '">' +
              (moving ? '<span class="dot"></span>' : '') + esc(p.status) +
            '</span>' +
          '</span>' +
        '</div>';
      }).join('');
    }

    /* Where the money goes. Prompted, not buried, when it is not set up:
       earnings that cannot be sent anywhere are the one thing on this screen
       a worker needs to act on, and it is worth more than a settings row. */
    var py = state.payout;
    if (py && !py.isSetUp) {
      h += '<button class="row row-prompt" data-go="payout">' +
        '<span class="row-icon">' + icon('i-wallet') + '</span>' +
        '<span class="row-body"><span class="row-label">Set up where you get paid</span>' +
        '<span class="row-hint">We cannot send your earnings until we know where to send them.</span></span>' +
        '<span class="row-chev">' + icon('i-chev') + '</span>' +
      '</button>';
    } else {
      h += group('Payouts', [
        rowBtn('i-wallet', 'Payout account',
          py && py.bankName ? py.bankName + ' •••• ' + (py.accountLast4 || '') : 'Where your money goes',
          'data-go="payout"'),
      ]);
    }

    h += '<p class="hint" style="padding:0 var(--sp-wrap-x);margin-top:26px">' +
      'Payouts are processed periodically and reach your account within two ' +
      'business days. Never accept payment from a client directly — every ' +
      'EBUTECH job is paid to the company, and your earnings are paid out to ' +
      'you separately.</p>';
    return h;
  }

  /** "3 unread messages", or what EBUCHAT is for when there is nothing waiting. */
  function chatRowHint() {
    var n = (state.conversations || []).reduce(function (t, c) { return t + (c.unread || 0); }, 0);
    return n ? n + ' unread message' + (n === 1 ? '' : 's') : 'Message your clients';
  }

  function viewAccount() {
    var w = state.worker || {};
    var hasRating = !!(w.rating && w.rating.count);
    var cfg = state.config || {};
    var support = cfg.support || {};
    var agreement = (cfg.legal || []).filter(function (d) { return d.key === 'worker_agreement'; })[0];
    /* THE SAME MASTHEAD THE CUSTOMER ACCOUNT HAS — a gold wash falling out of
       the top of the screen, the portrait in its gold ring, the name and trade
       beside it, then a strip of figures. Two people looking at their EBUTECH
       account should be looking at the same screen; only the rows differ,
       because only their work does.

       It was CENTRED: a square initials block, a centred name, a centred role
       and a centred hint, stacked down the middle with nothing to align to.
       The circle is rule 1's one exception, made here for the reason it is
       made on the client side — everything else in this system is a container
       that a rectangle describes honestly, and a face is not a container. The
       worker's ID CARD photo stays square, because there it is the photograph
       on a credential rather than a portrait of you. */
    var h = '<div class="band">' +
      '<div class="band-id">' +
        '<span class="avatar-wrap">' +
          '<button class="avatar-edit" id="photoBtn" aria-label="Change your profile photo" ' +
            'style="border:none;background:none;padding:0;cursor:pointer">' +
            avatarHtml(w.photoUrl, w.fullName, 'avatar-lg') +
            '<span class="avatar-edit-badge">' +
              (state.uploading ? '<span class="small">…</span>' : icon('i-camera')) +
            '</span>' +
          '</button>' +
        '</span>' +
        '<div class="band-b">' +
          '<div class="band-n">' + esc(w.fullName || 'Professional') + '</div>' +
          '<div class="band-e">' +
            esc([w.profession || 'Professional', w.state].filter(Boolean).join(' · ')) +
          '</div>' +
          '<div class="band-e" style="color:var(--n200);letter-spacing:.06em">' +
            esc(w.workerNumber || '') + '</div>' +
          // Verified by EBUTECH — the whole proposition, and the one thing on
          // this screen a client is trusting.
          '<span class="vchip">' + icon('i-check') + ' Verified professional</span>' +
        '</div>' +
      '</div>' +

      '<div class="stats">' +
        '<div class="stat"><div class="stat-v">' +
          (hasRating ? esc(w.rating.avg.toFixed(1)) : '—') + '</div>' +
          '<div class="stat-l">' +
            (hasRating ? w.rating.count + ' review' + (w.rating.count === 1 ? '' : 's') : 'No reviews') +
          '</div></div>' +
        '<div class="stat"><div class="stat-v">' + (w.jobsCompleted || 0) + '</div>' +
          '<div class="stat-l">Jobs done</div></div>' +
        /* "Mar 2026", not "March 2026" — a stat tile is a third of 390px minus
           padding, about 118px, and the long month name does not fit one. The
           Worker Number went under the name for the same reason: its label
           truncated to "Worker Num…" here, which is worse than useless. */
        '<div class="stat"><div class="stat-v stat-sm">' + esc(sinceMonth(w.createdAt)) + '</div>' +
          '<div class="stat-l">Joined</div></div>' +
      '</div>' +
    '</div>';

    if (!w.photoUrl) {
      h += '<button class="prompt" id="photoPrompt">' +
        '<span class="prompt-ic">' + icon('i-camera') + '</span>' +
        '<span class="prompt-b">' +
          '<span class="prompt-t">Add your profile photo</span>' +
          '<span class="prompt-s">Clients see it before they open the door.</span>' +
        '</span>' +
        '<span class="row-chev">' + icon('i-chev') + '</span>' +
      '</button>';
    }

    /* NO SECOND STAT STRIP. Rating and jobs-completed are in the band above,
       and the same number twice on one screen reads as two facts — a reader
       who notices they match has learnt nothing for the effort of checking. */

    // Work.
    h += group('Work', [
      rowBtn('i-jobs', 'My jobs', 'Assigned, active and finished', 'data-go="jobs"'),
      rowBtn('i-chat', 'EBUCHAT', chatRowHint(), 'data-go="chats"'),
      rowBtn('i-wallet', 'Earnings and payouts', "What you've earned and been paid", 'data-go="earnings"'),
      rowBtn('i-shield', 'Payout account', 'Where your money is sent', 'data-go="payout"'),
      rowBtn('i-id', 'My EBUTECH ID', 'The code your client checks', 'data-go="id"'),
    ]);

    // Details.
    h += group('Your details', [
      rowStatic('i-id', 'Worker Number', w.workerNumber || '—'),
      w.email ? rowStatic('i-mail', 'Email', w.email) : '',
      w.phone ? rowStatic('i-phone', 'Phone', w.phone) : '',
      w.state ? rowStatic('i-pin', 'Area', w.state) : '',
    ]);

    // Preferences. The notification switches are enforced server-side at send
    // time, so turning one off really does stop the push — the same control
    // the app offers. (An Appearance row lived here too, until the portal
    // became dark-only.)
    var prefs = w.notificationPrefs || {};
    h += group('Preferences', [
      prefRow('newJobs', 'New job assignments',
              'When EBUTECH assigns you a job', prefs.newJobs !== false),
      prefRow('payouts', 'Payouts',
              "When a payout is processing and when it's paid", prefs.payouts !== false),
    ]);

    // Support.
    var supportRows = [];
    if (support.whatsapp) {
      supportRows.push('<a class="row" href="' + esc(support.whatsapp) + '" target="_blank" rel="noopener noreferrer">' +
        '<span class="row-icon">' + icon('i-chat') + '</span>' +
        '<span class="row-body"><span class="row-label">Chat with EBUTECH</span>' +
        '<span class="row-hint">' + esc(support.phone || '') + '</span></span>' +
        '<span class="row-chev">' + icon('i-chev') + '</span></a>');
    }
    if (agreement) {
      supportRows.push('<a class="row" href="' + esc(agreement.url) + '" target="_blank" rel="noopener noreferrer">' +
        '<span class="row-icon">' + icon('i-doc') + '</span>' +
        '<span class="row-body"><span class="row-label">Worker Agreement</span>' +
        '<span class="row-hint">The terms you work under</span></span>' +
        '<span class="row-chev">' + icon('i-chev') + '</span></a>');
    }
    if (supportRows.length) h += group('Support', supportRows);

    // Sign out.
    h += '<div class="group"><div class="group-body">' +
      '<button class="row row-danger" data-signout>' +
        '<span class="row-icon" style="color:var(--danger)">' + icon('i-logout') + '</span>' +
        '<span class="row-body"><span class="row-label">Sign out</span></span>' +
      '</button>' +
    '</div></div>';

    h += '<p class="hint" style="text-align:center;padding:0 10px">' +
      'Never accept payment into your own account. Every EBUTECH job is paid to ' +
      'the company account, and your earnings are paid out to you separately.</p>';

    return h;
  }

  /**
   * A notification switch. Rendered as a real checkbox so it is keyboard
   * reachable and announced correctly, with the visual switch drawn in CSS.
   */
  function prefRow(key, label, hint, on) {
    return '<label class="row" style="cursor:pointer">' +
      '<span class="row-icon">' + icon('i-bell') + '</span>' +
      '<span class="row-body"><span class="row-label">' + esc(label) + '</span>' +
      '<span class="row-hint">' + esc(hint) + '</span></span>' +
      '<span class="switch">' +
        '<input type="checkbox" data-pref="' + esc(key) + '"' + (on ? ' checked' : '') + ' />' +
        '<span class="switch-track"><span class="switch-thumb"></span></span>' +
      '</span>' +
    '</label>';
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
      '<span class="row-chev">' + icon('i-chev') + '</span>' +
    '</button>';
  }

  function rowStatic(ic, label, value) {
    return '<div class="row row-static">' +
      '<span class="row-icon">' + icon(ic) + '</span>' +
      '<span class="row-body"><span class="row-label">' + esc(label) + '</span></span>' +
      '<span class="row-value">' + esc(value) + '</span>' +
    '</div>';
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
        '<button class="icon-btn" data-go="earnings" aria-label="Back to earnings">' +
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
            : '<div class="py-confirm-warn">This is not your name. That is fine if it is your ' +
              'own account under a different spelling, or a family account — we will check it ' +
              'before your first payout.</div>') +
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
      h += '<p class="hint" style="text-align:center">EBUTECH will never ask for your PIN by phone, email or message.</p>';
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
        'You can keep working before this is set up &mdash; your earnings are already counting. ' +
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
          'Nothing is lost &mdash; your earnings are still counting.</span>' +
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

  function viewId() {
    var w = state.worker || {};
    /* The shared pushed-screen header, so this owns the same gutter every
       other screen does. It was a bare flex row with no padding, which put
       "My EBUTECH ID" hard against the left edge and the Done button hard
       against the right. */
    return '<div class="detail-head">' +
        '<button class="icon-btn" data-go="account" aria-label="Back to your account">' +
          icon('i-back') + '</button>' +
        '<h1 class="h1" style="flex:1;min-width:0">My EBUTECH ID</h1>' +
      '</div>' +
      '<div class="rule is-strong"></div>' +
      '<div class="idcard">' +
        '<div class="idcard-word">EBUTECH</div>' +
        '<div class="idcard-id">' +
          avatarHtml(w.photoUrl, w.fullName, 'avatar-lg idcard-photo') +
          '<div class="idcard-b">' +
            '<span class="eyebrow is-accent is-sm">Verified professional</span>' +
            '<div class="idcard-name">' + esc(w.fullName || 'Professional') + '</div>' +
            '<div class="idcard-role">' +
              esc([w.profession || 'Professional', w.state].filter(Boolean).join(' · ')) + '</div>' +
            '<div class="idcard-num">' + esc(w.workerNumber || '') + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="idcard-code-label">Verification code</div>' +
        '<div class="idcard-code">' + esc(w.verificationCode || '—') + '</div>' +
      '</div>' +
      '<p class="idcard-hint">Show this to your client. It matches the code EBUTECH ' +
        'emailed them when you set off, and proves you are the professional they ' +
        'are expecting.</p>' +
      '<div class="rule is-strong" style="margin-top:24px"></div>' +
      /* A PLAIN ROW, not a second gold block. One gold construction per
         screen, and on this one the gold belongs to the code. */
      '<div class="row row-static" style="align-items:flex-start">' +
        '<span class="row-icon">' + icon('i-shield') + '</span>' +
        '<span class="row-body">' +
          '<span class="row-label">Their code, then yours</span>' +
          '<span class="row-hint" style="white-space:normal">Your client will also give ' +
            'you a 6-digit arrival code to enter on the job. Never ask them to pay you ' +
            'directly, and never share your PIN with anyone — including someone claiming ' +
            'to be from EBUTECH.</span>' +
        '</span>' +
      '</div>';
  }

  // ── Render ───────────────────────────────────────────────────────────────
  var VIEWS = {
    home: viewHome, jobs: viewJobs, earnings: viewEarnings, account: viewAccount,
    id: viewId, chats: viewChats, chat: viewChat, notifications: viewNotifications,
    payout: viewPayout,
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
    + 'input[data-materials-note], input[data-payout-acct], input[data-payout-pin], #chatBox';
  function inputKey(el) {
    if (el.hasAttribute('data-code')) return 'c:' + el.getAttribute('data-code');
    if (el.id === 'chatQ') return 'chatq';
    if (el.hasAttribute('data-service')) return 's:' + el.getAttribute('data-service');
    if (el.hasAttribute('data-materials')) return 'm:' + el.getAttribute('data-materials');
    if (el.hasAttribute('data-materials-note')) return 'n:' + el.getAttribute('data-materials-note');
    // The payout form. The background refresh fires on a timer, and a
    // half-typed account number or PIN is squarely in the path of it.
    if (el.hasAttribute('data-payout-acct')) return 'py-acct';
    if (el.hasAttribute('data-payout-pin')) return 'py-pin';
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
    viewEl.innerHTML = fn();
    restoreInputs(saved);

    // THE RULE, which is what every app with a tab bar does: a tab lights only
    // when the screen is INSIDE that tab's stack. The ID card is reached from
    // Account, so Account stays lit; a conversation is about a job, so EBUCHAT
    // sits with Jobs.
    //
    // The notification feed is reached from the BELL in the top bar, so it is
    // inside no tab and lights none — `null`, not a fallback. Lighting an
    // arbitrary tab tells someone they are somewhere they never went.
    var navView = state.view === 'notifications' ? null
      : (state.view === 'id' ? 'account'
      // The payout account is reached from Earnings, so Earnings stays lit.
      : (state.view === 'payout' ? 'earnings'
      : (['chats', 'chat'].indexOf(state.view) !== -1 ? 'jobs' : state.view)));
    document.querySelectorAll('.tab').forEach(function (t) {
      t.setAttribute('aria-selected', String(!!navView && t.dataset.view === navView));
    });

    // A badge means "something needs you". Unread messages are waiting on a
    // reply; a count of jobs you already know about is not.
    var badge = document.getElementById('jobsBadge');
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

    // A conversation owns the screen on a phone: no top bar, no tab bar.
    P.chatMode(['chats', 'chat'].indexOf(state.view) !== -1,
              state.view === 'chat' && !!state.param);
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
    go(fallback || 'home');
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

  function writeHash(view, param) {
    var h = '#/' + view + (param ? '/' + encodeURIComponent(param) : '');
    if (location.hash !== h) {
      history.pushState(null, '', h);
      state.depth += 1;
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
    return { view: v, param: p };
  }

  window.addEventListener('popstate', function () {
    state.depth = Math.max(0, state.depth - 1);
    var r = readHash();
    go(r.view, r.param, { fromHash: true });
  });

  function go(view, param, opts) {
    state.view = view;
    state.param = param || null;
    if (!(opts && opts.fromHash)) writeHash(view, param);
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
    if (view === 'payout') {
      loadPayout().then(render);
      // The bank list is only needed if they open the form, but fetching it
      // now means the select is populated the instant they tap Add, rather
      // than showing a spinner where the first field should be.
      loadBanks().then(render);
    }
    if (view === 'chats') {
      loadConversations().then(render);
    }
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
    }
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
    if (!body || state.sending) return;
    var id = state.param;
    state.sending = true;
    form.querySelector('.chat-send').disabled = true;

    api('/api/worker/jobs/' + encodeURIComponent(id) + '/messages', 'POST', { body: body })
      .then(function () {
        // Cleared only once it is stored. Losing what someone wrote because the
        // network blinked is the one thing a chat must never do.
        box.value = '';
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

  /* Scroll a job block into view on the Jobs screen and mark it, so arriving
     from Home lands on the job you tapped rather than at the top of a list.
     After render(), because the block does not exist until the view swaps. */
  function focusJob(id) {
    if (!id) return;
    requestAnimationFrame(function () {
      var el = viewEl.querySelector('[data-job="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]');
      if (!el) return;
      el.scrollIntoView({ block: 'start', behavior: 'smooth' });
      el.classList.add('is-focus');
      setTimeout(function () { el.classList.remove('is-focus'); }, 2200);
    });
  }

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
    var id = el.dataset.service || el.dataset.materials || el.dataset.materialsNote;
    if (!id) return;

    var d = state.priceDraft[id] || (state.priceDraft[id] = {});
    if (el.dataset.service != null) d.service = el.value;
    if (el.dataset.materials != null) d.materials = el.value;
    if (el.dataset.materialsNote != null) d.note = el.value;

    var form = el.closest('.price-form');
    if (!form) return;
    var sum = form.querySelector('.price-sum');
    var done = form.querySelector('[data-action="complete"]');
    var p = previewPrice(d.service, d.materials);
    if (sum) {
      sum.innerHTML = '<div class="eyebrow" style="margin-bottom:12px">What the client pays</div>' +
        moneyRow('Service fee', p ? naira(p.service) : '—') +
        moneyRow('Material used', p ? naira(p.materials) : '—') +
        moneyRow('Platform', p ? naira(p.platform) : '—',
                 "EBUTECH's fee for running the job") +
        '<div class="rule"></div>' +
        moneyRow('Total', p ? naira(p.total) : '—', null, true);
    }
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

    if (e.target.closest('[data-signout]')) {
      sheet({
        title: 'Sign out?',
        text: "You'll need your Worker Number and PIN to sign back in.",
        confirm: 'Sign out', danger: true,
      }).then(function (ok) {
        if (ok === null) return;
        api('/api/worker/auth/logout', 'POST').catch(function () {}).then(signOutLocal, signOutLocal);
      });
      return;
    }

    if (e.target.closest('#photoBtn, #photoPrompt')) { photoInput.click(); return; }

    /* Home leads with a job; its buttons live on Jobs. Tapping it used to
       just `go('jobs')` and drop the worker at the top of a list that can be
       a dozen long — so on a busy day the "Accept or decline" they tapped put
       them somewhere they had to go looking. Now the Jobs view scrolls that
       job into view and outlines it for a moment. */
    var focus = e.target.closest('[data-job-focus]');
    if (focus) { go('jobs'); focusJob(focus.dataset.jobFocus); return; }

    if (e.target.closest('[data-chat-clear]')) {
      state.chatQuery = '';
      paintChatList();
      var qBox = document.getElementById('chatQ');
      if (qBox) qBox.focus();
      return;
    }

    var row = e.target.closest('[data-chat]');
    if (row) { go('chat', row.dataset.chat); return; }

    var del = e.target.closest('[data-notif-del]');
    if (del) { deleteNotification(del.dataset.notifDel); return; }
    var open = e.target.closest('[data-notif-open]');
    if (open) { openNotification(open.dataset.notifJob); return; }

    var btn = e.target.closest('button[data-action]');
    if (!btn) return;
    handleAction(btn);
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
    if (action === 'back') { goBack(btn.dataset.fallback); return; }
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
      var p = previewPrice(d.service, d.materials);
      /* An empty box is Number('') === 0, so "greater than zero" is the check
         that matters: without it a mis-tap completes the job at zero naira and
         the client is billed nothing. previewPrice() returns null for that and
         for anything else that is not money. */
      if (!p) { setJobMsg(id, 'Enter your service fee for this job.', 'error'); return; }
      if (p.service > 100000000 || p.materials > 100000000) {
        setJobMsg(id, 'That amount looks too large. Please check it.', 'error');
        return;
      }
      /* THE FIGURE, ONCE, FORMATTED, before it becomes a charge. ₦480,000 and
         ₦48,000 read almost the same in a text box; on a confirmation line
         they do not, and this is the last place a slipped digit can be caught. */
      sheet({
        title: 'Complete this job?',
        text: 'The client will be asked to pay ' + naira(p.total) + ' — '
          + naira(p.service) + ' service'
          + (p.materials ? ' + ' + naira(p.materials) + ' materials' : '')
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
          materialsNote: (d.note || '').trim() || undefined,
        }).then(function (r) { delete state.priceDraft[id]; return r; }));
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
        run(btn, id, api('/api/worker/jobs/' + encodeURIComponent(id) + '/on-my-way', 'PATCH', p || {}));
      });
      return;
    }

    var paths = { accept: '/accept', arrived: '/arrived' };
    if (!paths[action]) return;
    run(btn, id, api('/api/worker/jobs/' + encodeURIComponent(id) + paths[action], 'PATCH'));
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

  function run(btn, id, promise) {
    btn.disabled = true;
    promise.then(function (d) {
      setJobMsg(id, d.message || 'Done.', 'success');
      toast(d.message || 'Updated.', 'ok');
      return refresh();
    }).catch(function (err) {
      setJobMsg(id, err.message, 'error');
      toast(err.message, 'error');
      btn.disabled = false;
    });
  }

  function refresh() {
    return Promise.all([
      loadJobs(), loadEarnings(),
      loadConversations().catch(function () {}),
      loadNotifUnread(),
      loadWorker().catch(function () {}),
    ])
      .then(render);
  }

  // ── Profile photo ────────────────────────────────────────────────────────
  photoInput.addEventListener('change', function () {
    var file = photoInput.files && photoInput.files[0];
    photoInput.value = '';                    // let the same file be re-picked
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { toast('That photo is too large. Use one under 5MB.', 'error'); return; }

    state.uploading = true;
    render();

    var fd = new FormData();
    fd.append('photo', file);
    // No Content-Type header: the browser must set it, boundary included.
    fetch('/api/worker/me/photo', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token },
      body: fd,
    }).then(function (res) {
      return res.json().then(function (d) {
        if (!res.ok) throw new Error((d && d.message) || 'Could not update your photo.');
        return d;
      });
    }).then(function (d) {
      if (d.data && d.data.worker) state.worker = d.data.worker;
      toast('Photo updated.', 'ok');
    }).catch(function (err) {
      toast(err.message || 'Could not update your photo.', 'error');
    }).then(function () {
      state.uploading = false;
      render();
    });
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
  loadWorker()
    .then(function () {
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
    .catch(function () { signOutLocal(); });

  // Coming back to the tab after a while: refresh quietly so a job assigned in
  // the meantime is already there.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && state.worker) refresh().catch(function () {});
  });
})();
