/* account-page.js — the customer's signed-in account.
 *
 * Rebuilt as a small single-page app on the shared portal design system, so the
 * website account matches the mobile app rather than the marketing site:
 *
 *   Home       what is happening right now — the live booking, and the two
 *              things people come here to do
 *   Bookings   active and past, with a real detail view behind each
 *   Account    a hub: profile (with photo), addresses, notifications,
 *              security, support, legal, sign out
 *
 * Constraints that shaped it:
 *
 *  • No framework, no build step — served straight off disk like the worker
 *    portal, and sharing its stylesheet.
 *  • The httpOnly `cjwt` cookie authenticates every same-origin request; there
 *    is no token in JS to steal. A 401 bounces to /login?next=/account.
 *  • Every interpolated value goes through esc(). Booking fields carry
 *    free text the customer typed and names the worker supplied.
 *  • No URL is hardcoded: support, legal and site destinations come from
 *    /api/app-config, the same source the app reads.
 *  • Views are addressable (#/bookings, #/booking/EBU-XXXXXX) so the back
 *    button and a refresh both land where the customer was.
 */
/* THE OPENING COVER, taken down. It is in the page from the first byte
   (partials/ebu-open.ejs) and stays for at least 3.5 s from the start of
   the page load, the app's opening hold. Not again straight after a sign-in
   (client-auth.js already held for 3.5 s, and says so in sessionStorage),
   and not for an automated browser unless ?opening=1 asks for it, so the
   check scripts are not slowed down by a cover a person needs to see. */
(function () {
  var el = document.getElementById('ebuOpen');
  if (!el) return;
  var skip = false;
  try {
    var at = Number(sessionStorage.getItem('ebu_open_at')) || 0;
    if (at && Date.now() - at < 20000) skip = true;
    sessionStorage.removeItem('ebu_open_at');
  } catch (e) { /* storage blocked: show it */ }
  if (navigator.webdriver && !/[?&]opening=1/.test(location.search)) skip = true;
  if (skip) { el.remove(); return; }
  var left = 3500 - (window.performance && performance.now ? performance.now() : 0);
  setTimeout(function () {
    el.classList.add('is-gone');
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 400);
  }, Math.max(0, left));
})();

(function () {
  'use strict';

  // Shell behaviour shared with the worker portal — the rail, the keyboard
  // plumbing, and the pieces a conversation is drawn from. See portal-chrome.js.
  var P = window.EbuPortal;

  var AUTH = '/api/client/auth';
  var CLIENT = '/api/client';
  var RAIL_KEY = 'ebutech_account_rail';

  var viewEl = document.getElementById('view');
  var toastHost = document.getElementById('toastHost');

  /* ── GUEST MODE: the public shop (/shop, app.js) ─────────────────────────
     The same page for somebody not signed in, limited to the shop, a product
     and the basket. The server sends no tabs and no bell; this keeps the
     router inside those three views and calls only public endpoints (the
     catalogue and the quote). Anything else, checkout first among them,
     asks them to sign in and comes back. The links are the server's
     (data-link-* on .app, from siteConfig.LINKS): rule 1. */
  var appEl = document.querySelector('.app');
  var GUEST = !!(appEl && appEl.getAttribute('data-guest') === '1');
  var GUEST_VIEWS = { store: 1, product: 1, cart: 1 };
  function pageLink(k, fallback) {
    var v = appEl && appEl.getAttribute('data-link-' + k);
    return v && v.charAt(0) === '/' ? v : fallback;
  }
  var LINK = {
    login: pageLink('login', '/login'), create: pageLink('create', '/create-account'),
    account: pageLink('account', '/account'), shop: pageLink('shop', '/store'), home: pageLink('home', '/'),
  };
  /** The account address of a view: where a guest returns after signing in. */
  function accountHref(view, param) {
    return LINK.account + '#/' + view + (param ? '/' + encodeURIComponent(param) : '');
  }
  function signInTo(view, param) {
    location.href = LINK.login + '?next=' + encodeURIComponent(accountHref(view || 'store', param));
  }
  var photoInput = document.getElementById('photoInput');

  var state = {
    view: 'home',
    // EBUTECH Support: Help Center articles, conversations, the open chat.
    support: { meta: null, articles: null, convs: null, unread: 0, chat: null, q: '', timer: null, entering: 0 },
    param: null,          // booking code, when the view is a detail
    client: null,
    bookings: null,       // null = not loaded, [] = loaded and empty
    bookingsError: null,
    detail: {},           // code -> tracker payload
    detailError: null,
    config: null,
    uploading: false,
    bookingTab: 'active',
    // The arrival / start code, once fetched. Kept per booking code and never
    // persisted: it is a one-time secret and it dies with the tab.
    arrivalCode: {},
    arrivalBusy: null,
    arrivalError: null,
    arrivalErrorFor: null,
    /* The rating being composed, and WHICH BOOKING it is for. "One at a time —
       you are looking at one job" was true of the screen and not of the state:
       the stars stayed picked when you left, so the next rateable job opened
       pre-rated. `rateStarsFor` is what ties them to one booking. */
    rateStars: 0,
    rateStarsFor: null,
    rateBusy: null,
    rateError: null,
    /* THE WORKER'S CAPPED PRICE CHANGE. It blocks the job — nobody travels
       until the client answers — so it is a decision this screen owns rather
       than a notice it displays. One at a time: a booking has at most one. */
    adjustBusy: null,
    adjustError: null,
    adjustErrorFor: null,
    /* "Something went wrong with this job." Collapsed until it is wanted: a
       complaint form open on a booking somebody is happy with reads as EBUTECH
       expecting trouble, and it invites one.
       `reportKinds` is per booking because which kinds are offered depends on
       the stage and on whether anything has been paid. */
    reportOpen: null,      // the booking code whose form is open
    reportKinds: {},       // code -> { kinds, refundNote }
    reportKind: null,      // the kind being written up
    reportBusy: false,
    reportError: null,
    // Book-a-service, held in state rather than read off the DOM: this view
    // re-renders whenever the catalogue or the state list arrives, and a form
    // that reads itself from the DOM loses half of what was typed each time.
    catalogue: null,       // null = not loaded
    catalogueError: null,
    states: null,          // { active: [...], all: [...] }
    searchQ: '',           // what is typed on #/search
    searchAll: false,      // "Browse all services" was pressed
    /* `services` IS THE BOOKING NOW, not `service`.
       A booking carries up to five pieces of work for one professional — the
       app has done this since the server started keeping them — and this page
       was still a single `<select>`, so a client who booked switches, sockets
       and a rewire on their phone could only book one of them on a laptop.
       `service` stays alongside it as the FIRST pick, because `bookIsRemote()`
       resolves remoteness off one service and the server still accepts
       `specificServiceId` from older clients. */
    basket: { categoryId: '', services: [] },
    /** True once a basket arrived from a category or search screen, so the
     *  form shows what was chosen instead of asking all over again. */
    basketHandedOver: false,
    /** Why the last tap was refused, shown where it was tapped. */
    pickRefused: null,
    /* ── THE RADIAL ──
       `handedOver` is per booking: the client tapped "See what you booked" and
       wants the details, so the ring steps aside until they ask for it back.
       `rdWatched` remembers that this visit SAW the search, which is what earns
       the short arrival beat when somebody is assigned. `rdReach` is the
       widening last drawn, so a re-render can spring from it rather than jump.
       `rdHint` is what a tap on a face is told; `rdNotice` is a refusal. */
    handedOver: {},
    rdWatched: {},
    rdReach: {},
    rdHint: null,
    rdNotice: null,
    rdTaken: null,
    rdDragging: false,
    // The booking flow's answers (freshBook, beside viewBook).
    book: freshBook(),
    booking: false,        // a submission is in flight
    // ── EBUCHAT ──
    conversations: null,
    // How many screens deep inside the app we are — see goBack().
    depth: 0,
    notifications: null,
    notifUnread: 0,
    notifNew: 0,
    notifError: null,   // null = not loaded
    convError: null,
    unreadByCode: {},      // code -> unread, for badges outside the inbox
    thread: {},            // code -> { messages, canSend, worker }
    threadError: null,
    sending: false,
    threadTimer: null,
    // The poll that keeps an open, MOVING booking honest — see startDetailPoll.
    detailTimer: null,
    liveTimer: null,
    /* Which of the booking's three tabs is open, per booking, once somebody
       has picked one. Unset means the booking decides. */
    /* Which tab (Job, Payment, Help) each booking is on, by code. ITS OWN KEY:
       it was a second `bookingTab` in this literal, which silently replaced the
       list's 'active', so the Bookings list opened on Past with neither segment
       lit, and choosing Active turned this map into a string. */
    bookingSection: {},
    /* In-app transfers, by reference (#/transfer/<ref>), and where a refusal
       of the transfer rail sends a booking: its own account and the card. */
    transfers: {}, transferError: null, transferStarting: false, transferChecking: false, trIntro: null,
    transferOff: {},
    /* Why a bank transfer to EBUTECH could not be started on a bill (Paystack
       off), by booking code or order number: { message }. A missing name is
       not a problem shown here: it is the #/pay-name page. */
    manualProblem: {},
    // The payment history (#/payments): null until loaded.
    payments: null, paymentsNext: null, paymentsError: null, paymentsMore: false,
    chatDraft: '',
  };

  // ── Helpers ──────────────────────────────────────────────────────────────
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function naira(n) {
    if (n == null || n === '') return '';
    // Anything unparseable renders NOTHING, not "₦NaN". A price is the one
    // thing on this screen a client acts on, and two letters where the amount
    // should be is worse than an empty space they can ask about.
    var v = Number(n);
    return isFinite(v) ? '₦' + v.toLocaleString('en-NG') : '';
  }

  /**
   * A parsed date, or null.
   *
   * THE try/catch WAS NOT DOING WHAT IT LOOKED LIKE IT WAS DOING.
   * `new Date('nonsense')` does not throw — it returns an Invalid Date, and
   * `.toLocaleDateString()` on one returns the literal string "Invalid Date".
   * So a malformed or missing timestamp rendered those two words into the
   * screen, in the place a date belongs, and the catch never fired. `fmtWhen`
   * already tested `isNaN`; these three did not. One helper now, so they
   * cannot disagree again.
   */
  function asDate(iso) {
    if (!iso) return null;
    var d = new Date(iso);
    return isNaN(d.getTime()) ? null : d;
  }

  function fmtDate(iso) {
    var d = asDate(iso);
    return d ? d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  }

  /** "Mar 2026" — the short form, for places that are a tile rather than a
      sentence. fmtMonthYear() keeps the long name for prose. */
  function fmtMonthYearShort(iso) {
    var d = asDate(iso);
    return d ? d.toLocaleDateString('en-NG', { month: 'short', year: 'numeric' }) : '';
  }

  function fmtMonthYear(iso) {
    var d = asDate(iso);
    return d ? d.toLocaleDateString('en-NG', { month: 'long', year: 'numeric' }) : '';
  }

  function greeting() {
    var h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
  }

  function firstName(c) {
    var n = String((c && c.fullName) || '').trim().split(/\s+/)[0];
    return n || 'there';
  }

  function initials(c) {
    var n = String((c && c.fullName) || '').trim();
    if (n) {
      return n.split(/\s+/).slice(0, 2).map(function (p) { return (p[0] || '').toUpperCase(); }).join('');
    }
    var e = String((c && c.email) || '').trim();
    return e ? e[0].toUpperCase() : '·';
  }

  function icon(id, cls) {
    return '<svg class="' + (cls || '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<use href="#' + id + '" /></svg>';
  }

  /* A Nigerian number the way people write it, as the app does
     (src/phone.ts formatPhone): 2348012345678 reads as 0801 234 5678.
     Anything that is not one is shown as it came. */
  function localPhone(p) {
    var d = String(p || '').replace(/\D/g, '');
    if (/^234\d{10}$/.test(d)) d = '0' + d.slice(3);
    if (!/^0\d{10}$/.test(d)) return String(p || '');
    return d.slice(0, 4) + ' ' + d.slice(4, 7) + ' ' + d.slice(7);
  }

  function avatarHtml(c, cls) {
    var k = 'avatar ' + (cls || 'avatar-sm');
    // The face-cropped 160px copy when there is one (NEW-49), not the original.
    var url = c && (c.avatarThumbUrl || c.avatarUrl);
    return url
      ? '<span class="' + k + '"><img src="' + esc(url) + '" alt="" /></span>'
      : '<span class="' + k + '">' + esc(initials(c)) + '</span>';
  }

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

  // ── API ──────────────────────────────────────────────────────────────────
  /**
   * Every request has a deadline.
   *
   * THIS IS WHY A BOOKING "JUST KEPT LOADING". `fetch()` has no timeout of its
   * own: on a stalled connection — a train, a lift, a phone handing over
   * between masts, which is most of a day on Nigerian mobile — the promise
   * simply never settles. Not rejected, not resolved. So `.then()` never ran,
   * `.catch()` never ran, no error was ever stored, and the screen sat on its
   * loading skeleton forever with nothing to press.
   *
   * It is invisible on a developer's machine, where localhost never stalls,
   * which is exactly why it survived every check in scripts/.
   *
   * 20 seconds is deliberately generous — long enough that a slow-but-alive
   * connection still succeeds, short enough that a dead one becomes a sentence
   * and a Try again button rather than an infinite spinner.
   */
  var REQUEST_TIMEOUT_MS = 20000;

  // Failures that are ABOUT A PIN, not about the session — see the 401 guard.
  var PIN_CODES = ['PIN_WRONG', 'PIN_LOCKED', 'PIN_REQUIRED'];

  function api(method, url, body) {
    var opts = { method: method, credentials: 'same-origin', headers: {} };
    if (body instanceof FormData) {
      // A photo: multipart, and the browser writes the boundary itself.
      opts.body = body;
    } else if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }

    var ctrl = window.AbortController ? new AbortController() : null;
    if (ctrl) opts.signal = ctrl.signal;
    var timedOut = false;
    var timer = setTimeout(function () {
      timedOut = true;
      if (ctrl) ctrl.abort();
    }, REQUEST_TIMEOUT_MS);

    return fetch(url, opts).then(function (r) {
      return r.text().then(function (t) {
        clearTimeout(timer);
        var data = null;
        try { data = t ? JSON.parse(t) : null; } catch (e) {}
        /* A 401 MEANS THE SESSION IS GONE — except when the server names
           another reason. A wrong payment PIN used to answer 401, and this
           line then signed the client out of their account for mistyping four
           digits, losing the booking they were in the middle of paying for.
           The server answers 403 for that now (walletController.payJob); this
           list is the second lock on the same door, because the cost of
           getting it wrong is somebody's session and the cost of the guard is
           three strings. */
        if (r.status === 401 && !(data && PIN_CODES.indexOf(data.code) !== -1)) {
          toLogin(); throw new Error('Your session has expired.');
        }
        if (!r.ok) {
          /* THE SERVER'S OWN CODE SURVIVES THE THROW, not just its sentence.
             EBUPAY needs it: `PIN_WRONG` should leave somebody on the keypad
             with three tries left, and `INSUFFICIENT_FUNDS` should take them
             off it to go and add money — same HTTP failure, opposite screens,
             and matching English error text to tell them apart is how a
             reworded message silently changes what the UI does. */
          var apiErr = new Error(friendly(data, r.status));
          apiErr.status = r.status;
          if (data && data.code) apiErr.code = data.code;
          if (data && data.data) apiErr.data = data.data;
          throw apiErr;
        }
        return data;
      });
    }).catch(function (err) {
      clearTimeout(timer);
      // An abort we caused, and a genuine network failure, both need to say
      // something a person can act on rather than "Failed to fetch".
      /* WHICH NETWORK FAILURE, in a few words (P.networkError): out of time
         is "slow", no connection is "offline", anything else is EBUTECH not
         answering. Never a paragraph, never "Failed to fetch". */
      if (timedOut) throw P.networkError(true);
      if (err && (err.name === 'AbortError' || err.name === 'TypeError')) throw P.networkError(false);
      throw err;
    });
  }

  /* One line, because the rule belongs in the shared layer with the worker
     portal's copy of it. It used to answer "Something went wrong. Please try
     again." to everything except 429 and 5xx, which is true of a 403 and says
     nothing; and it tested `msg` for truthiness, so the empty string the server
     sent for every operational error in production passed straight through and
     rendered as no message at all. Both are P.failureMessage's problem now, and
     it is worded identically to the app's messageForStatus. */
  function friendly(data, status) {
    return P.failureMessage(data, status);
  }

  function toLogin() {
    location.href = LINK.login + '?next=' + encodeURIComponent(LINK.account);
  }

  // ── Theme ────────────────────────────────────────────────────────────────
  // Light, Dark, or Match my phone, as in the app. The shell sets data-theme
  // from ebutech_theme_v1 before first paint; Settings → Appearance changes it
  // through EbuPortal.setTheme (portal-chrome.js), and portal.css carries both
  // palettes. This reports the theme actually on screen.
  function currentTheme() {
    var t = P.themeChoice();
    if (t !== 'system') return t;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }

  // ── Sheets ───────────────────────────────────────────────────────────────
  var sheetOpen = false;

  function closeSheet(el) {
    el.remove();
    sheetOpen = false;
    document.body.style.overflow = '';
  }

  function sheet(opts) {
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
          /* `html` is markup THIS FILE builds — an account number to copy, a
             pair of PIN fields. It is never user input and never a server
             string: everything variable inside it goes through esc() at the
             call site, exactly as it does everywhere else that composes
             markup here. `text` remains the escaped path for plain sentences,
             and callers should reach for it first. */
          (opts.html ? '<div class="sheet-body">' + opts.html + '</div>' : '') +
          (opts.input
            ? '<div style="margin-top:14px"><input class="field" data-in ' +
              // A numeric keypad for an amount, a normal one for a name. The
              // attribute is optional so every existing caller is unchanged.
              (opts.inputMode ? 'inputmode="' + esc(opts.inputMode) + '" ' : '') +
              'placeholder="' + esc(opts.placeholder || '') + '" maxlength="200" /></div>'
            : '') +
          '<div class="sheet-actions">' +
            '<button class="btn' + (opts.danger ? ' btn-ghost' : '') + '" data-ok>' +
              esc(opts.confirm || 'Confirm') + '</button>' +
            /* A SECOND WAY TO THE SAME ANSWER, quieter: resolves { alt } with
               whatever was typed. Optional, so every existing caller is
               unchanged. */
            (opts.alt ? '<button class="btn btn-quiet" data-alt>' + esc(opts.alt) + '</button>' : '') +
            /* `cancel: false` for a notice: one button that closes it. */
            (opts.cancel === false ? '' : '<button class="btn btn-quiet" data-x>' + esc(opts.cancel || 'Cancel') + '</button>') +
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
      var altBtn = back.querySelector('[data-alt]');
      if (altBtn) {
        altBtn.addEventListener('click', function () {
          done({ alt: input ? String(input.value || '').trim() : '' });
        });
      }
      back.addEventListener('click', function (e) { if (e.target === back) done(null); });
    });
  }

  // ── Loading ──────────────────────────────────────────────────────────────
  function loadClient() {
    return api('GET', AUTH + '/me').then(function (d) {
      state.client = (d && d.data && d.data.client) || null;
      if (state.client) claimPrompts(state.client.id || state.client.email || state.client.phone);
    });
  }

  /* ── WHO MAY USE EBUPAY AND PAY BY TRANSFER ────────────────────────────
   * The server decides (utils/ebupayAccess.js) and says so on the client as
   * `features`. During the pilot both are off for everybody but the
   * addresses in EBUPAY_ALLOWED_EMAILS on Render. FAILS CLOSED: a missing
   * flag reads as off. The same rule as the app's src/payAccess.ts. */
  /** "By card, bank transfer or your EBUPAY balance." with only what this client has. */
  function payWaysLine() {
    var acc = payAccess();
    var ways = (acc.manual ? ['By bank transfer to EBUTECH'] : ['By card'].concat(acc.payByTransfer ? ['bank transfer'] : []))
      .concat(acc.ebupay ? ['your EBUPAY balance'] : []);
    return ways.join(', ').replace(/, ([^,]*)$/, ' or $1') + '.';
  }
  function payAccess() {
    var f = state.client && state.client.features;
    var ebupay = !!(f && f.ebupay === true);
    return {
      ebupay: ebupay,
      payByTransfer: !!(f && f.payByTransfer === true),
      /* Paystack switched off by the main admin (utils/paymentMode.js): bills
         are paid by bank transfer to EBUTECH's company account, confirmed by
         staff, and there is no card. A bill's own payment.method says the
         same for that bill and is the fresher of the two. */
      manual: !!(f && f.payments === 'manual') || (!state.client && state.shop && state.shop.payMode === 'manual'),
      // Adding money to EBUPAY goes through Paystack. An older server sends no flag.
      topUp: ebupay && (!f || f.ebupayTopUp === undefined ? true : f.ebupayTopUp === true),
    };
  }

  function loadBookings() {
    return api('GET', CLIENT + '/bookings').then(function (d) {
      state.bookings = (d && d.data) || [];
      state.bookingsError = null;
      /* Home's idle sheet is built from the live catalogue, and whether it is
         the idle sheet at all is only known once THIS request answers. Boot
         renders before bookings arrive and does not call enterView(), so
         hanging the fetch off the view change alone left a client with no live
         job looking at an idle screen with no category tiles on it. Here, the
         moment the answer exists. */
      if (state.view === 'home' && !state.catalogue
          && !state.bookings.some(isActive)) {
        loadCatalogue().then(render);
      }
    }).catch(function (err) {
      // Keep whatever we already had — an empty list would read as "you have
      // never booked with us", which is a very different message from "we
      // could not reach the server".
      state.bookings = state.bookings || null;
      state.bookingsError = err.message;
    });
  }

  function loadDetail(code) {
    state.detailError = null;
    return api('GET', '/api/contact/track/' + encodeURIComponent(code))
      .then(function (d) {
        var prev = state.detail[code];
        var was = prev && prev.payment && prev.payment.status;
        state.detail[code] = (d && d.data) || null;
        var now = state.detail[code];
        if (now && now.payment && now.payment.method !== 'manual' && state.view === 'booking' && state.param === code) {
          payConfirmWatch('bk:' + code, was, now.payment.status, {});
        }
      })
      .catch(function (err) { state.detailError = err.message; });
  }

  // The whole catalogue, unscoped: someone signed in and booking from their
  // account is not on a residential or commercial page, so there is no audience
  // to narrow to. Anything an admin has made active is bookable here.
  function loadCatalogue() {
    state.catalogueError = null;
    return api('GET', '/api/services/tree')
      .then(function (d) { state.catalogue = (d && d.data) || []; })
      .catch(function (err) { state.catalogue = null; state.catalogueError = err.message; });
  }

  function loadStates() {
    return api('GET', '/api/services/active-states')
      .then(function (d) { state.states = (d && d.data) || null; })
      // Not fatal: without this every state simply renders selectable and the
      // server does the gating, which it does anyway.
      .catch(function () { state.states = null; });
  }

  // The job thread. Polled while a booking is open rather than pushed: a job
  // that runs for two weeks is not a conversation anyone is staring at, and a
  // websocket to hold open for it would be infrastructure bought for nothing.
  function loadThread(code) {
    return api('GET', CLIENT + '/bookings/' + encodeURIComponent(code) + '/messages')
      .then(function (d) {
        state.thread[code] = (d && d.data) || null;
        state.threadError = null;
      })
      .catch(function (err) {
        // Keep whatever is already on screen. A blank thread would read as
        // "your messages are gone", which is a much worse thing to say than
        // "we could not reach the server".
        state.threadError = err.message;
      });
  }

  // The inbox. One call for every conversation, so a list does not cost a
  // request per row.
  function loadConversations() {
    return api('GET', CLIENT + '/conversations')
      .then(function (d) {
        state.conversations = (d && d.data) || [];
        state.convError = null;
        // Kept so a badge can be drawn anywhere without re-fetching.
        state.unreadByCode = {};
        state.conversations.forEach(function (c) { state.unreadByCode[c.code] = c.unread || 0; });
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

  function startThreadPoll(code) {
    stopThreadPoll();
    state.threadTimer = setInterval(function () {
      // Only while this conversation is still on screen, and never on top of a
      // message being typed — a re-render mid-sentence would lose it.
      if (state.view !== 'chat' || state.param !== code) { stopThreadPoll(); return; }
      var box = document.getElementById('chatBox');
      if (box && box.value.trim()) return;
      loadThread(code).then(function () { render(); P.scrollToEnd(); });
    }, 12000);
  }

  function stopDetailPoll() {
    if (state.detailTimer) { clearTimeout(state.detailTimer); state.detailTimer = null; }
  }

  /**
   * Keep an OPEN, MOVING booking up to date while somebody is watching it.
   *
   * `state.detail[code]` was fetched once and then cached for the life of the
   * session, and `enterView` only fetched when the cache was empty. So a client
   * watching the screen while their electrician drives to them saw the stage
   * pill, the progress ledger and the ETA line freeze at whatever they were the
   * first time the booking was opened — on a screen whose entire job is to say
   * where the professional has got to. Leaving and coming back did not help:
   * the cache answered again.
   *
   * ONLY WHILE IT IS MOVING. A booking at `awaiting_payment` or `closed` is not
   * going to change on its own, and a poll on every past job would be a request
   * every twenty seconds for a screen nothing can happen on. Same shape as
   * `startThreadPoll` above: it checks it is still the screen on show and stops
   * itself otherwise, so leaving the view cannot leave a timer running.
   */
  /* WHILE SEARCHING, EVERY FIVE SECONDS. This poll used to stop the moment it
     saw a stage outside WORKING_STAGES, and `requested` is not in it: a client
     watching their search on the website was never told that two
     professionals had been found, or that one had been assigned, until they
     switched tabs and back. Same cadence as the app (SEARCH_POLL_MS). */
  var SEARCH_POLL_MS = 5000;
  var WORKING_POLL_MS = 20000;

  function startDetailPoll(code) {
    stopDetailPoll();
    var schedule = function () {
      var d = state.detail[code];
      /* UNKNOWN COUNTS AS SEARCHING. This is first scheduled the instant the
         screen opens, before the booking has loaded; reading "no stage" as
         "not searching" put the first refresh twenty seconds out, so the
         shortlist sat unseen on a screen whose whole job is to show it. */
      var ms = !d || d.stage === 'requested' ? SEARCH_POLL_MS : WORKING_POLL_MS;
      state.detailTimer = setTimeout(tick, ms);
    };
    var tick = function () {
      state.detailTimer = null;
      if ((state.view !== 'booking' && state.view !== 'status') || state.param !== code) return;
      var d = state.detail[code];
      /* WORKING_STAGES, not UNDERWAY: `assigned → en_route` is the transition a
         client is most often sitting there waiting for, and UNDERWAY starts one
         step later. Everything past `in_progress` changes because somebody does
         something — completing, paying — and those come back through
         visibilitychange rather than needing a clock. */
      if (d && d.stage !== 'requested' && WORKING_STAGES.indexOf(d.stage) === -1) return;
      var hadWorker = !!(d && d.assignedWorker && d.assignedWorker.name);
      loadDetail(code).then(function () {
        var n = state.detail[code];
        var nowWorker = !!(n && n.assignedWorker && n.assignedWorker.name);
        /* THE ARRIVAL BEAT, as in the app: somebody who watched the search
           sees the face land in the middle for a moment, then the booking. */
        if (!hadWorker && nowWorker && state.rdWatched[code] && !state.handedOver[code]) {
          setTimeout(function () {
            state.handedOver[code] = true;
            if (state.view === 'booking' && state.param === code && !state.rdDragging) render();
          }, 2800);
        }
        /* NEVER MID-DRAG. A redraw while a face is under a finger would drop
           it; the drop renders anyway. */
        if (state.rdDragging) state.rdPending = true;
        else render();
      }).catch(function () { /* the next tick tries again */ }).then(schedule);
    };
    schedule();
  }

  /* ── EBUPAY ───────────────────────────────────────────────────────────────
   *
   * The wallet is loaded lazily — only when a screen that shows money asks for
   * it. Home does not, Bookings does not, and fetching a balance on every page
   * load spends a client's data to render nothing.
   */
  function loadWallet() {
    // Not open on this account: the server would refuse (403), so do not ask.
    if (!payAccess().ebupay) { state.wallet = null; return Promise.resolve(); }
    return api('GET', CLIENT + '/wallet')
      .then(function (d) { state.wallet = (d && d.data) || null; })
      .catch(function () { state.wallet = null; });
  }

  function loadWalletEntries() {
    if (!payAccess().ebupay) { state.walletEntries = []; return Promise.resolve(); }
    return api('GET', CLIENT + '/wallet/entries?limit=50')
      .then(function (d) { state.walletEntries = (d && d.data) || []; })
      .catch(function () { state.walletEntries = []; });
  }

  /* ── THE WHOLE LEDGER, FILTERED ────────────────────────────────────────
   *
   * `walletEntries` above is the RECENT strip on the wallet screen. This is
   * the history behind it, and the difference matters: "how much did I spend
   * in August", "where did that ₦20,000 go" and "find PSK-…" are all
   * unanswerable from the newest fifty rows, and a client with two years of
   * EBUPAY use could not reach their own eleventh page.
   *
   * PAGED BY CURSOR, handed back untouched. Not an offset — `skip` on a ledger
   * still being written to skips ROWS, which to the person reading it is a
   * transaction that went missing.
   */
  function walletHistoryQuery() {
    var f = state.walletFilter || {};
    var p = [];
    p.push('limit=25');
    if (f.period && f.period !== 'all') p.push('period=' + encodeURIComponent(f.period));
    if (f.kind && f.kind !== 'all') p.push('kind=' + encodeURIComponent(f.kind));
    if (f.q) p.push('q=' + encodeURIComponent(f.q));
    return p.join('&');
  }

  function loadWalletHistory(append) {
    /* THE ANSWER TO THE QUESTION THAT WAS ASKED. Every filter change fires a
       request and on a slow connection they can land out of order, so a token
       is stamped on each and a superseded reply is dropped rather than painted
       over the current filter. */
    var ask = (state.walletAsk = (state.walletAsk || 0) + 1);
    var qs = walletHistoryQuery();
    if (append && state.walletCursor) qs += '&cursor=' + encodeURIComponent(state.walletCursor);
    if (!append) { state.walletHistory = null; state.walletCursor = null; }
    state.walletPaging = !!append;
    return api('GET', CLIENT + '/wallet/entries?' + qs)
      .then(function (d) {
        if (ask !== state.walletAsk) return;
        var rows = (d && d.data) || [];
        state.walletHistory = append ? (state.walletHistory || []).concat(rows) : rows;
        state.walletCursor = (d && d.nextCursor) || null;
        state.walletHistoryError = null;
      })
      .catch(function (e) {
        if (ask !== state.walletAsk) return;
        if (!append) state.walletHistory = [];
        state.walletHistoryError = (e && e.message) || 'We could not load your history.';
      })
      .then(function () { state.walletPaging = false; });
  }

  /* The totals for the window, worked out by the DATABASE over the same set of
     rows the list uses. A total this page adds up from whatever it happens to
     be holding is a total that changes as you scroll. */
  function loadWalletSummary(period) {
    if (period !== 'month' && period !== 'year') { state.walletSummary = null; return Promise.resolve(); }
    return api('GET', CLIENT + '/wallet/summary?period=' + period)
      .then(function (d) { state.walletSummary = (d && d.data) || null; })
      .catch(function () { state.walletSummary = null; });
  }

  function loadWalletEntry(id) {
    state.walletEntry = null;
    state.walletEntryError = null;
    return api('GET', CLIENT + '/wallet/entries/' + encodeURIComponent(id))
      .then(function (d) { state.walletEntry = (d && d.data) || null; })
      .catch(function (e) { state.walletEntryError = (e && e.message) || 'We could not open that transaction.'; });
  }

  function loadConfig() {
    return fetch('/api/app-config', { credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .then(function (d) { state.config = (d && d.data) || null; })
      .catch(function () {});
  }

  // Mirrors ALLOWED_PROPERTY_TYPES in middleware/validators.js, minus the
  // legacy short labels ("Home", "Shop") that are accepted from older clients
  // but should not be offered to anyone new. Anything not on the server's list
  // is rejected there, so this staying in step matters.
  var PROPERTY_TYPES = [
    'Home / House', 'Apartment / Flat', 'Duplex', 'Bungalow', 'Self-Contained', 'Estate Home',
    'Office', 'Shop / Store', 'Supermarket', 'Restaurant / Lounge', 'Hotel / Guest House',
    'Warehouse', 'Filling Station',
    'School', 'Church', 'Mosque', 'Hospital / Clinic', 'Estate / Facility',
    'Government Building', 'Hall / Event Centre',
    'Other',
  ];

  // ── Booking helpers ──────────────────────────────────────────────────────
  var ACTIVE_STAGES = ['requested', 'assigned', 'en_route', 'arrived', 'in_progress',
                       'completed', 'awaiting_payment'];

  // Customer-facing wording. The worker portal says "New"/"On the way" from the
  // worker's point of view; the customer needs the same events described from
  // theirs.
  var STAGE_LABEL = {
    requested: 'Booking received',
    assigned: 'Professional assigned',
    en_route: 'On the way to you',
    arrived: 'At your door',
    in_progress: 'Work in progress',
    completed: 'Work complete',
    awaiting_payment: 'Payment due',
    paid: 'Paid',
    closed: 'Closed',
    cancelled: 'Cancelled',
  };

  // The journey as the customer experiences it, for the detail timeline.
  var JOURNEY = [
    { key: 'requested', label: 'Booking received' },
    { key: 'assigned', label: 'Professional assigned' },
    { key: 'en_route', label: 'On the way to you' },
    { key: 'arrived', label: 'At your door' },
    { key: 'in_progress', label: 'Work in progress' },
    { key: 'completed', label: 'Work complete' },
    { key: 'paid', label: 'Paid' },
  ];

  // A remote job has no journey to it, so the tracker must not draw one. Two
  // steps a client will watch never happen is worse than a shorter tracker.
  var JOURNEY_REMOTE = [
    { key: 'requested', label: 'Booking received' },
    { key: 'assigned', label: 'Professional assigned' },
    { key: 'in_progress', label: 'Work in progress' },
    { key: 'completed', label: 'Work complete' },
    { key: 'paid', label: 'Paid' },
  ];

  /* What is now YOURS to do, on the current step of the record and nowhere
     else. Keyed on the booking's stage rather than on the step, because
     `awaiting_payment` and `completed` land on the same row and want the same
     sentence. Copy matches the app's tracker word for word. */
  var NEXT_NOTE = {
    requested: 'We are matching you with the right professional.',
    assigned: 'Your professional will set off shortly.',
    en_route: '',                     // the live travel line goes here instead
    arrived: 'Give your arrival code to your professional to start the work.',
    in_progress: '',
    completed: 'The work is done. Pay to close this booking.',
    awaiting_payment: 'The work is done. Pay to close this booking.',
    paid: 'Paid in full. Nothing else to do.',
    closed: 'This booking is closed.',
  };

  /** "Today, 08:12" — or a date once it is not today. */
  function fmtWhen(iso) {
    if (!iso) return '';
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return '';
      var t = d.toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit', hour12: false });
      return d.toDateString() === new Date().toDateString()
        ? 'Today, ' + t
        : d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short' }) + ', ' + t;
    } catch (e) { return ''; }
  }

  function journeyFor(remote) { return remote ? JOURNEY_REMOTE : JOURNEY; }

  function journeyIndex(stage, remote) {
    var j = journeyFor(remote);
    if (stage === 'awaiting_payment') return j.length - 2;
    if (stage === 'closed') return j.length - 1;
    for (var i = 0; i < j.length; i++) if (j[i].key === stage) return i;
    return 0;
  }

  function isActive(b) { return ACTIVE_STAGES.indexOf(b.stage) !== -1; }

  /* ── WHAT STILL EARNS ITS PLACE, AND WHEN ────────────────────────────────
   *
   * A booking screen accumulates. Every block on it was the right thing to
   * show at the moment it was written, and then stayed on screen for the rest
   * of the booking's life. So a finished job ended up offering an EBUTECH ID
   * to check at a door nobody is coming to, a Call button to a professional
   * who has gone home, and a "Message …" row into a thread the API had
   * already closed four hours earlier.
   *
   * The cause was one conflation. `isActive()` was answering two questions:
   *
   *   isActive(b)  — is this booking still open BUSINESS?  At
   *                  `awaiting_payment`, yes: money is owed on it.
   *   working(b)   — is a PROFESSIONAL still involved in it?  At
   *                  `awaiting_payment`, no. At `completed`, no. The work is
   *                  finished and they have left.
   *
   * Anything about the person — their face, their ID, their phone number, a
   * way to message them — belongs to the second question. Anything about the
   * job as a piece of business — the price, the payment, the rating, rebooking
   * — belongs to the first. A new block added to this screen has to say which
   * it is, and use the matching helper.
   *
   * (The chat is the one that cannot be derived from the stage alone: it shuts
   * four hours after completion, so the server sends `chat.canSend` and the
   * screen renders that. See `chatLink()`.)
   */
  var WORKING_STAGES = ['assigned', 'en_route', 'arrived', 'in_progress'];
  function working(b) { return WORKING_STAGES.indexOf(b && b.stage) !== -1; }

  /* An ID you check somebody against is a thing you need BEFORE you let them
   * in, not a souvenir afterwards. Once work has started they are already
   * inside and the check has happened — on a remote job, likewise, once they
   * have the start code the identity question is settled. */
  var CHECKABLE_STAGES = ['assigned', 'en_route', 'arrived'];
  function checkable(b) { return CHECKABLE_STAGES.indexOf(b && b.stage) !== -1; }

  /* The work is over. Distinct from both of the above: a professional stopped
     being involved at `completed`, but the BOOKING is still open business
     until it is paid. This is the line the Status ledger folds on — from here
     the screen is about money, and ten ruled entries between the client and
     the pay button is ten entries in the way. */
  var FINISHED_STAGES = ['completed', 'awaiting_payment', 'paid', 'closed', 'cancelled'];

  function stagePill(stage) {
    /* GOLD ONLY WHEN MONEY IS OWED, the app's Tag rule: "Payment due" is the
       one stage that is the client's to act on, so it is the one gold tag. */
    return '<span class="pill pill-stage' + (stage === 'awaiting_payment' ? ' is-accent' : '') +
      '" style="--stage-c: var(--stage-' + esc(stage) +
      ', var(--text-dim))">' + esc(STAGE_LABEL[stage] || stage) + '</span>';
  }

  function serviceName(b) {
    return b.service || b.serviceCategory || 'Service request';
  }

  // ── Views ────────────────────────────────────────────────────────────────
  /**
   * HOME — a map you are standing on, not a page you are scrolling.
   *
   * This screen is the one the artifact settled: a dark city ground, the
   * client's own chrome floating over it as pills, and everything factual in a
   * sheet that rises from the bottom edge. It replaced a column of cards, and
   * the difference is what "Bolt level" meant: a card list tells you about
   * your jobs, a map screen puts you in the middle of one.
   *
   * WHAT THE MAP IS, AND IS NOT. It is a stylised city — the ground the sheet
   * sits on, and the reason the screen reads as live rather than as a form. It
   * does NOT plot anybody. The API deliberately sends no coordinates in either
   * direction (utils/travelEstimate.js emits derived numbers only, and
   * scripts/check-eta.js fails the build if a coordinate ever reaches a
   * screen), so there is no honest way to draw a worker where they actually
   * are. Drawing them somewhere else would be a lie told confidently, on the
   * screen a client opens to find out where somebody is. So: no worker pin, no
   * route claiming a path. Every fact — the ETA, the distance, the stage, the
   * arrival code — lives in the sheet, where it is real. When Phase B of
   * tracking lands and positions exist, the geometry goes here and nothing
   * else has to move.
   */
  /**
   * HOME — a feed, led by whatever is live.
   *
   * NO MAP GROUND. The version this replaces opened on a stylised city with a
   * sheet pinned over it, because that is what Bolt does — and Bolt's question
   * is "where are you going". Ours is "what do you need done", and the answer
   * is not a place. Worse, the map could never plot anybody: no coordinate is
   * on the wire in either direction, so every road on it was decoration
   * pretending to be information, on the one screen whose whole job is to say
   * truthfully where somebody is. A route strip still appears while a
   * professional is genuinely travelling, carrying the real measured distance.
   *
   * NO HORIZONTAL RAIL. Live jobs used to swipe sideways. With three running,
   * two of them were behind a gesture nothing announced, and a rail hides its
   * own length. Now: the most urgent job in full, the next few as rows, and a
   * link to Bookings for the rest.
   *
   * This is the app's Home, screen for screen — see the client section's
   * index.tsx. Someone who books on the phone and pays on a laptop should not
   * feel they have moved between two products.
   */
  function viewHome() {
    var c = state.client || {};
    var all = state.bookings || [];

    /* UNDERWAY, not merely active. Home shows work that is actually
       happening: somebody is travelling to you, at your door, or working. A
       booking nobody has picked up yet, and one assigned to a professional
       who has not set off, are WAITING — real, but nothing is happening on
       them, and nine of those turn Home into a queue. They are all in
       Bookings, which is the screen for the whole list. */
    /* MOST URGENT FIRST, the app's order (URGENCY in its Home): somebody at
       the door, then somebody on the road, then work under way. The web kept
       the list's own order, so the same four jobs led with a different one
       on each surface. */
    /* THE WAITING STAGES CAME BACK with the live card (the app's
       src/components/LiveCard.tsx): a booking still finding its professional,
       or assigned and not yet moving, has a card of its own, ranked below
       anything moving. A bill can be the card too, when it is the most urgent
       thing. */
    var URGENCY = { arrived: 0, en_route: 1, awaiting_payment: 2, in_progress: 3, assigned: 4, requested: 5 };
    var HOME_LIVE = ['requested', 'assigned', 'en_route', 'arrived', 'in_progress'];
    var live = all.filter(function (b) { return HOME_LIVE.indexOf(b.stage) !== -1; })
      .map(function (b, i) { return { b: b, i: i }; })
      .sort(function (x, y) {
        var ux = URGENCY[x.b.stage] === undefined ? 9 : URGENCY[x.b.stage];
        var uy = URGENCY[y.b.stage] === undefined ? 9 : URGENCY[y.b.stage];
        return (ux - uy) || (x.i - y.i);
      })
      .map(function (x) { return x.b; });
    var owed = all.filter(function (b) { return b.stage === 'awaiting_payment'; });

    /* THREE OF THESE SECTIONS ARE THE CLIENT'S TO SWITCH OFF — Account →
       Settings → Homepage settings. Searching, booking and the category grid
       are not: a Home you cannot book from is not a Home, and the grid is how
       somebody who does not know what to search for gets started. */
    var hp = getHomePrefs();

    // The card is the single most urgent thing; the rest are rows and bills.
    /* The card belongs to the Live bookings switch: off, there is no card,
       and a bill stays a row in its own band. */
    var pool = hp.live ? live.concat(hp.owed ? owed : []) : [];
    pool.sort(function (x, y) {
      var ux = URGENCY[x.stage] === undefined ? 9 : URGENCY[x.stage];
      var uy = URGENCY[y.stage] === undefined ? 9 : URGENCY[y.stage];
      return ux - uy;
    });
    var hero = pool[0] || null;
    var notHero = function (b) { return !hero || b.code !== hero.code; };

    return homeMast() +
      '<div class="rule is-strong"></div>' +
      homeVerify(c) +
      homeLive(hero, (hp.live ? live : []).filter(notHero)) +
      /* Above the bill it may be about, because the prompt for a short balance
         is how that bill gets paid. Under the same switch as the bill rows:
         somebody who turned off payment reminders has said what they think of
         being reminded about payment. */
      (hp.owed ? homePrompt(all, owed) : '') +
      (hp.owed ? homeOwed(owed.filter(notHero)) : '') +
      homeBook() +
      (hp.again ? homeAgain(all) : '') +
      homeShop() +
      homeBrowse() +
      homePlace(c);
  }

  /* ── What this client wants on their Home ────────────────────────────────
   *
   * PER DEVICE, in localStorage, exactly as the app holds it (src/homePrefs.ts)
   * — same key, same shape, same defaults. It is a display preference, not a
   * fact about a person: it changes nothing the server does, nothing another
   * client would need to agree with, and nothing anybody would miss if a
   * browser cleared it. The moment it needs to FOLLOW somebody from their
   * phone to this page it becomes an account field and one endpoint, and that
   * ask is written up in docs/BACKEND-REQUESTS.md rather than guessed at here.
   */
  /* v2: `browse` went away and `live` arrived. The key is BUMPED rather than
     migrated, because getHomePrefs() merges over the defaults — a v1 blob read
     under the v2 shape would carry a `browse` nobody reads and quietly mean
     "live: true" regardless. Bumping is the honest version of that: everybody
     starts once from the new defaults, which are all on.

     THE CATEGORY GRID IS NO LONGER SWITCHABLE and a LIVE JOB now is, which
     reverses what this file used to say. The grid is how somebody who does not
     know what to search for gets started — the product's front door rather
     than a section competing for space. A live card, meanwhile, is dead weight
     for somebody who books weekly and tracks from the booking screen, and they
     are better placed than we are to say so. Bookings still lists every live
     job either way. */
  /* ══ THE EBUPAY PROMPT ════════════════════════════════════════════════════
   *
   * ONE CARD, and mostly none. The brief was "a smart system that knows what a
   * client needs to see", and the second half of that matters more than the
   * first: a prompt on every visit is an advert, and an advert inside a
   * product people paid for is a reason to stop opening it. So this is a set
   * of reasons NOT to speak, with the one message that survives them all.
   *
   * THE SAME DECISION AS THE APP'S, deliberately: `src/ebupayPrompt.ts` there,
   * this here, and one contract in docs/BACKEND-REQUESTS.md that both read.
   * `scripts/check-prompt.js` in the app repo proves the rules and injects
   * twelve faults; this side is checked by check-account-split.js §1b.
   *
   * FIVE STATES, decided from the wallet the server already sends. Nothing new
   * is fetched and nothing is inferred the server has not said. */
  var PROMPT_KEY = 'ebutech_ebupay_prompts_v1';
  var PROMPT_SNOOZE_MS = 14 * 24 * 60 * 60 * 1000;
  var PROMPT_MAX_DISMISSALS = 3;

  var PROMPT_COPY = {
    stranded: { title: 'Set your payment PIN',
      body: 'Your EBUPAY balance cannot be spent until you do.',
      cta: 'Set a PIN', view: 'payment-pin' },
    short: { title: 'Top up and pay in one tap',
      body: 'Your balance does not cover what is due.',
      cta: 'Add money', view: 'ebupay', urgent: true },
    'never-funded': { title: 'Pay for jobs in one tap',
      body: 'Add money to EBUPAY and skip the transfer next time.',
      cta: 'Set up EBUPAY', view: 'ebupay' },
    empty: { title: 'Your EBUPAY is empty',
      body: 'Top up now and your next job is one tap.',
      cta: 'Add money', view: 'ebupay' },
  };

  /** Which state this wallet is in, or null when there is nothing to say.
      SET UP IS NOT FUNDED (the app's src/ebupayPrompt.ts, rule for rule): a
      wallet with a PIN, an account number, or one somebody has opened is
      never asked to be set up again. That was the bug: "I have opened my
      EBUPAY wallet but it keeps telling me to." */
  function walletState(w, owedTotal, seenWallet) {
    if (!w) return null;
    // A wallet under review is not a wallet to advertise.
    if (w.status && w.status !== 'active') return null;
    var balance = Number(w.balance) || 0;
    var funded = (Number(w.lifetimeFunded) || 0) > 0;
    var opened = !!w.hasPin || !!w.funding || !!seenWallet;
    // Money in, and no way to spend it. Nothing else here is as urgent.
    if (balance > 0 && !w.hasPin) return 'stranded';
    if (owedTotal > 0 && balance < owedTotal) {
      return funded || opened ? 'short' : 'never-funded';
    }
    if (!funded) return opened ? null : 'never-funded';
    if (balance === 0) return 'empty';
    return null;
  }

  function promptStore() {
    try { return JSON.parse(window.localStorage.getItem(PROMPT_KEY) || '{}') || {}; }
    catch (e) { return {}; }
  }

  /** Record a close. */
  function dismissPrompt(id) {
    try {
      var store = promptStore();
      var prev = store[id] || {};
      store[id] = { count: (prev.count || 0) + 1, at: Date.now() };
      window.localStorage.setItem(PROMPT_KEY, JSON.stringify(store));
    } catch (e) { /* a prompt that cannot remember is a nuisance, not a bug */ }
  }

  /** KEPT PER ACCOUNT. The closes used to be wiped when the session ended, so
      a card somebody closed came straight back after they signed in again.
      Now the store remembers whose it is: the same account keeps its closes,
      a different one on this browser starts clean. */
  function claimPrompts(owner) {
    var who = String(owner || '');
    var store = promptStore();
    if (store.owner === who) return;
    try { window.localStorage.setItem(PROMPT_KEY, JSON.stringify({ owner: who })); } catch (e) { /* fine */ }
  }
  /** Opening EBUPAY is what "Set up EBUPAY" was asking for. */
  function markWalletSeen() {
    var store = promptStore();
    if (store.seenWallet) return;
    store.seenWallet = true;
    try { window.localStorage.setItem(PROMPT_KEY, JSON.stringify(store)); } catch (e) { /* fine */ }
  }

  /**
   * The prompt to draw, or null.
   *
   * @param bookings  how many bookings this client has ever made. Zero means
   *                  they have not needed a wallet yet, and offering one is an
   *                  advert rather than a help.
   */
  function choosePrompt(w, bookings, owedTotal) {
    var id = walletState(w, owedTotal, !!promptStore().seenWallet);
    if (!id) return null;
    if (!bookings) return null;

    var base = PROMPT_COPY[id];
    /* A BILL WAITING NOW IS NOT AN ADVERT. It is only true while that bill
       exists and vanishes when it is paid, so it is exempt from the snooze and
       the cap — the screen doing its job rather than selling anything. */
    if (base.urgent) return { id: id, copy: base };

    var seen = promptStore()[id];
    if (seen) {
      if ((seen.count || 0) >= PROMPT_MAX_DISMISSALS) return null;
      if (Date.now() - (seen.at || 0) < PROMPT_SNOOZE_MS) return null;
    }
    return { id: id, copy: base };
  }

  /* A ROW IN THE FEED, between two rules, in the language of everything else
     on the screen — not a modal. A dialog over Home would be the loudest thing
     in the product used for the least urgent thing in it, and the first click
     of every visit would be closing it. Gold only on the one that names a
     bill, because the accent is for what is LIVE and what is OWED (rule 4). */
  function homePrompt(all, owed) {
    if (!payAccess().ebupay) return '';
    var p = choosePrompt(state.wallet, all.length,
      owed.reduce(function (t, b) { return t + (Number(b.amount) || 0); }, 0));
    if (!p) return '';
    var lit = !!p.copy.urgent;

    return '<div class="hp' + (lit ? ' is-lit' : '') + '">' +
      '<button class="hp-main" data-go="' + esc(p.copy.view) + '">' +
        '<span class="hp-ic">' + icon(lit ? 'i-wallet' : 'i-key') + '</span>' +
        '<span class="hp-body">' +
          '<span class="hp-title">' + esc(p.copy.title) + '</span>' +
          '<span class="hp-text">' + esc(p.copy.body) + '</span>' +
        '</span>' +
        '<span class="hp-cta">' + esc(p.copy.cta) + '</span>' +
      '</button>' +
      /* NO CLOSE ON THE URGENT ONE, and that is the fix for a dead control
         rather than a design preference.

         `choosePrompt` exempts an urgent prompt from the snooze and the cap on
         purpose: "there is a bill waiting" is the screen doing its job, not an
         advert, and it vanishes on its own the moment the bill is paid. But the
         × was drawn regardless, so pressing it recorded a dismissal, re-rendered
         and put the identical row straight back. sweep-account found it as
         "Dismiss does nothing when pressed", which is exactly what it was: an
         affordance for something the screen will not do. A control that cannot
         act is worse than no control, because the reader concludes the app is
         broken rather than that the row is deliberate.

         Its own target, outside the one that navigates: a close inside a
         clickable row is a close that fires the row half the time. */
      (lit ? ''
        : '<button class="hp-x" data-prompt-x="' + esc(p.id) + '" aria-label="Dismiss">' +
          icon('i-close') + '</button>') +
    '</div>';
  }

  var HOME_PREF_KEY = 'ebutech_home_prefs_v2';
  var HOME_PREF_DEFAULTS = { owed: true, again: true, live: true };
  var HOME_PREF_LABELS = [
    // Titles only: the owner asked for the line under each to go.
    { key: 'live', ic: 'i-bolt', label: 'Live bookings' },
    { key: 'owed', ic: 'i-receipt', label: 'Payment due' },
    { key: 'again', ic: 'i-repeat', label: 'Book again' },
  ];

  /**
   * MERGED OVER THE DEFAULTS, never returned raw. A build that adds a fourth
   * section writes a fourth key; a browser holding the old three would
   * otherwise give `undefined` for it — falsy, therefore OFF — and the new
   * section would arrive hidden for every existing client without anybody
   * choosing that.
   *
   * Everything on show if the read fails. localStorage THROWS rather than
   * returning null in a locked-down browser (Safari with cookies blocked), and
   * a Home missing three sections because of that is a bug nobody could
   * diagnose from the screen.
   */
  function getHomePrefs() {
    var out = { owed: true, again: true, live: true };
    try {
      var raw = window.localStorage.getItem(HOME_PREF_KEY);
      if (!raw) return out;
      var saved = JSON.parse(raw);
      if (!saved || typeof saved !== 'object') return out;
      Object.keys(HOME_PREF_DEFAULTS).forEach(function (k) {
        if (typeof saved[k] === 'boolean') out[k] = saved[k];
      });
    } catch (e) { /* unreadable, corrupt, or blocked — show everything */ }
    return out;
  }

  function setHomePref(key, on) {
    var next = getHomePrefs();
    next[key] = !!on;
    try {
      window.localStorage.setItem(HOME_PREF_KEY, JSON.stringify(next));
    } catch (e) { /* best-effort: losing a display preference is not worth a banner */ }
    return next;
  }

  /** Stages where something is genuinely in motion. */
  var UNDERWAY = ['en_route', 'arrived', 'in_progress'];
  /** Live jobs shown as rows beneath the hero before the rest go to Bookings. */
  var HOME_REST = 3;

  /* The masthead. Every tab opens this way — the brand eyebrow, whatever
     belongs opposite it, then the title. It is what makes four different
     screens read as one product rather than four pages. */
  function homeMast() {
    /* NO EYEBROW, NO BELL. The app's masthead carries both because a native
       screen has no chrome above it to hold them; this page has a sticky top
       bar that is always reachable, which is strictly better than the app's,
       where you have to scroll back up to find the bell. Rendering them here
       printed EBUTECH twice on one screen with two bells under it.

       They were briefly kept in the markup and hidden with CSS. That was
       wrong twice: `#mapBellDot`'s only reader already guards with `if
       (mapDot)`, so nothing needed it; and a zero-size <button> inside #view
       silently mis-indexed scripts/sweep-account.js, which enumerates
       controls filtered but re-finds them unfiltered — so every finding on
       this screen was attributed to the wrong control. Markup rendered only
       to be hidden is markup nobody can account for later. */
    /* NO GREETING AND NO NAME. Home opened with "Good morning," and the
       client's own first name in 40pt — a third of the screen spent telling
       somebody what time of day it is and what they are called, above the
       search field they came to use. It was asked for and it is right: the
       screen is for booking a service, and the first thing on it should be
       the way to book one.

       `greeting()` and `firstName()` are still used by the worker portal's
       masthead, which is a different argument: a worker opens their panel to
       start a shift, not to search. */
    return '';
  }

  /* Verify your email. A BLOCK, not a modal: a dialog on every visit is
     something people learn to dismiss without reading, and this is not urgent
     enough to interrupt — it just has to be impossible to miss. It disappears
     the moment the address is verified. */
  function homeVerify(c) {
    if (!c || c.emailVerified !== false) return '';
    return '<button class="prompt" data-verify-email>' +
      '<span class="prompt-ic">' + icon('i-mail') + '</span>' +
      '<span class="prompt-b">' +
        '<span class="prompt-t">Verify your email</span>' +
        '<span class="prompt-s">Booking codes and receipts go to ' +
          esc(c.email || 'your address') + '.</span>' +
      '</span>' +
      '<span class="row-chev">' + icon('i-chev') + '</span>' +
    '</button>' +
    '<div class="rule is-strong"></div>';
  }

  /** What is happening now: the most urgent job in full, the next few as rows. */
  function homeLive(hero, rest) {
    if (state.bookingsError && !state.bookings) {
      /* The short title and line for the real cause, as the app (src/errors.ts). */
      var hc = P.failureCopy(state.bookingsError) || P.ERROR_COPY.other;
      return '<div class="empty">' +
        '<div class="empty-title">' + esc(hc.title) + '</div>' +
        '<p class="empty-text">' + esc(hc.line) + '</p>' +
        '<button class="btn btn-quiet btn-auto" data-retry-bookings>Try again</button>' +
      '</div><div class="rule is-strong"></div>';
    }
    if (!state.bookings) {
      return '<div class="skeleton skeleton-card" style="margin-top:16px"></div>' +
        '<div class="skeleton skeleton-card"></div>';
    }
    if (!hero) return '';

    var h = '<div class="sec">' +
      '<span class="eyebrow is-accent">' +
        (rest.length ? (rest.length + 1) + ' happening now' : 'Happening now') +
      '</span>' +
    '</div>' + liveCard(hero);

    h += rest.slice(0, HOME_REST).map(liveRow).join('');

    if (rest.length > HOME_REST) {
      h += '<button class="more" data-go="bookings">' +
        'See all ' + (rest.length + 1) + ' in Bookings ' + icon('i-arrow') + '</button>';
    }
    return h + '<div class="rule is-strong" style="margin-top:22px"></div>';
  }

  /* ── The live card (the app's src/components/LiveCard.tsx) ────────────
     The owner's approved redesign: one card that changes with the job, ONE
     thing and ONE button per stage. A liquid thread replaces the seven ticks
     and "Step 4 of 7"; the booking code and the second Book are off the card.
     "See who is near" opens the booking, where the radial offers the
     search's two professionals. Motion is CSS (portal.css, .lv) and stops
     under reduced motion; the work timer ticks from `startedAt`. */
  var LV_STOPS = ['requested', 'assigned', 'en_route', 'arrived', 'in_progress', 'awaiting_payment'];
  var LV_STOPS_REMOTE = ['requested', 'assigned', 'in_progress', 'awaiting_payment'];
  var LV_CHIP = {
    requested: 'Finding a pro', assigned: 'Assigned', en_route: 'On the way',
    arrived: 'At your door', in_progress: 'In progress', awaiting_payment: 'Payment due'
  };
  function lvClock(d) { return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  function lvFirst(n) { return String(n || '').trim().split(/\s+/)[0] || 'Your professional'; }
  function lvElapsed(start) {
    var sec = Math.max(0, Math.floor((Date.now() - start) / 1000));
    return [Math.floor(sec / 3600), Math.floor(sec % 3600 / 60), sec % 60]
      .map(function (v) { return ('0' + v).slice(-2); }).join(':');
  }
  // One clock for every running timer on the page: cheap, and nothing to clean up.
  setInterval(function () {
    var els = document.querySelectorAll('[data-lv-start]');
    for (var i = 0; i < els.length; i++) els[i].textContent = lvElapsed(Number(els[i].getAttribute('data-lv-start')));
  }, 1000);

  function liveCard(b) {
    var stage = b.stage === 'completed' ? 'awaiting_payment' : (b.stage || 'requested');
    var stops = b.isRemote ? LV_STOPS_REMOTE : LV_STOPS;
    var at = Math.max(0, stops.indexOf(stage));
    var pct = stops.length > 1 ? Math.round(at / (stops.length - 1) * 100) : 0;
    var w = b.worker || null;
    var t = b.travel || null;
    var quiet = stage === 'awaiting_payment';
    var go = function (label, ic, after, extra) {
      return '<div class="lv-acts"><button class="lv-go' + (extra || '') + '" data-booking="' + esc(b.code) + '">' +
        (after ? '' : icon(ic)) + '<span>' + esc(label) + '</span>' + (after ? icon(ic) : '') +
      '</button></div>';
    };
    var hero;
    if (stage === 'requested') {
      hero = '<div class="lv-radar"><span></span><span></span><span></span>' + beadHtml(null, 'i-search') + '</div>' +
        '<div><div class="lv-big">Finding your professional</div>' +
        '<div class="lv-small">Usually a few minutes. We will tell you who.</div></div>' +
        go('See who is near', 'i-arrow', true);
    } else if (stage === 'assigned') {
      hero = '<div class="lv-big">' + esc(lvFirst(w && w.name)) + ' is getting ready</div>' +
        (w && w.name ? lvPro(b, w) : '') +
        go('View booking', 'i-arrow', true, ' is-ghost');
    } else if (stage === 'en_route') {
      var eta = t && typeof t.etaMinutes === 'number' && t.etaMinutes > 0 ? t.etaMinutes : null;
      var km = t && typeof t.distanceKm === 'number' ? Math.round(t.distanceKm * 10) / 10 : null;
      var bits = [];
      if (km !== null) bits.push(km + ' km away');
      if (eta) bits.push('arriving ' + lvClock(new Date(Date.now() + eta * 60000)));
      hero = '<div>' + (eta
          ? '<div class="lv-figrow"><span class="lv-fig">' + esc(String(eta)) + '</span><span class="lv-unit">min</span></div>'
          : '<div class="lv-big">On the way</div>') +
        '<div class="lv-small">' + esc(bits.join(' · ') || b.address || 'Travelling to you') + '</div></div>' +
        '<div class="lv-road" aria-hidden="true"><span class="lv-road-done"></span><span class="lv-road-head"></span>' +
          '<span class="lv-road-pin">' + icon('i-pin') + '</span></div>' +
        (w && w.name ? lvPro(b, w) : '') +
        go('Track live', 'i-arrow', true);
    } else if (stage === 'arrived') {
      hero = '<div class="lv-door"><span class="lv-halo">' + beadHtml(null, 'i-key') + '</span>' +
        '<div class="lv-big">' + esc(lvFirst(w && w.name)) + ' is at your door</div>' +
        '<div class="lv-small">Give the code only to the person in front of you.</div></div>' +
        go('Show arrival code', 'i-key', false, ' lv-cue');
    } else if (stage === 'in_progress') {
      var start = b.startedAt ? new Date(b.startedAt).getTime() : NaN;
      hero = (isNaN(start)
          ? '<div><div class="lv-big">Work is under way</div><div class="lv-small">Your professional has started.</div></div>'
          : '<div><div class="lv-timer" data-lv-start="' + start + '">' + lvElapsed(start) + '</div>' +
            '<div class="lv-small">Work started at ' + lvClock(new Date(start)) + '</div></div>') +
        (w && w.name && working(b) ? lvPro(b, w) : '');
    } else {
      hero = '<div>' + (b.amount ? '<div class="lv-owed">' + esc(naira(b.amount)) + '</div>' : '<div class="lv-big">Payment due</div>') +
        '<div class="lv-small">The job is done. Pay EBUTECH, never the professional.</div></div>' +
        go('Pay now', 'i-card');
    }
    var nodes = stops.map(function (_, i) {
      return '<span class="tk' + (i < at ? ' on' : i === at ? ' now' : '') + '"></span>';
    }).join('');
    return '<div class="lv" data-stage="' + esc(stage) + '">' +
      '<div class="lv-top"><span class="lv-svc">' + esc(serviceName(b)) + '</span>' +
        '<span class="lv-chip' + (quiet ? ' is-quiet' : '') + '"><i></i>' + esc(LV_CHIP[stage] || 'In progress') + '</span></div>' +
      '<div class="lv-thread" aria-hidden="true"><div class="lv-track"><div class="lv-fill" style="width:' + pct + '%"></div></div>' +
        '<div class="lv-stops">' + nodes + '</div></div>' +
      '<div class="lv-hero">' + hero + '</div>' +
    '</div>';
  }

  function lvPro(b, w) {
    var unread = b.unreadMessages || 0;
    return '<div class="lv-pro">' +
      '<span class="lv-face">' + avatarHtml({ avatarUrl: w.photoUrl, fullName: w.name }, 'avatar-md') +
        '<svg class="lv-seal" viewBox="0 0 24 24" aria-label="Verified by EBUTECH"><circle cx="12" cy="12" r="10"/><path d="M7.6 12.3l2.9 2.9 5.9-6.2"/></svg></span>' +
      '<div class="row-body">' +
        '<div class="lv-pro-n">' + esc(w.name) + '</div>' +
        '<div class="lv-pro-m">' + esc(w.profession || 'Verified professional') +
          (w.rating && w.rating.count ? ' · ★ ' + esc(Number(w.rating.avg).toFixed(1)) : '') +
        '</div>' +
      '</div>' +
      (w.phone
        ? '<a class="lv-chat is-call" href="tel:' + esc(w.phone) + '" aria-label="Call ' + esc(w.name) + '">' +
            icon('i-phone') + '</a>'
        : '') +
      // data-chat, not data-go: the data-go handler takes no parameter, so
      // data-go="chat" would open the inbox instead of this job's thread.
      '<button class="lv-chat" data-chat="' + esc(b.code) + '" ' +
        'aria-label="Message ' + esc(w.name) + '">' + icon('i-chat') +
        (unread ? '<span class="dot"></span>' : '') + '</button>' +
    '</div>';
  }

  /** A live job below the hero. */
  function liveRow(b) {
    var stage = b.stage || 'requested';
    var moving = UNDERWAY.indexOf(stage) !== -1;
    var w = b.worker || null;
    return '<button class="lrow" data-booking="' + esc(b.code) + '">' +
      avatarHtml({ avatarUrl: w && w.photoUrl, fullName: w && w.name }, 'avatar-md') +
      '<span class="row-body">' +
        '<span class="lrow-n">' + esc(serviceName(b)) + '</span>' +
        /* THE ETA ON THE ROW TOO, while they are on the road. The hero is the
           most urgent job, so somebody on the way is often a row under a job
           at the door, and the minutes were then on no screen but the ring. */
        '<span class="lrow-m">' +
          esc(((w && w.name) || 'Finding your professional') +
            (stage === 'en_route' && b.travel && b.travel.etaMinutes
              ? ' · ' + b.travel.etaMinutes + ' min away' : '')) + '</span>' +
      '</span>' +
      '<span class="tag' + (moving ? ' is-accent' : '') + '">' +
        (moving ? '<span class="dot"></span>' : '') +
        esc(STAGE_LABEL[stage] || stage) +
      '</span>' +
    '</button>';
  }

  /* Money owed, ABOVE the browse block — a bill is not a suggestion. It is
     not in the live list: the work is finished, so nothing is "happening",
     but it is the one thing on this screen with a deadline. */
  function homeOwed(owed) {
    if (!owed.length) return '';
    return owed.map(function (b) {
      return '<button class="row is-owed" data-booking="' + esc(b.code) + '">' +
        '<span class="row-icon row-icon-gold">' + icon('i-receipt') + '</span>' +
        '<span class="row-body">' +
          '<span class="eyebrow is-accent is-sm">Payment due</span>' +
          '<span class="row-label" style="margin-top:3px">' + esc(serviceName(b)) + '</span>' +
        '</span>' +
        (b.amount ? '<span class="row-value amt">' + esc(naira(b.amount)) + '</span>' : '') +
        '<span class="row-chev">' + icon('i-chev') + '</span>' +
      '</button>';
    }).join('') + '<div class="rule is-strong"></div>';
  }

  /* Book something. ALWAYS here, whatever else is on the screen — the old
     Home only offered it when nothing was running, so a client watching an
     electrician arrive had nowhere to mention the leaking tap. */
  function homeBook() {
    return '<div class="sec" style="padding-bottom:0">' +
      // #/search, not #/book. Tapping a search field and landing on a form
      // is the single most confusing thing this screen did.
      // The full-bleed pull lives in .isearch now, with the width that matches
      // it — half a measurement here and half in the stylesheet is how the bar
      // ended up 48px short on one side.
      // ONE ROW, as on the app: the field, and Book beside it on the right.
      '<div class="isearch-row">' +
        '<button class="isearch" data-go="search">' +
          icon('i-search') +
          '<span class="isearch-ph">Search<span class="isearch-more"> services</span></span>' +
        '</button>' +
        '<button class="home-book" data-go="book" aria-label="Book a service">' +
          icon('i-plus') + 'Book</button>' +
      '</div>' +
    '</div>';
  }

  /* Book again, above Browse: somebody who already knows whose work they
     liked is further along than somebody starting from a category. */
  function homeAgain(all) {
    var again = all.filter(function (b) {
      return !isActive(b) && b.worker && b.worker.name;
    }).slice(0, 2);
    if (!again.length) return '';

    return '<div class="rule is-strong" style="margin-top:22px"></div>' +
      '<div class="sec"><span class="eyebrow">Book again</span></div>' +
      again.map(function (b) {
        return '<button class="row" data-rebook="' + esc(b.code) + '" ' +
          'data-rebook-name="' + esc(b.worker.name) + '">' +
          avatarHtml({ avatarUrl: b.worker.photoUrl, fullName: b.worker.name }, 'avatar-md') +
          '<span class="row-body">' +
            '<span class="row-label">' + esc(b.worker.name) + '</span>' +
            '<span class="row-hint">' +
              esc(b.worker.profession || serviceName(b)) + '</span>' +
          '</span>' +
          '<span class="tag is-accent">' + icon('i-repeat') + 'Book</span>' +
        '</button>';
      }).join('');
  }

  /* Browse. NO COUNTS on the tiles: a number next to "Electrical" tells a
     client how many rows are in our database, which is our business and not
     theirs. The More tile completes the grid the eye is already in, rather
     than a "See all" link somewhere else that does the same thing. */
  function homeBrowse() {
    var cats = homeOrder((state.catalogue || []).slice()).slice(0, 7);
    if (!cats.length) return '';
    /* Labelled AFTER the slice: tileLabels dedupes across the row, so it has
       to see exactly the seven that will be drawn. */
    var labels = tileLabels(cats);

    return '<div class="rule is-strong" style="margin-top:22px"></div>' +
      '<div class="sec"><span class="eyebrow">Browse</span></div>' +
      '<div class="cats">' +
        cats.map(function (cat, i) {
          return '<button class="cat" data-category="' + esc(cat._id) + '" aria-label="' + esc(cat.name) + '">' +
            beadHtml(glyphKind(cat.name), catIcon(cat.name)) +
            '<span class="cat-t">' + esc(labels[i]) + '</span>' +
          '</button>';
        }).join('') +
        '<button class="cat is-more" data-go="categories" aria-label="More services">' +
          beadHtml('more', 'i-more') +
          '<span class="cat-t">More</span>' +
        '</button>' +
      '</div>';
  }

  /* THE LIQUID BEAD (the app's src/components/LiquidIcon.tsx; the owner chose
     "Liquid glass" from three drawn styles). A round glass bead of gold
     liquid that drifts like water, and a glyph drawn here rather than taken
     from the sprite, so it can do something that belongs to the trade: the
     bolt glows, the tap drips, the snowflake turns, the camera pans. A press
     adds `.play` (see the pointerdown listener) and the liquid surges.
     The motion is CSS (portal.css, .bead); it pauses off screen and stops
     under Reduce Motion. Same list, same order, as the app's `glyphKind`. */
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

  /** Where we would send somebody, if there is a saved address. */
  function homePlace(c) {
    var addr = (c.addresses || []).filter(function (a) { return a.isDefault; })[0]
            || (c.addresses || [])[0] || null;
    if (!addr) return '';
    return '<div class="rule is-strong" style="margin-top:22px"></div>' +
      '<button class="row" data-go="addresses">' +
        '<span class="row-icon">' + icon('i-pin') + '</span>' +
        '<span class="row-body">' +
          '<span class="row-label">' + esc(addr.address) + '</span>' +
          '<span class="row-hint">' +
            esc([addr.state, addr.propertyType].filter(Boolean).join(' · ')) + '</span>' +
        '</span>' +
        '<span class="row-chev">' + icon('i-chev') + '</span>' +
      '</button>';
  }
  /* A category's icon, matched on what the category IS rather than on an id,
     so a new category added in the admin panel gets a sensible glyph on its
     first render instead of waiting for a release. Anything unrecognised falls
     back to the toolbox, which is honest for a services marketplace.

     ORDERED MOST-SPECIFIC-FIRST, and the first hit wins. That ordering is the
     whole design, not a style: the rules this replaced were broad-first over
     23 live categories, so seven of them fell through to one wrench — a
     column of identical icons tells a client nothing — and "Appliance Repair"
     matched /app/ in the web rule and rendered a GLOBE. Both are the kind of
     bug that is invisible in review and only shows up if you run every real
     category name through the function, which scripts/check-cat-icons.js
     does. Kept in step with the app's src/catalogue.ts, family for family. */
  function catIcon(name) {
    var n = String(name || '').toLowerCase();

    // ── Before the broad families, the words they would swallow ──
    if (/train(ing)?|course|academy|school|certif/.test(n)) return 'i-school';
    if (/cctv|camera|surveillan/.test(n)) return 'i-cctv';
    if (/security|guard|alarm|patrol|access control/.test(n)) return 'i-shield';
    if (/solar|photovolt/.test(n)) return 'i-sun';
    if (/automation|instrumentation|plc|control system/.test(n)) return 'i-chip';
    if (/applian|fridge|freezer|washing machine|microwave/.test(n)) return 'i-wrench';
    if (/special/.test(n)) return 'i-flask';
    if (/furnitur|carpent|wood|joiner|uphols/.test(n)) return 'i-bed';

    // ── The trades ──
    if (/electric|power|wiring|invert|generator set/.test(n)) return 'i-bolt';
    if (/plumb|water|borehole|drain|tap\b|sanitary/.test(n)) return 'i-drop';
    if (/air cond|hvac|refrigerat|cooling|chiller|\bac\b/.test(n)) return 'i-snow';
    if (/clean|fumig|laundry|pest|janitor/.test(n)) return 'i-spark';
    if (/interior|paint|finish|decor|pop\b|tiling|screed/.test(n)) return 'i-brush';
    if (/fabricat|weld|steel|metal|construct|build|mason|civil/.test(n)) return 'i-hammer';
    if (/mechanic|hydraulic|engine|motor|generator|auto\b/.test(n)) return 'i-cog';

    // ── Sectors and services ──
    if (/oil|gas|petro|refin/.test(n)) return 'i-flame';
    if (/marine|boat|vessel|dock|offshore/.test(n)) return 'i-boat';
    if (/heavy|excavat|crane|forklift|earthmov|plant hire/.test(n)) return 'i-truck';
    if (/outdoor|landscap|garden|lawn|groundskeep/.test(n)) return 'i-leaf';
    if (/workforce|manpower|staffing|recruit|supply/.test(n)) return 'i-people';
    if (/facilit|estate|property|premises/.test(n)) return 'i-building';
    if (/industrial|factory|process|plant/.test(n)) return 'i-gauge';
    if (/web|software|\bapp\b|digital|\bit\b|tech|network|program/.test(n)) return 'i-globe';

    return 'i-tools';
  }

  /* "Electrical Services" is a category name, not a tile label. Four tiles
     across a 390px phone give each about 78px; the second word never fits and
     wrapping it makes the row two lines tall for no information. */
  function shortCat(name) {
    return String(name || '')
      .replace(/\s*services?$/i, '')
      .replace(/\s*development$/i, '')
      .trim() || name;
  }

  /* ── The tile label ──────────────────────────────────────────────────────
   *
   * A BROWSE TILE IS NARROW, four to a row, and that is the whole constraint:
   * four to a row is the grid and the grid is the design. So a tile carries
   * the SHORTEST TRUE NAME and the category's own screen carries the full one.
   * "CCTV" on the tile, "CCTV and Security Systems" at the top of the screen
   * it opens. Nothing is hidden; it is one tap from being spelled out, and a
   * client scanning eight tiles reads eight words instead of eight phrases.
   *
   * `shortCat` alone was not enough: it trims "Services" and "Development",
   * which handles "Web Development" and leaves "Air Conditioning &
   * Refrigeration" at full length.
   *
   * MATCHED ON THE NAME, like catIcon, so a category the admin adds tomorrow
   * gets a sensible tile without a release. Anything unrecognised falls
   * through to shortCat, which is what it did before.
   *
   * KEPT IN STEP with the app's src/catalogue.ts. One product, two surfaces. */
  /* ORDER IS THE WHOLE THING, exactly as in catIcon: first hit wins, so the
     specific rules come before the families that would swallow them. Two of
     these were the wrong way round and shipped two pairs of identical tiles —
     "Electrical Services" and "Industrial Electrical & Automation" both drew
     "Electrical", side by side, and "Interior & Finishing" and "Furniture &
     Interior" both drew "Interior" one row down. */
  var TILE_LABELS = [
    [/cctv|surveillan/i, 'CCTV'],
    [/air cond|hvac|refrigerat|\bac\b/i, 'AC'],
    // Before /interior/: "Furniture & Interior Services" is furniture.
    [/furnitur|carpent|joiner/i, 'Furniture'],
    [/interior|finishing/i, 'Interior'],
    [/solar|photovolt/i, 'Solar'],
    [/^web\b|software|\bapp\b|digital/i, 'Web'],
    // Before /electric/: "Industrial Electrical & Automation" is automation,
    // which is what catIcon already calls it (a chip, not a lightning bolt).
    [/automation|instrumentation|plc|control system/i, 'Automation'],
    [/electric/i, 'Electrical'],
    [/plumb/i, 'Plumbing'],
    [/clean/i, 'Cleaning'],
    [/security|guard|alarm/i, 'Security'],
  ];

  function tileLabel(name) {
    for (var i = 0; i < TILE_LABELS.length; i += 1) {
      if (TILE_LABELS[i][0].test(name || '')) return TILE_LABELS[i][1];
    }
    return shortCat(name);
  }

  /* LABELS FOR A WHOLE ROW, GUARANTEED DISTINCT.
   *
   * Shortening is lossy by design, so any two categories can collapse onto one
   * word, and two tiles reading "Electrical" side by side is worse than a long
   * label: a long one reads as terse, a repeated one reads as broken.
   * Reordering the patterns fixes the collisions that exist today; this fixes
   * the ones an admin creates tomorrow, which is the only version that stays
   * fixed. A LADDER, not a refusal — the short label, then shortCat, then the
   * full name — so a collision costs one longer label rather than a wrong one. */
  function tileLabels(cats) {
    var used = {};
    return cats.map(function (c) {
      var ladder = [tileLabel(c.name), shortCat(c.name), c.name];
      for (var i = 0; i < ladder.length; i += 1) {
        if (ladder[i] && !used[ladder[i]]) { used[ladder[i]] = true; return ladder[i]; }
      }
      return c.name;
    });
  }

  /* WHICH SEVEN HOME SHOWS, and in what order. A merchandising decision, not
     an alphabetical accident, and it belongs to EBUTECH rather than to
     whatever order the categories sit in the database.

     A PREFERENCE, NOT A HARDCODED LIST: this only sorts what the server sent.
     A preferred category the server does not have simply is not there, and one
     nobody listed here still appears, after the ones that are. */
  /* BY THE LABEL, not by a second list of patterns. This was its own set of
     regexes and they drifted immediately: `/electric/` matched "Industrial
     Electrical & Automation" and ranked it second, so Automation took the slot
     Furniture was meant to have. Ranking on the label the tile will actually
     carry means one list, and the order below reads as what a client sees. */
  var HOME_ORDER = ['Electrical', 'Web', 'Solar', 'CCTV', 'AC', 'Interior', 'Furniture'];

  function homeOrder(cats) {
    function rank(c) {
      var i = HOME_ORDER.indexOf(tileLabel(c.name));
      return i === -1 ? HOME_ORDER.length : i;
    }
    // Stable: everything unranked keeps the order the server chose.
    return cats.map(function (c, i) { return { c: c, i: i, r: rank(c) }; })
      .sort(function (a, b) { return (a.r - b.r) || (a.i - b.i); })
      .map(function (x) { return x.c; });
  }

  /** "09:12" from an ISO timestamp, in the client's own timezone. */
  function fmtClock(iso) {
    try {
      return new Date(iso).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit', hour12: false });
    } catch (e) { return ''; }
  }

  function viewBookings() {
    var all = state.bookings;

    if (state.bookingsError && !all) {
      return tabHead('Bookings', '') + errorBlock(state.bookingsError, 'data-retry-bookings');
    }
    if (!all) {
      return tabHead('Bookings', '') +
        '<div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div>';
    }

    var active = all.filter(isActive);
    var past = all.filter(function (b) { return !isActive(b); });
    var list = state.bookingTab === 'active' ? active : past;

    /* A title and a line that says what you are looking at before you look at
       it. "3 in progress · 12 finished" is the whole state of your account in
       six words, and it is the thing the old screen made you count for
       yourself by scrolling. */
    var h = tabHead('Bookings',
      active.length + ' in progress · ' + past.length + ' finished');

    /* THE APP'S GLASS SEGMENTED CONTROL (BookingParts.GlassSegmented): one
       capsule, a gold lens that slides to the chosen side. */
    h += gseg('bookings', [
      { key: 'active', label: 'Active', count: active.length, attrs: 'data-seg="active"' },
      { key: 'past', label: 'Past', count: past.length, attrs: 'data-seg="past"' },
    ], state.bookingTab === 'past' ? 1 : 0, 'bk-seg');

    if (!list.length) {
      h += '<div class="empty">' +
        '<div class="empty-title">' +
          (state.bookingTab === 'active' ? 'No bookings in progress' : 'No past bookings yet') + '</div>' +
        '<p class="empty-text">' +
          (state.bookingTab === 'active'
            ? 'Anything you book will appear here while it is being handled.'
            : 'Finished bookings are kept here so you can look one up later.') + '</p>' +
        // data-go, NOT an href. This was the one "Book a service" in the whole
        // account that was a hard link to the public marketing page: tapping it
        // threw you out of your account and onto the website, losing the SPA,
        // the sign-in context and any back stack you had.
        '<button class="btn" style="margin-top:18px;display:inline-flex;width:auto" data-go="book">' +
          'Book a service</button>' +
      '</div>';
      return h;
    }

    /* PAST BOOKINGS GET DATE HEADERS. Twelve identical rows with a date buried
       in each meta line is a list you have to read; "Earlier this month" and
       "August" above them is a list you can skim. Active jobs get none — they
       are all happening now, which is what the segment already said. */
    /* ACTIVE: one card each, as the app (jobs.tsx ActiveCard). PAST: the
       history My orders keeps, by month, two-line rows in one card a month.
       Never grouped by status: the owner rejected that on orders. */
    if (state.bookingTab === 'active') {
      h += '<div class="bkl">' + list.map(bkCard).join('') + '</div>';
    } else {
      var groups = [];
      list.forEach(function (b) {
        var g = bkMonth(b.updatedAt || b.createdAt);
        var last = groups[groups.length - 1];
        if (last && last.t === g) last.rows.push(b); else groups.push({ t: g, rows: [b] });
      });
      h += '<div class="bkl">' + groups.map(function (g) {
        return '<div class="bkl-month">' + esc(g.t) + '</div>' +
          '<div class="bkl-group">' + g.rows.map(bkPast).join('') + '</div>';
      }).join('') + '</div>';
    }

    return h;
  }

  /* ══════════════════════════════════════════════════════════════════════
     THE BOOKING SECTION, REDESIGNED (the app's jobs.tsx and booking/[code])
     ══════════════════════════════════════════════════════════════════════
   *
   * Built from the parts Home already uses on this page: the liquid BEAD for
   * the category, the live card's chip and its THREAD for the journey, and a
   * glass segmented control. Same order, same words, same gold rules as the
   * app, so a client moving from the phone to a laptop sees one product.
   */

  /** "October", or "October 2025" for a year that is not this one. */
  function bkMonth(iso) {
    var d = new Date(iso || '');
    if (isNaN(d.getTime())) return 'Earlier';
    try {
      return d.toLocaleDateString('en-NG', d.getFullYear() === new Date().getFullYear()
        ? { month: 'long' } : { month: 'long', year: 'numeric' });
    } catch (e) { return 'Earlier'; }
  }
  function bkDay(iso) {
    var d = new Date(iso || '');
    if (isNaN(d.getTime())) return '';
    try { return d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short' }); } catch (e) { return ''; }
  }
  function bkDayTime(iso) {
    var d = new Date(iso || '');
    if (isNaN(d.getTime())) return '';
    try {
      return d.toLocaleDateString('en-NG', { weekday: 'short', day: 'numeric', month: 'short' }) + ', ' + lvClock(d);
    } catch (e) { return ''; }
  }
  /** The names of the services, whichever shape the server sent. */
  function bkServices(d) {
    var out = (d && d.services || []).map(function (x) {
      return String((typeof x === 'string' ? x : x && x.name) || '').trim();
    }).filter(Boolean);
    return out.length ? out : [serviceName(d)];
  }

  /**
   * The glass segmented control. The lens slides by a custom property: the
   * view is redrawn on every change, so the new markup is drawn at the index
   * it was LAST at and `slideSegs()` (after render) moves it to the new one,
   * which is what lets a fresh element animate at all.
   */
  function gseg(key, opts, at, cls) {
    state.gsegAt = state.gsegAt || {};
    var from = typeof state.gsegAt[key] === 'number' ? state.gsegAt[key] : at;
    state.gsegAt[key] = at;
    return '<div class="gseg' + (cls ? ' ' + cls : '') + '" role="tablist" ' +
        'style="--n:' + opts.length + ';--i:' + from + '" data-gseg-to="' + at + '">' +
      '<span class="gseg-lens" aria-hidden="true"></span>' +
      opts.map(function (o, i) {
        var on = i === at;
        return '<button type="button" class="gseg-btn' + (o.cls ? ' ' + o.cls : '') + (on ? ' is-on' : '') + '" ' +
            'role="tab" aria-selected="' + (on ? 'true' : 'false') + '" ' + (o.attrs || '') + '>' +
          esc(o.label) +
          (typeof o.count === 'number' ? '<span class="gseg-count">' + o.count + '</span>' : '') +
          (o.dot ? '<span class="gseg-dot stab-dot" aria-label="something is owed"></span>' : '') +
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

  /** The live card's thread, as spans so it can sit inside a button. */
  function bkThread(stage, remote, opts) {
    opts = opts || {};
    var stops = remote ? LV_STOPS_REMOTE : LV_STOPS;
    var at = Math.max(0, stops.indexOf(stage === 'completed' ? 'awaiting_payment' : stage));
    if (opts.settled) at = stops.length - 1;
    var pct = stops.length > 1 ? Math.round(at / (stops.length - 1) * 100) : 0;
    var nodes = stops.map(function (_, i) {
      return '<span class="tk' + (i < at ? ' on' : i === at ? ' now' : '') + '"></span>';
    }).join('');
    return '<span class="lv-thread' + (opts.compact ? ' is-compact' : '') + (opts.settled ? ' is-settled' : '') +
        (opts.still ? ' is-still' : '') + '" aria-hidden="true">' +
      '<span class="lv-track"><span class="lv-fill" style="width:' + pct + '%"></span></span>' +
      '<span class="lv-stops">' + nodes + '</span></span>';
  }

  var BK_MOVING = ['en_route', 'arrived', 'in_progress'];
  /* The chip's words: the app's TAG_LABEL (jobs.tsx), shorter than
     STAGE_LABEL because a chip has about eleven characters of room. */
  var BK_TAG = {
    requested: 'Received', assigned: 'Assigned', en_route: 'On the way', arrived: 'At your door',
    in_progress: 'In progress', completed: 'Completed', awaiting_payment: 'Payment due',
    paid: 'Paid', closed: 'Closed', cancelled: 'Cancelled',
  };

  /* The line under the current step: the app's NEXT_NOTE (src/bookingSteps.ts),
     word for word, and the live travel line while somebody is on the way. */
  var BK_NEXT = {
    requested: 'We are matching you with the right professional.',
    assigned: 'Your professional will set off shortly.',
    en_route: '',
    arrived: 'Give your arrival code to your professional to start the work.',
    in_progress: '',
    completed: 'The work is done. Pay to close this booking.',
    awaiting_payment: 'The work is done. Pay to close this booking.',
    paid: 'Paid in full. Nothing else to do.',
    closed: 'This booking is closed.',
  };
  function bkNext(d) {
    if (d.stage === 'en_route' && d.travel && d.travel.line) {
      var off = d.travel.startedAt ? new Date(d.travel.startedAt) : null;
      return d.travel.line + (off && !isNaN(off.getTime()) ? ' · set off ' + lvClock(off) : '');
    }
    return BK_NEXT[d.stage] || '';
  }

  /** One active booking: the app's ActiveCard. */
  function bkCard(b) {
    var stage = b.stage || 'requested';
    var w = b.worker || null;
    var moving = BK_MOVING.indexOf(stage) >= 0;
    var due = stage === 'awaiting_payment' || stage === 'completed';
    var searching = stage === 'requested' && !(w && w.name);
    var t = b.travel || null;
    var eta = moving && t && typeof t.etaMinutes === 'number' && t.etaMinutes > 0 ? t.etaMinutes : null;
    var cat = b.serviceCategory || serviceName(b);
    var label = searching ? 'Finding a pro' : (BK_TAG[stage] || stage);
    var live = moving || due || searching;
    var fig = eta
      ? '<span class="bkc-fig">' + esc(String(eta)) + '<small> min</small></span>'
      : b.amount
        ? '<span class="bkc-money' + (due ? ' is-due' : '') + '">' +
            esc(due ? naira(b.amount) : 'Est. ' + naira(b.amount)) + '</span>'
        : '';
    var sub = w && w.name
      ? [w.name, w.profession].filter(Boolean).join(' · ')
      : 'Finding your professional';
    return '<button type="button" class="bkc' + (moving || searching ? '' : ' is-still') + '" data-booking="' + esc(b.code) + '" ' +
        'aria-label="' + esc(serviceName(b) + ', ' + label + (eta ? ', ' + eta + ' minutes away' : '') +
          (due && b.amount ? ', ' + naira(b.amount) + ' to pay' : '')) + '">' +
      '<span class="bkc-top">' + beadHtml(glyphKind(cat), catIcon(cat)) +
        '<span class="bkc-b"><span class="bkc-t">' + esc(serviceName(b)) + '</span>' +
          '<span class="bkc-s">' + esc(sub) + '</span></span>' +
        (b.unreadMessages ? '<span class="bkc-unread" aria-label="New message"></span>' : '') +
        '<span class="bkc-chev">' + icon('i-chev') + '</span></span>' +
      '<span class="bkc-mid"><span class="lv-chip' + (live ? '' : ' is-quiet') + '"><i></i>' + esc(label) + '</span>' + fig + '</span>' +
      bkThread(stage, b.isRemote, { compact: true, still: !(moving || searching) }) +
    '</button>';
  }

  var BK_PAST_WORD = { paid: 'Paid', closed: 'Completed', cancelled: 'Cancelled' };
  /** One finished booking: a two-line row in the month's card. */
  function bkPast(b) {
    var stage = b.stage || 'closed';
    var gone = stage === 'cancelled';
    var word = BK_PAST_WORD[stage] || STAGE_LABEL[stage] || stage;
    var w = b.worker || null;
    var cat = b.serviceCategory || serviceName(b);
    var when = bkDay(b.updatedAt || b.createdAt);
    return '<button type="button" class="bkp" data-booking="' + esc(b.code) + '" ' +
        'aria-label="' + esc(serviceName(b) + ', ' + word + (b.amount ? ', ' + naira(b.amount) : '') + ', ' + when) + '">' +
      '<span class="bkp-bead">' + beadHtml(glyphKind(cat), catIcon(cat)) + '</span>' +
      '<span class="bkp-l"><span class="bkp-t">' + esc(serviceName(b)) + '</span>' +
        '<span class="bkp-w' + (gone ? ' is-gone' : '') + '">' + esc(w && w.name ? word + ' · ' + w.name : word) + '</span></span>' +
      '<span class="bkp-r">' +
        (b.amount && !gone ? '<span class="bkp-a">' + esc(naira(b.amount)) + '</span>' : '') +
        '<span class="bkp-d">' + esc(when) + '</span></span>' +
    '</button>';
  }

  /* ══════════════════════════════════════════════════════════════════════
     THE RADIAL: the search, the shortlist and the job, on one drawing
     ══════════════════════════════════════════════════════════════════════
   *
   * The app's booking screen IS this ring from the moment a booking is made
   * until the work is under way, and the website had nothing like it: a client
   * on a laptop saw a status ledger with nine rows, could not choose between
   * the two professionals the matcher found, and was never told when one was
   * found, because the detail refresh skipped `requested` entirely. Same
   * drawing as src/components/RadialSearch.tsx, number for number, so a client
   * moving between the phone and the laptop sees one product.
   *
   * IT SURVIVES A RE-RENDER. This page redraws the whole view on every poll,
   * which would snap the beam back to the top every five seconds. Every loop
   * here therefore takes its phase from the wall clock (`rdPhase`), so a
   * freshly drawn beam carries on exactly where the last one was. The reach
   * springs from the value last drawn (`state.rdReach`), and a poll that lands
   * mid-drag is held until the face is dropped.
   */

  /* The real passes the matcher makes, in order: the same table as the app's,
     and check-client-parity holds the two equal. */
  var RD_LADDER = [
    { at: 0, line: 'Searching for available workers' },
    { at: 5, line: 'Matching your trade' },
    { at: 11, line: 'Checking who is free' },
    { at: 19, line: 'Looking wider' },
    { at: 32, line: 'Still looking' },
  ];
  var RD_JOURNEY = [
    { key: 'way', label: 'On the way' },
    { key: 'arrived', label: 'Arrived' },
    { key: 'working', label: 'Working' },
    { key: 'done', label: 'Done' },
  ];
  /* `arrived` IS NOT HERE, on purpose. At the door the arrival code is the
     only thing on this screen that matters, and it is on the booking. A ring
     saying "Arrived" with the code one tap away is a client reading a number
     off a second screen while somebody waits on their step. */
  var RD_RING_STAGES = ['assigned', 'en_route', 'in_progress'];
  var RD_SWEEP_MS = 2400;
  var RD_STAGE = 330;
  var RD_HUB = 118;
  var RD_CAND = 76;
  var RD_SEAT = 116;
  var RD_REACH_MIN = 84;
  var RD_REACH_MAX = 112;
  var RD_WIDEN_MAX = 3;
  var RD_HOLD_MS = 240;

  function rdLadderIndex(secs) {
    var out = 0;
    for (var i = 0; i < RD_LADDER.length; i++) if (secs >= RD_LADDER[i].at) out = i;
    return out;
  }

  function rdJourneyIndex(stage) {
    switch (stage) {
      case 'assigned': case 'en_route': return 0;
      case 'arrived': return 1;
      case 'in_progress': return 2;
      case 'completed': case 'awaiting_payment': case 'paid': case 'closed': return 3;
      default: return -1;
    }
  }

  /** Should this booking open on the ring rather than on the details? */
  function radialDue(code, d) {
    if (!d || state.handedOver[code] || d.stage === 'cancelled') return false;
    var hasWorker = !!(d.assignedWorker && d.assignedWorker.name);
    if (d.stage === 'requested') return true;
    return hasWorker && RD_RING_STAGES.indexOf(d.stage) !== -1;
  }

  /** A negative delay off the wall clock, so a loop redrawn by a poll carries
      on in phase. `frac` shifts it: a chip at `frac` of the way round peaks
      exactly when the beam's leading edge reaches it. */
  function rdPhase(frac) {
    var p = (Date.now() - (frac || 0) * RD_SWEEP_MS) % RD_SWEEP_MS;
    return '-' + Math.round(p) + 'ms';
  }

  /** Where a point `r` units out at `deg` sits on the stage, in percent. */
  function rdAt(deg, r) {
    var a = deg * Math.PI / 180;
    return {
      x: 50 + Math.cos(a) * r / RD_STAGE * 100,
      y: 50 + Math.sin(a) * r / RD_STAGE * 100,
    };
  }

  function rdName(c) {
    return [c && c.firstName, c && c.lastName].filter(Boolean).join(' ').trim() || 'Professional';
  }
  function rdShort(c) { return String((c && c.lastName) || rdName(c).split(/\s+/).pop() || '').trim(); }
  function rdInitials(name) {
    var p = String(name || '').trim().split(/\s+/).filter(Boolean);
    var a = (p[0] || '').charAt(0);
    var b = p.length > 1 ? p[p.length - 1].charAt(0) : '';
    return (a + b).toUpperCase() || '?';
  }

  /* The four marks and the arc filled to where the job has got to. */
  function rdJourneySvg(at) {
    var c = RD_STAGE / 2;
    var r = 130 * 0.86;
    var circ = 2 * Math.PI * r;
    var frac = at < 0 ? 0 : Math.min(1, (at + 1) / RD_JOURNEY.length);
    var marks = RD_JOURNEY.map(function (s, i) {
      var a = -Math.PI / 2 + (i * 2 * Math.PI) / RD_JOURNEY.length;
      var cls = i < at ? 'is-past' : i === at ? 'is-live' : '';
      return '<circle class="rd-mark ' + cls + '" cx="' + (c + Math.cos(a) * r).toFixed(1) +
        '" cy="' + (c + Math.sin(a) * r).toFixed(1) + '" r="9" />';
    }).join('');
    return '<svg class="rd-journey" viewBox="0 0 ' + RD_STAGE + ' ' + RD_STAGE + '" aria-hidden="true">' +
      '<circle class="rd-track" cx="' + c + '" cy="' + c + '" r="' + r.toFixed(1) + '" />' +
      '<circle class="rd-arc" cx="' + c + '" cy="' + c + '" r="' + r.toFixed(1) + '" ' +
        'stroke-dasharray="' + (frac * circ).toFixed(1) + ' ' + circ.toFixed(1) + '" ' +
        'transform="rotate(-90 ' + c + ' ' + c + ')" />' +
      marks +
    '</svg>';
  }

  function radialView(code, d) {
    var worker = d.assignedWorker && d.assignedWorker.name ? d.assignedWorker : null;
    var taken = state.rdTaken && state.rdTaken.code === code ? state.rdTaken.pick : null;
    var face = worker || (taken
      ? { name: rdName(taken), profession: taken.profession, photoUrl: taken.photoUrl }
      : null);
    var shortlist = (d.candidates || []).slice(0, 2);
    var choosing = !face && shortlist.length > 0;
    var searching = d.searching !== false;
    var hunting = !face && !choosing;
    var cat = d.serviceCategory || 'Your booking';
    var names = (d.services && d.services.length ? d.services : [d.service || cat])
      .map(function (s) { return typeof s === 'string' ? s : (s && s.name); })
      .filter(Boolean);
    var since = d.createdAt ? Date.parse(d.createdAt) : NaN;
    var secs = isFinite(since) ? Math.max(0, Math.round((Date.now() - since) / 1000)) : 0;
    var at = rdJourneyIndex(d.stage);
    if (hunting) state.rdWatched[code] = true;

    /* THE REACH STEPS OUTWARD with the search, sprung from what was last
       drawn. It starts tight and grows to REACH_MAX, never past it: the app's
       first version grew outward from full size and pushed every service off
       the side of the phone. */
    var step = hunting && searching ? Math.min(rdLadderIndex(secs), RD_WIDEN_MAX) : RD_WIDEN_MAX;
    var reach = (RD_REACH_MIN + (step * (RD_REACH_MAX - RD_REACH_MIN)) / RD_WIDEN_MAX) / RD_REACH_MAX;
    var from = state.rdReach[code] == null ? reach : state.rdReach[code];
    state.rdReach[code] = reach;

    var lastName = face ? (String(face.name).trim().split(/\s+/).pop() || face.name) : '';
    var status;
    var detail = '';
    /* HOW FAR AWAY, while they are on the road. The ring took this stage over
       from the tracker, and the tracker's ledger was where "about 18 min away"
       lived: without this line the one thing a client at home is waiting to
       know went with it. Gold, because it is the live figure (rule 4). */
    var eta = '';
    if (face) {
      status = at >= 0 ? RD_JOURNEY[at].label : lastName + ' is on this job';
      detail = face.profession || '';
      if (d.stage === 'en_route' && d.travel && d.travel.line) {
        eta = d.travel.line + (d.travel.startedAt ? ' · set off ' + P.clockOf(d.travel.startedAt) : '');
      }
    } else if (choosing) {
      status = shortlist.length > 1 ? 'Two professionals are free' : 'One professional is free';
      detail = 'Hold a face, slide it to the middle.';
    } else if (searching) {
      status = RD_LADDER[rdLadderIndex(secs)].line;
    } else {
      status = 'No one free right now';
      detail = 'We will keep looking and tell you.';
    }
    var cancellable = ['requested', 'assigned', 'en_route', 'arrived'].indexOf(d.stage) !== -1;

    var h = '<div class="rd" data-rd="' + esc(code) + '">';
    h += '<div class="detail-head is-nav rd-nav">' +
      '<button class="icon-btn" data-back="bookings" aria-label="Back to bookings">' +
        icon('i-back') + '</button></div>';
    h += '<div class="rd-mid">';
    h += '<div class="rd-code">' + esc(code) + '</div>';
    h += '<div class="rd-stage' + (hunting ? ' is-hunting' : '') + '">';

    /* ── The orbit and the beam ── */
    if (hunting) {
      h += '<div class="rd-reach" style="--rd-from:' + from.toFixed(4) +
          ';--rd-to:' + reach.toFixed(4) + '">' +
        '<div class="rd-orbit"></div>' +
        '<div class="rd-beam" style="animation-delay:' + rdPhase(0) + '"></div>' +
      '</div>';

      /* ── The services, and the beam reading them ── */
      var ANG = { 1: [-90], 2: [-130, -50], 3: [-90, -160, -20] };
      var angs = ANG[Math.min(names.length, 3)] || ANG[3];
      names.slice(0, 3).forEach(function (n, i) {
        var deg = angs[i];
        var p = rdAt(deg, RD_REACH_MAX);
        var hit = ((((deg + 90) % 360) + 360) % 360) / 360;
        var x = Math.abs(Math.cos((deg * Math.PI) / 180) * RD_REACH_MAX);
        var maxW = Math.min(156, 2 * (RD_STAGE / 2 - x - 6));
        h += '<span class="rd-chip" style="left:' + p.x.toFixed(2) + '%;top:' + p.y.toFixed(2) +
            '%;max-width:' + ((maxW / RD_STAGE) * 100).toFixed(2) + '%">' +
          '<span class="rd-chip-t">' + esc(n) + '</span>' +
          '<span class="rd-chip-lit" aria-hidden="true" style="animation-delay:' + rdPhase(hit) + '">' +
            '<span class="rd-chip-t">' + esc(n) + '</span></span>' +
        '</span>';
      });
    }

    /* ── The journey, once there is somebody ── */
    if (face) h += rdJourneySvg(at);

    /* ── The orb: the category, then the face ── */
    h += '<div class="rd-orb' + (face ? ' is-face' : '') + (choosing ? ' is-open' : '') + '">';
    if (face) {
      h += face.photoUrl
        ? '<img class="rd-photo" src="' + esc(face.photoUrl) + '" alt="" />'
        : '<span class="rd-initials">' + esc(rdInitials(face.name)) + '</span>';
    } else {
      var lean = hunting ? ' style="animation-delay:' + rdPhase(0) + '"' : '';
      h += '<span class="rd-glyph' + (hunting ? ' is-leaning' : '') + '">' +
        '<span class="rd-glyph-depth"' + lean + '>' + icon(catIcon(cat)) + '</span>' +
        '<span class="rd-glyph-face"' + lean + '>' + icon(catIcon(cat)) + '</span>' +
      '</span>';
    }
    h += '</div>';

    /* ── The shortlist: two faces, each picked up and slid in ── */
    if (choosing) {
      var off = (RD_SEAT / RD_STAGE) * 100;
      shortlist.forEach(function (c, i) {
        var sx = shortlist.length === 1 ? 50 : (i === 0 ? 50 - off : 50 + off);
        var sy = shortlist.length === 1 ? 50 - off : 50;
        var rating = typeof c.rating === 'number' ? Number(c.rating).toFixed(1) : 'New';
        h += '<button type="button" class="rd-cand" data-rd-cand="' + esc(c.id) + '" ' +
            'style="left:' + sx.toFixed(2) + '%;top:' + sy.toFixed(2) + '%" ' +
            'aria-label="' + esc(rdName(c) + (c.profession ? ', ' + c.profession : '') + ', ' +
              (rating === 'New' ? 'no rating yet' : 'rated ' + rating) +
              '. Hold, then slide into the middle to choose. Or press Enter.') + '">' +
          (c.photoUrl
            ? '<img class="rd-photo" src="' + esc(c.photoUrl) + '" alt="" />'
            : '<span class="rd-cand-initials">' + esc(rdInitials(rdName(c))) + '</span>') +
          '<span class="rd-cand-name">' + esc(rdShort(c)) + '</span>' +
          '<span class="rd-cand-meta">' + icon('i-star', 'rd-star') + esc(rating) + '</span>' +
        '</button>';
      });
    }
    h += '</div>'; // .rd-stage

    /* The slot under the drawing, occupied or not, so the line below it never
       jumps when the best news on the screen arrives. */
    h += '<div class="rd-slot">' +
      (face
        ? '<div class="rd-pro">' + esc(face.name) + '</div>' +
          '<div class="rd-svcs">' + esc(names.join(' · ')) + '</div>'
        : choosing
          ? '<div class="rd-svcs">' + esc(names.join(' · ')) + '</div>'
          : '<div class="rd-cat">' + esc(cat) + '</div>') +
    '</div>';
    h += '<div class="rd-status" aria-live="polite">' + esc(status) +
      (hunting && searching ? '<span class="rd-dots" aria-hidden="true"><i></i><i></i><i></i></span>' : '') +
    '</div>';
    if (eta) h += '<div class="rd-eta">' + esc(eta) + '</div>';
    if (detail) h += '<div class="rd-detail">' + esc(detail) + '</div>';
    if (state.rdHint) h += '<div class="rd-hint" aria-live="polite">' + esc(state.rdHint) + '</div>';
    if (state.rdNotice) h += '<div class="rd-notice" aria-live="polite">' + esc(state.rdNotice) + '</div>';
    h += '</div>'; // .rd-mid

    h += '<div class="rd-foot">' +
      '<button type="button" class="btn btn-quiet" data-rd-details="' + esc(code) + '">See what you booked</button>' +
      (!face && cancellable
        ? '<button type="button" class="btn btn-quiet rd-quiet" data-rd-cancel="' + esc(code) + '">Cancel this booking</button>'
        : '') +
    '</div>';
    return h + '</div>';
  }

  /**
   * Choose a shortlisted professional.
   *
   * THE FACE GOES INTO THE ORB AT ONCE, before the server answers, so the drop
   * is the end of the gesture rather than the start of a wait. The server
   * re-runs the search before agreeing, because the list on screen was built
   * up to five seconds ago and the person picked may have taken another job.
   *
   * EMAIL, NEVER PHONE: the assigned worker holds the tracking code AND is
   * shown the client's phone number on their own screen.
   */
  function chooseCandidate(code, workerId) {
    var d = state.detail[code] || {};
    var pick = (d.candidates || []).filter(function (c) { return String(c.id) === String(workerId); })[0];
    var email = String((state.client && state.client.email) || '').trim();
    if (!pick) return;
    if (!email) {
      state.rdNotice = 'Add your email in your profile to choose a professional.';
      render();
      return;
    }
    state.rdTaken = { code: code, pick: pick };
    state.rdNotice = null;
    state.rdHint = null;
    render();
    api('POST', '/api/contact/track/' + encodeURIComponent(code) + '/choose',
      { workerId: String(workerId), email: email })
      .then(function () { return loadDetail(code); })
      .then(function () { state.rdTaken = null; render(); })
      .catch(function (err) {
        state.rdTaken = null;
        var why = String((err && err.code) || '');
        state.rdNotice = why === 'worker_taken'
          ? 'They have just taken another job. Pick the other one.'
          : why === 'worker_ineligible'
            ? 'They are no longer free for this booking. Pick the other one.'
            : why === 'booking_not_choosable'
              ? 'This booking already has a professional.'
              : (err && err.message) || 'Could not choose that professional.';
        loadDetail(code).then(render, render);
      });
  }

  /** The same choice for somebody who cannot drag: a keyboard, a switch. */
  function confirmCandidate(code, workerId) {
    var d = state.detail[code] || {};
    var c = (d.candidates || []).filter(function (x) { return String(x.id) === String(workerId); })[0];
    if (!c) return;
    var rating = typeof c.rating === 'number' ? Number(c.rating).toFixed(1) + ' stars' : 'New on EBUTECH';
    sheet({
      title: 'Choose ' + rdName(c) + '?',
      text: [c.profession, rating, (c.jobsCompleted || 0) + ' jobs done'].filter(Boolean).join('. ') + '.',
      confirm: 'Choose ' + (c.firstName || 'them'),
      cancel: 'Not yet',
    }).then(function (v) { if (v !== null) chooseCandidate(code, workerId); });
  }

  /**
   * Cancel a booking from the account.
   *
   * The website had no way to do this at all, which the app has always had. A
   * client who booked the wrong address had to telephone.
   */
  function cancelBooking(code) {
    var c = state.client || {};
    var d = state.detail[code] || {};
    var hasWorker = !!(d.assignedWorker && d.assignedWorker.name);
    // The session proves the booking is this account's (NEW-64); the email
    // rides along for a booking it does not own. Never the phone.
    var contact = c.email ? { email: c.email } : {};
    sheet({
      title: 'Cancel this booking?',
      text: hasWorker
        ? 'A professional has already been assigned. Cancelling now lets them take another job, and you can rebook whenever you are ready.'
        : 'You can rebook at any time.',
      input: true,
      placeholder: 'Why are you cancelling? (optional)',
      confirm: 'Cancel booking',
      cancel: 'Keep it',
      danger: true,
    }).then(function (reason) {
      if (reason === null) return;
      var body = Object.assign({}, contact, reason ? { reason: reason } : {});
      api('POST', '/api/contact/track/' + encodeURIComponent(code) + '/cancel', body)
        .then(function () {
          toast('Booking cancelled.', 'ok');
          state.handedOver[code] = true;
          return loadDetail(code);
        })
        .then(function () { loadBookings(); render(); })
        .catch(function (err) { toast((err && err.message) || 'Could not cancel that booking.', 'error'); });
    });
  }

  /* ── Hold and slide ──────────────────────────────────────────────────────
     A tap alone does nothing on purpose: choosing who comes to your house
     should take a deliberate movement, not a mis-tap. Pointer events, so the
     same code serves a mouse and a thumb. */
  var rdDrag = null;
  function rdPointerDown(e) {
    var el = e.target.closest && e.target.closest('[data-rd-cand]');
    if (!el || e.button > 0) return;
    e.preventDefault();
    var g = {
      el: el,
      id: el.getAttribute('data-rd-cand'),
      code: (el.closest('[data-rd]') || {}).getAttribute
        ? el.closest('[data-rd]').getAttribute('data-rd') : state.param,
      x0: e.clientX,
      y0: e.clientY,
      held: false,
    };
    g.timer = setTimeout(function () {
      if (rdDrag !== g) return;
      g.held = true;
      state.rdDragging = true;
      el.classList.add('is-held');
      /* They have learned it: the "hold the face" line goes now, by hand
         rather than by render, which would destroy the face under the thumb. */
      if (state.rdHint) {
        state.rdHint = null;
        var hint = document.querySelector('.rd-hint');
        if (hint) hint.remove();
      }
      try { if (navigator.vibrate) navigator.vibrate(12); } catch (x) { /* optional */ }
    }, RD_HOLD_MS);
    rdDrag = g;
    try { el.setPointerCapture(e.pointerId); } catch (x) { /* optional */ }
  }
  function rdPointerMove(e) {
    if (!rdDrag || !rdDrag.held) return;
    rdDrag.el.style.setProperty('--rd-dx', (e.clientX - rdDrag.x0) + 'px');
    rdDrag.el.style.setProperty('--rd-dy', (e.clientY - rdDrag.y0) + 'px');
  }
  function rdPointerUp() {
    var g = rdDrag;
    if (!g) return;
    rdDrag = null;
    clearTimeout(g.timer);
    state.rdDragging = false;
    if (!g.held) {
      /* A TAP, NOT A HOLD: somebody choosing the only way a face on a screen
         has ever worked. They are told how, rather than nothing happening. */
      state.rdHint = 'Hold the face, then slide it to the middle.';
      render();
      setTimeout(function () {
        if (!state.rdHint) return;
        state.rdHint = null;
        if (state.view === 'booking' && !state.rdDragging) render();
      }, 4000);
      return;
    }
    var stage = g.el.closest('.rd-stage');
    var sr = stage.getBoundingClientRect();
    var fr = g.el.getBoundingClientRect();
    var k = sr.width / RD_STAGE;
    var dist = Math.hypot(
      (fr.left + fr.width / 2) - (sr.left + sr.width / 2),
      (fr.top + fr.height / 2) - (sr.top + sr.height / 2));
    /* The CENTRE of the face inside the orb, plus a little: the target
       somebody is actually aiming at. */
    if (dist <= (RD_HUB / 2 + RD_CAND / 4) * k) {
      chooseCandidate(g.code, g.id);
    } else {
      g.el.classList.remove('is-held');
      g.el.style.removeProperty('--rd-dx');
      g.el.style.removeProperty('--rd-dy');
      if (state.rdPending) { state.rdPending = false; render(); }
    }
  }

  /**
   * The whole journey of one booking, as the ledger the Status page draws.
   *
   * A NUMBERED LIST IS NOT PROGRESS, so the column is a spine: a rail with a
   * mark per step, filled behind where the job has got to and hollow in front
   * of it. One lit row, gold only while something is live (rule 4), and the
   * one line of what happens next on that row and nowhere else.
   */
  /* What happens next on this booking, in one line: the live travel line
     while somebody is on the way, otherwise the stage's own note. Said ONCE,
     under where the job is, as the app's status page does. */
  function journeyNote(d) {
    if (d.stage === 'en_route' && d.travel && d.travel.line) {
      return d.travel.line + (d.travel.startedAt ? ' · set off ' + P.clockOf(d.travel.startedAt) : '');
    }
    return NEXT_NOTE[d.stage] || '';
  }

  /* One icon per step, keyed by stage. The app's STEP_ICON
     (src/components/JourneySteps.tsx). */
  var STEP_ICON = {
    requested: 'i-receipt', assigned: 'i-person', en_route: 'i-truck', arrived: 'i-home',
    in_progress: 'i-hammer', completed: 'i-check', paid: 'i-card',
  };

  /* ── THE STEPS, as an order tracker draws them ─────────────────────────
     A tick in a soft disc behind the job; the step's own icon on a gold disc
     where the job IS, with "Now" beside it; a faint outline of the icon for
     what is still to come. The rail is solid behind the job and faint ahead.
     No band of colour across the current row, and no advice inside the list:
     the next step is said once, above (journeyNote). The app's JourneySteps. */
  function journeyLedger(d) {
    var remote = !!d.isRemote;
    var journey = journeyFor(remote);
    var idx = journeyIndex(d.stage, remote);
    var settled = d.stage === 'paid' || d.stage === 'closed';
    var live = UNDERWAY.indexOf(d.stage) !== -1 || d.stage === 'completed' || d.stage === 'awaiting_payment';
    return '<div class="tl jy">' + journey.map(function (step, i) {
      var done = i < idx || (settled && i === idx);
      var now = i === idx && !settled;
      var last = i === journey.length - 1;
      /* A time only where a real one exists: the booking's own createdAt. */
      var when = i === 0 ? fmtWhen(d.createdAt) : '';
      return '<div class="jy-row' + (done ? ' is-done' : '') + (now ? ' is-now' : '') + '">' +
        '<span class="jy-rail">' +
          '<span class="jy-mark' + (now && live ? ' is-live' : '') + '">' +
            icon(done ? 'i-tick' : (STEP_ICON[step.key] || 'i-more')) + '</span>' +
          (last ? '' : '<span class="jy-stem"></span>') +
        '</span>' +
        '<span class="jy-body">' +
          '<span class="jy-label">' + esc(step.label) + '</span>' +
          (now ? '<span class="jy-now">Now</span>'
            : when ? '<span class="jy-time">' + esc(when) + '</span>' : '') +
        '</span>' +
      '</div>';
    }).join('') + '</div>';
  }

  /**
   * #/status/<code>: where one booking has got to, and nothing else.
   *
   * It reads the same cached detail the booking does (state.detail) and the
   * same detail poll keeps it current while the job can move, so the row on
   * the booking and this page can never disagree. Mirrors the app's
   * app/(client)/status/[code].tsx.
   */
  function viewStatus() {
    var code = state.param;
    var d = state.detail[code];
    var h = '<div class="detail-head is-nav">' +
      '<button class="icon-btn" data-back-status="' + esc(code || '') + '" aria-label="Back to the booking">' +
        icon('i-back') + '</button>' +
      '<div class="h1 detail-title">Status</div>' +
    '</div>';
    if (state.detailError && !d) return h + errorBlock(state.detailError, 'data-retry-detail');
    if (!d) return h + '<div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div>';

    var cancelled = d.stage === 'cancelled';
    var finished = d.stage === 'paid' || d.stage === 'closed';
    var moving = UNDERWAY.indexOf(d.stage) !== -1;
    var journey = journeyFor(!!d.isRemote);
    var idx = journeyIndex(d.stage, !!d.isRemote);
    /* A service arrives as a name or as { name }, depending on the server. */
    var what = (d.services || [])
      .map(function (x) { return typeof x === 'string' ? x : (x && x.name); })
      .filter(Boolean).join(', ') || d.service || d.serviceCategory || 'Your booking';

    var owed = d.stage === 'completed' || d.stage === 'awaiting_payment';
    var cat = d.serviceCategory || d.service || '';
    /* THE APP'S STATUS PAGE (status/[code].tsx): the booking's bead beside
       what it is and where it stands, one chip, then the steps in a card.
       No code, no step count, no second way back: the arrow at the top
       already goes to the booking. */
    h += '<div class="js-head">' +
      '<div class="bk-headrow' + (moving ? '' : ' is-still') + '">' + beadHtml(glyphKind(cat), catIcon(cat)) +
        '<div class="bk-headtext">' +
          '<div class="js-what">' + esc(what) + '</div>' +
          '<div class="js-now">' + esc(cancelled ? 'Cancelled' : journey[idx].label) + '</div>' +
        '</div>' +
      '</div>' +
      (!cancelled && journeyNote(d) ? '<p class="js-note">' + esc(journeyNote(d)) + '</p>' : '') +
      (!cancelled && (owed || moving || finished)
        ? '<span class="lv-chip bk-chip js-chip' + (finished ? ' is-quiet' : '') + '"><i></i>' +
            esc(owed ? 'Payment due' : moving ? 'Live' : 'Complete') + '</span>'
        : '') +
    '</div>';

    h += '<div class="js-body"><div class="js-card">' +
      (cancelled
        ? '<p class="hint">Nothing further will happen on this booking.</p>'
        : journeyLedger(d)) +
    '</div></div>';
    return h;
  }

  function viewBooking() {
    var code = state.param;
    var d = state.detail[code];
    /* A NAV BAR, AS IN THE APP: the arrow on the left edge and "Bookings"
       centred, because the row names where back goes. What you are looking at
       is the masthead right under it, in type three times the size. This used
       to put the service in the bar instead; with the masthead below it that
       said the same words twice in the first hundred pixels. */
    var h = '<div class="detail-head is-nav">' +
      '<button class="icon-btn" data-back="bookings" aria-label="Back to bookings">' +
        icon('i-back') + '</button>' +
      '<div class="h1 detail-title">Bookings</div>' +
    '</div>';

    if (state.detailError) return h + errorBlock(state.detailError, 'data-retry-detail');
    if (!d) return h + '<div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div>';

    /* THE RING FIRST, as in the app: from the moment a booking is made until
       the work is under way, this screen is the drawing. The details are one
       tap away ("See what you booked") and the ring one tap back. */
    if (radialDue(code, d)) return radialView(code, d);

    var cancelled = d.stage === 'cancelled';
    var remote = !!d.isRemote;
    var journey = journeyFor(remote);
    var idx = journeyIndex(d.stage, remote);

    /* ── The masthead, the app's: the category in gold over the service in
       large type, then the stage and the code you copy. */
    /* THE BOOKING'S OWN BEAD beside what it is, then where it stands in the
       live card's chip, the minutes while travelling, and the code. The app's
       masthead (booking/[code].tsx), mark for mark. */
    var hCat = d.serviceCategory || d.service || '';
    var hMoving = BK_MOVING.indexOf(d.stage) >= 0;
    var hDue = d.stage === 'awaiting_payment';
    var hDone = d.stage === 'paid' || d.stage === 'closed' || d.stage === 'cancelled';
    var hEta = d.stage === 'en_route' && d.travel && typeof d.travel.etaMinutes === 'number' && d.travel.etaMinutes > 0
      ? d.travel.etaMinutes : null;
    h += '<div class="bk-head">' +
      '<div class="bk-headrow' + (hMoving ? '' : ' is-still') + '">' + beadHtml(glyphKind(hCat), catIcon(hCat)) +
        '<div class="bk-headtext">' +
          (d.serviceCategory ? '<div class="bk-cat">' + esc(d.serviceCategory) + '</div>' : '') +
          '<div class="bk-title job-service">' + esc(d.service || d.serviceCategory || 'Service request') + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="bk-status">' +
        '<span class="lv-chip bk-chip' + (hDone || !(hMoving || hDue || d.stage === 'requested') ? ' is-quiet' : '') + '">' +
          '<i></i>' + esc(BK_TAG[d.stage] || d.stage) + '</span>' +
        (hEta ? '<span class="bk-eta">' + esc(String(hEta)) + ' min away</span>' : '') +
        /* THE CODE IS THE THING PEOPLE ARE ASKED FOR, by support, by the
           tracker, as a bank reference, and retyping it is how an O becomes a
           0. One tap copies it, through the same `data-copy` handler the
           virtual account number uses. */
        '<button class="code-copy" data-copy="' + esc(code || '') + '" ' +
            'aria-label="Copy booking code ' + esc(code || '') + '">' +
          '<span class="code-copy-t">' + esc(code || '') + '</span>' +
          icon('i-copy') +
        '</button>' +
      '</div>' +
      (d.appointmentDate
        ? '<div class="bk-when">Scheduled ' + esc(fmtDate(d.appointmentDate)) + '</div>'
        : '') +
      (d.stage === 'requested' && !(d.assignedWorker && d.assignedWorker.name)
        ? '<button type="button" class="btn btn-quiet rd-back" data-rd-watch="' + esc(code) + '">' +
            icon('i-spark') + ' Watch the search</button>'
        : '') +
    '</div>';

    /* ── THREE TABS, BECAUSE THIS SCREEN HAD THREE JOBS ─────────────────────
       The work, the money, and help, as in the app. Stacked, they made one
       scroll long enough that the bill sat under the whole status record and
       the complaint form under the bill. Nobody picked one yet means the
       booking decides: Payment when money is owed, the job otherwise. The
       gold dot is the one gold mark the tabs carry, and it means owed. */
    var owed = bookingOwes(d);
    var tab = state.bookingSection[code] || (owed ? 'pay' : 'job');
    /* THE APP'S GLASS SEGMENTED CONTROL, the same one the list uses. `stab`
       stays on each segment for the checks that click them. */
    var tabKeys = ['job', 'pay', 'help'];
    h += gseg('booking:' + code, [
      { key: 'job', label: 'Job', cls: 'stab', attrs: 'data-btab="job" data-code="' + esc(code) + '"' },
      { key: 'pay', label: 'Payment', cls: 'stab', dot: owed, attrs: 'data-btab="pay" data-code="' + esc(code) + '"' },
      { key: 'help', label: 'Help', cls: 'stab', attrs: 'data-btab="help" data-code="' + esc(code) + '"' },
    ], Math.max(0, tabKeys.indexOf(tab)), 'stabs bk-tabs');

    h += '<div class="bk-body">';

    if (tab === 'job') {
      /* The price change first: it blocks the job, so it outranks everything
         on this tab. Then the code at the door, the record, the person. */
      if (!cancelled) h += adjustBlock(code, d);
      h += arrivalSection(code, d, remote);

    // The journey. A cancelled booking gets a plain statement instead — walking
    // someone through steps that will never happen is worse than saying so.
    if (cancelled) {
      h += '<div class="card"><div class="row-label" style="color:var(--danger)">This booking was cancelled</div>' +
        '<p class="hint" style="margin-top:4px">Nothing further will happen on it. ' +
        'You can book again whenever you are ready.</p></div>';
    } else {
      /* STATUS IS A PAGE, NOT A DRAWER. The record used to unfold here: seven
         rows that took more than half the screen, open by default and still
         open when somebody left and came back, so the professional, the code
         at the door and the help rows sat a long scroll under a history they
         had already read. Now it is one row saying where the job is, and a
         way into the whole journey on a page of its own (#/status/<code>),
         as in the app. */
      /* THE NOW CARD, the app's: where the job is in a sentence, the next
         thing in a line, the live card's thread under it. The whole card
         opens every step on its own page. */
      var jDone = d.stage === 'paid' || d.stage === 'closed';
      h += '<button type="button" class="bk-journey bk-now" data-status-page="' + esc(code) + '" ' +
          'aria-label="Now: ' + esc(journey[idx].label) + ', step ' + (idx + 1) + ' of ' + journey.length + '. Open every step.">' +
        '<span class="bk-now-top"><span class="bk-now-l">' + (jDone ? 'Done' : 'Now') + '</span>' +
          '<span class="bk-now-more">Every step ' + icon('i-chev') + '</span></span>' +
        '<span class="bk-journey-now">' + esc(journey[idx].label) + '</span>' +
        '<span class="bk-journey-step">' +
          (jDone ? 'All steps complete' : esc(bkNext(d) || ('Step ' + (idx + 1) + ' of ' + journey.length))) +
        '</span>' +
        bkThread(d.stage, remote, { settled: jDone, still: BK_MOVING.indexOf(d.stage) < 0 }) +
      '</button>';
    }

      if (d.assignedWorker && d.assignedWorker.name && working({ stage: d.stage })) {
        var w = d.assignedWorker;
        h += '<div class="card bk-pro">' +
          '<div class="worker-row">' +
            avatarHtml({ avatarUrl: w.photoUrl, fullName: w.name }, 'avatar-lg worker-photo') +
            '<div style="flex:1;min-width:0">' +
              '<div class="row-label">' + esc(w.name) + '</div>' +
              (w.profession ? '<div class="row-hint">' + esc(w.profession) + '</div>' : '') +
              (w.rating && w.rating.count
                ? '<div class="row-hint">' + icon('i-star', 'inline-ic') + ' ' +
                  esc(Number(w.rating.avg).toFixed(1)) + ' (' + esc(w.rating.count) + ')</div>'
                : '') +
            '</div>' +
          '</div>' +
          /* The ID goes one step before the card does. It is a door check —
             "ask to see this before you let anyone in" — so it is spent the
             moment work starts, and leaving it up turns an instruction into
             decoration. See `checkable()`. */
          (w.verificationCode && checkable({ stage: d.stage })
            ? '<div class="verify-box">' +
                '<div class="small faint">Their EBUTECH ID</div>' +
                '<div class="verify-code">' + esc(w.verificationCode) + '</div>' +
                // Nobody is coming to the door on a remote job, so the warning
                // that belongs on one would just be noise.
                '<p class="hint">' + (remote
                  ? 'Their EBUTECH identity, if you want to check who you are dealing with.'
                  : 'Ask to see this before you let anyone in. It must match.') + '</p>' +
              '</div>'
            : '') +
          /* Calling used to be offered through `awaiting_payment` too, which is
             the one stage where a client most wants to ring somebody and the one
             where they must not: the work is done, the money is owed to EBUTECH,
             and a phone call about a bill between a client and a professional is
             exactly the conversation the payment flow exists to prevent. The
             card no longer renders at all by then, and this is the second lock
             on it. */
          (w.phone && working({ stage: d.stage })
            ? '<a class="btn btn-quiet" style="margin-top:12px" href="tel:' + esc(w.phone) + '">' +
              icon('i-phone') + ' Call ' + esc(w.name.split(' ')[0]) + '</a>'
            : '') +
        '</div>';
      }

      h += chatLink(code, d);

      /* ── DETAILS, the app's inset card: what was booked, where, when. Only
         facts the tracker carries; the street address is not on it (the
         tracker is public to whoever holds the code), so it says the state. */
      if (!cancelled) {
        var svcs = bkServices(d);
        var info = function (ic, label, value) {
          return '<div class="bk-info"><span class="bk-info-ic">' + icon(ic) + '</span>' +
            '<span class="bk-info-b"><span class="bk-info-l">' + esc(label) + '</span>' +
            '<span class="bk-info-v">' + esc(value) + '</span></span></div>';
        };
        h += '<div class="bk-details"><div class="bk-details-t">Details</div><div class="bk-details-c">' +
          info('i-tools', svcs.length > 1 ? svcs.length + ' services, one visit' : 'Service', svcs.join(', ')) +
          info(remote ? 'i-globe' : 'i-pin', 'Where', remote ? 'Remote, delivered online' : (d.state || 'At your address')) +
          (d.appointmentDate ? info('i-calendar', 'Appointment', bkDayTime(d.appointmentDate)) : '') +
          (d.createdAt ? info('i-clock', 'Booked', bkDayTime(d.createdAt)) : '') +
        '</div></div>';
      }

      // Rate. The rating form is HERE now; it used to be a link to
      // the public tracker, which is a strange place to send somebody who is
      // already signed in and looking at the job they want to rate.
      if (d.rateable && !d.rated) h += rateCard(code);
      /* THE STARS THEY GAVE, as the app shows them: a rating is a record of
         this booking, and "thank you" said nothing about what was recorded. */
      if (d.rated) {
        var given = Math.max(0, Math.min(5, Number(d.reviewStars) || 0));
        h += '<div class="card bk-rate">' +
          '<div class="bk-now-l">Your rating</div>' +
          '<div class="bk-stars" aria-label="' + given + ' of 5 stars">' +
            new Array(given + 1).join('★') + new Array(5 - given + 1).join('☆') + '</div>' +
          '<p class="hint" style="margin-top:6px">Thank you for rating this job.</p>' +
        '</div>';
      }
    }

    if (tab === 'pay') {
      /* WHAT IT WAS EXPECTED TO COST, then WHAT WAS ASKED FOR SINCE, then the
         bill: the order the money happened in. */
      var payShown = h.length;
      if (!cancelled) h += estimateBlock(d);
      h += workRequestsBlock(code, d);
      /* What the money is made of, above the payment block: the SAME markup
         the professional fills in on their side, so the two cannot differ. */
      h += priceBlock(d);

      /* Payment. NOT ON A CANCELLED BOOKING, unless it was already paid — an
         outstanding request on a cancelled job would put a "Make payment" button
         under the words "Nothing further will happen on it", which is how a
         client ends up paying for work nobody is going to do. A payment already
         taken stays visible: that one they need, for the receipt. */
      if (d.payment && d.payment.status && d.payment.status !== 'none'
          && (!cancelled || d.payment.status === 'paid')) {
        var paid = d.payment.status === 'paid';
        /* THE TOTAL ONCE. When the price block above has drawn the bill, its
           Total line IS the amount, and saying "₦25,000, payment requested"
           again under it is the same fact twice, as the app learnt. The
           amount stays for a bill with no breakdown, where nothing above has
           said it. Paid, with a breakdown, there is nothing left to add: the
           receipt is in the bar. */
        var priced = !!priceBlock(d);
        if (paid && priced) { /* the breakdown and the bar say it all */ } else {
        /* Under a drawn bill these are the ways to pay, not a second record,
           so they sit under the receipt card rather than in a box of their
           own (the app's payWays). */
        h += '<div class="card' + (priced ? ' bk-payways' : '') + '">' +
          (priced ? '' :
            '<div class="group-title" style="margin:0 0 8px 0">Payment</div>' +
            '<div class="pay-amount">' + esc(naira(d.payment.amount)) + '</div>' +
            '<div class="small ' + (paid ? '' : 'dim') + '" style="' + (paid ? 'color:var(--success)' : '') + '">' +
              (paid ? 'Paid. Thank you.' : 'Payment requested.') + '</div>') +
          // Pay HERE, not on the public tracker. This used to be a link to
          // /track, which threw a signed-in client out of their account to do
          // the single most important thing on it — and the account already has
          // every field it needs, because it loads the same tracker payload.
          (!paid
            ? payDetails(d.payment, code) +
              '<p class="hint" style="margin-top:10px">EBUTECH collects every payment. ' +
              'Never pay a professional directly, and never send money to anyone who ' +
              'contacts you claiming to be from EBUTECH.</p>'
            // Paid with no breakdown: the amount above is the record, and the
            // receipt (a new tab, so the account survives reading it) is in
            // the bar.
            : '') +
        '</div>';
        }
      }

      /* NOTHING TO PAY YET, said rather than left blank: an empty tab reads
         as a screen that failed to load. */
      if (h.length === payShown) {
        h += '<div class="bk-empty">' +
          '<div class="bk-empty-t">' + (cancelled ? 'Nothing to pay' : 'Nothing to pay yet') + '</div>' +
          '<p class="hint">' + (cancelled
            ? 'This booking was cancelled before anything was owed.'
            : 'Your bill appears here once the work is done. You only ever pay EBUTECH.') + '</p>' +
        '</div>';
      }
    }

    if (tab === 'help') {
      h += reportBlock(code, d);
      /* A PERSON, as well as a form. Somebody with a question rather than a
         complaint should not have to file a report to ask it. */
      h += '<button class="row" data-sup-ctx="booking:' + esc(code) + '">' +
        '<span class="row-icon">' + icon('i-chat') + '</span>' +
        '<span class="row-body"><span class="row-label">EBUTECH Support</span>' +
          '<span class="row-hint">A question about this booking</span></span>' +
        '<span class="row-chev">' + icon('i-chev') + '</span>' +
      '</button>';
    }

    h += '</div>';

    /* ── The action bar, the app's: the one thing there is to DO, never a
       scroll away. Pay, or book them again, gold; cancel or the receipt,
       quiet. Not rendered at all when there is nothing to do. */
    h += bookingBar(code, d);

    /* THE ENDING, over the top of all of it, once. See jobDoneOverlay. */
    if (jobDoneDue(code, d)) h += jobDoneOverlay(code, d);

    /* A FULL-HEIGHT COLUMN, so the bar sits at the foot of the screen on a
       short tab as well as a long one. Sticky alone parks it straight under
       the content, which on the Help tab is half way up the page. */
    return '<div class="bk">' + h + '</div>';
  }

  /** Money owed on this booking right now: the bill, or a request for more. */
  function bookingOwes(d) {
    var p = d && d.payment;
    var bill = !!p && !!p.status && p.status !== 'paid' && p.status !== 'none' && d.stage !== 'cancelled';
    var asked = (d && d.paymentRequests || []).some(function (r) { return r.status === 'awaiting_payment'; });
    return bill || asked;
  }

  /* The sticky bar under the booking. ONE GOLD BUTTON: when EBUPAY covers the
     bill it is the gold one in the Payment tab and the gateway steps down to
     quiet here, as in the app's ActionBar. */
  function bookingBar(code, d) {
    var p = d.payment || {};
    var cancelled = d.stage === 'cancelled';
    var finished = d.stage === 'paid' || d.stage === 'closed';
    var payNow = !cancelled && p.status && p.status !== 'paid' && p.status !== 'none'
      && /^https:\/\//.test(String(p.checkoutUrl || '').trim());
    var cancellable = ['requested', 'assigned', 'en_route', 'arrived'].indexOf(d.stage) !== -1;
    var w = d.assignedWorker;
    var out = '';
    /* BY TRANSFER, INSIDE THE ACCOUNT, for a signed-in client: an account
       number for exactly this bill on its own page (#/transfer), never a
       link. The card page only when that rail is off. */
    var owes = !cancelled && p.status && p.status !== 'paid' && p.status !== 'none' && p.amount;
    if (owes && state.client && manualLive(p.manualPayment)) {
      out += '<button type="button" class="btn bk-pay" data-go-transfer="' + esc(p.manualPayment.reference) + '">' +
        '<span>See your payment</span></button>';
    } else if (owes && state.client && p.method === 'manual') {
      /* Paystack off: a bank transfer to EBUTECH, on its own page. */
      out += '<button type="button" class="btn bk-pay' + (ebupayCovers(p) ? ' btn-quiet' : '') + '" ' +
          'data-pay-transfer="' + esc(code) + '"' + (state.transferStarting ? ' disabled aria-busy="true"' : '') +
          ' aria-label="' + esc('Pay ' + naira(p.amount) + ' by bank transfer') + '">' +
        (state.transferStarting ? DOTS : '<span>' + esc('Pay ' + naira(p.amount) + ' by bank transfer') + '</span>') +
        '</button>';
    } else if (owes && state.client && payAccess().payByTransfer && !state.transferOff[code]) {
      out += '<button type="button" class="btn bk-pay' + (ebupayCovers(p) ? ' btn-quiet' : '') + '" ' +
          'data-pay-transfer="' + esc(code) + '"' + (state.transferStarting ? ' disabled aria-busy="true"' : '') +
          ' aria-label="' + esc('Pay ' + naira(p.amount) + ' by transfer') + '">' +
        (state.transferStarting ? DOTS : '<span>' + esc('Pay ' + naira(p.amount) + ' by transfer') + '</span>') +
        '</button>';
    } else if (!owes && owedRequest(d)) {
      /* What the professional asked for: one button, and the details on a page of their own. */
      var oq = owedRequest(d);
      var oqLive = oq.manualPayment && ['processing', 'review_required', 'refund_pending'].indexOf(oq.manualPayment.status) !== -1;
      if (oq.method === 'paystack' && /^https:\/\//.test(String(oq.checkoutUrl || '').trim())) {
        out += '<a class="btn bk-pay" target="_blank" rel="noopener noreferrer" href="' + esc(String(oq.checkoutUrl).trim()) + '">' +
          '<span>Pay ' + esc(naira(oq.amount)) + '</span></a>';
      } else {
        out += '<button type="button" class="btn bk-pay" data-pay-request="' + esc(oq.reference || '') + '" data-pay-request-code="' + esc(code) + '"' +
            (state.transferStarting ? ' disabled aria-busy="true"' : '') + '>' +
          (state.transferStarting ? DOTS : '<span>' + esc(oqLive ? 'See your payment' : 'Pay ' + naira(oq.amount)) + '</span>') + '</button>';
      }
    } else if (payNow) {
      /* Paystack's own hosted page: card, transfer, USSD or bank, so the
         button names none of them. */
      out += '<a class="btn bk-pay' + (ebupayCovers(p) ? ' btn-quiet' : '') + '" target="_blank" ' +
        'rel="noopener noreferrer" href="' + esc(String(p.checkoutUrl).trim()) + '">' +
        '<span>Pay ' + esc(naira(p.amount)) + '</span></a>';
    }
    if (finished && w && w.name) {
      out += '<button class="btn bk-pay" data-rebook="' + esc(code) + '" data-rebook-name="' + esc(w.name) + '">' +
        '<span>Book ' + esc(w.name.split(' ')[0]) + ' again</span></button>';
    }
    if (finished) {
      out += '<a class="bk-sub" target="_blank" rel="noopener noreferrer" ' +
        'href="/receipt?code=' + encodeURIComponent(code) + '">View receipt</a>';
    } else if (cancellable) {
      out += '<button type="button" class="bk-sub" data-rd-cancel="' + esc(code) + '">Cancel this booking</button>';
    }
    return out ? '<div class="bk-bar">' + out + '</div>' : '';
  }



  /* ── Paying, inside the account ───────────────────────────────────────────
   * Every route EBUTECH offers, in the order a client should meet them:
   * EBUPAY first (money already with us — one PIN and it is done), then a
   * per-job virtual account for a bank transfer, which is how most of Nigeria
   * pays, then a card checkout for those who prefer it. Whichever the server
   * supplied; usually both of the last two. */
  function payDetails(p, code) {
    /* THE GATEWAY RAILS ARE COUNTED SEPARATELY from the EBUPAY one, because
       the "being prepared" fallback below is about THEM. A wallet that cannot
       cover the bill still renders a block — and folding that into `out` would
       let it stand in for a virtual account Paystack has not issued yet, on
       the one screen where the client needs to be told to wait. */
    var out = '';
    /* PAYSTACK SWITCHED OFF: a bank transfer to EBUTECH's company account,
       confirmed by staff, and nothing else from the gateway. A transfer the
       client said they sent stays in view even after Paystack comes back. */
    if (p.method === 'manual' || manualLive(p.manualPayment)) {
      return ebupayRail(p, code) + manualPayBlock({
        amount: p.amount, manual: p.manual, started: p.manualPayment, signedIn: !!state.client,
        startAttr: 'data-pay-transfer="' + esc(code) + '"', problem: state.manualProblem[code], quiet: true,
      });
    }
    /* ONE GOLD BUTTON ON A SCREEN: when the balance covers the bill it is the
       EBUPAY one, and the gateway in the bar steps down to quiet (see
       bookingBar, which asks ebupayCovers the same question). */
    /* THE IN-APP TRANSFER LEADS for a signed-in client (the bar). The
       booking's own account number is for a guest, or for when that rail is
       off, so one bill never shows two account numbers at once. */
    var inApp = !!state.client && payAccess().payByTransfer && !state.transferOff[code];
    if (state.transferOff[code]) {
      out += '<p class="hint" style="margin-top:12px">' + esc(state.transferOff[code]) + '</p>';
    }
    if (inApp) {
      out += '<p class="hint" style="margin-top:12px">Pay by transfer below: you get an account number ' +
        'for exactly this bill, right here.</p>';
      if (/^https:\/\//.test(String(p.checkoutUrl || '').trim())) {
        out += '<a class="btn btn-quiet" style="margin-top:12px" target="_blank" rel="noopener noreferrer" href="' +
          esc(String(p.checkoutUrl).trim()) + '">' + icon('i-card', 'inline-ic') + ' Pay by card instead</a>';
      }
    }
    if (!inApp && p.virtualAccount && p.virtualAccount.accountNumber) {
      var v = p.virtualAccount;
      out += '<div class="pay-acct">' +
        '<div class="group-title" style="margin:0 0 8px 0">Bank transfer to</div>' +
        '<div class="job-row"><span class="lbl">Bank</span>' +
          '<span class="val">' + esc(v.bank || '-') + '</span></div>' +
        '<div class="job-row"><span class="lbl">Account</span>' +
          '<span class="val"><strong>' + esc(v.accountNumber) + '</strong>' +
          // Reading a ten-digit number off a screen into a banking app is how
          // people mistype it. One tap is the whole point of it being here.
          ' <button class="btn-copy" data-copy="' + esc(v.accountNumber) + '" ' +
          'aria-label="Copy account number">' + icon('i-copy') + '</button></span></div>' +
        '<div class="job-row"><span class="lbl">Name</span>' +
          '<span class="val">' + esc(v.accountName || 'EBUTECH') + '</span></div>' +
      '</div>';
    }
    /* THE GATEWAY BUTTON MOVED TO THE BAR under the booking (bookingBar), as
       in the app: the one thing there is to do, never a scroll away. What it
       leads to is said here, beside the other ways to pay. "Pay by card" was
       wrong about it: Paystack's page offers card, transfer, USSD and a bank
       debit, and in Nigeria the card is the least of those. */
    if (!inApp && p.checkoutUrl) {
      out += '<p class="hint" style="margin-top:12px">Or pay below: ' +
        'card, transfer, USSD or bank, chosen on the next screen.</p>';
    }
    if (!out) {
      out = '<p class="hint" style="margin-top:10px">Payment details are being prepared. ' +
        'Refresh in a moment, or check the email we sent you.</p>';
    }
    return ebupayRail(p, code) + out;
  }

  /* ── EBUPAY, on the booking that is being paid for ────────────────────────
   *
   * THE RAIL FOR MONEY THAT IS ALREADY WITH US. A transfer takes a banking app
   * and a minute; a card takes a hosted page and a leave-the-site. A balance
   * takes four digits — so when it covers the bill it goes first and it is the
   * gold one.
   *
   * IT NEVER DOES ARITHMETIC ON ANYBODY'S MONEY. The comparison here decides
   * which of two blocks to draw and nothing else: the debit is a single atomic
   * conditional update on the server (utils/wallet.js), so a balance this
   * screen read a minute ago — or one another device has since spent — cannot
   * turn into an overdraft. Worst case this offers a button that comes back
   * "you need ₦x more", which is the failure we want out of the two.
   *
   * NOT SHOWN AT ALL WHEN THE WALLET HAS NOT LOADED. A rail that appears a
   * second late, under a thumb already moving towards the account number, is
   * worse than one that was never there.
   */
  /**
   * Does the balance cover this bill?
   *
   * ONE FUNCTION, TWO READERS: the rail below draws from it, and payDetails
   * uses it to decide whether the gateway button keeps the gold. Written twice
   * it would eventually answer differently in the two places, and the visible
   * result of that is two gold buttons or none.
   */
  function ebupayCovers(p) {
    var w = state.wallet;
    var amount = Number(p && p.amount) || 0;
    if (!w || !amount || w.status !== 'active') return false;
    return (Number(w.balance) || 0) >= amount;
  }

  function ebupayRail(p, code) {
    if (!payAccess().ebupay) return '';
    var w = state.wallet;
    var amount = Number(p && p.amount) || 0;
    if (!w || !amount || !code) return '';
    // A wallet on hold is a wallet with something wrong with it. Sending
    // somebody into a PIN screen that will refuse them is not a payment route.
    if (w.status !== 'active') return '';

    var balance = Number(w.balance) || 0;
    var enough = ebupayCovers(p);
    var short = Math.max(0, amount - balance);

    if (enough) {
      return '<div class="pay-rail">' +
        '<button class="btn" data-pay-wallet="' + esc(code) + '">' +
          icon('i-wallet') + 'Pay ' + esc(naira(amount)) + ' with EBUPAY</button>' +
        '<p class="hint" style="margin-top:8px">' +
          'From your balance of ' + esc(naira(balance)) + '. ' +
          (w.hasPin ? 'Your PIN confirms it.' : 'You will create your PIN first.') +
        '</p>' +
      '</div><div class="rule" style="margin:16px 0"></div>';
    }

    /* SHORT. Still worth a block: the client has money with us and needs to
       know how much more, rather than discovering the balance is not enough
       after typing a PIN. */
    return '<div class="pay-rail is-short">' +
      '<div class="job-row"><span class="lbl">' + icon('i-wallet', 'inline-ic') +
        ' EBUPAY balance</span>' +
        '<span class="val">' + esc(naira(balance)) + '</span></div>' +
      '<p class="hint" style="margin:6px 0 10px">' +
        esc(naira(short)) + ' short of this bill.</p>' +
      '<button class="btn btn-quiet" data-fund>' + icon('i-plus') + 'Add money</button>' +
    '</div><div class="rule" style="margin:16px 0"></div>';
  }

  /* ── The ending ───────────────────────────────────────────────────────────
   *
   * A booking that is finished AND settled gets one full screen saying so,
   * naming the person who did the work, with the rating ask on it. It plays
   * once per booking per browser and then never again.
   *
   * WHY `paid` AND NOT `completed`, which is the whole design. The lifecycle
   * is completed → awaiting_payment → paid → closed, and "completed" means the
   * WORK is done — which on most jobs is the moment a bill appears. A screen
   * reading "Job completed · Thanks for using EBUTECH" over an unpaid ₦25,000
   * congratulates somebody for owing money. This product has already made that
   * exact mistake once, in the price block that told a client who had paid
   * that their breakdown was still coming, and for the same reason: a stage
   * read as the wrong kind of "done".
   *
   * WHAT IT DOES NOT DO is replace anything. The booking page underneath keeps
   * its receipt, its breakdown, "Book them again" and the rating card — and
   * the rating offered here is that same card, scrolled to, rather than a
   * second rating form to drift out of step with the first.
   *
   * SEEN-ONCE IS LOCAL, and deliberately so: "has this browser shown you the
   * thank you" is not a fact about a person, and its worst failure is one
   * extra thank you after clearing site data. The rating itself is on the
   * server, which is the half that matters — somebody who rates on their phone
   * is never asked again here, because `rated` comes back true.
   */
  var DONE_KEY = 'ebutech_job_done_seen_v1';
  var DONE_MAX = 50;

  function doneSeen() {
    try {
      var raw = localStorage.getItem(DONE_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }

  function markDoneSeen(code) {
    try {
      var list = doneSeen();
      if (list.indexOf(code) !== -1) return;
      // Newest first, so the cap drops the oldest — this list only ever grows.
      localStorage.setItem(DONE_KEY, JSON.stringify([code].concat(list).slice(0, DONE_MAX)));
    } catch (e) { /* a browser refusing storage shows it twice; nothing worse */ }
  }

  /** Should the thank you play for this booking right now? */
  function jobDoneDue(code, d) {
    if (!d || !code) return false;
    if (d.stage !== 'paid' && d.stage !== 'closed') return false;
    /* Already rated means the ending already happened for them, from the card
       at the bottom of the booking page. Replaying it is noise, not a moment. */
    if (d.rated) return false;
    return doneSeen().indexOf(code) === -1;
  }

  function jobDoneOverlay(code, d) {
    var w = d.assignedWorker || null;
    var svc = d.service || d.serviceCategory || '';
    var rating = w && w.rating;

    return '<div class="jd" role="dialog" aria-modal="true" aria-label="Job completed">' +
      '<div class="jd-top">' +
        '<button class="icon-btn" data-done-close="' + esc(code) + '" aria-label="Close">' +
          icon('i-close') + '</button>' +
      '</div>' +
      '<div class="jd-body">' +
        '<span class="jd-mark">' + icon('i-tick') + '</span>' +
        '<h1 class="jd-title">Job completed</h1>' +
        '<p class="jd-sub">' +
          (svc ? esc(svc) + ' is done. Thanks for using EBUTECH.' : 'Thanks for using EBUTECH.') +
        '</p>' +
        (w && w.name
          ? '<div class="jd-pro">' +
              avatarHtml({ avatarUrl: w.photoUrl, fullName: w.name }, 'avatar-md') +
              '<span class="jd-pro-body">' +
                '<span class="jd-pro-name">' + esc(w.name) + '</span>' +
                '<span class="jd-pro-meta">' +
                  /* VERIFIED IS A STATEMENT ABOUT THE ASSIGNMENT, not a badge
                     decided here: EBUTECH only ever assigns a verified
                     professional, so a worker on a finished booking is one by
                     definition. There is no unverified case to get wrong. */
                  icon('i-shield', 'jd-shield') + 'Verified' +
                  (w.profession ? ' · ' + esc(w.profession) : '') +
                '</span>' +
              '</span>' +
              (rating && rating.avg
                ? '<span class="jd-star">' + icon('i-star') +
                  '<span>' + esc(Number(rating.avg).toFixed(1)) + '</span></span>'
                : '') +
            '</div>'
          : '') +
      '</div>' +
      '<div class="jd-actions">' +
        (d.rateable
          ? '<button class="btn" data-done-rate="' + esc(code) + '">Rate your experience</button>' +
            /* THE SECOND BUTTON EXISTS SO THE FIRST IS A CHOICE. A one-button
               screen whose button is "rate" makes rating the price of leaving,
               which is how a five-star average stops meaning anything. */
            '<button class="btn btn-quiet" data-done-close="' + esc(code) + '">Not now</button>'
          : '<button class="btn" data-done-close="' + esc(code) + '">Done</button>') +
      '</div>' +
    '</div>';
  }

  /* ── Rating, inside the account ───────────────────────────────────────── */
  function rateCard(code) {
    /* THE STARS BELONG TO ONE BOOKING, and `state.rateStars` is a single
       number shared by the whole app.
     *
     * Tap four stars on one job, leave without submitting, open another
     * rateable job: the second form opened with four stars already lit and
     * Submit already enabled. One more tap and somebody has rated a
     * professional they never meant to rate, at a score they never chose —
     * and that score decides who EBUTECH sends next time, so it is not a
     * cosmetic leak.
     *
     * Read through the code the stars were picked FOR, the same idiom
     * `rateBusy` and `arrivalErrorFor` already use here. Nothing has to
     * remember to reset it: a different booking simply does not match. */
    var picked = state.rateStarsFor === code ? (state.rateStars || 0) : 0;
    var stars = '';
    for (var i = 1; i <= 5; i += 1) {
      // The fill is cumulative (every star up to the choice looks lit), but the
      // VALUE is the single star chosen — so aria-checked marks one, not all.
      // Without it the only signal that a rating was picked is a colour, which
      // a screen reader cannot see and a colour-blind user may not either.
      stars += '<button class="rate-star' + (i <= picked ? ' is-on' : '') + '" ' +
        'role="radio" aria-checked="' + (i === picked ? 'true' : 'false') + '" ' +
        'data-star="' + i + '" aria-label="' + i + ' star' + (i === 1 ? '' : 's') + '">' +
        icon('i-star') + '</button>';
    }
    /* An id, so the completion screen's "Rate your experience" has somewhere to
       land: it closes and scrolls to this, rather than opening a second rating
       form that would be a second place for the stars, the comment box and the
       endpoint to drift apart. */
    return '<div class="card" id="rateCard">' +
      '<div class="group-title" style="margin:0 0 4px 0">How did it go?</div>' +
      '<p class="hint" style="margin-bottom:10px">Your rating decides who EBUTECH sends next time.</p>' +
      '<div class="rate-stars" role="radiogroup" aria-label="Your rating">' + stars + '</div>' +
      '<textarea class="field" data-rate-comment rows="2" maxlength="500" ' +
        'placeholder="Anything you want us to know (optional)"></textarea>' +
      '<button class="btn" style="margin-top:10px" data-rate="' + esc(code) + '"' +
        (picked && state.rateBusy !== code ? '' : ' disabled') + '>' +
        (state.rateBusy === code ? 'Sending…' : 'Submit rating') + '</button>' +
      (state.rateError
        ? '<p class="hint" style="color:var(--danger);margin-top:8px">' + esc(state.rateError) + '</p>'
        : '') +
    '</div>';
  }

  function submitRating(code) {
    // The stars on screen, not a number left over from another booking — the
    // same guard rateCard() renders through.
    if (!state.rateStars || state.rateStarsFor !== code) return;
    var box = document.querySelector('[data-rate-comment]');
    var comment = box ? String(box.value || '').trim() : '';
    state.rateBusy = code;
    state.rateError = null;
    render();
    api('POST', '/api/contact/track/' + encodeURIComponent(code) + '/rate',
      { rating: state.rateStars, comment: comment || undefined })
      .then(function () {
        state.rateBusy = null;
        state.rateStars = 0;
        // Re-read the booking so `rated` flips and the form is replaced by the
        // thank-you rather than sitting there inviting a second rating.
        return loadDetail(code).then(function () { render(); toast('Thank you.', 'ok'); });
      })
      .catch(function (err) {
        state.rateBusy = null;
        state.rateError = err.message;
        render();
      });
  }

  /* ── The code the client reads out ────────────────────────────────────────
   *
   * On site it is the ARRIVAL code: the worker is at the door and this proves
   * they are the person EBUTECH sent. Remotely it is the START code: nobody is
   * coming, and it proves the client agreed work could begin.
   *
   * This used to not exist here at all. A signed-in client whose professional
   * was standing at their gate had to leave their account, find the public
   * tracker, type their booking code and then type their email — at the single
   * worst moment to be doing any of that.
   *
   * WHY IT IS SAFE TO PUT IT HERE, given rule 4 in CLAUDE.md.
   * The code is deliberately NOT on the tracker payload, because the assigned
   * worker is given the tracking code and could otherwise validate their own
   * arrival with nobody present. The separate endpoint additionally requires
   * the booking's own email or phone, which a worker is not given.
   *
   * A signed-in client clears that bar and then some: they authenticated, and
   * `bookingQuery()` only ever put this booking in their list because it
   * matches their VERIFIED phone. So the account supplies that phone rather
   * than making somebody type it. The guard is unchanged and unweakened — a
   * worker has no client session and no booking of their own to match.
   *
   * It is fetched ON PRESS, never on render. The endpoint counts every lookup
   * against a cap of 12 per booking, so a client who refreshed their own
   * tracker a few times would otherwise lock themselves out of the one thing
   * they needed.
   */
  /**
   * The price, itemised — or an honest line saying it is not itemised yet.
   *
   * `pricing` is null on a booking completed before the breakdown existed and
   * on one not completed at all. Rather than invent three rows, say the one
   * true thing and let the payment block below show the figure that IS real.
   * The app does exactly this in app/(client)/booking/[code].tsx.
   */
  function priceBlock(d) {
    /* NOTHING IS OWED ON A CANCELLED BOOKING. A job priced and then cancelled
       kept its breakdown — so the screen that says "Nothing further will happen
       on it" was followed by an itemised bill and a total. Whatever the reason
       for the cancellation, presenting somebody with a price for work that is
       not going to happen is the wrong sentence to put under that one. */
    if (d && d.stage === 'cancelled') return '';
    var p = d && d.pricing;
    var owed = d && ['completed', 'awaiting_payment', 'paid', 'closed'].indexOf(d.stage) !== -1;
    if (!p && !owed) return '';

    if (!p) {
      /* MONEY THAT HAS ALREADY MOVED IS NOT "COMING". `owed` covers four
         stages, and two of them — paid and closed — are AFTER the payment. On
         those, the block was telling a client who had just paid ₦18,000 that
         "the itemised breakdown appears here once they submit it": a
         future-tense promise about a bill they had already settled.

         It went unseen because `paid` had no fixture in the stub until this
         pass, so the one screen in the product that talks about money the
         client has actually parted with was never once looked at.

         What is true on those two stages is the total and the fact that it is
         settled. Where the itemisation genuinely never arrived, saying so
         plainly is better than implying it is on its way. */
      var settled = d.stage === 'paid' || d.stage === 'closed';
      if (settled) {
        return '<div class="rule is-strong"></div>' +
          '<div class="price-block">' +
            '<div class="eyebrow" style="margin-bottom:12px">What you paid</div>' +
            (d.amount
              ? '<div class="price-total">' +
                  '<span class="price-total-l">Paid in full</span>' +
                  '<span class="price-total-v">' + esc(naira(d.amount)) + '</span>' +
                '</div>'
              : '<p class="price-none">This booking is settled.</p>') +
            '<p class="price-none" style="margin-top:10px">There is no itemised ' +
              'breakdown on this one. Message your professional if you need it ' +
              'split out.</p>' +
          '</div>';
      }
      return '<div class="rule is-strong"></div>' +
        '<div class="price-block">' +
          '<div class="eyebrow" style="margin-bottom:12px">Price breakdown</div>' +
          '<p class="price-none">Your professional has quoted this job. The itemised ' +
            'breakdown appears here once they submit it.</p>' +
        '</div>';
    }

    return '<div class="rule is-strong"></div>' +
      '<div class="price-block">' +
        '<div class="eyebrow" style="margin-bottom:12px">Price breakdown</div>' +
        /* No sub-line on the service fee. "Your professional's labour and
           travel" is what a service fee IS, so it read as filler under a
           figure people are checking — and it pushed the line that DOES carry
           information, the note saying what the materials were, further down. */
        moneyRow('Service fee', naira(p.serviceFee)) +
        partsRowHtml(p) +
        moneyRow('Platform', naira(p.platformFee || 0)) +
        '<div class="rule"></div>' +
        moneyRow('Total', naira(p.total), null, true) +
      '</div>';
  }

  /* ── WHAT WAS SUPPLIED, ON THE BILL ────────────────────────────────────
     The app's PartsRow (src/components/PartsRow.tsx). One row named for what
     is there ("Material used", "Equipment used", "Materials & equipment
     used"), the names on one line that ends in an ellipsis wherever the
     width cuts it, and a small arrow tilted 60 degrees to the right. A tap
     opens the whole list over a blurred page. */
  function partsOf(p) {
    if (!p) return null;
    if (p.parts) return p.parts;
    var items = String(p.materialsNote || '').split(/[,\n;]+/)
      .map(function (x) { return x.trim(); }).filter(Boolean);
    if (!(p.materials > 0) && !items.length) return null;
    return { label: 'Material used', amount: p.materials || 0,
      materials: { amount: p.materials || 0, items: items }, equipment: null };
  }
  function partNames(parts) {
    if (!parts) return [];
    return (parts.materials ? parts.materials.items : []).concat(parts.equipment ? parts.equipment.items : []);
  }
  function partsRowHtml(p) {
    var parts = partsOf(p);
    if (!parts) return '';
    var names = partNames(parts);
    var top = '<span class="pr-top"><span class="pr-label">' + esc(parts.label) + '</span>' +
      '<span class="pr-value">' + esc(naira(parts.amount)) + '</span></span>';
    if (!names.length) return '<div class="pr-row">' + top + '</div>';
    return '<button type="button" class="pr-row is-open" data-parts-open ' +
        'aria-label="' + esc(parts.label + ', ' + naira(parts.amount) + ': ' + names.join(', ') + '. See the full list') + '">' +
      top +
      '<span class="pr-names"><span class="pr-names-t">' + esc(names.join(', ')) + '</span>' +
        '<span class="pr-arrow" aria-hidden="true">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' +
            '<path d="M12 19V5M5 12l7-7 7 7"/></svg></span></span>' +
    '</button>';
  }
  /** The full list, over a blurred page; the names pour in from the top. */
  function openParts(parts) {
    if (!parts || document.querySelector('.pr-back')) return;
    var n = 0;
    function group(title, g) {
      if (!g) return '';
      return '<div class="pr-group"><div class="pr-ghead"><span>' + esc(title) + '</span>' +
          '<span>' + esc(naira(g.amount)) + '</span></div>' +
        (g.items.length
          ? g.items.map(function (name) {
              return '<div class="pr-item" style="--i:' + (n++) + '"><i></i><span>' + esc(name) + '</span></div>';
            }).join('')
          : '<p class="pr-none">No names given</p>') +
      '</div>';
    }
    var back = document.createElement('div');
    back.className = 'pr-back';
    back.innerHTML = '<div class="pr-card" role="dialog" aria-modal="true" aria-label="' + esc(parts.label) + '">' +
      '<div class="pr-chead"><span class="pr-title">' + esc(parts.label) + '</span>' +
        '<span class="pr-total">' + esc(naira(parts.amount)) + '</span></div>' +
      /* The server names each group (Services and subscriptions / Software
         and licences on an online job). */
      '<div class="pr-scroll">' + group((parts.materials && parts.materials.label) || 'Materials', parts.materials)
        + group((parts.equipment && parts.equipment.label) || 'Equipment', parts.equipment) + '</div>' +
      '<button type="button" class="pr-done" data-parts-done>Done</button>' +
    '</div>';
    document.body.appendChild(back);
    document.body.style.overflow = 'hidden';
    requestAnimationFrame(function () { back.classList.add('is-in'); });
    function close() {
      back.classList.remove('is-in');
      back.classList.add('is-out');
      document.removeEventListener('keydown', onKey);
      setTimeout(function () { back.remove(); document.body.style.overflow = ''; }, 220);
    }
    function onKey(e) { if (e.key === 'Escape') close(); }
    document.addEventListener('keydown', onKey);
    back.addEventListener('click', function (e) {
      if (e.target === back || e.target.closest('[data-parts-done]')) close();
    });
    var done = back.querySelector('[data-parts-done]');
    if (done) setTimeout(function () { done.focus(); }, 60);
  }

  /* Three dots rising in a wave: a pay button whose request is running. */
  var DOTS = '<span class="ld-dots" aria-hidden="true"><i></i><i></i><i></i></span>';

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

  /* ── THE PRICE CHANGE, AND IT OUTRANKS EVERYTHING ON THE SCREEN ───────────
   *
   * The one notification in this product that BLOCKS the job: nobody travels
   * on a price the client has not agreed to. So it goes above the route, the
   * status and the money, and it LEADS WITH THE REASON — a block showing only
   * a figure asks somebody to agree to nothing.
   *
   * The account knows the client's email, so unlike the public tracker there
   * is nothing to type. The endpoint still checks it: the assigned worker
   * holds the tracking code (rule 4), so a code-only accept would be a worker
   * accepting their own price rise.
   */
  function adjustBlock(code, d) {
    var a = d && d.priceAdjustment;
    if (!a || a.status !== 'proposed') return '';
    var busy = state.adjustBusy === code;
    return '<div class="card card-gold card-decide">' +
      '<div class="group-title" style="margin:0 0 8px 0">Your professional has asked</div>' +
      '<p class="decide-reason">' + esc(a.reason || '') + '</p>' +
      '<div class="decide-amount">' + esc(naira(a.amount)) + ' more</div>' +
      '<p class="hint" style="margin-top:8px">Nobody travels until you answer. ' +
        'If you say no the original price stands.</p>' +
      (state.adjustError && state.adjustErrorFor === code
        ? '<p class="hint" style="color:var(--danger);margin-top:10px">' +
          esc(state.adjustError) + '</p>'
        : '') +
      '<div class="decide-row">' +
        '<button class="btn" data-adjust="' + esc(code) + '" data-adjust-yes="1"' +
          (busy ? ' disabled' : '') + '>' + (busy ? 'Sending…' : 'Accept') + '</button>' +
        '<button class="btn btn-quiet" data-adjust="' + esc(code) + '"' +
          (busy ? ' disabled' : '') + '>Decline</button>' +
      '</div>' +
    '</div>';
  }

  /* ── WHAT EBUTECH EXPECTED IT TO COST ─────────────────────────────────────
   *
   * On screen from the moment the booking exists — the Bolt shape: you know
   * the fare before you accept the driver. It HIDES the moment a real bill
   * exists, because two figures on one screen is a client working out which of
   * them they owe.
   *
   * `sentence` is composed on the server so no surface has to remember to say
   * what an estimate is not. A range a client reads as a quote is a grievance
   * on somebody's doorstep.
   */
  function estimateBlock(d) {
    var e = d && d.estimate;
    if (!e || !e.sentence) return '';
    if (d.payment && d.payment.amount) return '';
    return '<div class="card est-card">' +
      icon('i-tag', 'est-ic') +
      '<p class="est-text">' + esc(e.sentence) + '</p>' +
    '</div>';
  }

  /* ── WHAT THE PROFESSIONAL ASKED FOR, MID-JOB ─────────────────────────────
   *
   * THE ITEMISED LIST IS THE POINT. A figure with no list is the phone call
   * this whole flow replaced — "send me ₦40,000 for cement" with nothing
   * behind it is also exactly what a scam looks like.
   *
   * The ones EBUTECH is still checking are here too: a worker who said "I have
   * sent it" and a client who sees nothing is the worst version of this.
   *
   * The checkout link is the CLIENT's and only the client's — the worker's
   * copy of the same request deliberately does not carry one (rule 3).
   */
  /* THE OWNER'S FLOW (the app's booking/[code].tsx): the card says HOW MUCH,
     WHAT it is for and WHY; the gold button in the bar under the booking
     pays it, and the payment details are a page of their own: Paystack's
     page, or with Paystack off the transfer page (#/transfer) with EBUTECH's
     account and "I have sent it". Signed out, the account is shown here
     once the button is pressed. */
  function workRequestsBlock(code, d) {
    var list = (d && d.paymentRequests) || [];
    if (!list.length) return '';
    var h = '<div class="rq-list">';
    list.forEach(function (r, i) {
      var owed = r.status === 'awaiting_payment';
      var started = r.manualPayment && ['processing', 'review_required', 'refund_pending', 'expired'].indexOf(r.manualPayment.status) !== -1
        ? r.manualPayment : null;
      h += '<div class="rq-block' + (i ? ' is-next' : '') + '">' +
        '<span class="rq-eye">' + esc(owed ? 'To pay' : clientPayStatus(r.status)) + '</span>' +
        '<span class="rq-big' + (owed ? ' is-owed' : '') + '">' + esc(naira(r.amount)) + '</span>' +
        '<span class="rq-label">' + esc(r.label || r.purpose || 'Request') + '</span>' +
        ((r.items || []).length
          ? '<div class="rq-group"><span class="rq-head">For</span>' + r.items.map(function (it) {
              return '<div class="rq-item"><span>' +
                (it.qty ? esc(it.qty) + ' × ' : '') + esc(it.name || '') + '</span>' +
                (typeof it.amount === 'number'
                  ? '<span class="rq-item-amt">' + esc(naira(it.amount)) + '</span>' : '') +
              '</div>';
            }).join('') + '</div>'
          : '') +
        (r.reason ? '<div class="rq-group"><span class="rq-head">Why</span><p class="rq-reason">' + esc(r.reason) + '</p></div>' : '') +
        (r.raisedBy ? '<p class="rq-by">Asked by ' + esc(r.raisedBy) + '</p>' : '') +
        (started ? manualPayBlock({ amount: r.amount, started: started, signedIn: !!state.client }) : '') +
        (owed && !state.client && state.reqDetails === (r.id || r.reference) && r.manual
          ? manualPayBlock({ amount: r.amount, manual: r.manual, signedIn: false }) : '') +
        (owed && state.reqProblem && state.reqProblem[code] ? '<p class="hint is-bad" style="margin-top:10px">' + esc(state.reqProblem[code]) + '</p>' : '') +
      '</div>';
    });
    h += '<p class="rq-note">Pay EBUTECH only. Never pay a professional directly.</p>';
    return h + '</div>';
  }

  /** The one request waiting on the client (the server allows one at a time). */
  function owedRequest(d) {
    return ((d && d.paymentRequests) || []).filter(function (r) { return r.status === 'awaiting_payment'; })[0] || null;
  }

  /** The client's half of a request's status. Same words as the app's. */
  function clientPayStatus(status) {
    switch (status) {
      /* NOT "pending admin". The client's half of that fact is that EBUTECH is
         looking at it, which is also why these rows are shown at all. */
      case 'pending_admin': return 'EBUTECH is checking this';
      case 'awaiting_payment': return 'Waiting for you';
      case 'paid': return 'Paid';
      case 'cancelled': return 'Withdrawn by the professional';
      case 'declined': return 'EBUTECH did not approve this';
      default: return String(status || '');
    }
  }

  /* ── SOMETHING WENT WRONG ─────────────────────────────────────────────────
   *
   * COLLAPSED, AND AT THE BOTTOM. A complaint form sitting open on a booking
   * somebody is happy with reads as EBUTECH expecting trouble, and it invites
   * one. One quiet line until it is wanted.
   *
   * What was already reported is shown ABOVE it, because the thing a client
   * wants after complaining is to know it did not vanish.
   *
   * THE KINDS COME FROM THE SERVER. Which are available depends on the stage
   * and on whether anything has been paid, and a list written here would offer
   * "I was overcharged" on a job nobody has paid for.
   */
  function reportBlock(code, d) {
    var h = '';
    var existing = (d && d.reports) || [];

    if (existing.length) {
      h += '<div class="card">' +
        '<div class="group-title" style="margin:0 0 10px 0">What you reported</div>' +
        existing.map(function (r) {
          return '<div class="rep-block">' +
            '<div class="rep-kind">' + esc(r.label || r.kind) + '</div>' +
            '<div class="rep-status">' +
              (r.status === 'open' ? 'With EBUTECH' : 'EBUTECH has answered') + '</div>' +
            (r.answer ? '<p class="rep-answer">' + esc(r.answer) + '</p>' : '') +
            /* NEVER "REFUNDED" BEFORE IT IS SENT. The decision and the
               transfer are two facts and an admin ticks the second once the
               money has actually left Paystack. Saying it has moved before it
               has is the one thing that cannot be walked back. */
            (r.outcome === 'refund'
              ? '<p class="rep-refund">' + (r.refundSent
                  ? 'Refund of ' + esc(naira(r.refundAmount || 0)) + ' has been sent.'
                  : 'A refund of ' + esc(naira(r.refundAmount || 0)) + ' has been agreed. ' +
                    'EBUTECH will send it and tell you when it is on its way.') + '</p>'
              : '') +
          '</div>';
        }).join('') +
      '</div>';
    }

    if (state.reportOpen !== code) {
      /* A ROW, the app's Help tab draws the same two: an icon tile, what it
         is, one line on what happens, a chevron. */
      return h + '<button class="row rep-open" data-report-open="' + esc(code) + '">' +
        '<span class="row-icon">' + icon('i-flag') + '</span>' +
        '<span class="row-body"><span class="row-label">Something went wrong</span>' +
          '<span class="row-hint">Tell EBUTECH and someone looks into it</span></span>' +
        '<span class="row-chev">' + icon('i-chev') + '</span>' +
      '</button>';
    }

    var loaded = state.reportKinds[code];
    h += '<div class="card">' +
      '<div class="group-title" style="margin:0 0 10px 0">What went wrong?</div>';

    if (!loaded) {
      h += '<div class="status-wait"><span class="status-spin"></span></div>';
    } else if (!state.reportKind) {
      h += (loaded.kinds || []).map(function (k) {
        /* AN ALREADY-OPEN ONE IS SHOWN AS OPEN, not offered again: one open
           case per kind per booking, so a second tap came back a 409 in red —
           which reads as the app failing rather than as EBUTECH already
           having it. */
        return '<button class="rep-row' + (k.alreadyOpen ? ' is-off' : '') + '"' +
            (k.alreadyOpen ? ' disabled' : ' data-report-kind="' + esc(k.kind) + '"') + '>' +
          '<span class="rep-row-b">' +
            '<span class="rep-row-l">' + esc(k.label) + '</span>' +
            '<span class="rep-row-h">' +
              (k.alreadyOpen ? 'Already with EBUTECH' : esc(k.hint || '')) + '</span>' +
          '</span>' +
          icon(k.alreadyOpen ? 'i-tick' : 'i-chev', 'rep-row-ic') +
        '</button>';
      }).join('');
      if (loaded.refundNote) {
        h += '<p class="hint" style="margin-top:12px">' + esc(loaded.refundNote) + '</p>';
      }
    } else {
      var k = (loaded.kinds || []).filter(function (x) {
        return x.kind === state.reportKind;
      })[0] || { label: state.reportKind };
      h += '<div class="row-label" style="margin-bottom:10px">' + esc(k.label) + '</div>' +
        (k.needsAmount
          ? '<label class="field-label" for="repAmount">Amount, if you know it</label>' +
            '<input class="field" id="repAmount" data-report-amount type="text" ' +
              'inputmode="numeric" placeholder="20000" />'
          : '') +
        '<label class="field-label" for="repNote">What happened</label>' +
        '<textarea class="field" id="repNote" data-report-note rows="4" maxlength="800" ' +
          'placeholder="In your own words. An EBUTECH staff member reads this."></textarea>' +
        '<p class="hint" style="margin-top:8px">EBUTECH looks into it and answers you. ' +
          'Nothing is decided automatically.</p>' +
        (state.reportError
          ? '<p class="hint" style="color:var(--danger);margin-top:10px">' +
            esc(state.reportError) + '</p>'
          : '') +
        '<button class="btn btn-danger" style="margin-top:12px" ' +
            'data-report-send="' + esc(code) + '"' + (state.reportBusy ? ' disabled' : '') + '>' +
          (state.reportBusy ? 'Sending…' : 'Send it to EBUTECH') + '</button>';
    }

    h += '<button class="btn btn-quiet" style="margin-top:10px" data-report-close="1">' +
      (state.reportKind ? 'Back' : 'Close') + '</button>';
    return h + '</div>';
  }

  function arrivalSection(code, d, remote) {
    var wanted = remote
      ? (d.stage === 'assigned' && d.startCodeSent)
      : d.stage === 'arrived';
    if (!wanted) return '';

    var got = state.arrivalCode[code];
    var label = remote ? 'Your start code' : 'Your arrival code';

    /* THE APP'S WORDS, in the app's order: a gold eyebrow, the news in large
       type, one line on what to do, the button. Once the code is showing, the
       eyebrow names it and the line under the digits says what it is for. */
    if (got) {
      return '<div class="card card-gold">' +
        '<div class="eyebrow is-accent" style="margin-bottom:12px">' + esc(label) + '</div>' +
        '<div class="code-digits" aria-label="' + esc(label) + '">' +
          String(got).split('').map(function (ch) {
            return '<span class="code-digit">' + esc(ch) + '</span>';
          }).join('') +
        '</div>' +
        '<p class="hint" style="margin-top:12px">' + (remote
          ? 'Give this to your professional when you are happy for work to begin. '
            + 'Nothing is billed until they enter it.'
          : 'Read this to your professional so they can start. Never let anyone '
            + 'begin work without it.') + '</p>' +
      '</div>';
    }
    return '<div class="card card-gold">' +
      '<div class="eyebrow is-accent" style="margin-bottom:8px">' +
        (remote ? 'Ready to start' : 'At your door') + '</div>' +
      '<div class="bk-code-prompt">' +
        (remote ? 'Your professional is ready to start' : 'Your professional has arrived') + '</div>' +
      '<p class="hint" style="margin:8px 0 16px">' +
        (remote
          ? 'Give them your 6-digit start code when you are happy for work to begin.'
          : 'Give them your 6-digit arrival code to confirm you are here and start the job.') +
      '</p>' +
      (got
        // DIGIT BOXES, not the same `.verify-code` block the worker's EBUTECH
        // ID uses. Both are on this screen at once, and they are opposite
        // things: the ID is one you CHECK against the person in front of you,
        // this is one you GIVE them. Rendered identically, a client standing
        // at their own door under a little pressure has to work out which is
        // which. The app already draws this as separate digits; so does this
        // now. It is also simply easier to read six characters out loud when
        // they are not one run-on string.
        ? '<div class="code-digits" aria-label="' + esc(label) + '">' +
            String(got).split('').map(function (ch) {
              return '<span class="code-digit">' + esc(ch) + '</span>';
            }).join('') +
          '</div>' +
          '<div class="small faint" style="text-align:center;margin-top:6px">' + esc(label) + '</div>'
        : '<button class="btn" data-arrival="' + esc(code) + '"' +
            (state.arrivalBusy === code ? ' disabled' : '') + '>' +
            (state.arrivalBusy === code ? 'Getting your code…' : 'Show my code') +
          '</button>') +
      (state.arrivalError && state.arrivalErrorFor === code
        ? '<p class="hint" style="color:var(--danger);margin-top:10px">' +
          esc(state.arrivalError) + '</p>'
        : '') +
    '</div>';
  }

  /**
   * Accept or decline the worker's capped price change.
   *
   * EMAIL, NEVER PHONE, and that is the same rule as the arrival code in
   * reverse: the assigned worker holds the tracking code AND is shown the
   * client's phone number on their own job screen, so a phone fallback would
   * hand the proof to exactly the party this check keeps out.
   *
   * RELOADS THE BOOKING AFTERWARDS. The endpoint answers with the ADJUSTMENT,
   * not the booking — putting that straight into `state.detail` would leave
   * this screen holding an object with no stage, no worker and no code.
   */
  function decideAdjust(code, accept) {
    if (state.adjustBusy) return;
    var email = String((state.client && state.client.email) || '').trim();
    if (!email) {
      state.adjustError = 'Add your email in your profile to answer this.';
      state.adjustErrorFor = code;
      render();
      return;
    }
    state.adjustBusy = code;
    state.adjustError = null;
    render();

    api('POST', '/api/contact/track/' + encodeURIComponent(code) + '/adjustment',
      { accept: !!accept, email: email })
      .then(function (r) {
        state.adjustBusy = null;
        toast((r && r.message)
          || (accept ? 'Accepted. Your professional can set off.' : 'Declined.'),
          accept ? 'ok' : null);
        return loadDetail(code).catch(function () {});
      })
      .then(function () { render(); })
      .catch(function (err) {
        state.adjustBusy = null;
        state.adjustError = err.message;
        state.adjustErrorFor = code;
        render();
      });
  }

  /** Open the complaint form, and fetch what can be reported on THIS booking. */
  function openReport(code) {
    state.reportOpen = code;
    state.reportKind = null;
    state.reportError = null;
    render();
    if (state.reportKinds[code]) return;
    api('GET', '/api/contact/track/' + encodeURIComponent(code) + '/report-kinds')
      .then(function (r) {
        /* `data` IS THE WRAPPER, not the list. Reading it as an array is what
           made the app's version of this form a crash. */
        var d = (r && r.data) || {};
        state.reportKinds[code] = {
          kinds: Array.isArray(d.kinds) ? d.kinds : [],
          refundNote: d.refundNote || '',
        };
        render();
      })
      .catch(function () {
        state.reportKinds[code] = { kinds: [], refundNote: '' };
        render();
      });
  }

  function sendReport(code) {
    if (state.reportBusy) return;
    var email = String((state.client && state.client.email) || '').trim();
    if (!email) {
      state.reportError = 'Add your email in your profile to report a problem.';
      render();
      return;
    }
    var noteEl = document.querySelector('[data-report-note]');
    var amtEl = document.querySelector('[data-report-amount]');
    var note = String((noteEl && noteEl.value) || '').trim();
    /* THE FLOOR IS THE SERVER'S, said here first. The whole advantage this has
       over the support number is that the complaint lands on the booking in
       the client's own words, so "a sentence or two" is the requirement rather
       than a formality. */
    if (note.length < 10) {
      state.reportError = 'Please tell us what happened. A sentence or two is enough.';
      render();
      return;
    }
    var body = { kind: state.reportKind, note: note, email: email };
    var amt = Number(String((amtEl && amtEl.value) || '').replace(/[^0-9]/g, ''));
    if (amt > 0) body.amount = amt;

    state.reportBusy = true;
    state.reportError = null;
    render();

    api('POST', '/api/contact/track/' + encodeURIComponent(code) + '/reports', body)
      .then(function (r) {
        state.reportBusy = false;
        state.reportOpen = null;
        state.reportKind = null;
        toast((r && r.message) || 'Thank you. This is with EBUTECH now.', 'ok');
        /* The answer is the REPORT, not the booking. Reload. */
        return loadDetail(code).catch(function () {});
      })
      .then(function () { render(); })
      .catch(function (err) {
        state.reportBusy = false;
        state.reportError = err.message;
        render();
      });
  }

  function fetchArrivalCode(code) {
    var c = state.client || {};
    state.arrivalBusy = code;
    state.arrivalError = null;
    render();

    /* Signed in, the session proves the booking is this account's and the
       server needs nothing else (NEW-64). The email rides along for a
       booking the account does not own, the only other proof it accepts;
       a phone is no longer accepted, because the worker can see it. */
    api('POST', '/api/contact/track/' + encodeURIComponent(code) + '/arrival-code',
      c.email ? { email: c.email } : {})
      .then(function (r) {
        state.arrivalBusy = null;
        var got = r && r.data && (r.data.code || r.data.arrivalCode);
        if (got) state.arrivalCode[code] = String(got);
        else { state.arrivalError = 'No code available yet.'; state.arrivalErrorFor = code; }
        render();
      })
      .catch(function (err) {
        state.arrivalBusy = null;
        state.arrivalError = err.message;
        state.arrivalErrorFor = code;
        render();
      });
  }

  // ── EBUCHAT ──────────────────────────────────────────────────────────────
  // The booking page links into the conversation rather than embedding it. A
  // thread wedged into a tracker fights for the same scroll as the progress
  // and the payment, and a long one buries both.
  /**
   * "Message <name>", while there is still a thread to message into.
   *
   * THE SERVER DECIDES, and it has to: EBUCHAT shuts four hours after the job
   * is completed, and no stage on this payload says so on its own —
   * `completed` is both the hour after the work and the week after it. So the
   * tracker sends `chat.canSend`, computed by the same `threadOpen()` the
   * messaging endpoints refuse on, and this renders that.
   *
   * Offering the row anyway was the worst version of this: a client taps
   * "Message Chidi", types out a question about the bill, and the send is
   * rejected. The conversation is still readable in EBUCHAT, which is where a
   * record belongs — it just is not advertised from a booking as if it were
   * still a way to reach somebody.
   */
  function chatLink(code, d) {
    if (!d.assignedWorker) return '';
    if (!(d.chat && d.chat.canSend)) return '';
    var unread = (state.unreadByCode && state.unreadByCode[code]) || 0;
    return '<button class="row row-chat" data-chat="' + esc(code) + '">' +
      '<span class="row-icon row-icon-gold">' + icon('i-chat') + '</span>' +
      '<span class="row-body">' +
        '<span class="row-label">Message ' +
          esc(String(d.assignedWorker.name || '').split(' ')[0] || 'your professional') + '</span>' +
        '<span class="row-hint">Anything you agree is kept as the record for this job</span>' +
      '</span>' +
      (unread ? '<span class="chat-badge">' + esc(String(unread > 9 ? '9+' : unread)) + '</span>' : '') +
      '<span class="row-chev">' + icon('i-chev') + '</span>' +
    '</button>';
  }


  // ── The notification feed ─────────────────────────────────────────────────
  // The record of what EBUTECH told this client. A push that is missed is gone;
  // this is where you find out the professional was on their way.
  function loadNotifUnread() {
    return api('GET', CLIENT + '/notifications/unread')
      .then(function (d) { state.notifUnread = (d && d.data && d.data.unread) || 0; })
      .catch(function () { /* a badge is a nicety; never fail a screen over one */ });
  }

  function loadNotifications() {
    return api('GET', CLIENT + '/notifications')
      .then(function (d) {
        state.notifications = (d && d.data) || [];
        // The count the server reports is the one it is about to clear.
        state.notifNew = (d && d.unread) || 0;
        state.notifUnread = 0;
        state.notifError = null;
      })
      .catch(function (err) { state.notifError = err.message; });
  }

  function viewAlerts() {
    var h = subHead('Notifications', 'What we have told you', 'home');

    if (state.notifError && !(state.notifications || []).length) {
      return h + errorBlock(state.notifError, 'data-retry-notifs');
    }
    if (!state.notifications) {
      return h + '<div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div>';
    }
    if (!state.notifications.length) {
      return h + '<div class="empty">' +
        '<div class="empty-title">Nothing yet</div>' +
        '<p class="empty-text">Updates about your bookings are kept here, so you can ' +
          'find one again even if you missed the alert.</p>' +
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
          'data-notif-code="' + esc(n.code || '') + '">' +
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
    if (String(type || '').indexOf('pay') === 0) return 'i-receipt';
    if (String(type || '').indexOf('job') === 0) return 'i-jobs';
    return 'i-bell';
  }

  /**
   * Tapping a row lands on the thing it is about.
   *
   * This sent every row to its BOOKING, which is right for most types and
   * wrong for the two that matter most: a message belongs in the conversation
   * that holds it, and money landing in EBUPAY belongs in EBUPAY. A top-up has
   * no booking code at all, so it fell all the way through to the bookings
   * list, which is the one screen it has nothing to do with.
   *
   * The table is P.notifRoute in portal-chrome.js, shared with the worker
   * portal and matching the app's src/pushRoutes.ts type for type.
   */
  function openNotification(n) {
    var r = P.notifRoute(n, 'client');
    // Bookings is the fallback, not the answer.
    go(r ? r.view : 'bookings', r ? r.param : undefined);
  }

  function deleteNotification(id) {
    state.notifications = (state.notifications || []).filter(function (n) {
      return String(n.id) !== String(id);
    });
    render();
    api('DELETE', CLIENT + '/notifications/' + encodeURIComponent(id))
      .catch(function (err) {
        toast(err.message, 'error');
        loadNotifications().then(render);
      });
  }

  // ── EBUCHAT: the inbox ───────────────────────────────────────────────────
  // A chat list answers three questions at a glance, in this order: who is
  // this, what did they last say, and is there anything I have not read.
  // Everything else is context and sits smaller.
  //
  // The list and the conversation are ONE view. On a phone you see whichever
  // one you are in; on a desktop you see both. That is a CSS decision, not a
  // JS one — see EbuPortal.chatShell.
  function viewChats() { return chatArea(null); }
  function viewChat() { return chatArea(state.param); }

  function chatArea(openCode) {
    var thread = openCode ? threadPane(openCode) : null;
    // Only the phone gets a screen title; the desktop pane has its own header.
    // EBUCHAT at the top centre and nothing under it (the owner's call).
    var head = openCode ? '' : tabHead('EBUCHAT', '', true);
    return head + P.chatShell({
      list: chatList(openCode),
      thread: thread,
      blankIcon: icon('i-chat'),
      blankTitle: 'Your conversations',
      blankText: 'Pick a booking on the left to read it, or start a new message '
        + 'to the professional working on it.',
    });
  }

  /** Redraw the conversation list in place — see the note on the input
   *  listener. Falls back to a full render when the list is not on screen
   *  (a phone showing an open thread has no list to patch). */
  function paintChatList() {
    var list = document.querySelector('.chat-list');
    if (!list) { render(); return; }
    var open = state.view === 'chat' ? state.param : null;
    var next = document.createElement('div');
    next.innerHTML = chatList(open);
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

  function chatList(openCode) {
    if (!state.conversations && !state.convError) {
      return '<div class="chat-list"><div class="skeleton skeleton-card"></div>' +
        '<div class="skeleton skeleton-card"></div></div>';
    }
    /* The inbox itself is shared with the worker portal (EbuPortal.inbox), and
       drawn like the app's: search, All / Unread / Open, the EBUTECH
       Assistant pinned with the gold tick, Today and Earlier. A failed load
       keeps the Assistant on screen: the one moment the inbox cannot reach
       the server is a good moment to be able to ask for help. */
    return P.inbox({
      conversations: state.conversations || [],
      side: 'client',
      openId: openCode,
      query: state.chatQuery,
      filter: state.chatFilter,
      pin: supportPin(),
      errorHtml: state.convError && !(state.conversations || []).length
        ? errorBlock(state.convError, 'data-retry-chats') : '',
    });
  }

  /** The pinned Assistant: the same thread as the Help Center's "Chat with
   *  EBUTECH", the newest one if it is open, a new one if not. */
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

  // ── EBUCHAT: one conversation ────────────────────────────────────────────
  /**
   * Who this professional is, under the chat header.
   *
   * FOUR FACTS, and no more. A name, what they were assigned as, what other
   * clients scored them, and how many jobs they have actually finished. Not a
   * profile page: somebody who taps a chat header wants to know whether to
   * trust the person they are typing to, and everything past those four is
   * padding on a panel that is covering their conversation.
   *
   * RATING IS ABSENT UNTIL SOMEBODY HAS GIVEN ONE. A new professional shows
   * "No ratings yet" rather than a zero or an empty row of stars, both of
   * which read as a bad score rather than as no score.
   */
  /**
   * THE PROFESSIONAL — a screen of its own, reached from the chat header.
   *
   * WHY A SCREEN AND NOT A PANEL. The first version of this expanded in place
   * under the header, which sounded considerate — the thread stays where it
   * was — and read as an accordion bolted onto a conversation. Every chat app
   * people already use does the other thing: tap who you are talking to in
   * WhatsApp or Messenger and you get CONTACT INFO, a real screen with the
   * photo large, the facts laid out and the actions at the bottom. That is
   * the gesture everybody has, and a panel that half-covers the messages is
   * not it.
   *
   * WHAT IS ON IT, and nothing else: the photo at a size worth looking at,
   * the name, what they were assigned as, what other clients scored them, how
   * many jobs they have finished, and the two things you can do about it.
   * This is not a public profile — it is the answer to "who is about to come
   * to my house", asked at the moment it occurs to you.
   */
  function viewPro() {
    var code = state.param;
    var t = state.thread[code];
    var conv = (state.conversations || []).filter(function (c) { return c.id === code; })[0];
    var cp = (conv && conv.counterpart) || {};
    var w = (t && t.worker) || {};

    var who = w.name || cp.name || '';
    var role = w.profession || cp.profession || '';
    var phone = w.phone || cp.phone || '';
    var photo = w.photoUrl || cp.photoUrl || null;
    var rating = w.rating || cp.rating || null;
    var done = typeof w.jobsCompleted === 'number' ? w.jobsCompleted
      : (typeof cp.jobsCompleted === 'number' ? cp.jobsCompleted : null);

    // Back goes to the CONVERSATION, not to the inbox: this screen was opened
    // from a thread somebody is in the middle of.
    var h = '<div class="detail-head">' +
      '<button class="icon-btn" data-back-chat="' + esc(code) + '" aria-label="Back">' +
        icon('i-back') + '</button>' +
      '<div><div class="h1">Professional</div>' +
        '<div class="small faint">' + esc(code || '') + '</div></div>' +
    '</div>';

    if (!t && !conv) {
      return h + '<div class="skeleton skeleton-card"></div>';
    }

    /* THE PHOTO IS LARGE AND SQUARE. Large because this is the screen you
       opened to look at somebody; square because rule 1 has one exception and
       it is the client's OWN profile photo, not somebody else's. */
    h += '<div class="pro-hero">' +
      avatarHtml({ avatarUrl: photo, fullName: who }, 'avatar-hero') +
      '<h1 class="pro-name">' + esc(who || 'Your professional') + '</h1>' +
      (role ? '<div class="pro-role">' + esc(role) + '</div>' : '') +
      '<span class="vchip">' + icon('i-check') + 'Verified by EBUTECH</span>' +
    '</div>';

    /* THE FACTS. Rating is absent until somebody has actually given one — a
       new professional shows "No ratings yet" rather than a zero or an empty
       row of stars, both of which read as a bad score rather than as none. */
    h += '<div class="rule is-strong"></div>' +
      '<div class="pro-facts"><div class="stats">' +
        (rating && rating.count
          ? '<div class="stat"><div class="stat-v">' + esc(Number(rating.avg).toFixed(1)) + '</div>' +
            '<div class="stat-l">' + rating.count + ' rating' +
            (rating.count === 1 ? '' : 's') + '</div></div>'
          : '<div class="stat"><div class="stat-v stat-sm">No ratings</div>' +
            '<div class="stat-l">Not yet rated</div></div>') +
        (done !== null
          ? '<div class="stat"><div class="stat-v">' + done + '</div>' +
            '<div class="stat-l">Job' + (done === 1 ? '' : 's') + ' completed</div></div>'
          : '') +
      '</div></div>';

    // What you can DO about it, which is why anybody opens a contact screen.
    h += '<div class="rule is-strong"></div>' +
      '<button class="row" data-back-chat="' + esc(code) + '">' +
        '<span class="row-icon row-icon-gold">' + icon('i-chat') + '</span>' +
        '<span class="row-body"><span class="row-label">Message</span>' +
          '<span class="row-hint">Back to your conversation</span></span>' +
        '<span class="row-chev">' + icon('i-chev') + '</span>' +
      '</button>' +
      (phone
        ? '<a class="row" href="tel:' + esc(phone) + '">' +
            '<span class="row-icon">' + icon('i-phone') + '</span>' +
            '<span class="row-body"><span class="row-label">Call</span>' +
              '<span class="row-hint">' + esc(phone) + '</span></span>' +
            '<span class="row-chev">' + icon('i-chev') + '</span>' +
          '</a>'
        : '') +
      '<button class="row" data-booking="' + esc(code) + '">' +
        '<span class="row-icon">' + icon('i-jobs') + '</span>' +
        '<span class="row-body"><span class="row-label">This booking</span>' +
          '<span class="row-hint">' +
            esc((conv && conv.service) || 'Track the job') + '</span></span>' +
        '<span class="row-chev">' + icon('i-chev') + '</span>' +
      '</button>';

    h += '<div class="rule is-strong"></div>' +
      '<p class="hint pro-note">Every EBUTECH professional is identity-checked ' +
        'before their first job. Ask for their EBUTECH ID at your door. It ' +
        'is on the booking screen and it must match.</p>';

    return h;
  }

  function threadPane(code) {
    var t = state.thread[code];
    var conv = (state.conversations || []).filter(function (c) { return c.id === code; })[0];
    var cp = (conv && conv.counterpart) || {};
    var w = (t && t.worker) || {};
    var who = w.name || cp.name || 'Conversation';
    var role = w.profession || cp.profession || '';
    var phone = w.phone || cp.phone || '';
    var photo = w.photoUrl || cp.photoUrl || null;

    /* THE HEADER IS A BUTTON, and it opens a SCREEN — see viewPro(). Tapping
       who you are talking to is the gesture everybody already has from
       WhatsApp and Messenger, and what it opens there is contact info, not an
       accordion over the messages. */
    var h = '<section class="chat-thread">' +
      '<div class="chat-head">' +
        '<button class="icon-btn chat-back" data-back="chats" aria-label="Back">' +
          icon('i-back') + '</button>' +
        '<button class="chat-who" data-pro="' + esc(code) + '" ' +
            'aria-label="About ' + esc(who) + '">' +
          P.avatar(who, photo, { small: true }) +
          '<span class="chat-head-body">' +
            '<span class="chat-head-name">' + esc(who) + '</span>' +
            (role ? '<span class="chat-head-role">' + esc(role) + '</span>' : '') +
          '</span>' +
          '<span class="chat-who-chev">' + icon('i-chev') + '</span>' +
        '</button>' +
        (phone ? '<a class="icon-btn" href="tel:' + esc(phone) + '" aria-label="Call ' + esc(who) + '">' +
          icon('i-phone') + '</a>' : '') +
      '</div>';

    if (state.threadError && !t) {
      return h + errorBlock(state.threadError, 'data-retry-chat') + '</section>';
    }
    if (!t) {
      return h + '<div class="chat-body"><div class="skeleton skeleton-card"></div></div></section>';
    }

    var msgs = t.messages || [];
    h += '<div class="chat-body" id="chatBody" role="log" aria-live="polite" aria-label="Messages">';
    if (!msgs.length) {
      h += '<div class="empty">' +
        '<div class="empty-title">No messages yet</div>' +
        '<p class="empty-text">' +
          (t.canSend
            ? 'Anything you agree with ' + esc(String(who).split(' ')[0]) +
              ' is worth putting in writing. This thread is the record if it is ever queried.'
            : 'No messages were sent on this job.') +
        '</p></div>';
    } else {
      h += P.messages(msgs, 'client');
    }
    h += '</div>';

    /* The countdown, while the thread is still open. A composer that quietly
       vanishes is worse than one that says when it will. */
    if (t.canSend && t.closesAt) {
      var closing = P.closesLine(t.closesAt);
      if (closing) h += '<div class="chat-closing">' + esc(closing) + '</div>';
    }

    if (t.canSend) {
      h += P.composerHtml({ sending: state.sending, photoUrl: state.chatPhoto && state.chatPhoto.url });
    } else {
      /* WHY it is read-only, not just that it is. "This job is finished" was
         true of a closed job and is now also true four hours after a completed
         one — two different things a reader would want told apart. */
      h += '<div class="chat-closed-bar">' + esc(P.closedReason(t.stage)) + '</div>';
    }

    return h + '</section>';
  }

  function sendChat(form) {
    var box = form.querySelector('#chatBox');
    var body = String(box.value || '').trim();
    var photo = state.chatPhoto;
    if ((!body && !photo) || state.sending) return;
    var code = state.param;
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
    api('POST', CLIENT + '/bookings/' + encodeURIComponent(code) + '/messages', payload)
      .then(function () {
        // Cleared only once it is stored. Losing what someone wrote because
        // the network blinked is the one thing a chat must never do.
        box.value = '';
        clearChatPhoto();
        return loadThread(code);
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
        // Put the text back so it can be sent again.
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

  function errorBlock(msg, retryAttr) {
    /* The short title and line for the real cause when it is one of ours
       ("You're offline"), the server's own sentence under a plain title when
       it is about the thing itself. */
    var copy = P.failureCopy(msg);
    return '<div class="empty">' +
      '<div class="empty-title">' + esc(copy ? copy.title : 'Could not load this') + '</div>' +
      '<p class="empty-text">' + esc(copy ? copy.line : msg) + '</p>' +
      '<button class="btn btn-quiet btn-sm" style="margin-top:16px" ' + retryAttr + '>Try again</button>' +
    '</div>';
  }

  // ── Account hub ──────────────────────────────────────────────────────────
  function viewAccount() {
    var c = state.client || {};
    // `support` and `links` moved with the rows that used them — the support
    // ones to viewCare(), the legal documents to viewSettings().
    var h = '';

    /* THE PROFILE, as every social app draws one and the app draws the same
     * (src/components/ProfilePhoto.tsx): the cover, the face centred over its
     * edge (tap it to see it whole), the name with the seal, the figures.
     *
     * The seal is the EMAIL. It appears when the address is confirmed and
     * not before; until then the same place offers to confirm it. The
     * figures are counts from GET /api/client/me/summary (NEW-49), not the
     * length of whatever list happens to be loaded. */
    if (!state.summary && !state.summaryLoading) {
      state.summaryLoading = true;
      api('GET', CLIENT + '/me/summary')
        .then(function (d) { state.summary = (d && d.data) || null; render(); })
        .catch(function () { /* the figures keep their ellipsis */ });
    }
    var sum = state.summary;
    var verified = !!c.emailVerified;
    var addrN = (c.addresses || []).length;
    h += P.profileHero({
      name: c.fullName || 'Your account',
      sub: c.email || localPhone(c.phone) || '',
      thumb: c.avatarThumbUrl || c.avatarUrl || null,
      full: c.avatarFullUrl || c.avatarUrl || null,
      preview: state.photoPreview,
      progress: state.uploading ? (state.photoProgress || 0) : null,
      verified: verified,
      verifiedLabel: 'Email verified',
      verifiedNote: 'Your email address is confirmed. EBUTECH sends your receipts there, and it is how you get back into your account.',
      editable: true,
      extra:
        (c.email && c.phone ? '<div class="ph-sub">' + esc(localPhone(c.phone)) + '</div>' : '') +
        (verified ? '' : '<button class="vchip vchip-off" data-verify-email>' +
          icon('i-mail') + ' Verify your email</button>'),
      figures: [
        { v: sum ? String(sum.bookings) : '\u2026', l: sum && sum.bookings === 1 ? 'Booking' : 'Bookings' },
        { v: sum ? String(sum.orders) : '\u2026', l: sum && sum.orders === 1 ? 'Order' : 'Orders' },
        /* "Mar 2026", not "March 2026": a third of a phone is not wide
           enough for the long month name. */
        { v: c.createdAt ? fmtMonthYearShort(c.createdAt) : '\u2026', l: 'Joined', small: true },
      ],
    });

    // Each row that HAS a current state now shows it on the right, the way a
    // considered settings screen does. Not decoration: it answers "how many
    // addresses have I saved / how many bookings do I have / are my alerts on"
    // without opening anything, and it gives a column of otherwise identical
    // grey rows something to differ by.
    /* NO COUNTS ON THESE ROWS. The stats strip at the top of this same screen
       already gives the number of bookings and the number of addresses, three
       inches above — so the row repeated it, and the same number twice reads
       as two facts rather than one. A reader who notices they match has
       learnt nothing for the effort of checking.

       "3 of 4" on Notifications was worse: it counted switches, which is a
       statistic about a settings page rather than about anything a client
       cares about, and it moved every time they changed their mind.

       The value column stays in rowBtn() for a row where the figure is NOT
       already on the screen. There is not one on this screen today. */
    /* ── THE SPLIT, BY WHAT A ROW *IS* ────────────────────────────────────
     *
     * This screen carried fourteen rows in one column — details, addresses,
     * history, notifications, security, invites, WhatsApp, email, safety, and
     * however many legal documents the config holds. Everything was reachable
     * from it and nothing was findable in it: no shape to scan, so you
     * scrolled past what you wanted twice before recognising it.
     *
     *   here     things that ARE you — your details, your addresses, what you
     *            have booked, what we have told you.
     *   Settings things that CHANGE how the app behaves — a password, what we
     *            notify you about, what Home shows, how you pay, the terms.
     *   Care     things that help when something is WRONG — the questions,
     *            and the ways to reach a person.
     *
     * That is the line every app people already use draws, and it is why
     * somebody can find a setting in one they have never opened before. It
     * mirrors the app exactly (app/(client)/(tabs)/account.tsx) — the same
     * three destinations, the same names, the same order.
     *
     * "Notifications" here is the FEED, matching the app: what we have told
     * you. Choosing what we tell you about is a lever, so it is in Settings. */
    h += group('Me', [
      rowBtn('i-person', 'Personal details', 'Name, email, phone', 'data-go="profile"'),
      rowBtn('i-pin', 'Saved addresses',
             addrN ? 'Home, work, anywhere you book for' : 'Save a place for faster booking',
             'data-go="addresses"'),
      /* MY ORDERS, WHERE "BOOKING HISTORY" WAS, as in the app: that row only
         opened the Bookings tab, which is in the bar on every screen, and the
         account is kept short on purpose. */
      rowBtn('i-receipt', 'My orders', 'What you have bought from the EBUTECH STORE', 'data-go="orders"'),
      /* EVERY PAYMENT, with where it got to: Pending, Processing, Paid (the
         app's Payments row). */
      rowBtn('i-repeat', 'Payments', 'Every payment, from Pending to Paid', 'data-go="payments"'),
      rowBtn('i-bell', 'Notifications', 'Everything we have told you', 'data-go="alerts"'),
    ]);

    // Appearance (Match my phone, Light, Dark) lives in Settings, as in the
    // app: it changes how the account looks, so it is a lever, not a fact
    // about the person, and this group is facts.

    /* Two rows carrying ten. Both are named for what somebody would be looking
       FOR rather than for what is inside them: nobody goes hunting for "Help
       and safety", they go looking for support. */
    /* Two rows carrying ten. Both are named for what somebody would be looking
       FOR rather than for what is inside them: nobody goes hunting for "Help
       and safety", they go looking for support. `i-gear` and not `i-cog` —
       `i-cog` is a circle with eight straight rays, which is a sun, and a
       Settings row drawn as a sun does not read as settings. */
    h += group('App', [
      rowBtn('i-gear', 'Settings', '', 'data-go="settings"'),
      rowBtn('i-help', 'EBUTECH Support', 'Answers, and a chat with our team', 'data-go="support"'),
      rowBtn('i-gift', 'Invite a friend', '', 'data-invite'),
    ]);

    /* "BACK TO THE WEBSITE" IS GONE. This IS the website — the account is a
       page on it, not an app embedded in it — so the row offered to take
       somebody from where they were to where they already were. */
    h += '<div class="group"><div class="group-body">' +
      '<button class="row row-danger" data-signout>' +
        '<span class="row-icon" style="color:var(--danger)">' + icon('i-logout') + '</span>' +
        '<span class="row-body"><span class="row-label">Sign out</span></span>' +
      '</button>' +
    '</div></div>';

    h += '<p class="hint" style="text-align:center;padding:0 10px">' +
      'EBUTECH will never ask you for your password or a payment link.</p>';

    return h;
  }

  /* `title` is optional. A settings list that is obviously one list does not
     need a word above it saying so — the screen title already did. */
  function group(title, rows) {
    var body = rows.filter(Boolean).join('');
    if (!body) return '';
    return '<div class="group">' +
      (title ? '<div class="group-title">' + esc(title) + '</div>' : '') +
      '<div class="group-body">' + body + '</div></div>';
  }

  function rowBtn(ic, label, hint, attrs, value) {
    return '<button class="row" ' + (attrs || '') + '>' +
      '<span class="row-icon">' + icon(ic) + '</span>' +
      '<span class="row-body"><span class="row-label">' + esc(label) + '</span>' +
      (hint ? '<span class="row-hint">' + esc(hint) + '</span>' : '') + '</span>' +
      (value ? '<span class="row-value">' + esc(value) + '</span>' : '') +
      '<span class="row-chev">' + icon('i-chev') + '</span>' +
    '</button>';
  }

  function rowLink(ic, label, hint, href) {
    return '<a class="row" href="' + esc(href) + '">' +
      '<span class="row-icon">' + icon(ic) + '</span>' +
      '<span class="row-body"><span class="row-label">' + esc(label) + '</span>' +
      (hint ? '<span class="row-hint">' + esc(hint) + '</span>' : '') + '</span>' +
      '<span class="row-chev">' + icon('i-chev') + '</span>' +
    '</a>';
  }

  function rowExt(ic, label, hint, href) {
    return '<a class="row" href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' +
      '<span class="row-icon">' + icon(ic) + '</span>' +
      '<span class="row-body"><span class="row-label">' + esc(label) + '</span>' +
      (hint ? '<span class="row-hint">' + esc(hint) + '</span>' : '') + '</span>' +
      '<span class="row-chev">' + icon('i-chev') + '</span>' +
    '</a>';
  }

  /**
   * A detail screen's header.
   *
   * `fallback` is where back goes when there is nowhere to go back TO — a
   * bookmark, a shared link, a cold open on this screen. Everywhere else back
   * means back, because a fixed destination is how you end up on Account after
   * leaving a screen you opened from Bookings.
   */
  /**
   * A TAB's masthead: the title, then one line of counts.
   *
   * NOT subHead(), which is what these screens used to use — and subHead
   * carries a BACK ARROW, which is the wrong furniture on a tab twice over: a
   * tab is not somewhere you came from, so there is nothing to go back to,
   * and every other tab announces itself with a 40px title rather than a
   * 19px bar. Mirrors the app, where Home, Bookings, EBUCHAT and Account all
   * open exactly this way.
   */
  /** `center`: the title at the top centre (EBUCHAT, as a messenger names itself). */
  function tabHead(title, sub, center) {
    // An ALL-CAPS title renders visually larger than a mixed-case one at the
    // same size — no descenders, no counters, nowhere for the eye to rest —
    // so it is sized down. Detected rather than hardcoded, so the next
    // all-caps screen gets it for free.
    var caps = title === title.toUpperCase() && /[A-Z]{3}/.test(title);
    return '<div class="mast' + (center ? ' is-center' : '') + '">' +
      '<h1 class="mast-title' + (caps ? ' is-caps' : '') + '">' + esc(title) + '</h1>' +
      (sub ? '<p class="mast-meta">' + esc(sub) + '</p>' : '') +
    '</div><div class="rule is-strong"></div>';
  }

  /** `badge`: markup after the title (the gold tick on a Support chat). */
  function subHead(title, sub, fallback, badge) {
    return '<div class="detail-head">' +
      '<button class="icon-btn" data-back="' + esc(fallback || 'account') + '" aria-label="Back">' +
        icon('i-back') + '</button>' +
      '<div><div class="h1' + (badge ? ' h1-badged' : '') + '">' + esc(title) + (badge || '') + '</div>' +
      (sub ? '<div class="small faint">' + esc(sub) + '</div>' : '') + '</div>' +
    '</div>';
  }

  /* ── BROWSING AND SEARCHING ──────────────────────────────────────────────
   *
   * These three screens are what Browse and the search field on Home used to
   * be missing. Every tile, and the search box, went straight to `#/book` with
   * at most a category preset — so "browse" meant "open the form", searching
   * meant "open the form", and there was no way to SEE what EBUTECH actually
   * does before committing to a request. The app has had all three since the
   * client section was built; this is the same flow, screen for screen:
   *
   *   Home tile   → #/category/<id>   the services in that category
   *   Home "More" → #/categories      every category we offer
   *   Home search → #/search          type, or browse the whole list
   *
   * and every one of them ends at the request form with the category AND the
   * service already chosen, which is the point: the form should be the last
   * step, not the first.
   */

  /** Every service in a category, whatever shape the tree arrived in. */
  function servicesOf(cat) {
    return (cat && (cat.services || cat.children || [])) || [];
  }

  function catalogueGate(head) {
    if (state.catalogueError) return head + errorBlock(state.catalogueError, 'data-retry-catalogue');
    if (!state.catalogue) return head + '<div class="skeleton skeleton-card"></div>';
    return null;
  }

  // ── Every category ───────────────────────────────────────────────────────
  function viewCategories() {
    var head = subHead('All services', 'Everything EBUTECH does', 'home');
    var gate = catalogueGate(head);
    if (gate) return gate;

    var cats = state.catalogue || [];
    if (!cats.length) {
      return head + '<div class="empty">' +
        '<div class="empty-title">No services listed yet</div>' +
        '<p class="empty-text">The catalogue is being set up. Please check back shortly.</p>' +
      '</div>';
    }

    return head + '<div class="cats-all">' + cats.map(function (c) {
      return '<button class="cat-card" data-category="' + esc(c._id) + '">' +
        '<span class="cat-ic">' + icon(catIcon(c.name)) + '</span>' +
        '<span class="cat-card-t">' + esc(shortCat(c.name)) + '</span>' +
      '</button>';
    }).join('') + '</div>';
  }

  // ── The services in one category ─────────────────────────────────────────
  function viewCategory() {
    var id = state.param;
    var gate = catalogueGate(subHead('Services', '', 'categories'));
    if (gate) return gate;

    var cat = (state.catalogue || []).filter(function (c) {
      return String(c._id) === String(id);
    })[0];

    if (!cat) {
      return subHead('Services', '', 'categories') +
        '<div class="empty">' +
          '<div class="empty-title">That category is gone</div>' +
          '<p class="empty-text">It may have been renamed or withdrawn. ' +
            'Browse everything we do instead.</p>' +
          '<button class="btn btn-auto" data-go="categories">All services</button>' +
        '</div>';
    }

    var svcs = servicesOf(cat);
    /* THE FULL NAME HERE, and no count under it. Home's tile says "CCTV"
       because a tile is narrow; this screen has the width to say "CCTV and
       Security Systems", which is where the short label gets spelled out.
       The count is gone: "8 services" told a client how many rows are in our
       database, which is our business rather than theirs, and it was the first
       thing under the title on every category screen. */
    var head = subHead(cat.name, '', 'categories');

    if (!svcs.length) {
      return head + '<div class="empty">' +
        '<div class="empty-title">Nothing listed here yet</div>' +
        '<p class="empty-text">Tell us what you need and we will match you ' +
          'with the right professional.</p>' +
        '<button class="btn btn-auto" data-go="categories">All services</button>' +
      '</div>';
    }

    /* A TICK, NOT A CHEVRON, because a row here no longer means "go to the
       form about this one thing". One professional does up to five of these in
       one visit, so this screen collects and the bar at the foot moves on —
       the same shape as the app's category screen. A chevron on a row that
       collects is a chevron that lies about where the tap goes.

       REMOTE IS MARKED ON THE SERVICE, not left to be discovered on the form.
       "Delivered online" is the difference between somebody expecting a knock
       at the door and somebody expecting an email, and it is resolved the same
       way the server resolves it: the service wins if it has an opinion,
       otherwise the category's. */
    /* A CATEGORY SCREEN STARTS ITS OWN BASKET. Carried in from somewhere else,
       a basket from another category turned every row here into a refusal,
       and the bar at the foot named a service from a different trade. The app
       never did this, because each screen it opens starts empty. Idempotent:
       once cleared the condition is false, so the first paint is already
       right. */
    if (state.basket.categoryId && state.basket.categoryId !== String(cat._id)) {
      state.basket = EBUBasket.empty();
      state.basketHandedOver = false;
      state.pickRefused = null;
      state.book.category = '';
      state.book.service = '';
    }
    /* THE APP'S SCREEN (app/(client)/category/[id].tsx). The services as
       one grouped card of rows, each with the round gold mark (smarkHtml),
       straight under the header: the owner had the icon and the "Choose up
       to 5" line beside it taken off (NEW-60). The limit is a moment:
       reaching it slides a notice in over the bar, and a tap past it shakes
       the row it refused (pickService). */
    var max = EBUBasket.cap(cat);
    var n = state.basket.categoryId === String(cat._id) ? state.basket.services.length : 0;
    var full = n >= max;
    return head + '<div class="svc-card">' + svcs.map(function (s) {
      var remote = typeof s.isRemote === 'boolean' ? s.isRemote : !!cat.isRemote;
      var on = EBUBasket.has(state.basket, s._id);
      return '<button type="button" class="svc-row' + (on ? ' is-on' : '') +
          (full && !on && max > 1 ? ' is-dim' : '') + '" role="checkbox" ' +
          'aria-checked="' + (on ? 'true' : 'false') + '" ' +
          'data-pick="' + esc(s._id) + '" data-pick-cat="' + esc(cat._id) + '" ' +
          'data-pick-name="' + esc(s.name) + '">' +
        smarkHtml(on, s._id) +
        '<span class="svc-name">' + esc(s.name) + '</span>' +
        (remote ? '<span class="pill">Remote</span>' : '') +
      '</button>';
    }).join('') + '</div>' + basketBar();
  }

  /* The app's SelectMark (Choose.tsx): an empty ring that fills with gold.
     It only wells up for the row JUST chosen (`justPicked`): every render
     rebuilds the list, and five marks replaying their fill on each tap is a
     page twitching, not a mark answering. */
  function smarkHtml(on, id) {
    return '<span class="smark' + (on ? ' is-on' : '') +
      (on && String(state.justPicked) === String(id) ? '' : ' is-still') + '" aria-hidden="true"></span>';
  }

  // ── Search ───────────────────────────────────────────────────────────────
  /** Every service, flattened once, keeping the ids the request form needs. */
  function allServices() {
    var out = [];
    var seen = {};
    (state.catalogue || []).forEach(function (c) {
      servicesOf(c).forEach(function (s) {
        var key = c._id + ':' + String(s.name || '').toLowerCase();
        if (seen[key]) return;
        seen[key] = 1;
        out.push({ serviceId: s._id, categoryId: c._id, name: s.name, categoryName: c.name });
      });
    });
    return out.sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
  }

  function searchHits(term) {
    var t = String(term || '').trim().toLowerCase();
    if (!t) return [];
    var starts = [], contains = [];
    allServices().forEach(function (h) {
      var n = String(h.name).toLowerCase();
      /* A LEADING match outranks a mid-word one, so "ac" surfaces "AC Repair"
         above "Generator Servicing" — which is the difference between a search
         that reads your mind and one you have to scroll. */
      if (n.indexOf(t) === 0) starts.push(h);
      else if (n.indexOf(t) !== -1 || String(h.categoryName).toLowerCase().indexOf(t) !== -1) {
        contains.push(h);
      }
    });
    return starts.concat(contains).slice(0, 40);
  }

  /**
   * Redraw ONLY the results under the search box.
   *
   * The obvious thing — call render() on every keystroke — reaches for
   * viewEl.innerHTML, which destroys the <input> the person is typing in.
   * The field loses focus, the caret jumps to the end, and on a phone the
   * keyboard closes. captureInputs()/restoreInputs() cover the booking form
   * because that form is re-rendered rarely; a search box is re-rendered on
   * every letter and cannot survive it.
   */
  function paintSearchResults() {
    var box = document.getElementById('srchResults');
    if (!box) return;
    box.innerHTML = searchResultsHtml();
    var x = document.querySelector('[data-search-clear]');
    if (x) x.hidden = !state.searchQ;
  }

  function viewSearch() {
    var head = subHead('Search', 'Find a service by name', 'home');
    var gate = catalogueGate(head);
    if (gate) return gate;

    var q = state.searchQ || '';

    var h = head +
      '<div class="srch">' +
        icon('i-search') +
        // NOT type="search": Safari and Chrome both paint their own clear
        // button on one, which is a rounded X this design does not own.
        '<input class="srch-in" id="srchQ" type="text" autocomplete="off" ' +
          'placeholder="Search services" value="' + esc(q) + '" />' +
        '<button class="srch-x" data-search-clear aria-label="Clear"' +
          (q ? '' : ' hidden') + '>' + icon('i-close') + '</button>' +
      '</div>';

    return h + '<div id="srchResults">' + searchResultsHtml() + '</div>';
  }

  /** Everything BELOW the search box — the only part that changes as you type. */
  function searchResultsHtml() {
    var q = state.searchQ || '';
    var browsing = !!state.searchAll;

    if (!q.trim() && !browsing) {
      // Nothing is listed until you type or ask for it — a wall of every
      // service the moment the screen opens is not a search result.
      return '<button class="more" data-search-all>Browse all services ' + icon('i-arrow') + '</button>';
    }

    var list = q.trim() ? searchHits(q) : allServices();
    if (!list.length) {
      return '<div class="empty">' +
        '<div class="empty-title">Nothing matches \u201C' + esc(q.trim()) + '\u201D</div>' +
        '<p class="empty-text">Try a shorter word, or browse everything we do.</p>' +
        '<button class="btn btn-auto" data-go="categories">All services</button>' +
      '</div>';
    }

    /* SEARCH COLLECTS TOO, and it has to: somebody looking for "rewiring"
       and "sockets" by name should not have to find a category screen to put
       them on one booking. The CATEGORY stays on the row, so the basket's
       one-category rule can refuse a second trade by name rather than by a row
       that quietly does nothing. */
    return '<div class="svc-card">' + list.map(function (hit) {
      var on = EBUBasket.has(state.basket, hit.serviceId);
      return '<button type="button" class="svc-row' + (on ? ' is-on' : '') + '" role="checkbox" ' +
          'aria-checked="' + (on ? 'true' : 'false') + '" ' +
          'data-pick="' + esc(hit.serviceId) + '" data-pick-cat="' + esc(hit.categoryId) + '" ' +
          'data-pick-name="' + esc(hit.name) + '">' +
        smarkHtml(on, hit.serviceId) +
        '<span class="svc-body">' +
          '<span class="svc-name">' + esc(hit.name) + '</span>' +
          '<span class="svc-hint">' + esc(shortCat(hit.categoryName)) + '</span>' +
        '</span>' +
      '</button>';
    }).join('') + '</div>' + basketBar();
  }

  // ── Profile ──────────────────────────────────────────────────────────────
  // ── Book a service ───────────────────────────────────────────────────────
  // The form lives inside the account rather than sending people out to
  // /book-a-service, because everything it needs is already here: who you are,
  // where you are, and who you booked last time. Filling in your own name and
  // phone on a page you are signed into is the kind of small insult that makes
  // an app feel like a website.

  function bookCategory() {
    return (state.catalogue || []).filter(function (c) {
      return String(c._id) === String(state.book.category);
    })[0] || null;
  }

  function bookService() {
    var c = bookCategory();
    if (!c) return null;
    return (c.services || []).filter(function (s) {
      return String(s._id) === String(state.book.service);
    })[0] || null;
  }

  // Resolved the same way the server resolves it: the service wins if it has
  // an opinion, otherwise the category's.
  function bookIsRemote() {
    var svc = bookService();
    if (svc && typeof svc.isRemote === 'boolean') return svc.isRemote;
    var cat = bookCategory();
    return !!(cat && cat.isRemote);
  }

  /* ── PICKING SERVICES ─────────────────────────────────────────────────────
   *
   * The rule is in basket.js and never here. These are the three screens that
   * read it: the booking form, a category, and search.
   */

  /** The category a basket belongs to, or the one being booked. */
  function categoryById(id) {
    return (state.catalogue || []).filter(function (c) {
      return String(c._id) === String(id);
    })[0] || null;
  }

  /** This basket's cap, off the catalogue. Never a number written here. */
  function basketCap() {
    var id = state.basket.categoryId || state.book.category;
    return EBUBasket.cap(categoryById(id));
  }

  /**
   * One tap on a service row.
   *
   * KEEPS `book.category` AND `book.service` IN STEP, because the rest of the
   * form is built from them: the category decides the service list, and the
   * first service decides whether anybody is travelling. An emptied basket
   * clears both — a form still claiming a category whose services are all gone
   * is a form that would submit one.
   */
  function pickService(categoryId, serviceId, name) {
    var max = EBUBasket.cap(categoryById(categoryId));
    var had = EBUBasket.has(state.basket, serviceId);
    var limitTitle = max === 1 ? 'One service per booking' : 'Maximum of ' + max + ' services';
    var limitLine = max === 1
      ? 'Each of these goes to a different professional.'
      : 'One visit covers up to ' + max + '. Remove one to add another.';
    var next;
    /* A CHOICE OF ONE SWAPS, as a radio does and as the app does, rather
       than refusing the second tap. */
    if (max === 1 && !had && state.basket.services.length === 1 &&
        state.basket.categoryId === categoryId) {
      next = { categoryId: categoryId, services: [{ id: serviceId, name: name }] };
    } else {
      var r = EBUBasket.toggle(state.basket, categoryId, { id: serviceId, name: name }, max);
      if (r.refused) {
        state.pickRefused = r.refused;
        if (state.basket.categoryId && state.basket.categoryId !== categoryId) {
          sayPick('One category per booking', 'Finish this booking first, then book the other separately.');
        } else sayPick(limitTitle, limitLine);
        render();
        // The row that was refused says no, the way an iPhone shakes a passcode.
        var row = document.querySelector('[data-pick="' + String(serviceId).replace(/"/g, '') + '"]');
        if (row) { row.classList.remove('is-shake'); void row.offsetWidth; row.classList.add('is-shake'); }
        return;
      }
      next = r.basket;
    }
    state.basket = next;
    state.pickRefused = null;
    state.book.category = next.categoryId || '';
    state.book.service = next.services.length ? next.services[0].id : '';
    // THE LIMIT IS SAID WHEN IT IS REACHED, once, not counted on every pick.
    if (!had && max > 1 && next.services.length === max) sayPick(limitTitle, limitLine);
    else hushPick();
    state.justPicked = had ? null : serviceId;
    render();
    state.justPicked = null;
  }

  /** Every service on a category, flattened the one way this page flattens. */
  function servicesOfId(categoryId) {
    var cat = categoryById(categoryId);
    return cat ? servicesOf(cat) : [];
  }


  /**
   * The bar that says what is in the basket and moves on.
   *
   * STICKY, on search and on a category, because both are scrolling lists: a
   * "Continue" at the bottom of forty results is a Continue somebody has to
   * hunt for after every pick. It renders only when there is something in the
   * basket — an empty bar over a list is a permanent strip of nothing.
   */
  /**
   * The bar at the foot of a category or of search: the app's BasketBar.
   *
   * Clear at one end, Continue at the other with the count on a badge, on a
   * band of glass held at the foot of the screen. It was a list of names and
   * a full-width button on a see-through ground, sticky inside the list, and
   * on a phone the rows scrolled through its words. The band is opaque
   * glass now and the list ends above it (.svc-card's room at the foot).
   *
   * It rises in with the first pick and the badge springs on each one after;
   * a notice (the limit, a refusal) rides above it (pickNoticeHtml).
   */
  function basketBar() {
    var n = state.basket.services.length;
    var notice = pickNoticeHtml();
    // Nothing chosen, nothing to say: every notice is about a basket.
    if (!n) {
      state.bskUp = false;
      state.bskN = 0;
      return '';
    }
    var rise = !state.bskUp;
    var bump = !rise && state.bskN !== n;
    state.bskUp = true;
    state.bskN = n;
    var names = state.basket.services.map(function (s) { return s.name; }).join(', ');
    return '<div class="bsk' + (rise ? ' is-rise' : '') + '">' +
      '<div class="bsk-slot">' + notice + '</div>' +
      '<div class="bsk-row">' +
        '<button type="button" class="bsk-clear" data-basket-clear="1" ' +
            'aria-label="Clear the services you have chosen">' + icon('i-close') + '</button>' +
        '<button type="button" class="bsk-go" data-basket-go="1" ' +
            'aria-label="' + esc('Continue with ' + n + ' service' + (n === 1 ? '' : 's') + ': ' + names) + '">' +
          '<span>Continue</span>' +
          '<span class="bsk-badge' + (bump ? ' is-bump' : '') + '">' + n + '</span>' +
          ''+
        '</button>' +
      '</div>' +
    '</div>';
  }

  /** The app's Notice (Choose.tsx): one thing said over the foot, then gone. */
  function pickNoticeHtml() {
    var p = state.pickNotice;
    if (!p || Date.now() > p.until) return '';
    return '<div class="bsk-notice is-show" role="status">' + icon('i-help') +
      '<span class="bsk-notice-b"><span class="bsk-notice-t">' + esc(p.title) + '</span>' +
      (p.line ? '<span class="bsk-notice-l">' + esc(p.line) + '</span>' : '') + '</span></div>';
  }
  var pickNoticeTimer = null;
  function sayPick(title, line) {
    state.pickNotice = { title: title, line: line || '', until: Date.now() + 2800 };
    clearTimeout(pickNoticeTimer);
    pickNoticeTimer = setTimeout(function () {
      // Goes by itself, without a re-render: the class, not the list.
      var el = document.querySelector('.bsk-notice');
      if (el) el.classList.remove('is-show');
    }, 2800);
  }
  function hushPick() { state.pickNotice = null; clearTimeout(pickNoticeTimer); }

  /* ── BOOK A SERVICE, ONE QUESTION AT A TIME ─────────────────────────────
   *
   * The app's flow (app/(client)/request.tsx), step for step, because the
   * owner asked for the two to be one product. The old form was one long
   * card: category, services, saved-address pills, an address box, the
   * "I'm here" switch, property type, state, a date, the description and a
   * consent box, all at once. Now each step asks one thing:
   *
   *   (services)       chosen on a category screen or in search, never here:
   *                    the owner asked for the "What do you need?" step to go.
   *                    Change goes back there with the ticks in place, and a
   *                    booking opened with nothing chosen goes to Browse.
   *   #/book/describe  the job in a few words, and photos under an Upload link
   *   #/book/where     the address: saved ones to tap, the default chosen, and
   *   #/book/place     "Add address", its own page: a name, where it is, what
   *                    kind of building. No State field: it is read off the
   *                    words (public/place-state.js) and shown as a tag.
   *
   * EACH STEP IS AN ADDRESS, so the page's Back arrow and the browser's own
   * Back walk the steps one at a time and only leave the form from the first.
   * Who is booking is the account's, shown and never asked: it changes in
   * Personal details, not in the middle of a booking.
   */
  var BOOK_STEPS = ['describe', 'where', 'place'];
  var PLACE_NAMES = ['Home', 'Office', 'Shop'];
  var BOOK_PHOTO_MAX = 5;
  var BOOK_PHOTO_BYTES = 8 * 1024 * 1024;

  function freshBook() {
    return {
      category: '', service: '', message: '',
      // "I'm at this address now": off unless the client says otherwise.
      atAddress: false, atBusy: false,
      repeatFrom: null, repeatName: null,
      addrId: '', once: null, stateFix: '', typeFix: '',
      draft: { label: '', address: '', state: '', propertyType: '' },
      photos: [], errors: {},
    };
  }

  /** The state reader, or one that reads nothing if the file did not load. */
  function placeState() {
    return window.EBUPlaceState || { fromText: function () { return null; }, canonical: function (s) { return s || null; } };
  }

  /** Which step to show. A step whose earlier answers are missing (a refresh
   *  mid-flow, a link) opens the first one that is. */
  function bookStep() {
    var s = BOOK_STEPS.indexOf(state.param) !== -1 ? state.param : 'describe';
    if ((s === 'where' || s === 'place') && String(state.book.message || '').trim().length < 10) return 'describe';
    return s;
  }

  /** Back to where the services were chosen, ticks in place: the category
   *  screen or search behind this one, or, with neither behind it (Book
   *  again, a link), the category opened in the form's place. */
  function bookChangeServices() {
    var from = state.bookFrom;
    if ((from === 'category' || from === 'search') && state.depth > 0) { history.back(); return; }
    go('category', state.basket.categoryId || state.book.category, { replace: true });
  }

  /** "Book the same professional again": the old booking's services, chosen
   *  already, so the form opens on describing the job. By id when the booking
   *  is open, by name from a list; nothing found, and Browse it is. */
  function rebookBasket(code) {
    var d = state.detail && state.detail[code];
    var row = (state.bookings || []).filter(function (b) { return b.code === code; })[0] || {};
    var cats = state.catalogue || [];
    var ids = d && d.services ? d.services.map(function (x) { return String(x.id); }) : [];
    var cat = null;
    if (ids.length) {
      cat = cats.filter(function (c) {
        return servicesOf(c).some(function (x) { return String(x._id) === ids[0]; });
      })[0] || null;
    }
    var picked = [];
    if (cat) {
      picked = servicesOf(cat).filter(function (x) { return ids.indexOf(String(x._id)) !== -1; })
        .slice(0, EBUBasket.cap(cat)).map(function (x) { return { id: String(x._id), name: x.name }; });
    } else {
      var want = String((d && d.service) || row.service || '').trim().toLowerCase();
      var wantCat = String((d && d.serviceCategory) || row.serviceCategory || '').trim().toLowerCase();
      cats.some(function (c) {
        if (wantCat && String(c.name).toLowerCase() !== wantCat) return false;
        var x = servicesOf(c).filter(function (v) { return String(v.name).toLowerCase() === want; })[0];
        if (x) { cat = c; picked = [{ id: String(x._id), name: x.name }]; return true; }
        return false;
      });
    }
    if (!cat || !picked.length) return false;
    state.basket = { categoryId: String(cat._id), services: picked };
    state.book.category = String(cat._id);
    state.book.service = picked[0].id;
    state.basketHandedOver = true;
    state.bookFrom = null;
    return true;
  }

  /** Move to a step. One already walked is returned to through history, not
   *  stacked again, so Back never loops describe → what → describe. */
  function bookGo(to) {
    var t = state.bookTrail || [];
    var i = t.indexOf(to);
    var n = i === -1 ? 0 : t.length - 1 - i;
    state.book.errors = {};
    if (n > 0 && state.depth >= n) { history.go(-n); return; }
    go('book', to);
  }

  function bookSaved() { return (state.client && state.client.addresses) || []; }
  /** No saved addresses: the address is typed on the Where step itself. */
  function bookTypedHere() { return bookSaved().length === 0; }
  function bookPlace() {
    var b = state.book;
    if (bookTypedHere()) return b.draft;
    if (b.addrId === 'once') return b.once;
    return bookSaved().filter(function (a) { return String(a.id) === String(b.addrId); })[0] || null;
  }
  function bookOwnState(p) {
    var P = placeState();
    return p ? (P.canonical(p.state) || P.fromText(p.address) || '') : '';
  }
  function bookUsualState() {
    var s = bookSaved();
    var d = s.filter(function (a) { return a.isDefault; })[0] || s[0];
    return bookOwnState(d);
  }
  /* THE STATE IS READ, NOT ASKED: a correction, then what the address says,
     then the state this account usually books in. */
  function bookState() {
    var b = state.book;
    return b.stateFix || bookOwnState(bookPlace())
      || (bookIsRemote() || !bookTypedHere() ? bookUsualState() : '');
  }
  function bookPropertyType() {
    var p = bookPlace();
    return (p && p.propertyType) || state.book.typeFix || '';
  }
  function bookDraftState() {
    var d = state.book.draft;
    var P = placeState();
    return P.canonical(d.state) || P.fromText(d.address) || '';
  }
  function bookServed(s) {
    var act = state.states && state.states.active;
    if (bookIsRemote() || !s || !act || !act.length) return true;
    return act.some(function (a) { return String(a).toLowerCase() === String(s).toLowerCase(); });
  }
  function initialsOf(name) {
    var p = String(name || '').trim().split(/\s+/).filter(Boolean);
    return ((p[0] || '').charAt(0) + (p.length > 1 ? p[p.length - 1].charAt(0) : '')).toUpperCase() || '?';
  }
  function buildingIcon(name) {
    var n = String(name || '').toLowerCase();
    if (/apartment|flat|self|office|government|hotel|guest|hospital|clinic/.test(n)) return 'i-building';
    if (/home|house|duplex|bungalow/.test(n)) return 'i-home';
    if (/shop|store|supermarket|restaurant|lounge/.test(n)) return 'i-bag';
    if (/warehouse|factory/.test(n)) return 'i-box';
    if (/school/.test(n)) return 'i-school';
    if (/church|mosque|hall|event/.test(n)) return 'i-people';
    return 'i-more';
  }
  /* The common kinds as tiles, a home AND a workplace among them; every other
     kind is a tap on More. */
  function quickTypes() {
    var want = [/home|house/i, /apartment|flat/i, /office/i, /shop|store/i, /duplex/i];
    var picked = [];
    want.forEach(function (re) {
      var hit = PROPERTY_TYPES.filter(function (p) { return re.test(p) && picked.indexOf(p) === -1; })[0];
      if (hit) picked.push(hit);
    });
    return picked.slice(0, 5);
  }

  function bookErr(key) {
    var e = state.book.errors && state.book.errors[key];
    return e ? '<p class="bf-err" role="alert">' + esc(e) + '</p>' : '';
  }

  /** A fact read off the address: a tag, gold while it still needs an answer. */
  function bookFact(iconId, label, missing, sheet) {
    return '<button type="button" class="bf-fact' + (missing ? ' is-missing' : '') + '" data-bk-sheet="' + sheet + '">' +
      icon(iconId) + '<span>' + esc(label) + '</span>' + icon('i-down', 'bf-fact-chev') + '</button>';
  }

  /** The progress ring: fills toward the ten characters, then a tick. */
  function bookRing(n) {
    var R = 8, C = 2 * Math.PI * R, ready = n >= 10;
    var off = (C * (1 - Math.min(1, n / 10))).toFixed(2);
    return '<svg class="bf-ring' + (ready ? ' is-ready' : '') + '" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">' +
      '<circle cx="10" cy="10" r="' + R + '" class="bf-ring-track"/>' +
      '<circle cx="10" cy="10" r="' + R + '" class="bf-ring-fill" stroke-dasharray="' + C.toFixed(2) + '" stroke-dashoffset="' + off + '" transform="rotate(-90 10 10)"/>' +
      '<path d="M6.3 10.2l2.4 2.4 5-5" class="bf-ring-tick"/></svg>';
  }

  /** A new address: a name, where it is, what kind of building. */
  function bookPlaceForm(named) {
    var b = state.book, d = b.draft, h = '';
    var label = String(d.label || '');
    var quick = PLACE_NAMES.some(function (q) { return q.toLowerCase() === label.trim().toLowerCase(); });
    var custom = state.bookCustomName || (!!label && !quick);
    if (named) {
      h += '<span class="bf-label">Name</span><div class="bf-names" role="radiogroup" aria-label="Name">' +
        PLACE_NAMES.map(function (q) {
          var on = !custom && label.trim().toLowerCase() === q.toLowerCase();
          return '<button type="button" class="bf-name' + (on ? ' is-on' : '') + '" role="radio" aria-checked="' + on + '" data-bk-name="' + q + '">' +
            icon(addrGlyph(q)) + '<span>' + q + '</span></button>';
        }).join('') +
        '<button type="button" class="bf-name' + (custom ? ' is-on' : '') + '" role="radio" aria-checked="' + !!custom + '" data-bk-name="">' +
          icon('i-more') + '<span>Other</span></button></div>' +
        (custom ? '<input class="field bf-own" id="bkDraftLabel" data-bk-draft="label" maxlength="40" ' +
          'placeholder="Mum’s flat, the warehouse" value="' + esc(label) + '" aria-label="Name this address" />' : '');
    }
    var st = bookDraftState();
    h += '<label class="bf-label" for="bkDraftAddress">Location</label>' +
      '<div class="bf-loc' + (b.errors.draftAddress ? ' is-bad' : '') + '">' + icon('i-pin') +
        '<textarea id="bkDraftAddress" data-bk-draft="address" rows="2" maxlength="300" autocomplete="street-address" ' +
          'placeholder="No. 9 Chief Wapara Street, Port Harcourt">' + esc(d.address) + '</textarea></div>' +
      bookErr('draftAddress') +
      '<div class="bf-loc-acts" id="bkDraftFacts"' + (String(d.address).trim().length >= 3 ? '' : ' hidden') + '>' +
        bookFact('i-flag', st || 'Which state?', !st || !!b.errors.draftState, 'draftState') + '</div>' +
      bookErr('draftState');
    if (!bookIsRemote()) {
      var tiles = quickTypes();
      var other = d.propertyType && tiles.indexOf(d.propertyType) === -1;
      h += '<span class="bf-label">Kind of building</span><div class="bf-tiles" role="radiogroup" aria-label="Kind of building">' +
        tiles.map(function (p) {
          var on = d.propertyType === p;
          return '<button type="button" class="bf-tile' + (on ? ' is-on' : '') + '" role="radio" aria-checked="' + on + '" data-bk-type="' + esc(p) + '">' +
            icon(buildingIcon(p)) + '<span>' + esc(p) + '</span></button>';
        }).join('') +
        '<button type="button" class="bf-tile' + (other ? ' is-on' : '') + '" data-bk-sheet="draftType">' +
          icon(other ? buildingIcon(d.propertyType) : 'i-more') + '<span>' + esc(other ? d.propertyType : 'More') + '</span></button>' +
      '</div>' + bookErr('draftType');
    }
    return h;
  }

  function viewBook() {
    var c = state.client || {};
    var b = state.book;
    if (!b.errors) b.errors = {};
    if (state.catalogueError) {
      return subHead('Book a service', null, 'home') + errorBlock(state.catalogueError, 'data-retry-catalogue');
    }
    if (!state.catalogue) {
      return subHead('Book a service', null, 'home') + '<div class="card"><p class="hint">Loading services…</p></div>';
    }

    /* NOTHING CHOSEN (a refresh, a link, Book with an empty basket): the
       services are chosen on Browse, so that is where this goes. */
    if (!state.basket.services.length) {
      setTimeout(function () { if (state.view === 'book') go('categories', null, { replace: true }); }, 0);
      return subHead('Book a service', null, 'home') + '<div class="card"><p class="hint">Opening the services…</p></div>';
    }
    var step = bookStep();
    /* THE TRAIL, kept in step with history: a step seen again is the one
       returned to (Back), a new one is the way forward. The direction is what
       the step slides in from. */
    var t = state.bookTrail || (state.bookTrail = []);
    var ti = t.indexOf(step);
    var dir = 1;
    if (ti === -1) t.push(step);
    else { if (ti < t.length - 1) dir = -1; state.bookTrail = t.slice(0, ti + 1); }
    var entering = state.bookShown !== step;
    state.bookShown = step;

    var saved = bookSaved();
    if (step === 'where' && !bookTypedHere() && !b.addrId) {
      var def = saved.filter(function (a) { return a.isDefault; })[0] || saved[0];
      if (def) b.addrId = def.id;
    }
    var remote = bookIsRemote();
    var typed = bookTypedHere();
    var TITLES = {
      describe: remote ? ['Describe the job', 'What you need, and any links that help.']
        : ['Describe the job', 'A few words so your professional knows what to bring.'],
      where: [remote ? 'Almost done' : 'Where is the job?', remote ? 'Delivered online, so no address.'
        : typed ? 'Where it is and what kind of building.' : 'Tap an address, or add one.'],
      place: ['New address', 'Where it is and what kind of building.'],
    };

    var h = subHead(step === 'place' ? 'Add address' : 'Book a service', null, 'home');
    h += '<form id="bookForm" class="bf" data-step="' + step + '" novalidate>';
    h += '<div class="bf-pane' + (entering ? (dir < 0 ? ' is-back' : ' is-fwd') : '') + '">';
    h += '<h2 class="bf-title">' + esc(TITLES[step][0]) + '</h2><p class="bf-lead">' + esc(TITLES[step][1]) + '</p>';

    if (step === 'describe') {
      if (b.repeatFrom) {
        h += '<div class="bf-note">' + icon('i-repeat') + '<span><b>Asking for ' + esc(b.repeatName || 'your previous professional') +
          '</b>We will try. If they are not free, we will send another verified professional.</span>' +
          '<button class="icon-btn" type="button" data-book-clear-repeat aria-label="Cancel this request">' + icon('i-close') + '</button></div>';
      }
      /* What is being described, as chips. Change goes back to where the
         services were chosen (the category screen or search), ticks intact. */
      h += '<button type="button" class="bf-for" data-bk-change aria-label="Change the services">' +
        '<span class="bf-for-chips">' + state.basket.services.map(function (sv) {
          return '<span class="bf-for-chip">' + esc(sv.name) + '</span>';
        }).join('') + '</span><span class="bf-for-edit">Change</span></button>';
      var n = String(b.message || '').trim().length;
      h += '<div class="bf-describe' + (b.errors.message ? ' is-bad' : '') + '">' +
        '<textarea id="bkMessage" data-book="message" rows="5" maxlength="2000" aria-label="Describe the job" placeholder="' +
          esc(remote ? 'What are you looking to build, and what must it do?' : 'What is wrong, and anything they should know?') + '">' +
          esc(b.message) + '</textarea>' +
        '<div class="bf-describe-foot">' + bookRing(n) +
          '<span class="bf-count" id="bkCount">' + (n >= 10 ? n + '/2000' : (10 - n) + ' more') + '</span></div>' +
      '</div>' + bookErr('message');
      if (b.photos.length) {
        h += '<div class="bf-photos">' + b.photos.map(function (p, i) {
          return '<span class="bf-thumb" style="--i:' + i + '"><img src="' + esc(p.url) + '" alt="" />' +
            '<button type="button" class="bf-thumb-x" data-bk-photo-x="' + i + '" aria-label="Remove photo">' + icon('i-close') + '</button></span>';
        }).join('') + '</div>';
      }
      if (b.photos.length < BOOK_PHOTO_MAX) {
        /* UPLOAD IS A LINK, as the owner drew it: the word, underlined, and an
           arrow tilted to point up and to the right. */
        h += '<label class="bf-upload"><input type="file" id="bkPhotos" accept="image/*" multiple hidden />' +
          '<span class="bf-upload-t">' + (b.photos.length ? 'Upload another' : 'Upload') + '</span>' +
          '<svg class="bf-upload-arrow" viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M12 19V5M5.5 11.5L12 5l6.5 6.5"/></svg>' +
          '<span class="bf-upload-h">' + (b.photos.length ? b.photos.length + ' of ' + BOOK_PHOTO_MAX : remote ? 'a screenshot, if it helps' : 'a photo, if it helps') + '</span></label>';
      }
      h += bookErr('photos');
    }

    if (step === 'where') {
      var stNow = bookState();
      var place = bookPlace();
      if (remote) {
        /* WHEN AN ONLINE JOB IS NEEDED BY, sent as the booking's preferredDate
           (the app's NEED_BY in request.tsx; keep the two in step). */
        h += '<span class="bf-label">When do you need it?</span><div class="bf-needs" role="radiogroup" aria-label="When do you need it?">' +
          BOOK_NEED_BY.map(function (n) {
            var on = b.needBy === n.key;
            return '<button type="button" class="bf-need' + (on ? ' is-on' : '') + '" role="radio" aria-checked="' + on + '" data-bk-need="' + n.key + '">' + esc(n.label) + '</button>';
          }).join('') + '</div>' +
          '<p class="hint bf-hint">You get a start code when your professional accepts.</p>';
        h += '<div class="bf-facts">' + bookFact('i-flag', stNow || 'Which state are you in?', !stNow || !!b.errors.state, 'state') + '</div>' + bookErr('state');
      } else if (typed) {
        h += bookPlaceForm(false);
      } else {
        h += '<div class="bf-addrs" role="radiogroup" aria-label="Address">' + saved.map(function (a, i) {
          var on = String(a.id) === String(b.addrId);
          var meta = [a.propertyType, bookOwnState(a)].filter(Boolean).join(' · ');
          return '<button type="button" class="ad-card' + (on ? ' is-on' : '') + '" role="radio" aria-checked="' + on + '" style="--i:' + Math.min(i, 5) + '" data-bk-addr="' + esc(a.id) + '">' +
            '<span class="ad-well">' + icon(addrGlyph(a.label)) + '</span>' +
            '<span class="ad-body"><span class="ad-label">' + esc(a.label || 'Address') + '</span>' +
              '<span class="ad-addr">' + esc(a.address) + '</span>' +
              (meta ? '<span class="ad-meta">' + esc(meta) + '</span>' : '') + '</span>' +
            '<span class="smark' + (on ? ' is-on' + (state.bookPicked === a.id ? '' : ' is-still') : '') + '" aria-hidden="true"></span></button>';
        }).join('') +
        (b.once ? '<button type="button" class="ad-card' + (b.addrId === 'once' ? ' is-on' : '') + '" role="radio" aria-checked="' + (b.addrId === 'once') + '" data-bk-addr="once">' +
            '<span class="ad-well">' + icon(addrGlyph(b.once.label)) + '</span><span class="ad-body"><span class="ad-label">' + esc(b.once.label || 'This booking only') + '</span>' +
            '<span class="ad-addr">' + esc(b.once.address) + '</span></span><span class="smark' + (b.addrId === 'once' ? ' is-on is-still' : '') + '" aria-hidden="true"></span></button>' : '') +
        (saved.length < 10 ? '<button type="button" class="bf-add" data-bk-go="place"><span class="bf-add-well">' + icon('i-plus') + '</span><span>Add address</span>' + icon('i-chev', 'bf-add-chev') + '</button>' : '') +
        '</div>' + (state.bookNote ? '<p class="hint bf-hint">' + esc(state.bookNote) + '</p>' : '') + bookErr('address');
        var own = bookOwnState(place);
        var needType = place && !place.propertyType;
        if (place && (!own || b.stateFix || b.errors.state || needType)) {
          h += '<div class="bf-facts">' +
            (!own || b.stateFix || b.errors.state ? bookFact('i-flag', stNow || 'Which state?', !stNow || !!b.errors.state, 'state') : '') +
            (needType ? bookFact('i-building', b.typeFix || 'What kind of building?', !b.typeFix, 'type') : '') + '</div>';
        }
        h += bookErr('state') + bookErr('propertyType');
      }

      if (!remote) {
        /* "I'm at this address now": the same opt-in as the app. `type=button`
           matters: inside #bookForm a bare button would submit it. */
        h += '<button type="button" class="duty at-here bf-here-now' + (b.atAddress ? ' is-on' : '') + '" ' +
          'data-action="at-here" role="switch" aria-checked="' + (b.atAddress ? 'true' : 'false') + '">' +
          '<span class="duty-body"><span class="duty-label">I am at this address now</span>' +
            '<span class="duty-hint">' + (b.atAddress ? "We'll use your location to show how far away your professional is."
              : 'Optional. Turn on for a live distance while your professional travels.') + '</span></span>' +
          '<span class="duty-switch"><span class="duty-knob"></span></span></button>';
      }

      h += '<span class="bf-label">Booking as</span>' +
        '<button type="button" class="bf-who" data-go="profile" aria-label="Booking as ' + esc(c.fullName || 'you') + '. Open Personal details">' +
          '<span class="bf-who-well">' + esc(initialsOf(c.fullName || c.email)) + '</span>' +
          '<span class="bf-who-body"><span class="bf-who-name">' + esc(c.fullName || 'Your name') + '</span>' +
            '<span class="bf-who-line">' + esc([localPhone(c.phone), c.email].filter(Boolean).join(' · ')) + '</span></span>' +
          icon('i-chev', 'bf-add-chev') + '</button>' + bookErr('contact');
    }

    if (step === 'place') h += bookPlaceForm(true);

    h += '</div>';
    var goLabel = step === 'place' ? 'Save address' : step === 'where' ? (state.booking ? 'Sending…' : 'Submit request')
      : 'Continue';
    h += '<div class="bf-foot"><button class="btn bf-go" type="submit"' + (state.booking || state.bookSaving ? ' disabled' : '') + '>' +
      esc(state.bookSaving ? 'Saving…' : goLabel) + '</button>' +
      (step === 'where' ? '<p class="bf-small">By booking you agree to be contacted about this request.</p>' : '') + '</div>';
    h += '</form>';
    return h;
  }

  /* ── #/profile: Personal details ─────────────────────────────────────────
     The app's app/(client)/details.tsx: the face, the name as it is typed and
     one quiet line; the three details as rows in one card, each with an icon
     well that lights while it has the cursor; the email's seal on its own row;
     Saved addresses as a card of its own; and Save on a band at the foot that
     slides up only once something has changed. The sections rise in turn. */
  function viewProfile() {
    var c = state.client || {};
    var addrs = c.addresses || [];
    var def = addrs.filter(function (a) { return a.isDefault; })[0] || addrs[0];
    var seal = !c.email ? ''
      : c.emailVerified
        ? '<span class="pf-seal">' + icon('i-tick') + 'Verified</span>'
        : '<span class="pf-seal is-off">Not verified</span>';
    function row(ic, id, label, attrs, value, trail) {
      return '<label class="pf-row" for="' + id + '">' +
        '<span class="pf-well">' + icon(ic) + '</span>' +
        '<span class="pf-row-b"><span class="pf-row-l">' + esc(label) + '</span>' +
          '<input class="pf-in" id="' + id + '" ' + attrs + ' value="' + esc(value || '') + '" />' +
          (trail ? '<span class="pf-trail-under">' + trail + '</span>' : '') +
        '</span>' +
        (trail ? '<span class="pf-trail">' + trail + '</span>' : '') +
      '</label>';
    }
    return subHead('Personal details') +
      '<div class="pf">' +
      '<div class="pf-hero" style="--i:0">' +
        P.profileFace({
          name: c.fullName || c.email || '',
          thumb: c.avatarThumbUrl || c.avatarUrl || null,
          full: c.avatarFullUrl || c.avatarUrl || null,
          preview: state.photoPreview,
          progress: state.uploading ? (state.photoProgress || 0) : null,
          verified: !!c.emailVerified, verifiedLabel: 'Email verified',
          editable: true,
        }) +
        '<div class="pf-name" id="pfHeroName">' + esc(c.fullName || 'Your name') + '</div>' +
        (c.createdAt ? '<div class="pf-since">Member since ' + esc(fmtMonthYear(c.createdAt)) + '</div>' : '') +
      '</div>' +
      '<form id="profileForm" class="pf-form" novalidate>' +
        '<div class="pf-sec" style="--i:1">' +
          '<div class="pf-title">Your details</div>' +
          '<div class="pf-card">' +
            row('i-person', 'pName', 'Full name',
              'maxlength="120" autocomplete="name" placeholder="e.g. Ada Okafor"', c.fullName) +
            row('i-phone', 'pPhone', 'Phone',
              'maxlength="20" inputmode="tel" autocomplete="tel" placeholder="0810 000 0000"', localPhone(c.phone) || c.phone) +
            row('i-mail', 'pEmail', 'Email',
              'type="email" maxlength="200" autocomplete="email" placeholder="you@example.com"', c.email, seal) +
          '</div>' +
          '<p class="pf-foot">Your professional sees your photo and calls this number.</p>' +
        '</div>' +
        '<div class="pf-sec" style="--i:2">' +
          '<div class="pf-title">Places</div>' +
          '<button type="button" class="pf-card pf-place" data-go="addresses">' +
            '<span class="pf-well">' + icon('i-pin') + '</span>' +
            '<span class="pf-row-b"><span class="pf-place-t">Saved addresses</span>' +
              '<span class="pf-place-l">' + esc(def
                ? (def.label ? def.label + ' · ' : '') + def.address
                : 'Add a place to book faster') + '</span></span>' +
            (addrs.length > 1 ? '<span class="pf-count">+' + (addrs.length - 1) + '</span>' : '') +
            icon('i-chev', 'pf-chev') +
          '</button>' +
        '</div>' +
        '<div class="bk-bar pf-bar"><button class="btn" type="submit">Save changes</button></div>' +
      '</form>' +
      '</div>';
  }

  // ── Addresses ────────────────────────────────────────────────────────────
  /* ── Saved addresses ─────────────────────────────────────────────────────
   * The app's screen (app/(client)/addresses.tsx), in the store's and the
   * service picker's language: tap an address and the gold mark fills, which
   * makes it the one used first when booking; hold one (or right-click it)
   * to remove it; Add floats on a glass band at the foot and opens a sheet
   * where the label is one tap. The cards rise in one after another. */
  function addrGlyph(label) {
    var l = String(label || '').toLowerCase();
    if (/home|house|flat|apartment/.test(l)) return 'i-home';
    if (/office|work|hq/.test(l)) return 'i-jobs';
    if (/shop|store|market/.test(l)) return 'i-bag';
    return 'i-pin';
  }
  function viewAddresses() {
    var list = (state.client && state.client.addresses) || [];
    // The server refuses an eleventh (clientController addAddress); this only
    // says so before the press. Not a service cap: those come from EBUBasket.
    var addrLimit = 10;
    var h = subHead('Saved addresses');

    if (list.length) {
      h += '<p class="hint ad-lead">Tap an address to use it first when you book.</p>' +
        '<div class="ad-list">' + list.map(function (a, i) {
          var meta = [a.propertyType, a.state].filter(Boolean).join(' · ');
          return '<button type="button" class="ad-card' + (a.isDefault ? ' is-on' : '') + '" role="radio" ' +
              'aria-checked="' + (a.isDefault ? 'true' : 'false') + '" style="--i:' + Math.min(i, 5) + '" ' +
              'data-addr-default="' + esc(a.id) + '" data-addr-hold="' + esc(a.id) + '">' +
            '<span class="ad-well">' + icon(addrGlyph(a.label)) + '</span>' +
            '<span class="ad-body">' +
              '<span class="ad-label">' + esc(a.label || 'Address') + '</span>' +
              '<span class="ad-addr">' + esc(a.address) + '</span>' +
              (meta ? '<span class="ad-meta">' + esc(meta) + '</span>' : '') +
              (a.isDefault ? '<span class="ad-first">Used first when you book</span>' : '') +
            '</span>' +
            '<span class="smark' + (a.isDefault ? ' is-on' : '') + '" aria-hidden="true"></span>' +
          '</button>';
        }).join('') + '</div>' +
        '<p class="hint ad-hint">Hold an address to remove it.</p>';
    } else {
      h += '<div class="empty ad-empty">' +
        '<span class="ad-empty-well">' + icon('i-pin') + '</span>' +
        '<div class="empty-title">Nothing saved yet</div>' +
        '<p class="empty-text">Save home, office or a shop. The booking form then fills itself in one tap.</p>' +
      '</div>';
    }

    var full = list.length >= addrLimit;
    h += '<div class="ad-band">' +
      '<span class="ad-count">' + (full ? 'All ' + addrLimit + ' saved. Remove one to add another.'
        : list.length ? list.length + ' of ' + addrLimit + ' saved' : 'Save your first address') + '</span>' +
      '<button type="button" class="ad-add" data-addr-new' + (full ? ' disabled' : '') + '>' +
        icon('i-plus') + '<span>Add</span></button>' +
    '</div>';
    return h;
  }

  /* The add sheet: on the body, so a re-render under it never wipes a
     half-typed address. Springs up; Escape, the shade or Cancel close it. */
  function openAddressSheet() {
    if (document.querySelector('.ad-sheet-wrap')) return;
    var count = ((state.client && state.client.addresses) || []).length;
    var first = count === 0;
    var root = document.createElement('div');
    root.className = 'ad-sheet-wrap';
    root.innerHTML =
      '<div class="ad-shade" data-ad-close></div>' +
      '<form class="ad-sheet" role="dialog" aria-modal="true" aria-label="Add an address" novalidate>' +
        '<span class="ad-grab" aria-hidden="true"></span>' +
        '<div class="ad-sheet-title">Add an address</div>' +
        '<div class="ad-chips" role="radiogroup" aria-label="Label">' +
          ['Home', 'Office', 'Shop'].map(function (q) {
            return '<button type="button" class="ad-chip" role="radio" aria-checked="false" data-ad-chip="' + q + '">' +
              icon(addrGlyph(q)) + '<span>' + q + '</span></button>';
          }).join('') +
        '</div>' +
        '<label class="field-label" for="aLabel">Label <span class="auth-optional">(optional)</span></label>' +
        '<input class="field" id="aLabel" maxlength="40" placeholder="Home, Office, Shop…" autocomplete="off" />' +
        '<label class="field-label" for="aLine" style="margin-top:14px">Address</label>' +
        '<textarea class="field ad-line" id="aLine" maxlength="300" rows="2" placeholder="Plot 23, Mbaise Road, New Owerri"></textarea>' +
        '<label class="field-label" for="aState" style="margin-top:14px">State <span class="auth-optional">(optional)</span></label>' +
        '<input class="field" id="aState" maxlength="60" placeholder="Imo" />' +
        (first ? '' :
          '<button type="button" class="ad-default" role="checkbox" aria-checked="false" data-ad-default>' +
            '<span>Use it first when I book</span><span class="smark" aria-hidden="true"></span></button>') +
        '<p class="ad-err" role="alert" hidden></p>' +
        '<button class="btn" type="submit" style="margin-top:16px">Save address</button>' +
        '<button class="btn btn-quiet" type="button" data-ad-close style="margin-top:8px">Cancel</button>' +
      '</form>';
    document.body.appendChild(root);
    var form = root.querySelector('.ad-sheet');
    var label = root.querySelector('#aLabel');
    var isDefault = first;
    var close = function () {
      document.removeEventListener('keydown', onKey);
      root.classList.add('is-out');
      setTimeout(function () { if (root.parentNode) root.parentNode.removeChild(root); }, 220);
    };
    var onKey = function (e) { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    var syncChips = function () {
      root.querySelectorAll('[data-ad-chip]').forEach(function (c) {
        var on = label.value.trim().toLowerCase() === c.getAttribute('data-ad-chip').toLowerCase();
        c.classList.toggle('is-on', on);
        c.setAttribute('aria-checked', on ? 'true' : 'false');
      });
    };
    label.addEventListener('input', syncChips);
    root.addEventListener('click', function (e) {
      if (e.target.closest('[data-ad-close]')) { close(); return; }
      var chip = e.target.closest('[data-ad-chip]');
      if (chip) {
        var q = chip.getAttribute('data-ad-chip');
        label.value = label.value.trim().toLowerCase() === q.toLowerCase() ? '' : q;
        syncChips();
        return;
      }
      var d = e.target.closest('[data-ad-default]');
      if (d) {
        isDefault = !isDefault;
        d.setAttribute('aria-checked', isDefault ? 'true' : 'false');
        d.querySelector('.smark').classList.toggle('is-on', isDefault);
      }
    });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var err = root.querySelector('.ad-err');
      var line = root.querySelector('#aLine').value.trim();
      if (line.length < 5) { err.textContent = 'Enter the address: the street and the area.'; err.hidden = false; return; }
      err.hidden = true;
      var btn = form.querySelector('button[type="submit"]');
      P.btnState(btn, 'working', { working: 'Saving' });
      api('POST', CLIENT + '/addresses', {
        label: label.value.trim(),
        address: line,
        state: root.querySelector('#aState').value.trim(),
        isDefault: isDefault,
      }).then(function (d) {
        if (d && d.data) state.client.addresses = d.data;
        P.btnState(btn, 'done', { done: 'Saved' });
        setTimeout(function () { close(); render(); }, 320);
      }).catch(function (x) {
        err.textContent = x.message || 'Could not save that address.';
        err.hidden = false;
        P.btnState(btn, 'failed');
      });
    });
    setTimeout(function () { root.querySelector('#aLine').focus({ preventScroll: true }); }, 280);
  }

  // ── Notifications ────────────────────────────────────────────────────────
  function viewNotifications() {
    var p = (state.client && state.client.notificationPrefs) || {};
    return subHead('Notifications', 'Choose what EBUTECH tells you about') +
      '<div class="group"><div class="group-body">' +
        prefRow('jobUpdates', 'Booking updates',
                'When your professional is assigned, on the way and at your door',
                p.jobUpdates !== false, 'i-bell') +
        prefRow('payments', 'Payments',
                'When payment is requested and when it has been confirmed',
                p.payments !== false, 'i-receipt') +
        prefRow('offers', 'Offers and news',
                'Occasional news from EBUTECH. Off unless you turn it on.',
                !!p.offers, 'i-gift') +
      '</div></div>' +
      '<p class="hint" style="text-align:center;padding:0 10px">' +
        'Some messages always reach you: a cancelled booking, and anything about ' +
        'the safety of a job. Email and SMS are not affected by these switches.</p>';
  }

  /* `ic` is not decoration. All three rows drew i-bell, so a column of three
     identical glyphs sat next to three different sentences and did none of the
     work an icon is there for — you could not tell the rows apart without
     reading them. */
  function prefRow(key, label, hint, on, ic) {
    return '<label class="row" style="cursor:pointer">' +
      '<span class="row-icon">' + icon(ic || 'i-bell') + '</span>' +
      '<span class="row-body"><span class="row-label">' + esc(label) + '</span>' +
      '<span class="row-hint" style="white-space:normal">' + esc(hint) + '</span></span>' +
      '<span class="switch">' +
        '<input type="checkbox" data-pref="' + esc(key) + '"' + (on ? ' checked' : '') + ' />' +
        '<span class="switch-track"><span class="switch-thumb"></span></span>' +
      '</span>' +
    '</label>';
  }

  /* ── Settings ─────────────────────────────────────────────────────────────
   *
   * Everything that CHANGES how the account behaves, in one place, mirroring
   * app/(client)/settings.tsx row for row. A row belongs here if changing it
   * changes what the product does; it belongs on the account if it is simply
   * a fact about the person.
   */
  /* ── Settings ─────────────────────────────────────────────────────────────
   *
   * A LIST OF DOORS, AND NOTHING ELSE. This screen previously held the doors
   * AND their contents: three switches, a paragraph about how payment works,
   * a second paragraph about Home, and every legal document — all open at
   * once, stacked down one scroll. Nothing was findable because everything was
   * already there, which is the same failure the account itself had, one level
   * down.
   *
   * Every settings screen anybody already uses works the other way: a short
   * column of labelled rows, each opening a screen that holds one subject.
   * That is what makes a setting findable in an app you have never opened —
   * you scan five words, not five paragraphs.
   *
   * NO HINTS UNDER THE LABELS. Five rows that each say plainly what they are
   * do not need explaining, and a second line under every one turns a list you
   * scan into a page you read.
   */
  function viewSettings() {
    /* Appearance first, as in the app's Settings: it is the one setting you
       see take effect the moment you touch it. */
    return subHead('Settings') + P.themePicker() + group('', [
      rowBtn('i-key', 'Sign-in and security', '', 'data-go="security"'),
      rowBtn('i-bell', 'Notification settings', '', 'data-go="notifications"'),
      rowBtn('i-home', 'Homepage settings', '', 'data-go="home-settings"'),
      // The payment PIN is EBUPAY's: the row only where EBUPAY is open.
      (payAccess().ebupay ? rowBtn('i-wallet', 'Payment settings', '', 'data-go="payment-settings"') : ''),
      rowBtn('i-doc', 'Terms and legal notices', '', 'data-go="legal"'),
    ]);
  }

  /* ── Homepage settings ────────────────────────────────────────────────────
   *
   * NO PREVIEW THUMBNAILS. Each switch briefly carried a miniature of the Home
   * section it controls — an icon block, a gold eyebrow and grey bars standing
   * in for the content. The intent was that you would choose by looking rather
   * than by remembering. What it produced was three abstract boxes of
   * rectangles that had to be DECODED before they explained anything, and a
   * reader who has to work out what a picture means is worse off than one
   * reading three plain words. A label and one line of plain English do it.
   */
  function viewHomeSettings() {
    var hp = getHomePrefs();
    return subHead('Homepage settings', '', 'settings') +
      '<p class="hint sec-hint">Choose what shows on your Home screen.</p>' +
      '<div class="group"><div class="group-body">' +
      HOME_PREF_LABELS.map(function (p) {
        return '<label class="row" style="cursor:pointer">' +
          '<span class="row-icon">' + icon(p.ic) + '</span>' +
          '<span class="row-body"><span class="row-label">' + esc(p.label) + '</span></span>' +
          '<span class="switch">' +
            '<input type="checkbox" data-home-pref="' + esc(p.key) + '"' +
              (hp[p.key] ? ' checked' : '') + ' />' +
            '<span class="switch-track"><span class="switch-thumb"></span></span>' +
          '</span>' +
        '</label>';
      }).join('') +
      '</div></div>' +
      '<p class="hint sec-hint">Searching, booking a service and the category grid always show.</p>';
  }

  /* ── Payment settings ─────────────────────────────────────────────────────
   *
   * THE PIN, NOT A DOOR TO THE WALLET. This was one row that pushed to the
   * EBUPAY tab — which is already a tab, permanently in the bar, so the row
   * was a second way to reach a destination one tap away and this screen had
   * nothing of its own on it.
   *
   * What belongs here is the thing you SET about paying: the 4-digit PIN that
   * authorises a payment from your EBUPAY balance. It is the one control that
   * stands between somebody holding an unlocked phone and the money in it.
   */
  function viewPaymentSettings() {
    if (!payAccess().ebupay) {
      return subHead('Payment settings', '', 'settings') +
        '<p class="hint" style="padding:0 var(--sp-wrap-x)">EBUPAY is not open on your account yet, so there is no payment PIN to set. ' +
        'Card and bank transfer need no PIN.</p>';
    }
    var w = state.wallet || {};
    var hasPin = !!w.hasPin;
    return subHead('Payment settings', '', 'settings') +
      '<div class="group"><div class="group-body">' +
        '<button class="row" data-pin-set>' +
          '<span class="row-icon">' + icon('i-key') + '</span>' +
          '<span class="row-body"><span class="row-label">' +
            (hasPin ? 'Change your payment PIN' : 'Create a payment PIN') + '</span>' +
          '<span class="row-hint" style="white-space:normal">' +
            (hasPin
              ? 'Asked for every payment from your EBUPAY balance'
              : 'Four digits, asked for every payment from your balance') +
          '</span></span>' +
          (hasPin ? '' : '<span class="tag is-accent">Set up</span>') +
          '<span class="row-chev">' + icon('i-chev') + '</span>' +
        '</button>' +
        /* FORGOT IT. Only offered once a PIN exists: a row that emails a
           "change your PIN" link to somebody who has never made one is a row
           that does nothing, and the endpoint behind it answers the same either
           way on purpose, so the screen has to be the honest one. */
        (hasPin
          ? '<button class="row" data-pin-forgot>' +
              '<span class="row-icon">' + icon('i-mail') + '</span>' +
              '<span class="row-body"><span class="row-label">Forgot your PIN?</span>' +
              '<span class="row-hint" style="white-space:normal">We email you a link to set a new one</span></span>' +
              '<span class="row-chev">' + icon('i-chev') + '</span>' +
            '</button>'
          : '') +
      '</div></div>' +
      '<p class="hint sec-hint">Card and bank transfer need no PIN. Your bank asks for its own.</p>';
  }

  /* The documents are whatever /api/app-config lists — never a hardcoded path
     (rule 1). They open in a new tab, so the account survives reading them. */
  function viewLegal() {
    var docs = (state.config || {}).legal || [];
    return subHead('Terms and legal notices', '', 'settings') +
      (docs.length
        ? group('', docs.map(function (d) { return rowExt('i-doc', d.title, '', d.url); }))
        : '<p class="hint sec-hint">Could not load the documents. Please try again.</p>');
  }

  /* ── EBUTECH Support ───────────────────────────────────────────────────────
   *
   * Customer care became EBUTECH Support (docs/SUPPORT-PLAN.md), the app's
   * screens one for one (app/(client)/support):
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
  var SUPPORT = CLIENT + '/support';
  /* The support chat scrolls the PAGE (its composer is sticky), not a pane
     like EBUCHAT's, so it has its own way to the newest message. */
  function supScrollEnd() {
    requestAnimationFrame(function () { window.scrollTo(0, document.documentElement.scrollHeight); });
  }
  var SUP_TOPICS = [
    { key: 'orders', title: 'Orders and delivery', icon: 'i-box' },
    { key: 'payments', title: 'Payments and EBUPAY', icon: 'i-wallet' },
    { key: 'bookings', title: 'Bookings and services', icon: 'i-calendar' },
    { key: 'account', title: 'Account and security', icon: 'i-person' },
    { key: 'safety', title: 'Safety', icon: 'i-shield' },
  ];
  var SUP_WELCOME_CHIPS = ['Where is my order?', 'How do I pay?', 'How do I book a professional?', 'Ask a team member'];

  /* utils/supportKnowledge.searchArticles, word for word in ES5. */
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
     SupportHome does the same). Moving between the Help Center, a topic and a
     chat does not show it again; only arriving from elsewhere does. */
  var SUPPORT_HOLD_MS = 2000;
  function supportEntering() { state.support.entering = Date.now(); }

  function loadSupportMeta() {
    return api('GET', '/api/support/meta').then(function (d) { state.support.meta = (d && d.data) || null; }).catch(function () {});
  }
  function loadSupportArticles() {
    if (state.support.articles) return Promise.resolve();
    return api('GET', '/api/support/articles?audience=client')
      .then(function (d) { state.support.articles = (d && d.data) || []; state.support.articlesError = null; })
      .catch(function (err) { state.support.articlesError = err.message; });
  }
  function loadSupportConvs() {
    return api('GET', SUPPORT + '/conversations')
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
    return api('GET', SUPPORT + '/conversations/' + encodeURIComponent(id) + '/messages' + (last ? '?after=' + encodeURIComponent(last) : ''))
      .then(function (d) {
        var data = (d && d.data) || {};
        var msgs = cur ? cur.messages.concat(data.messages || []) : (data.messages || []);
        state.support.chat = { id: id, conversation: data.conversation, messages: msgs };
        state.support.chatError = null;
        if (data.conversation && data.conversation.unread) {
          api('POST', SUPPORT + '/conversations/' + encodeURIComponent(id) + '/read').catch(function () {});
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
  function supContextCandidate() {
    var orders = (state.shop && state.shop.orders) || [];
    var bookings = state.bookings || [];
    var o = orders[0], b = bookings[0];
    var pick = null;
    if (o && (!b || new Date(o.createdAt || 0) >= new Date(b.createdAt || 0))) {
      pick = { kind: 'order', ref: o.number, title: (o.items && o.items[0] && o.items[0].name) || 'Your order',
        status: (ORDER_WORDS[o.status] && ORDER_WORDS[o.status].tag) || '' };
    } else if (b) {
      pick = { kind: 'booking', ref: b.code || b.trackingCode, title: b.serviceName || (b.specificService && b.specificService.name) || 'Your booking', status: '' };
    }
    return pick && pick.ref ? pick : null;
  }

  function viewSupport() {
    var s = state.support;
    var c = state.client || {};
    var first = String(c.fullName || '').trim().split(/\s+/)[0];
    var meta = s.meta || {};
    var open = (s.convs || []).filter(function (x) { return x.status === 'open'; });
    var latest = (s.convs || [])[0] || null;
    var ctx = supContextCandidate();
    var h = subHead('EBUTECH Support', '', 'account');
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
        return '<button class="spt-tile' + (t.key === 'safety' ? ' is-wide' : '') + '" data-sup-open-topic="' + esc(t.key) + '">' +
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
    var first = String((state.client || {}).fullName || '').trim().split(/\s+/)[0];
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
    // The gold tick: whoever is answering, it is EBUTECH.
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
      ? api('POST', SUPPORT + '/conversations', { body: body, clientMsgId: cmid, topic: s.draftTopic || undefined, context: s.draftContext || undefined })
      : api('POST', SUPPORT + '/conversations/' + encodeURIComponent(id) + '/messages', { body: body, clientMsgId: cmid });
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

  /* A press on a Browse tile makes its liquid surge (.play, portal.css). On
     pointerdown, not click: the click opens the category at once, and the
     surge is the press being felt, as on the app. */
  viewEl.addEventListener('pointerdown', function (e) {
    var tile = e.target.closest && e.target.closest('.cat');
    var bead = tile && tile.querySelector('.bead');
    if (!bead) return;
    bead.classList.remove('play'); void bead.offsetWidth; bead.classList.add('play');
    clearTimeout(bead._play);
    bead._play = setTimeout(function () { bead.classList.remove('play'); }, 1100);
  });

  /* THE BEADS MOVE ONLY WHILE THEY CAN BE SEEN: off screen, the grid takes
     `.is-still` and every animation in it pauses (a hidden tab already
     pauses them in the browser). */
  var beadWatch = null;
  function watchBeads() {
    if (beadWatch) { beadWatch.disconnect(); beadWatch = null; }
    var grid = viewEl.querySelector('.cats');
    if (!grid || typeof IntersectionObserver !== 'function') return;
    beadWatch = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { en.target.classList.toggle('is-still', !en.isIntersecting); });
    });
    beadWatch.observe(grid);
  }

  viewEl.addEventListener('click', function (e) {
    var t = e.target.closest('[data-sup-chat], [data-sup-chip], [data-sup-ctx], [data-sup-human], [data-sup-ask], [data-sup-open-topic]');
    if (!t) return;
    var s = state.support;
    if (t.dataset.supOpenTopic) { if (!s.articles) s.articlesError = null; go('support-topic', t.dataset.supOpenTopic); return; }
    if (t.dataset.supChip) { supSend(t.dataset.supChip); return; }
    if (t.dataset.supHuman) {
      var id = state.param;
      api('POST', SUPPORT + '/conversations/' + encodeURIComponent(id) + '/human')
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
      if (t.dataset.supChat === 'new') { s.draftContext = null; s.draftTopic = t.dataset.supTopic ? ({ orders: 'shop', payments: 'payment', bookings: 'booking', account: 'account', safety: 'safety' })[t.dataset.supTopic] : null; }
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
  /* Personal details: the hero name follows the field, and the Save band
     slides up only while the form differs from the account. */
  viewEl.addEventListener('input', function (e) {
    var f = e.target && e.target.closest && e.target.closest('#profileForm');
    if (!f) return;
    var c = state.client || {};
    var v = function (id) { return (f.querySelector(id).value || '').trim(); };
    var digits = function (x) { return String(x || '').replace(/\D/g, '').slice(-10); };
    var dirty = v('#pName') !== (c.fullName || '').trim()
      || digits(v('#pPhone')) !== digits(c.phone)
      || v('#pEmail').toLowerCase() !== String(c.email || '').toLowerCase();
    f.classList.toggle('is-dirty', dirty);
    var hn = document.getElementById('pfHeroName');
    if (hn && e.target.id === 'pName') hn.textContent = v('#pName') || c.fullName || 'Your name';
  });
  viewEl.addEventListener('input', function (e) {
    if (e.target.id === 'supQ') { state.support.q = e.target.value; paintSupportResults(); }
  });


  /* ── EBUPAY ───────────────────────────────────────────────────────────────
   *
   * EBUPAY IS NOT BUILT. There is no balance, no top-up and no server behind
   * either, and this screen says so in its first line rather than pretending
   * otherwise with a ₦0.00 — which reads as a bug or, worse, as money somebody
   * has lost.
   *
   * THREE ELEMENTS, AND THAT IS THE WHOLE SCREEN. It briefly carried three
   * feature steps, a paragraph on how to pay today, and a payment-safety note.
   * All of it was true and none of it had been built, so it read as a brochure
   * for a product that does not exist — the tone every unfinished feature
   * reaches for and nobody believes. What it says now is what is actually
   * known: it is coming, it is called EBUPAY, and here is the screen that
   * takes money today. The top bar is hidden here too (see portal.css), so
   * there is nothing else on the page at all.
   *
   * The button is not decoration: somebody who opened this tab because they
   * owe money on a job needs the screen that TAKES the money, and a tab that
   * dead-ends is the one thing this must never be.
   *
   * When EBUPAY is real this becomes the balance, the top-up button and the
   * ledger. The route, the tab and the icon are already here for it.
   */
  /* ── EBUPAY, the wallet ───────────────────────────────────────────────────
   *
   * A PHANTOM-SHAPED SCREEN IN EBUTECH'S OWN LANGUAGE. What the crypto wallets
   * get right, and what is borrowed here, is the ORDER: the number first and
   * enormous, the two things you can do with it directly under your thumb, and
   * the history below the fold. Nothing else competes — no cards, no
   * dashboard, no six-tile grid of features.
   *
   * What is NOT borrowed is the styling. Phantom is a purple gradient full of
   * rounded glass; this is the same shape in the flat, square, gold-on-black
   * system every other EBUTECH screen is drawn in, so it reads as part of the
   * product rather than as a wallet somebody bolted on.
   *
   * THE BALANCE IS SERVER-COMPUTED AND NEVER GUESSED. It comes from
   * GET /api/client/wallet, which reads the wallet the ledger re-derives. This
   * screen never adds or subtracts anything — the one place a client's money is
   * arithmetic'd is utils/wallet.js on the server.
   */
  function viewEbupay() {
    /* EBUPAY IS A PILOT. Somebody it is not open to reaches this only by an
       old link or notification: say what it is, and that the card works. */
    if (!payAccess().ebupay) {
      return '<div class="wal-head">' +
        '<span class="eyebrow">EBUPAY</span>' +
        '<div class="wal-amount">Not open yet</div>' +
        '<p class="hint" style="margin-top:8px">EBUPAY is not open on your account yet. ' +
          'You can pay for bookings and orders by card as usual.</p>' +
      '</div>' +
      '<div style="padding:0 var(--sp-wrap-x);margin-top:18px"><button type="button" class="btn" data-go="home">Back to Home</button></div>';
    }
    var w = state.wallet;
    var entries = state.walletEntries || [];

    // Before the first response. A wallet screen that flashes ₦0.00 and then
    // corrects itself has told somebody their money is gone, for one frame.
    if (!w) {
      return '<div class="wal-head">' +
        '<span class="eyebrow">EBUPAY</span>' +
        '<div class="wal-amount is-loading">&nbsp;</div>' +
      '</div><div class="rule is-strong"></div>' +
        '<div class="skeleton skeleton-card"></div>';
    }

    var h = '<div class="wal-head">' +
      '<span class="eyebrow">EBUPAY balance</span>' +
      '<div class="wal-amount">' + esc(naira(w.balance)) + '</div>' +
      (w.status !== 'active'
        ? '<span class="tag">On hold</span>'
        : '<div class="wal-sub">Available to spend on any EBUTECH job</div>') +
    '</div>';

    /* THE TWO ACTIONS, side by side and identically weighted. Funding is the
       gold one because it is the thing a new wallet needs; paying is reached
       from the booking that is being paid for, which is where somebody is when
       they decide to. */
    /* Gold only while money CAN be added: paused (Paystack switched off),
       it is the quiet one and says why when tapped. */
    var fundPaused = (state.wallet && state.wallet.topUpOpen === false) || !payAccess().topUp;
    h += '<div class="wal-actions">' +
      '<button class="wal-act' + (fundPaused ? '' : ' is-primary') + '" data-fund' +
        (fundPaused ? ' aria-label="Adding money is paused"' : '') + '>' +
        icon('i-plus') + '<span>Add money</span>' +
      '</button>' +
      '<button class="wal-act" data-go="pay">' +
        icon('i-receipt') + '<span>Pay a job</span>' +
      '</button>' +
    '</div>';

    if (!w.hasPin) {
      h += '<button class="row row-prompt" data-pin-set>' +
        '<span class="row-icon row-icon-gold">' + icon('i-key') + '</span>' +
        '<span class="row-body"><span class="row-label">Create your payment PIN</span>' +
        '<span class="row-hint" style="white-space:normal">Four digits, asked for every ' +
        'payment from your balance</span></span>' +
        '<span class="row-chev">' + icon('i-chev') + '</span>' +
      '</button>';
    }

    h += '<div class="rule is-strong"></div>';

    /* THE HISTORY. Every movement, signed, with a running balance — which is
       what makes a ledger answer "where did my ₦5,000 go" rather than merely
       showing a number that changed. */
    /* RECENT ACTIVITY IS NOT A HISTORY, and this link is the difference. "How
       much did I spend in August" and "find PSK-…" are unanswerable from a
       strip of the newest rows; the full ledger is one tap away rather than
       absent. */
    h += '<div class="sec sec-row"><span class="eyebrow">Recent activity</span>' +
      (entries.length
        ? '<button class="sec-more" data-go="wallet-history">See all</button>'
        : '') +
    '</div>';
    if (!entries.length) {
      h += '<div class="empty"><p class="hint" style="text-align:center;padding:8px 18px 24px">' +
        'Nothing yet. Money you add and jobs you pay for will show here.</p></div>';
    } else {
      /* ONE ROW RENDERER, shared with the history screen. A row here and the
         same row there drifting apart is how "Payment refused" ends up saying
         "Job paid" on one of the two — and these rows now OPEN, because what a
         row can say is that a number changed, while what somebody sends to
         support is the reference, the balance either side of it and the reason
         it was refused. */
      h += entries.map(walletRow).join('');
    }

    return h;
  }

  /* ── Pay a job ────────────────────────────────────────────────────────────
   *
   * "Pay a job" used to be a shortcut into Bookings, which is the whole list —
   * every job this client has ever had, most of them paid and closed, with the
   * one they came here to settle somewhere in it. This screen is only the ones
   * money is owed on.
   *
   * A ROW OPENS THE BOOKING; it does not pay from here. Two reasons, and the
   * second is the important one: the booking screen carries the price
   * breakdown, so nobody pays a figure they have not seen what is behind, and
   * it is the ONE place a payment is initiated — a second Pay button on a
   * second screen is a second thing to keep in step with the server.
   */
  function viewPay() {
    var all = state.bookings || [];
    var w = state.wallet;
    var owed = all.filter(function (b) { return b.stage === 'awaiting_payment'; });

    var h = subHead('Pay a job', 'Bookings waiting on payment', payAccess().ebupay ? 'ebupay' : 'home');

    // The balance, quietly, because it is the question every row raises.
    // Only where EBUPAY is open (payAccess).
    if (payAccess().ebupay) {
      h += '<div class="pay-bal">' +
        '<span class="lbl">' + icon('i-wallet', 'inline-ic') + ' EBUPAY balance</span>' +
        '<span class="val">' + (w ? esc(naira(w.balance)) : '<span class="dim">…</span>') + '</span>' +
      '</div>';
    }

    if (!state.bookings) {
      return h + '<div class="skeleton skeleton-card"></div>';
    }
    if (!owed.length) {
      return h + '<div class="empty">' +
        '<p class="hint" style="text-align:center;padding:18px">Nothing to pay right now. ' +
        'A booking appears here once your professional has finished and sent the bill.</p>' +
        '<button class="btn btn-quiet" data-go="bookings">All bookings</button>' +
      '</div>';
    }

    h += owed.map(function (b) {
      var amt = Number(b.amount) || 0;
      /* COVERED, on the row. Somebody with four unpaid jobs and ₦12,000 wants
         to know which of them they can settle now without opening each one. */
      var covered = w && amt && Number(w.balance || 0) >= amt;
      return '<button class="row" data-booking="' + esc(b.code) + '">' +
        '<span class="row-icon row-icon-gold">' + icon('i-receipt') + '</span>' +
        '<span class="row-body">' +
          '<span class="row-label">' + esc(serviceName(b)) + '</span>' +
          '<span class="row-hint">' + esc(b.code) +
            (covered ? ' · EBUPAY covers this' : '') + '</span>' +
        '</span>' +
        (amt ? '<span class="row-value amt">' + esc(naira(amt)) + '</span>' : '') +
        '<span class="row-chev">' + icon('i-chev') + '</span>' +
      '</button>';
    }).join('');

    return h;
  }

  /* ── THE WHOLE LEDGER ────────────────────────────────────────────────────
   *
   * Recent activity is not a history. "How much did I spend in August",
   * "where did that ₦20,000 go", "show me the one that failed" and
   * "find PSK-…" are all unanswerable from a strip of the newest rows, and a
   * client with two years of EBUPAY use could not reach their own eleventh
   * page. A balance nobody can audit is a balance people stop trusting, and
   * this holds real money.
   *
   * SAME SHAPE AS THE APP'S wallet-history screen, deliberately: the window
   * chips, the kind segments, the search, the totals, the receipt one tap
   * away. Somebody who checks their wallet on a phone and again on a laptop
   * must not have to learn it twice.
   */
  var WAL_PERIODS = [
    ['all', 'All'], ['today', 'Today'], ['week', 'This week'],
    ['month', 'This month'], ['last-month', 'Last month'], ['year', 'This year'],
  ];
  var WAL_KINDS = [
    ['all', 'Everything'], ['topup', 'Money in'],
    ['payment', 'Jobs paid'], ['refund', 'Refunds'],
  ];

  function viewWalletHistory() {
    var f = state.walletFilter || (state.walletFilter = { period: 'all', kind: 'all', q: '' });
    var rows = state.walletHistory;
    var sum = state.walletSummary;

    /* THE ACCOUNT'S OWN HEADER, not the worker portal's. `wmast` is scoped to
       the worker panel and carries its padding there, so on this side the
       title and the back arrow sat flush against the edge of the screen. */
    var h = '<div class="detail-head">' +
      '<button class="icon-btn" data-go="ebupay" aria-label="Back">' +
        icon('i-back') + '</button>' +
      '<div><div class="h1">History</div>' +
        '<div class="small faint">Every movement on your EBUPAY balance</div></div>' +
    '</div>';

    h += '<div class="wal-filters">' +
      '<div class="wal-search">' + icon('i-search') +
        '<input id="walQ" type="search" inputmode="search" autocomplete="off" ' +
          'placeholder="Find a reference or a job code" value="' + esc(f.q || '') + '" />' +
      '</div>' +
      '<div class="wal-chips">' +
        WAL_PERIODS.map(function (p) {
          return '<button class="wal-chip' + (f.period === p[0] ? ' is-on' : '') +
            '" data-wal-period="' + p[0] + '">' + esc(p[1]) + '</button>';
        }).join('') +
      '</div>' +
      '<div class="seg wal-seg">' +
        WAL_KINDS.map(function (k) {
          return '<button class="seg-btn' + (f.kind === k[0] ? ' is-on' : '') +
            '" data-wal-kind="' + k[0] + '">' + esc(k[1]) + '</button>';
        }).join('') +
      '</div>' +
    '</div>';

    /* THE TOTALS FOR THE WINDOW, when the window is one the server summarises.
       The BALANCE is deliberately not in this block: it is a now figure, not a
       figure for August, and putting it beside two window totals is how it
       gets read as one. */
    if (sum) {
      h += '<div class="wal-totals">' +
        '<div class="wal-total"><span class="eyebrow is-sm">Added</span>' +
          '<span class="wal-total-n is-in">' + esc(naira(sum.funded)) + '</span></div>' +
        '<div class="wal-total"><span class="eyebrow is-sm">Spent</span>' +
          '<span class="wal-total-n">' + esc(naira(sum.spent)) + '</span></div>' +
        (sum.refunded > 0
          ? '<div class="wal-total"><span class="eyebrow is-sm">Refunded</span>' +
            '<span class="wal-total-n is-in">' + esc(naira(sum.refunded)) + '</span></div>'
          : '') +
        /* COUNTED, NEVER SUMMED. A refused payment moved no money, so putting
           it in "spent" would make the totals disagree with the balance — but
           hiding it loses the answer to "I tried three times and it would not
           go through", which is what people ring about. */
        (sum.failed > 0
          ? '<div class="wal-total"><span class="eyebrow is-sm">Refused</span>' +
            '<span class="wal-total-n is-quiet">' + esc(String(sum.failed)) +
            (sum.failed === 1 ? ' attempt' : ' attempts') + '</span></div>'
          : '') +
      '</div>';
    }

    h += '<div class="rule"></div>';
    /* THE LIST IN ITS OWN CONTAINER. render() replaces #view wholesale, which
       on every keystroke would blow away the search field and the caret in
       it — so typing patches this element and leaves the box exactly as the
       person is using it. Same method as the catalogue search and EBUCHAT's. */
    h += '<div id="walList">' + walletListHtml() + '</div>';
    return h;
  }

  function walletListHtml() {
    var f = state.walletFilter || {};
    var rows = state.walletHistory;

    if (state.walletHistoryError) {
      return '<div class="empty"><p class="empty-text">' + esc(state.walletHistoryError) + '</p>' +
        '<button class="btn btn-quiet btn-auto" data-wal-retry>Try again</button></div>';
    }
    if (rows === null || rows === undefined) return '<div class="skeleton skeleton-card"></div>';
    if (!rows.length) {
      return '<div class="empty"><p class="empty-text">' +
        (f.q || f.period !== 'all' || f.kind !== 'all'
          ? 'Nothing matches that. Try a wider window.'
          : 'Nothing yet. Money you add and jobs you pay for will show here.') +
        '</p></div>';
    }

    var h = rows.map(walletRow).join('');
    if (state.walletCursor) {
      h += '<div class="wal-more"><button class="btn btn-quiet btn-auto" data-wal-more' +
        (state.walletPaging ? ' disabled' : '') + '>' +
        (state.walletPaging ? 'Loading…' : 'Show more') + '</button></div>';
    }
    return h;
  }

  function paintWalletHistory() {
    var el = document.getElementById('walList');
    if (el) el.innerHTML = walletListHtml();
  }

  /** One ledger row, as a button: it opens its own receipt. */
  function walletRow(e) {
    var out = e.amount < 0;
    var failed = e.status === 'failed';
    return '<button class="row wal-row" data-wal-open="' + esc(e.id) + '">' +
      '<span class="row-icon' + (out || failed ? '' : ' row-icon-gold') + '">' +
        icon(WAL_ICON[e.kind] || 'i-receipt') + '</span>' +
      '<span class="row-body">' +
        '<span class="row-label">' +
          esc(failed ? 'Payment refused' : (WAL_LABEL[e.kind] || 'Movement')) +
        '</span>' +
        '<span class="row-hint">' +
          esc(fmtDate(e.at)) + (e.jobCode ? ' · ' + esc(e.jobCode) : '') +
        '</span>' +
      '</span>' +
      '<span class="wal-delta' + (failed ? ' is-void' : (out ? ' is-out' : ' is-in')) + '">' +
        (out ? '−' : '+') + esc(naira(Math.abs(e.amount))) +
      '</span>' +
      '<span class="row-chev">' + icon('i-chev') + '</span>' +
    '</button>';
  }

  /* ── ONE TRANSACTION, IN FULL ───────────────────────────────────────────
   *
   * The receipt. What somebody screenshots and sends to support, so it carries
   * what a support conversation actually turns on: the reference, the bank
   * reference behind it, the balance either side, and — on a refused payment —
   * why.
   *
   * NOTHING HERE IS COMPUTED. `balanceBefore` is derived on the SERVER as
   * `balanceAfter - amount`; a page printing its own subtraction is how a
   * receipt comes to disagree with the ledger it is a receipt for.
   */
  var WAL_WHY = {
    insufficient_funds: 'There was not enough in your balance at that moment.',
    frozen: 'The wallet was on hold at that moment.',
    wallet_missing: 'Something went wrong at our end. Nothing was taken.',
  };

  function viewWalletReceipt() {
    var e = state.walletEntry;

    var h = '<div class="detail-head">' +
      '<button class="icon-btn" data-go="wallet-history" aria-label="Back">' +
        icon('i-back') + '</button>' +
      '<div><div class="h1">Transaction</div></div>' +
    '</div>';

    if (state.walletEntryError) {
      return h + '<div class="empty"><div class="empty-title">We could not open that</div>' +
        '<p class="empty-text">' + esc(state.walletEntryError) + '</p></div>';
    }
    if (!e) return h + '<div class="skeleton skeleton-card"></div>';

    var out = e.amount < 0;
    var failed = e.status === 'failed';

    h += '<div class="wal-rec-head">' +
      '<span class="eyebrow">' +
        esc(failed ? 'Payment refused' : (WAL_LABEL[e.kind] || 'Movement')) + '</span>' +
      '<div class="wal-rec-amt' + (failed ? ' is-void' : (out ? '' : ' is-in')) + '">' +
        (out ? '−' : '+') + esc(naira(Math.abs(e.amount))) + '</div>' +
      /* THE DATE ONCE. fmtWhen carries the date too when it is not today, so
         pairing the two printed "31 Aug 2026 · 31 Aug, 11:00" — the same day
         said twice, in two formats, which reads as a bug. */
      '<div class="wal-rec-when">' + esc(fmtDate(e.postedAt || e.at)) +
        ' at ' + esc(fmtClock(e.postedAt || e.at)) + '</div>' +
    '</div>';

    if (failed && e.failureReason) {
      h += '<p class="wal-rec-why">' +
        esc(WAL_WHY[e.failureReason] || 'This payment did not go through.') +
        ' Nothing was taken from your balance.</p>';
    }
    if (e.decisionNote) {
      h += '<div class="wal-rec-note"><span class="eyebrow is-sm">Why this was refunded</span>' +
        '<p class="wal-rec-why">' + esc(e.decisionNote) + '</p></div>';
    }

    h += '<div class="rule"></div><div class="job-rows wal-rec-rows">';
    h += recRow('Status', e.status === 'posted' ? 'Completed'
      : e.status === 'failed' ? 'Refused' : 'In progress');
    if (e.jobCode) h += recRow('Job', e.jobCode);
    if (e.channel) h += recRow('Paid with', walChannel(e.channel));
    if (e.balanceBefore !== null && e.balanceBefore !== undefined) {
      h += recRow('Balance before', naira(e.balanceBefore));
    }
    if (e.balanceAfter !== null && e.balanceAfter !== undefined) {
      h += recRow('Balance after', naira(e.balanceAfter));
    }
    h += '</div><div class="rule"></div>';

    /* THE REFERENCES, COPYABLE. Reading a 24-character string down a phone
       line is how the wrong transaction gets looked at. */
    h += '<div class="wal-rec-refs">' +
      '<span class="eyebrow is-sm">EBUTECH reference</span>' +
      '<div class="wal-rec-ref">' + esc(e.reference || '-') +
        (e.reference ? copyBtn(e.reference) : '') + '</div>';
    if (e.gatewayReference) {
      h += '<span class="eyebrow is-sm" style="display:block;margin-top:18px">Bank reference</span>' +
        '<div class="wal-rec-ref">' + esc(e.gatewayReference) + copyBtn(e.gatewayReference) + '</div>' +
        '<p class="hint">Quote this one if you are asking your bank about the transfer.</p>';
    }
    h += '</div>';
    return h;
  }

  function recRow(label, value) {
    return '<div class="job-row"><span class="lbl">' + esc(label) + '</span>' +
      '<span class="val">' + esc(value) + '</span></div>';
  }

  /* The account's ONE copy control (see the funding account number above).
     A second implementation is a second thing to keep working, and reading a
     24-character reference down a phone line is how the wrong transaction gets
     looked at. */
  function copyBtn(value) {
    return ' <button class="btn-copy" data-copy="' + esc(value) + '" ' +
      'aria-label="Copy reference">' + icon('i-copy') + '</button>';
  }

  /** Just the clock, 24-hour. fmtWhen prefixes a date on anything that is not
   *  today, which is right in a list and wrong under one that already has it. */
  function fmtClock(iso) {
    var d = asDate(iso);
    if (!d) return '';
    return d.toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  function walChannel(c) {
    if (c === 'bank_transfer') return 'Bank transfer';
    if (c === 'ebupay') return 'EBUPAY balance';
    if (c === 'card') return 'Card';
    return c;
  }

  var WAL_LABEL = {
    topup: 'Money added', payment: 'Job paid', refund: 'Refunded',
    reversal: 'Returned to your balance', adjustment: 'Adjustment',
  };
  var WAL_ICON = {
    topup: 'i-plus', payment: 'i-receipt', refund: 'i-repeat',
    reversal: 'i-repeat', adjustment: 'i-cog',
  };

  /* ── Adding money ─────────────────────────────────────────────────────────
   *
   * TWO RAILS IN ONE SHEET, because neither can be relied on alone.
   *
   *   · A DEDICATED ACCOUNT NUMBER, with no amount attached: the client
   *     transfers whatever they like and the webhook credits what actually
   *     arrived. Asking "how much?" first creates an expectation the transfer
   *     then has to match, and a mismatch is exactly the pending-payment limbo
   *     this avoids. But a dedicated virtual account needs a Paystack feature
   *     that is an APPROVAL rather than a switch, so on some businesses there
   *     is no account number to give — which is precisely the state Add money
   *     was in when it answered "Something went wrong. Please try again later."
   *   · A CHECKOUT FOR A STATED AMOUNT, which needs nothing but the keys and
   *     therefore always works. It carries an `EBUW-` reference the webhook
   *     matches before anything else, so a top-up can never be confused with a
   *     job payment.
   *
   * The amount field belongs to the second one only, and it is read by sheet()
   * BEFORE the sheet closes — reading it afterwards is what made the PIN
   * dialog post an empty PIN.
   */
  function fundSheet() {
    var w = state.wallet;
    /* ADDING MONEY PAUSES while the main admin has Paystack switched off: a
       top-up goes through Paystack. The balance still pays for anything. */
    if ((w && w.topUpOpen === false) || !payAccess().topUp) {
      return sheet({
        title: 'Adding money is paused',
        text: 'EBUTECH is confirming payments by hand for now, so money cannot be added to EBUPAY at the moment. ' +
          'Your balance still pays for any job, and bookings and orders can be paid by bank transfer to EBUTECH.',
        confirm: 'OK',
        cancel: false,
      });
    }
    if (w && w.funding) return showFundingAccount(w.funding);

    return api('POST', CLIENT + '/wallet/funding-account')
      .then(function (d) {
        state.wallet = (d && d.data) || state.wallet;
        render();
        return showFundingAccount(
          state.wallet && state.wallet.funding,
          (d && d.transfer) || null,
        );
      })
      .catch(function (e) { toast(e.message, 'error'); });
  }

  function showFundingAccount(f, transfer) {
    var body = '';
    if (f && f.accountNumber) {
      body += '<div class="wal-acct">' +
        '<div class="wal-acct-bank">' + esc(f.bankName || 'Bank') + '</div>' +
        '<div class="wal-acct-no" data-copy="' + esc(f.accountNumber) + '">' +
          esc(f.accountNumber) + icon('i-copy') +
        '</div>' +
        '<div class="wal-acct-name">' + esc(f.accountName || 'EBUTECH') + '</div>' +
      '</div>' +
      '<p class="hint" style="margin-top:10px">Transfer any amount to this account. ' +
        'It is yours alone, and your balance updates as soon as the money lands.</p>';
    }

    /* AN AMOUNT, THEN HOW. Transfer gives an account number for exactly that
       amount on a page of its own (#/transfer), never a link; the card opens
       Paystack's card page. A wallet with its own account number above can
       of course still be paid into directly. */
    body += '<span class="lbl" style="display:block;margin-top:' + (f && f.accountNumber ? '18px' : '0') + '">' +
      esc(f && f.accountNumber ? 'Or add an amount now' : 'How much to add') + '</span>';

    /* By transfer only once Paystack has switched the channel on and the
       server says so (payAccess); until then the card is the way in. */
    var byTransfer = payAccess().payByTransfer;
    return sheet({
      title: 'Add money to EBUPAY',
      html: body,
      input: true,
      inputMode: 'numeric',
      placeholder: 'Amount in ₦',
      confirm: byTransfer ? 'Add by bank transfer' : 'Add by card',
      alt: byTransfer ? 'Add by card' : undefined,
      cancel: 'Close',
    }).then(function (v) {
      // Closed, or the X: nothing to do — they came for the account number.
      if (v === null) return null;
      if (v && typeof v === 'object') return startCardTopUp(v.alt);
      if (!byTransfer) return startCardTopUp(v);
      var amount = Number(String(v || '').replace(/[^0-9.]/g, ''));
      if (!amount || amount <= 0) {
        toast('Enter an amount to add.', 'error');
        return fundSheet();
      }
      return startTransfer({ purpose: 'wallet', amount: amount }, function (e) {
        toast(e.message, 'error');
      });
    });
  }

  /**
   * The checkout rail. Hands off to Paystack and credits NOTHING here — the
   * balance moves only when the signed webhook confirms the money arrived.
   *
   * SAME TAB, unlike the per-job checkout which opens a new one. This one has
   * a callback that comes back to #/ebupay, so the round trip ends where it
   * started; a new tab would leave somebody with two copies of their account
   * and their balance updated on the one they are not looking at.
   */
  function startCardTopUp(raw) {
    var amount = Number(String(raw || '').replace(/[^0-9.]/g, ''));
    if (!amount || amount <= 0) {
      /* PUT THE SHEET BACK. sheet() has already removed itself by the time
         this runs, so a toast alone leaves somebody who tapped Add by card
         with an empty field staring at the wallet, having to find the button
         again to correct one thing. */
      toast('Enter an amount to add by card.', 'error');
      return fundSheet();
    }
    return api('POST', CLIENT + '/wallet/topup', { amount: amount })
      .then(function (d) {
        var url = d && d.data && d.data.checkoutUrl;
        if (!url) {
          toast('Could not start that payment. Please try again.', 'error');
          return;
        }
        window.location.href = url;
      })
      .catch(function (e) { toast(e.message, 'error'); });
  }

  /* ── The PIN ──────────────────────────────────────────────────────────────
   *
   * A FULL SCREEN WITH A KEYPAD, the way a phone asks for its own lock PIN —
   * not a dialog. Two reasons, and the second is the one that made it a bug
   * rather than a preference:
   *
   *   1. On a laptop and a tablet the sheet floated over the account with the
   *      page showing through it, which for the one screen in the product that
   *      handles a secret is the wrong amount of seriousness by a mile.
   *   2. IT DID NOT WORK. sheet() removes its markup and THEN resolves, so the
   *      handler read `document.getElementById('pinNew')` after the element was
   *      already gone, got null, and posted an empty PIN — so somebody who
   *      typed four digits was told their PIN must be four digits. A screen
   *      that owns its own state cannot have that class of bug.
   *
   * THREE STEPS, ONE AT A TIME: the current PIN (only when changing), the new
   * one, then the same one again. Confirming is cheap and a typo is not, so it
   * asks twice. Changing asks for the old one first, or the PIN is a lock whose
   * key is on the door.
   *
   * FORGETTING IT lands on this same pad with a token from the emailed link
   * (`#/payment-pin/<token>`) instead of a current PIN. Same two steps, same
   * dots, one different endpoint.
   *
   * `step: null` MEANS "NOT DECIDED YET", and that is load-bearing. This state
   * lives in memory and `#/payment-pin` is a real address, so a refresh, a
   * bookmark or a shared link arrives with the keypad on screen and nothing
   * behind it. It used to guess twice over, and both guesses were wrong:
   *
   *   · `pin.step` fell back to 'new', so somebody who HAS a PIN was shown
   *     "Choose a PIN" — the create flow, which never asks for the old one.
   *   · `pin.changing` was undefined, so the close control read it as "not
   *     changing" and put them on EBUPAY, a screen they had never been on.
   *
   * Which is the reported bug exactly: the keypad keeps coming back on every
   * refresh and closing it does not go back. The pad now waits for the wallet
   * rather than guessing, and closing it goes where it was OPENED FROM.
   */
  var pin = { step: null, entry: '', first: '', current: '', busy: false, error: null };

  /* WHERE THE PAD WAS OPENED FROM, remembered rather than inferred. It was
     inferred from `pin.changing` — "you are changing a PIN, so you must have
     come from Payment settings" — which is true of one of the three doors into
     this screen and a guess about the other two. */
  function pinOrigin() {
    var v = state.view;
    return (!v || v === 'payment-pin') ? 'payment-settings' : v;
  }

  function startPin(thenPay, from) {
    var w = state.wallet || {};
    pin = {
      from: from || pinOrigin(),
      step: w.hasPin ? 'current' : 'new',
      entry: '', first: '', current: '', busy: false, error: null,
      changing: !!w.hasPin,
      // Set FROM a payment attempt: come back and finish it once the PIN
      // exists, rather than dropping somebody on the wallet screen having
      // forgotten what they were in the middle of.
      thenPay: thenPay || null,
    };
    go('payment-pin');
  }

  /**
   * The SAME keypad, spending rather than setting.
   *
   * One screen for both because they are the same gesture and the same secret;
   * a second pad drawn somewhere else is a second place for the dots, the
   * lockout wording and the delete key to drift apart. `pin.step === 'pay'` is
   * the only difference, and it is one branch in each of the two functions.
   */
  function startPayPin(code) {
    var w = state.wallet || {};
    var d = state.detail[code] || {};
    var amount = (d.payment && d.payment.amount) || 0;
    /* A SHOP ORDER uses the same keypad. Its number says so, and its total
       is the order's (display only: the server reads the order). */
    if (/^EBS-/.test(String(code))) {
      var so = state.shop.order[code];
      amount = (so && so.totalNaira) || 0;
    }

    // No PIN yet: make one, then come straight back to this payment.
    if (!w.hasPin) return startPin(code);

    pin = {
      from: pinOrigin(),
      step: 'pay', entry: '', first: '', current: '', busy: false, error: null,
      changing: false, thenPay: null, code: code, amount: amount,
    };
    go('payment-pin');
  }

  /* ── Forgot the PIN ───────────────────────────────────────────────────────
   *
   * SENDING AN EMAIL IS NOT A TAP TARGET. This was one row that posted the
   * moment it was pressed, and every press sent mail — so a row somebody
   * pressed twice because nothing visible happened put two emails in their
   * inbox, and a row pressed idly out of curiosity sent one they never wanted.
   *
   * WORSE THAN NOISE, THOUGH: `startPinReset` mints a fresh token and RETIRES
   * the previous one. So the second email does not merely repeat the first —
   * it kills it. Somebody who pressed twice and then opened the first message
   * (the one at the top of a mail app that sorts oldest-first, or simply the
   * one they saw arrive) followed a link that was already dead, and the screen
   * it lands on says the link expired. For a control they pressed thirty
   * seconds ago that reads as the product being broken.
   *
   * So: a confirmation naming the address, and then a cooldown that says the
   * link is already out rather than quietly minting another. The server's
   * limiter (five an hour, routes/clientRoutes.js) is the backstop for a
   * hostile client; this is the part that stops an honest one doing it by
   * accident.
   */
  var pinForgotAt = 0;
  var FORGOT_COOLDOWN = 3 * 60 * 1000;

  function forgotPin(rowEl) {
    var since = Date.now() - pinForgotAt;
    if (pinForgotAt && since < FORGOT_COOLDOWN) {
      /* ALREADY SENT, and saying so is the whole point: asking again is what
         breaks the link they already have. */
      var mins = Math.max(1, Math.ceil((FORGOT_COOLDOWN - since) / 60000));
      toast('The link is already on its way. Check your email, or ask again in '
        + mins + (mins === 1 ? ' minute.' : ' minutes.'), 'ok');
      return;
    }

    var email = ((state.client || {}).email || '').trim();
    sheet({
      title: 'Email a link to change your PIN?',
      /* THE ADDRESS, because it is the only thing that makes this decision a
         real one: somebody whose account carries an old address needs to find
         that out here rather than by waiting for mail that cannot arrive. */
      text: (email ? 'We will send it to ' + email + '. ' : '')
        + 'The link works once and lasts an hour, and it replaces any link we '
        + 'sent you before.',
      confirm: 'Send the link',
      cancel: 'Not now',
    }).then(function (ok) {
      if (ok === null) return;
      if (rowEl) rowEl.disabled = true;
      api('POST', CLIENT + '/wallet/pin/forgot', {})
        .then(function (d) {
          pinForgotAt = Date.now();
          toast((d && d.message) || 'Check your email.', 'ok');
        })
        .catch(function (e) { toast(e.message || 'Could not send the link.', 'error'); })
        .then(function () { if (rowEl) rowEl.disabled = false; });
    });
  }

  /**
   * A COLD OPEN ON THE KEYPAD: a refresh, a bookmark, a back button, or the
   * hash pasted into another tab.
   *
   * The wallet decides which flow this is, and it must not be guessed at while
   * the answer is in flight — guessing showed a create flow to somebody who
   * already had a PIN, which skips proving the old one and is the difference
   * between a lock and a doorstop. So the pad renders its waiting state until
   * this resolves. `from` stays at the default, Payment settings: there is no
   * history to read on a cold open, and Payment settings is the screen that
   * owns the PIN.
   */
  function resumePin() {
    loadWallet().then(function () {
      // Somebody started typing on the waiting pad, or the reset link landed
      // first. Either way the flow is already decided; leave it alone.
      if (pin.step || pin.resetToken) return;
      startPin(null, 'payment-settings');
    });
  }

  /**
   * Arriving on the emailed link.
   *
   * A COLD OPEN, always: the link is tapped in a mail app, so there is no pin
   * state and nothing in memory. It is a pure setter rather than a go() so it
   * can run at the top of the view — boot renders before enterView, and the
   * pad must not flash "Choose a PIN" as a plain change before correcting
   * itself. Idempotent on the token, so re-renders leave a half-typed PIN be.
   */
  function setupResetPin(token) {
    pin = {
      from: 'payment-settings',
      step: 'new', entry: '', first: '', current: '', busy: false, error: null,
      changing: false, thenPay: null, resetToken: token,
    };
  }

  var PIN_COPY = {
    current: ['Enter your current PIN', 'So we know it is you changing it'],
    new: ['Choose a PIN', 'Four digits, asked for every payment from your balance'],
    again: ['Type it again', 'So a typo cannot lock you out of your own money'],
  };

  function viewPaymentPin() {
    if (state.param && pin.resetToken !== state.param) setupResetPin(state.param);

    /* NOT DECIDED YET. `resumePin()` is fetching the wallet, and until it
       answers this screen does not know whether it is asking for a new PIN or
       for the current one. It used to answer "new" and carry on, which is the
       one answer that is unsafe to be wrong about.

       The pad is drawn dead rather than replaced by a spinner in the middle of
       nothing: the close control has to be here on the first frame — this is
       the screen somebody lands on after a refresh — and the keys sitting
       there greyed for a moment reads as a keypad waking up, where an empty
       screen that becomes a keypad reads as a glitch. */
    if (!pin.step) return pinWaiting();

    var copy = pin.step === 'pay'
      /* THE AMOUNT AND THE JOB, on the screen where the money actually leaves.
         A keypad that says only "Enter your PIN" is a keypad somebody can be
         talked into filling in for the wrong thing. */
      ? ['Enter your PIN', 'Paying ' + naira(pin.amount) + ' for '
          + (/^EBS-/.test(String(pin.code)) ? 'order ' : '') + pin.code]
      : PIN_COPY[pin.step];
    /* ARRIVED FROM THE EMAIL. "Choose a PIN" is right for a first one and
       wrong here — somebody who followed a link because they forgot theirs
       needs to see that this replaces it, not wonder whether they are about to
       make a second PIN. */
    if (pin.resetToken && pin.step === 'new') copy = ['Choose a new PIN', 'It replaces the one you forgot'];

    /* THE DOTS ARE THE ONLY FEEDBACK, and that is deliberate: a PIN pad shows
       how many digits are in, never which. Four of them, filled left to right. */
    var dots = '';
    for (var i = 0; i < 4; i += 1) {
      dots += '<span class="pin-dot' + (i < pin.entry.length ? ' is-on' : '') + '"></span>';
    }

    var keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'];

    return '<div class="pin-screen">' +
      '<div class="pin-top">' +
        '<button class="icon-btn pin-x" data-pin-cancel aria-label="Cancel">' + icon('i-close') + '</button>' +
      '</div>' +
      '<div class="pin-head">' +
        '<span class="pin-lock">' + icon('i-key') + '</span>' +
        '<h1 class="pin-title">' + esc(copy[0]) + '</h1>' +
        '<p class="pin-sub">' + esc(copy[1]) + '</p>' +
      '</div>' +
      '<div class="pin-dots' + (pin.error ? ' is-wrong' : '') + '">' + dots + '</div>' +
      '<p class="pin-error">' + (pin.error ? esc(pin.error) : '&nbsp;') + '</p>' +
      '<div class="pin-pad">' +
        keys.map(function (k) {
          if (!k) return '<span class="pin-key is-blank"></span>';
          if (k === 'del') {
            return '<button class="pin-key pin-del" data-pin-key="del" aria-label="Delete">'
              + icon('i-back') + '</button>';
          }
          return '<button class="pin-key" data-pin-key="' + k + '">' + k + '</button>';
        }).join('') +
      '</div>' +
      (pin.busy ? '<p class="pin-busy">Saving…</p>' : '') +
    '</div>';
  }

  /**
   * The pad before it knows what it is asking for. Same shape, same close
   * control, keys inert — so nothing moves when the answer lands except the
   * title and the keys coming alive.
   */
  function pinWaiting() {
    var keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'];
    return '<div class="pin-screen is-waiting">' +
      '<div class="pin-top">' +
        '<button class="icon-btn pin-x" data-pin-cancel aria-label="Cancel">' + icon('i-close') + '</button>' +
      '</div>' +
      '<div class="pin-head">' +
        '<span class="pin-lock">' + icon('i-key') + '</span>' +
        '<h1 class="pin-title">Payment PIN</h1>' +
        '<p class="pin-sub">One moment.</p>' +
      '</div>' +
      '<div class="pin-dots"><span class="pin-dot"></span><span class="pin-dot"></span>' +
        '<span class="pin-dot"></span><span class="pin-dot"></span></div>' +
      '<p class="pin-error">&nbsp;</p>' +
      '<div class="pin-pad" aria-hidden="true">' +
        keys.map(function (k) {
          if (!k) return '<span class="pin-key is-blank"></span>';
          if (k === 'del') return '<span class="pin-key pin-del">' + icon('i-back') + '</span>';
          return '<span class="pin-key">' + k + '</span>';
        }).join('') +
      '</div>' +
    '</div>';
  }

  /** One key press. The whole interaction is this function. */
  function pinPress(key) {
    if (pin.busy) return;
    pin.error = null;

    if (key === 'del') {
      pin.entry = pin.entry.slice(0, -1);
      render();
      return;
    }
    if (pin.entry.length >= 4) return;
    pin.entry += key;

    if (pin.entry.length < 4) { render(); return; }

    // Four in. Advance the step rather than making somebody press a button —
    // a keypad that needs a Continue after the last digit is a keypad that has
    // forgotten it is a keypad.
    var got = pin.entry;
    pin.entry = '';

    // Spending. One request, and it is the server that decides everything —
    // whose job it is, what it costs, whether the balance covers it.
    if (pin.step === 'pay') { payWithPin(got); return; }

    if (pin.step === 'current') { pin.current = got; pin.step = 'new'; render(); return; }
    if (pin.step === 'new') { pin.first = got; pin.step = 'again'; render(); return; }

    if (got !== pin.first) {
      // Back to the start of the pair, not all the way out.
      pin.step = 'new';
      pin.first = '';
      pin.error = 'Those did not match. Try again.';
      render();
      return;
    }

    pin.busy = true;
    render();
    /* THE RESET SPENDS THE LINK instead of proving the old PIN. Same two steps
       above this point; only the endpoint and what it is given differ. */
    var save = pin.resetToken
      ? api('POST', CLIENT + '/wallet/pin/reset', { token: pin.resetToken, pin: got })
      : api('POST', CLIENT + '/wallet/pin', {
        pin: got,
        currentPin: pin.changing ? pin.current : undefined,
      });
    save.then(function (d) {
      state.wallet = (d && d.data) || state.wallet;
      pin.busy = false;
      toast(pin.resetToken ? 'PIN changed.' : (pin.changing ? 'PIN changed.' : 'PIN created.'), 'ok');
      /* THE TOKEN IS SPENT, so the link must stop being the address of this
         screen — a refresh on a dead token is a scary error message for
         something that worked. Clearing it also lets the pad be opened
         normally again from Payment settings. */
      if (pin.resetToken) { pin.resetToken = null; go('payment-settings'); return; }
      // Straight back into the payment this PIN was created for, if there was
      // one. `startPayPin` re-reads the fresh wallet, so hasPin is true now.
      if (pin.thenPay) { startPayPin(pin.thenPay); return; }
      go(pin.from || 'payment-settings');
    }).catch(function (e) {
      pin.busy = false;
      /* A DEAD LINK IS NOT A RETRY. Every other failure here is worth another
         go on the same screen; an expired or already-spent token is not, and
         leaving somebody typing into a pad that can never succeed is the
         cruellest version of this screen. Out, with the reason. */
      if (e.code === 'RESET_LINK_DEAD') {
        pin.resetToken = null;
        toast(e.message, 'error');
        go('payment-settings');
        return;
      }
      /* BACK TO THE STEP THAT WAS WRONG. A weak PIN or a wrong current one are
         different failures and neither should send somebody back to the top of
         a three-step flow they have already half-completed. */
      pin.step = (!pin.resetToken && /current/i.test(e.message)) ? 'current' : 'new';
      pin.first = '';
      pin.error = e.message;
      render();
    });
  }

  /**
   * Spend the balance on one job.
   *
   * THE REQUEST CARRIES NO AMOUNT — only the job's code and the PIN. What the
   * job costs is the server's to read off the job (walletController failsafe
   * 3); a client that could name its own figure could name a smaller one.
   *
   * THREE ENDINGS, and which screen somebody lands on is the whole design:
   *
   *   · Paid, or already paid — back to the booking, which now says Paid and
   *     offers the receipt. `alreadyPaid` is a SUCCESS: a double tap where the
   *     first one worked must not be shown a failure.
   *   · A wrong or locked PIN — STAY on the keypad. The error is about the
   *     digits just typed and the fix is to type different ones.
   *   · Anything else — off the keypad, because nothing typed here will fix a
   *     balance that is short or a bill that has not been raised yet. Straight
   *     back to the booking with the server's own sentence.
   */
  function payWithPin(entered) {
    var code = pin.code;
    pin.busy = true;
    render();
    if (/^EBS-/.test(String(code))) { payOrderWithPin(code, entered); return; }

    api('POST', CLIENT + '/wallet/pay', { code: code, pin: entered })
      .then(function (d) {
        var data = (d && d.data) || {};
        if (data.wallet) state.wallet = data.wallet;
        pin.busy = false;
        pin.step = null;
        toast(data.alreadyPaid ? 'That booking is already paid.' : 'Paid. Thank you.', 'ok');
        /* REFETCH BEFORE LANDING, both of them. The booking still says
           "Payment requested" in our cache and the ledger has a row it has
           never seen — and arriving on a screen that contradicts the toast
           that just fired is how somebody pays twice. */
        go('booking', code);
        Promise.all([loadDetail(code), loadBookings(), loadWalletEntries()]).then(render);
      })
      .catch(function (e) {
        pin.busy = false;
        if (e.code === 'PIN_WRONG' || e.code === 'PIN_LOCKED') {
          pin.entry = '';
          pin.error = e.message;
          render();
          return;
        }
        /* NO PIN AT ALL. `startPayPin` checks `hasPin` before opening this
           screen, so reaching here means the wallet we read was stale — set on
           another device, or read before one existed. The server's sentence
           for it is a set of DIRECTIONS ("Account, then Settings, then Payment
           settings"), which is the right answer for an API and the wrong one
           for somebody already standing at the door with their finger on a
           keypad. Become the create-a-PIN flow in place; `pin.thenPay` brings
           them straight back to this payment once it is saved. */
        if (e.code === 'PIN_REQUIRED') {
          pin = {
            step: 'new', entry: '', first: '', current: '',
            busy: false, error: null, changing: false, thenPay: code,
          };
          render();
          return;
        }
        /* A SHORT BALANCE COMES BACK WITH THE REAL ONE — take it, so the
           booking they land on shows what they actually have rather than the
           figure this screen was opened with. */
        if (e.data && e.data.wallet) state.wallet = e.data.wallet;
        pin.step = null;
        toast(e.message, 'error');
        go('booking', code);
      });
  }

  /* A shop order from EBUPAY: the same keypad, the same three endings as a
     booking (wrong PIN stays, no PIN becomes the create flow, anything else
     goes back to the order with the server's sentence). */
  function payOrderWithPin(n, entered) {
    api('POST', SHOP + '/orders/' + encodeURIComponent(n) + '/pay-wallet', { pin: entered })
      .then(function (d) {
        var data = (d && d.data) || {};
        if (data.order) state.shop.order[n] = data.order;
        state.shop.orders = null;
        pin.busy = false;
        pin.step = null;
        state.shop.notice[n] = { ok: true, message: data.alreadyPaid
          ? 'That order was already paid.'
          : 'Paid. Thank you. We will tell you when it is on its way.' };
        go('order', n);
        Promise.all([loadOrder(n), loadWallet(), loadWalletEntries()]).then(render);
      })
      .catch(function (e) {
        pin.busy = false;
        if (e.code === 'PIN_WRONG' || e.code === 'PIN_LOCKED') {
          pin.entry = '';
          pin.error = e.message;
          render();
          return;
        }
        if (e.code === 'PIN_REQUIRED') {
          pin = { step: 'new', entry: '', first: '', current: '', busy: false, error: null,
            changing: false, thenPay: n };
          render();
          return;
        }
        pin.step = null;
        state.shop.notice[n] = { ok: false, message: e.message };
        go('order', n);
      });
  }

  // ── Security ─────────────────────────────────────────────────────────────
  function viewSecurity() {
    var c = state.client || {};
    var h = subHead('Sign-in and security', 'How you get into your account');

    var rows = [];
    rows.push('<a class="row" href="/forgot-password">' +
      '<span class="row-icon">' + icon('i-key') + '</span>' +
      '<span class="row-body"><span class="row-label">' +
        (c.hasPassword ? 'Change your password' : 'Set a password') + '</span>' +
      '<span class="row-hint" style="white-space:normal">' +
        (c.hasPassword
          ? 'We will email you a secure link.'
          : 'Your account was created with Google. Set a password to also sign in with your email.') +
      '</span></span>' +
      '<span class="row-chev">' + icon('i-chev') + '</span></a>');

    if (c.hasGoogle) {
      rows.push('<div class="row row-static">' +
        '<span class="row-icon">' + icon('i-globe') + '</span>' +
        '<span class="row-body"><span class="row-label">Google</span>' +
        '<span class="row-hint">Connected</span></span>' +
        '<span class="pill pill-stage" style="--stage-c: var(--success)">Linked</span>' +
      '</div>');
    }

    rows.push('<div class="row row-static">' +
      '<span class="row-icon">' + icon('i-mail') + '</span>' +
      '<span class="row-body"><span class="row-label">Email</span>' +
      '<span class="row-hint">' + esc(c.email || '') + '</span></span>' +
      (c.emailVerified
        ? '<span class="pill pill-stage" style="--stage-c: var(--success)">Verified</span>'
        : '<button class="btn btn-sm" data-verify-email>Verify</button>') +
    '</div>');

    h += group('Sign in', rows);

    // Deletion is a legal right (NDPA) and the app offers it, so the website
    // must too. Quiet, two-step, and explicit about what survives.
    h += '<div class="group"><div class="group-title">Danger zone</div><div class="group-body">' +
      '<button class="row row-danger" data-delete-account>' +
        '<span class="row-icon" style="color:var(--danger)">' + icon('i-trash') + '</span>' +
        '<span class="row-body"><span class="row-label">Delete my account</span>' +
        '<span class="row-hint" style="white-space:normal">Removes your profile, addresses and ' +
        'notification settings.</span></span>' +
      '</button>' +
    '</div></div>';

    return h;
  }

  /* ══ THE EBUTECH SHOP ═══════════════════════════════════════════════════════
   *
   * EBUTECH's own products, the solar tank first (a portable 5-in-1 solar
   * generator), screen for screen the app's (app/(client)/shop, orders,
   * order/[number]):
   *
   *   #/shop               the catalogue
   *   #/product/<slug>     one product
   *   #/cart               the basket, priced by the server
   *   #/checkout           deliver to, pay with, place the order
   *   #/orders             every order
   *   #/order/EBS-XXXXXX   one order (Paystack returns here, LINKS.accountOrder)
   *
   * THE PAGE NEVER PRICES ANYTHING. The basket in localStorage is ids and
   * quantities (same key and shape as the app's src/shopCart.ts); every
   * figure drawn on the basket and checkout is the server's quote.
   * Contract: docs/BACKEND-REQUESTS.md NEW-37.
   */
  var SHOP = '/api/shop';
  var CART_KEY = 'ebutech_shop_cart_v1';
  var SHOP_MAX_LINE = 20;
  var NG_STATES = [
    'Abia', 'Adamawa', 'Akwa Ibom', 'Anambra', 'Bauchi', 'Bayelsa', 'Benue', 'Borno',
    'Cross River', 'Delta', 'Ebonyi', 'Edo', 'Ekiti', 'Enugu', 'FCT - Abuja', 'Gombe',
    'Imo', 'Jigawa', 'Kaduna', 'Kano', 'Katsina', 'Kebbi', 'Kogi', 'Kwara', 'Lagos',
    'Nasarawa', 'Niger', 'Ogun', 'Ondo', 'Osun', 'Oyo', 'Plateau', 'Rivers', 'Sokoto',
    'Taraba', 'Yobe', 'Zamfara',
  ];
  /* What an order's status means, in words. The app's ORDER_WORDS, word for word. */
  var ORDER_WORDS = {
    pending_payment: { tag: 'Payment due', head: 'Waiting for payment',
      line: 'Pay to confirm the order. We hold the items for you until then.' },
    paid: { tag: 'Paid', head: 'Paid', line: 'Thank you. We are getting it ready.' },
    processing: { tag: 'Being packed', head: 'Being packed', line: 'Your order is being packed for delivery.' },
    shipped: { tag: 'On its way', head: 'On its way', line: 'Your order has left us and is on its way to you.' },
    delivered: { tag: 'Delivered', head: 'Delivered', line: 'Your order was delivered. Enjoy it.' },
    cancelled: { tag: 'Cancelled', head: 'Cancelled', line: 'This order was cancelled.' },
  };
  /* ── AN ORDER'S JOURNEY, word for word the app's src/orderJourney.ts ────
     Only the steps that happened, newest first; the first is the card on
     top. scripts/check-order-journey.js (app repo) holds the words equal. */
  var OJ_STEPS = [['pending_payment', 'Order placed'], ['paid', 'Payment received'],
    ['processing', 'Being packed'], ['shipped', 'On its way'], ['delivered', 'Delivered']];
  var OJ_ICON = { pending_payment: 'i-receipt', paid: 'i-card', processing: 'i-box', shipped: 'i-truck',
    delivered: 'i-tick', cancelled: 'i-close' };
  var OJ_SYSTEM_NOTES = /^(order placed|paid|paid from ebupay)$/i;
  var OJ_STAFF_SUFFIX = /(^|\.\s*)Paid order: refund by hand\.?$/i;
  function ojPaidBy(c) {
    return c === 'ebupay' ? 'From EBUPAY.' : c === 'bank_transfer_manual' ? 'By bank transfer to EBUTECH.'
      : (c === 'bank_transfer' || c === 'bank') ? 'By bank transfer.' : c === 'ussd' ? 'By USSD.'
        : c === 'card' ? 'By card.' : 'Through Paystack.';
  }
  function ojWhen(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' }) + ', ' +
      d.toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  function orderJourney(o) {
    var hist = o.history || [];
    var last = function (k) { for (var i = hist.length - 1; i >= 0; i -= 1) if (hist[i].status === k) return hist[i]; return null; };
    var staff = function (k) { var x = last(k); var t = String((x && x.note) || '').trim(); return t && !OJ_SYSTEM_NOTES.test(t) ? t : ''; };
    var count = (o.items || []).reduce(function (t, l) { return t + (Number(l.qty) || 0); }, 0);
    var linesFor = function (k) {
      if (k === 'pending_payment') return [count + ' item' + (count === 1 ? '' : 's') + ', ' + naira(o.totalNaira) + '.'];
      if (k === 'paid') return [naira(o.totalNaira) + ' received.', ojPaidBy(o.payment && o.payment.channel)];
      if (k === 'processing') return [staff('processing') || 'We\'re packing it.'];
      if (k === 'shipped') return [String(o.trackingNote || '').trim() || staff('shipped') || 'On its way to you.'];
      if (k === 'delivered') {
        var dl = o.delivery || {};
        var where = [dl.address, dl.state].filter(Boolean).join(', ');
        return [where ? 'To ' + where + '.' : 'Delivered.'].concat(staff('delivered') ? [staff('delivered')] : []);
      }
      if (k === 'cancelled') { var c = last('cancelled'); return [String((c && c.note) || '').replace(OJ_STAFF_SUFFIX, '$1').trim() || 'This order was cancelled.']; }
      return [];
    };
    var atOf = function (k) { var x = last(k); return (x && x.at) || (k === 'pending_payment' ? o.createdAt || null : null); };
    var reached;
    if (o.status === 'cancelled') {
      reached = OJ_STEPS.filter(function (x) { return x[0] === 'pending_payment' || last(x[0]); }).map(function (x) { return x[0]; });
      reached.push('cancelled');
    } else {
      var idx = 0;
      OJ_STEPS.forEach(function (x, i) { if (x[0] === o.status) idx = i; });
      reached = OJ_STEPS.slice(0, idx + 1).map(function (x) { return x[0]; });
    }
    var titleOf = function (k) { if (k === 'cancelled') return 'Cancelled'; return OJ_STEPS.filter(function (x) { return x[0] === k; })[0][1]; };
    var entries = reached.map(function (k) { return { key: k, title: titleOf(k), at: atOf(k), tone: 'done', lines: linesFor(k) }; }).reverse();
    var hero = Object.assign({}, entries[0]);
    hero.tone = o.status === 'delivered' ? 'good' : o.status === 'cancelled' ? 'ended' : 'live';
    return { hero: hero, rest: entries.slice(1) };
  }

  state.shop = {
    products: null, productsError: null, bySlug: {}, productError: {},
    quote: null, quoteBusy: false, quoteError: null, quoteSeq: 0,
    orders: null, ordersError: null, order: {}, orderError: {},
    qty: {}, added: null, method: 'transfer', tried: false, placing: false, placeError: null,
    picked: undefined, confirmCancel: null, cancelling: false, paying: null, notice: {},
    /* Is the shop taking orders (models/ShopSettings). Unknown until the
       first catalogue read, and treated as open until then so nothing
       flickers closed on a shop that is open. */
    open: true,
  };

  /* ── The basket, on this device ─────────────────────────────────────── */
  function cartRead() {
    try {
      var v = JSON.parse(localStorage.getItem(CART_KEY) || '[]');
      return Array.isArray(v) ? v.filter(function (l) {
        return l && typeof l.productId === 'string' && Number(l.qty) > 0;
      }) : [];
    } catch (e) { return []; }
  }
  function cartWrite(lines) {
    try { localStorage.setItem(CART_KEY, JSON.stringify(lines)); } catch (e) { /* private mode */ }
    scheduleCartPush();
  }

  /* THE BASKET FOLLOWS THE ACCOUNT, exactly as in the app (src/shopCart.ts):
     merged with the server's copy the first time the shop is opened (each
     product once, at the larger quantity), then sent up a moment after every
     change. Quietly: a failed sync leaves this browser's basket as it is. */
  var cartSynced = false;
  var cartPushT = null;
  function scheduleCartPush() {
    if (!cartSynced) return;
    clearTimeout(cartPushT);
    cartPushT = setTimeout(function () {
      api('PUT', SHOP + '/cart', { items: cartBasket() }).catch(function () {});
    }, 600);
  }
  function syncCart() {
    if (cartSynced) return Promise.resolve();
    return api('GET', SHOP + '/cart').then(function (d) {
      var mine = cartRead();
      ((d && d.data) || []).forEach(function (t) {
        var m = mine.filter(function (l) { return l.productId === t.productId; })[0];
        if (m) {
          m.qty = Math.min(capOf(t), Math.max(m.qty, t.qty));
          m.maxPerOrder = capOf(t);
        } else {
          mine.push({ productId: t.productId, slug: t.slug, name: t.name, image: t.image,
            qty: t.qty, maxPerOrder: capOf(t) });
        }
      });
      cartSynced = true;
      cartWrite(mine);
    }).catch(function () { /* the local basket stands */ });
  }
  function capOf(l) {
    var m = Number(l && l.maxPerOrder);
    return Math.min(SHOP_MAX_LINE, m > 0 ? m : SHOP_MAX_LINE);
  }
  function cartCount() { return cartRead().reduce(function (t, l) { return t + l.qty; }, 0); }
  function cartQtyOf(id) {
    var l = cartRead().filter(function (x) { return x.productId === id; })[0];
    return l ? l.qty : 0;
  }
  function cartAdd(p, qty) {
    var lines = cartRead();
    var cap = capOf(p);
    var at = -1;
    lines.forEach(function (l, i) { if (l.productId === p.id) at = i; });
    if (at >= 0) lines[at].qty = Math.min(cap, lines[at].qty + qty);
    else {
      lines.push({ productId: p.id, slug: p.slug, name: p.name,
        image: (p.images && p.images[0] && (p.images[0].thumb || p.images[0].url)) || null,
        qty: Math.min(cap, Math.max(1, qty)), maxPerOrder: cap });
    }
    cartWrite(lines);
  }
  function cartSet(id, n) {
    n = Math.floor(n);
    var lines = cartRead();
    lines = n <= 0
      ? lines.filter(function (l) { return l.productId !== id; })
      : lines.map(function (l) { if (l.productId === id) l.qty = Math.min(capOf(l), n); return l; });
    cartWrite(lines);
  }
  function cartBasket() {
    return cartRead().map(function (l) { return { productId: l.productId, qty: l.qty }; });
  }

  /* ── Loads ──────────────────────────────────────────────────────────── */
  function loadProducts() {
    return api('GET', SHOP + '/products').then(function (d) {
      state.shop.products = (d && d.data) || [];
      state.shop.productsError = null;
      state.shop.open = !(d && d.checkoutOpen === false);
      if (d && d.payments) state.shop.payMode = d.payments;
      state.shop.products.forEach(function (p) { state.shop.bySlug[p.slug] = p; });
      try { (window.requestIdleCallback || setTimeout)(function () { warmShopPhotos(state.shop.products); }); } catch (e) { /* a nicety */ }
    }).catch(function (e) {
      state.shop.productsError = e.message;
      if (!state.shop.products) state.shop.products = null;
    });
  }
  function loadProduct(slug) {
    return api('GET', SHOP + '/products/' + encodeURIComponent(slug)).then(function (d) {
      if (d && d.data) state.shop.bySlug[slug] = d.data;
      if (d) state.shop.open = d.checkoutOpen !== false;
      if (d && d.payments) state.shop.payMode = d.payments;
      delete state.shop.productError[slug];
    }).catch(function (e) { state.shop.productError[slug] = e.message; });
  }
  /* ONE QUOTE THAT COUNTS. Three fast taps on plus send three requests; only
     the last answer is drawn, so a slow first reply never overwrites the total
     for the quantity actually shown. */
  function loadQuote() {
    var basket = cartBasket();
    if (!basket.length) { state.shop.quote = null; return Promise.resolve(); }
    var mine = ++state.shop.quoteSeq;
    state.shop.quoteBusy = true;
    return api('POST', SHOP + '/quote', { items: basket }).then(function (d) {
      if (mine !== state.shop.quoteSeq) return;
      state.shop.quote = (d && d.data) || null;
      state.shop.quoteError = null;
      if (state.shop.quote) state.shop.open = state.shop.quote.checkoutOpen !== false;
      /* The server caps what it cannot sell (only 2 left, 5 per order) and
         says so; the basket follows it, so the row and the total agree. */
      (state.shop.quote ? state.shop.quote.problems : []).forEach(function (pr) {
        if (pr.productId && typeof pr.available === 'number' && pr.available > 0
          && cartQtyOf(pr.productId) > pr.available) cartSet(pr.productId, pr.available);
      });
    }).catch(function (e) {
      if (mine === state.shop.quoteSeq) state.shop.quoteError = e.message;
    }).then(function () {
      if (mine === state.shop.quoteSeq) state.shop.quoteBusy = false;
    });
  }
  function loadOrders() {
    return api('GET', SHOP + '/orders').then(function (d) {
      state.shop.orders = (d && d.data) || [];
      state.shop.ordersError = null;
      state.shop.orders.forEach(function (o) { state.shop.order[o.number] = o; });
    }).catch(function (e) { state.shop.ordersError = e.message; });
  }
  function loadOrder(n) {
    return api('GET', SHOP + '/orders/' + encodeURIComponent(n)).then(function (d) {
      var prevO = state.shop.order[n];
      var wasO = prevO && prevO.payment && prevO.payment.status;
      if (d && d.data) state.shop.order[n] = d.data;
      delete state.shop.orderError[n];
      /* The money landing while the order is open: "Verifying payment",
         then the tick. Paystack's rails only (a transfer to EBUTECH's own
         account is confirmed by a person, later). */
      var nowO = d && d.data;
      if (nowO && nowO.payment && nowO.payment.method !== 'manual' && state.view === 'order' && state.param === n) {
        payConfirmWatch('or:' + n, wasO, nowO.payment.status, {});
      }
    }).catch(function (e) { state.shop.orderError[n] = e.message; });
  }

  /* ── Pieces ─────────────────────────────────────────────────────────── */
  /** A product photograph, with a quiet sun holding the space when there is
      none yet (or it fails), so nothing changes height when it arrives. */
  /* PHOTOS AT THE SIZE THEY ARE DRAWN. The server sends a Cloudinary URL
     already sized to 1200px wide in WebP or AVIF (utils/cloudinary.js
     productImageUrl: w_1200,c_limit,f_auto,q_auto). A store card is about
     350px wide on a phone, so it offers the browser 400, 800 and 1200 and
     lets it take what the screen needs: on most phones the 800, a third of
     the bytes. Anything that is not such a URL is used as it came. */
  var CLD_W = /\/image\/upload\/w_\d+,c_limit,f_auto,q_auto\//;
  /* FRAMED ON THE PRODUCT. Given the box's shape (`ratio`, width over
     height), Cloudinary cuts the photo to exactly that shape around its main
     subject (g_auto finds the product, not the middle of the frame), so a
     photo of a tank on a workbench arrives as the tank and the box never
     crops it again. The app asks for the same URLs (ShopParts sizedPhoto). */
  function cldWidth(url, w, ratio) {
    return String(url).replace(CLD_W, ratio
      ? '/image/upload/w_' + w + ',h_' + Math.round(w / ratio) + ',c_fill,g_auto,f_auto,q_auto/'
      : '/image/upload/w_' + w + ',c_limit,f_auto,q_auto/');
  }
  function shopSrcset(url, ratio) {
    return CLD_W.test(String(url || '')) ? [400, 800, 1200].map(function (w) { return cldWidth(url, w, ratio) + ' ' + w + 'w'; }).join(', ') : '';
  }
  /* `opts.sizes`: how wide it is drawn; `opts.eager`: the first photo on the
     screen, fetched at once and first (it is what the page is waiting on);
     `opts.ratio`: the box's shape, for a photo framed on the product. If
     that framed photo fails, the original is shown WHOLE (data-sp-raw,
     spImgFail), never cut by the box. */
  function shopImg(url, cls, opts) {
    opts = opts || {};
    var shaped = !!(opts.ratio && CLD_W.test(String(url || '')));
    var set = opts.sizes ? shopSrcset(url, shaped ? opts.ratio : 0) : '';
    var src = shaped ? cldWidth(url, 800, opts.ratio) : url;
    return '<span class="sp-img ' + (cls || '') + '">' + icon('i-sun', 'sp-img-ph') +
      (url ? '<img data-sp-img src="' + esc(src) + '"' +
        (shaped ? ' data-sp-raw="' + esc(url) + '"' : '') +
        (set ? ' srcset="' + esc(set) + '" sizes="' + esc(opts.sizes) + '"' : '') +
        ' alt="" decoding="async"' + (opts.eager ? ' fetchpriority="high"' : ' loading="lazy"') + ' />' : '') + '</span>';
  }
  /** A photo that failed: a framed one falls back to the original, whole;
      anything else gives way to the sun behind it. */
  function spImgFail(img) {
    var raw = img.getAttribute('data-sp-raw');
    if (raw) {
      img.removeAttribute('data-sp-raw');
      img.removeAttribute('srcset');
      img.classList.add('is-whole');
      img.src = raw;
      return;
    }
    img.remove();
  }
  /* Warm the first photos as soon as the product list is known (Home loads
     it for the store entry), so opening the store finds them in the cache.
     The same width the card will ask for, so the request is not wasted. */
  function warmShopPhotos(products) {
    var dpr = Math.min(3, window.devicePixelRatio || 1);
    // A tile is half the screen (sizes in viewShop: 50vw, or 320px when wide).
    var need = ((window.innerWidth || 390) >= 700 ? 320 : (window.innerWidth || 390) / 2) * dpr;
    var w = need <= 400 ? 400 : need <= 800 ? 800 : 1200;
    (products || []).slice(0, 4).forEach(function (p) {
      var u = p.images && p.images[0] && p.images[0].url;
      if (!u) return;
      var im = new Image();
      im.decoding = 'async';
      im.src = CLD_W.test(u) ? cldWidth(u, w, 1) : u;
    });
  }
  /* A product's photos are a little wider than tall, the same shape on the
     app (app/(client)/shop/[slug].tsx); .sp-gal-img holds the box to it. */
  var GAL_RATIO = 7 / 6;
  function shopAvail(a) {
    a = a || { state: 'in_stock' };
    var k = a.state === 'out_of_stock' ? 'is-out' : a.state === 'low' ? 'is-low' : 'is-in';
    var words = a.state === 'out_of_stock' ? 'Out of stock'
      : a.state === 'low' ? 'Only ' + a.left + ' left' : 'In stock';
    return '<span class="sp-avail ' + k + '"><span class="sp-avail-dot"></span>' + esc(words) + '</span>';
  }
  function shopStepper(id, value, max, compact) {
    return '<span class="sp-step' + (compact ? ' is-compact' : '') + '" role="group" aria-label="Quantity">' +
      '<button type="button" class="sp-step-b" data-sp-qty="' + esc(id) + '" data-d="-1" aria-label="One fewer"' +
        (value <= 1 ? ' disabled' : '') + '>' + icon('i-minus') + '</button>' +
      '<span class="sp-step-n">' + esc(value) + '</span>' +
      '<button type="button" class="sp-step-b" data-sp-qty="' + esc(id) + '" data-d="1" aria-label="One more"' +
        (value >= max ? ' disabled' : '') + '>' + icon('i-plus') + '</button>' +
    '</span>';
  }
  /* `brand`: the title is the store's name, set small in capitals with air
     between the letters, so EBUTECH STORE reads as a mark, not a headline. */
  function shopHead(title, fallback, brand) {
    var n = cartCount();
    /* A guest's way out of the shop is the main site, not the account. */
    var back = GUEST && (fallback || 'home') === 'home'
      ? '<a class="icon-btn" href="' + esc(LINK.home) + '" aria-label="EBUTECH home">' + icon('i-back') + '</a>'
      : '<button class="icon-btn" data-back="' + esc(fallback || 'home') + '" aria-label="Back">' + icon('i-back') + '</button>';
    return '<div class="detail-head sp-head">' + back +
      '<div class="h1' + (brand ? ' sp-brand' : '') + '">' + esc(title) + '</div>' +
      '<button class="icon-btn sp-bag" data-go="cart" aria-label="' +
        (n ? 'Basket, ' + n + ' item' + (n === 1 ? '' : 's') : 'Basket') + '">' + icon('i-bag') +
        (n ? '<span class="sp-bag-n">' + (n > 9 ? '9+' : n) + '</span>' : '') + '</button>' +
    '</div>';
  }
  function orderSummary(o) {
    var f = o.items && o.items[0];
    if (!f) return '';
    var more = o.items.length - 1;
    return f.name + (f.qty > 1 ? ' × ' + f.qty : '') + (more > 0 ? ' and ' + more + ' more' : '');
  }
  /* The time alone while a hold ends today; with its day once it does not
     (a bank transfer to EBUTECH holds an order for two days). */
  function holdUntil(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toDateString() === new Date().toDateString() ? clockOnly(iso)
      : d.toLocaleDateString('en-NG', { weekday: 'short', day: 'numeric', month: 'short' }) + ', ' + clockOnly(iso);
  }
  function clockOnly(iso) {
    var d = asDate(iso);
    return d ? d.toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
  }
  function dayClock(iso) {
    var d = asDate(iso);
    return d ? d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short' }) + ', ' + clockOnly(iso) : '';
  }

  /* ── #/store (was #/shop; old links are moved by readHash) ─────────────────────────────────────────────────────────── */
  function viewShop() {
    var s = state.shop;
    /* SHORT. The name in the header and the products under it: a headline
       and a paragraph above the first photo pushed it off a phone's screen
       and, side by side on a wide one, read as scattered. */
    var h = shopHead('EBUTECH STORE', 'home', true) +
      (!s.open ? '<div class="sp-mast"><p class="sp-soon">Ordering opens soon. You can look around and fill your basket now.</p></div>' : '');
    if (!s.products && s.productsError) return h + errorBlock(s.productsError, 'data-sp-retry');
    if (!s.products) {
      return h + '<div class="sp-list">' + [0, 1, 2, 3].map(function () {
        return '<div class="skeleton skeleton-card sp-skel"></div>';
      }).join('') + '</div>';
    }
    if (!s.products.length) {
      return h + '<div class="empty"><div class="empty-title">Nothing on sale right now</div>' +
        '<p class="empty-text">Our products appear here as soon as they go on sale.</p></div>';
    }
    h += '<div class="sp-list">' + s.products.map(function (p, i) {
      return '<button class="sp-card" data-product="' + esc(p.slug) + '" aria-label="' +
          esc(p.name + ', ' + naira(p.priceNaira)) + '">' +
        shopImg(p.images && p.images[0] && p.images[0].url, 'sp-card-img',
          { sizes: '(min-width: 700px) 320px, 50vw', eager: i < 2, ratio: 1 }) +
        '<span class="sp-card-b">' +
          '<span class="sp-card-n">' + esc(p.name) + '</span>' +
          (p.tagline ? '<span class="sp-card-t">' + esc(p.tagline) + '</span>' : '') +
          '<span class="sp-price-row">' +
            '<span class="sp-price">' + esc(naira(p.priceNaira)) + '</span>' +
            (p.compareAtNaira && p.compareAtNaira > p.priceNaira
              ? '<span class="sp-was">' + esc(naira(p.compareAtNaira)) + '</span>' : '') +
          '</span>' +
          shopAvail(p.availability) +
        '</span>' +
      '</button>';
    }).join('') + '</div>';
    /* MY ORDERS FLOATS until you reach it. It is sticky to the bottom of the
       screen, so it hovers over the products while you browse and settles
       into its own place under the last one once you scroll there. An order
       waiting for payment says so on it. */
    if (!GUEST) {
      var due = (s.orders || []).filter(function (o) { return o.status === 'pending_payment'; }).length;
      h += '<div class="sp-dock">' + rowBtn('i-receipt', 'My orders',
        due ? (due === 1 ? '1 order to pay' : due + ' orders to pay') : 'Payment, delivery and receipts',
        'data-go="orders"', '') + '</div>';
    }
    return h;
  }

  /* ── #/product/<slug> ───────────────────────────────────────────────── */
  function viewProduct() {
    var s = state.shop;
    var slug = state.param;
    var p = s.bySlug[slug];
    var h = shopHead('EBUTECH STORE', 'store', true);
    if (!p && s.productError[slug]) return h + errorBlock(s.productError[slug], 'data-sp-retry');
    if (!p) return h + '<div class="skeleton skeleton-card sp-skel-hero"></div>';

    var inBasket = cartQtyOf(p.id);
    var cap = Math.max(1, Math.min(p.maxPerOrder || 5, SHOP_MAX_LINE));
    var room = Math.max(0, cap - inBasket);
    var soldOut = p.availability && p.availability.state === 'out_of_stock';
    var low = p.availability && p.availability.state === 'low'
      ? Math.max(0, (p.availability.left || 0) - inBasket) : null;
    var maxNow = low === null ? room : Math.min(room, low);
    var qty = Math.max(1, Math.min(s.qty[p.id] || 1, maxNow || 1));
    s.qty[p.id] = qty;
    var photos = (p.images && p.images.length) ? p.images : [{ url: '' }];

    h += '<div class="sp-gallery" data-sp-gallery>' + photos.map(function (ph, i) {
      return shopImg(ph.url, 'sp-gal-img', { sizes: '(min-width: 700px) 640px, 100vw', eager: i === 0, ratio: GAL_RATIO });
    }).join('') + '</div>';
    if (photos.length > 1) {
      h += '<div class="sp-dots">' + photos.map(function (_, i) {
        return '<span class="sp-dot' + (i === 0 ? ' is-on' : '') + '"></span>';
      }).join('') + '</div>';
    }
    h += '<div class="sp-body">' +
      '<div class="eyebrow is-accent">EBUTECH</div>' +
      '<h1 class="sp-name">' + esc(p.name) + '</h1>' +
      (p.tagline ? '<p class="sp-tagline">' + esc(p.tagline) + '</p>' : '') +
      '<div class="sp-price-row is-big">' +
        '<span class="sp-price">' + esc(naira(p.priceNaira)) + '</span>' +
        (p.compareAtNaira && p.compareAtNaira > p.priceNaira
          ? '<span class="sp-was">' + esc(naira(p.compareAtNaira)) + '</span>' : '') +
      '</div>' +
      '<div class="sp-avail-row">' + shopAvail(p.availability) + '</div>' +
      (!s.open ? '<p class="sp-soon">Ordering opens soon. Add it to your basket now and check out when it opens.</p>' : '') +
      /* The promises in one card, the highlights and the spec sheet in
         theirs: the app's product page, row for row. */
      '<div class="sp-promises sp-card">' +
        '<div class="sp-promise">' + icon('i-box') + '<div><div class="sp-promise-h">' +
          esc(p.deliveryFeeNaira ? 'Delivery ' + naira(p.deliveryFeeNaira) : 'Free delivery') + '</div>' +
          (p.deliveryNote ? '<div class="sp-promise-l">' + esc(p.deliveryNote) + '</div>' : '') + '</div></div>' +
        (p.warranty ? '<div class="sp-promise">' + icon('i-shield') + '<div><div class="sp-promise-h">Warranty</div>' +
          '<div class="sp-promise-l">' + esc(p.warranty) + '</div></div></div>' : '') +
        '<div class="sp-promise">' + icon('i-lock') + '<div><div class="sp-promise-h">Paid to EBUTECH</div>' +
          '<div class="sp-promise-l">' + esc(payWaysLine()) + '</div></div></div>' +
      '</div>' +
      (p.highlights && p.highlights.length ? '<div class="sp-sec"><div class="eyebrow">Highlights</div>' +
        '<div class="sp-card sp-hls">' + p.highlights.map(function (x) {
          return '<div class="sp-hl"><i class="sp-hl-mark">' + icon('i-tick') + '</i><span>' + esc(x) + '</span></div>';
        }).join('') + '</div></div>' : '') +
      (p.description ? '<div class="sp-sec"><div class="eyebrow">About it</div>' +
        '<p class="sp-desc">' + esc(p.description) + '</p></div>' : '') +
      (p.specs && p.specs.length ? '<div class="sp-sec"><div class="eyebrow">Specifications</div>' +
        '<div class="sp-specs sp-card">' + p.specs.map(function (x) {
          return '<div class="sp-spec"><span class="sp-spec-l">' + esc(x.label) + '</span>' +
            '<span class="sp-spec-v">' + esc(x.value) + '</span></div>';
        }).join('') + '</div></div>' : '') +
    '</div>';

    var added = s.added === p.id;
    /* The bar: what it would cost, a quiet "in basket" chip (no arrow), then
       the quantity and the one button. The app's product bar. */
    h += '<div class="bk-bar sp-bar">' +
      '<div class="sp-bar-top">' +
        '<span class="sp-bar-total">' + esc(naira(soldOut || maxNow <= 0 ? p.priceNaira : p.priceNaira * qty)) + '</span>' +
        (inBasket ? '<button type="button" class="sp-inbasket" data-go="cart" aria-label="' +
          esc(inBasket + ' in your basket. View basket') + '">' + icon('i-bag') +
          '<span>' + esc(inBasket + ' in basket') + '</span><span class="sp-inbasket-l">View</span></button>' : '') +
      '</div>' +
      '<div class="sp-bar-row">' +
        (!soldOut && maxNow > 0 ? shopStepper(p.id, qty, maxNow) : '') +
        '<button class="btn sp-add' + (added ? ' is-done' : '') + '" data-sp-add="' + esc(p.slug) + '"' +
          (soldOut || maxNow <= 0 ? ' disabled' : '') + '>' +
          (added ? icon('i-check') + '<span>Added</span>'
            : soldOut ? '<span>Out of stock</span>'
            : maxNow <= 0 ? '<span>Most you can order</span>'
            : '<span>Add to basket</span>') +
        '</button>' +
      '</div>' +
    '</div>';
    return '<div class="bk">' + h + '</div>';
  }

  /* ── #/cart ─────────────────────────────────────────────────────────── */
  function viewCart() {
    var s = state.shop;
    var lines = cartRead();
    var h = subHead('Basket', null, 'store');
    if (!lines.length) {
      return h + '<div class="empty"><div class="empty-title">Your basket is empty</div>' +
        '<p class="empty-text">Products you add from the store wait here until you check out.</p></div>';
    }
    var q = s.quote;
    var lineOf = function (l) { return q ? q.lines.filter(function (x) { return x.productId === l.productId; })[0] : null; };
    var probOf = function (l) { return q ? q.problems.filter(function (x) { return x.productId === l.productId; })[0] : null; };

    h += '<div class="sp-lines">' + lines.map(function (l) {
      var ql = lineOf(l);
      var pr = probOf(l);
      var dead = pr && ['unavailable', 'unpriced', 'out_of_stock'].indexOf(pr.code) !== -1;
      return '<div class="sp-line' + (dead ? ' is-dead' : '') + '">' +
        '<button class="sp-line-img" data-product="' + esc(l.slug) + '" aria-label="Open ' + esc(l.name) + '">' +
          shopImg((ql && ql.image) || l.image, 'sp-thumb') + '</button>' +
        '<div class="sp-line-b">' +
          '<div class="sp-line-n">' + esc(l.name) + '</div>' +
          '<div class="sp-line-u">' + (ql ? esc(naira(ql.unitNaira) + ' each') : (s.quoteBusy ? 'Pricing' : '&nbsp;')) + '</div>' +
          (pr ? '<div class="sp-problem">' + esc(pr.message) + '</div>' : '') +
          '<div class="sp-line-f">' +
            (!dead ? shopStepper(l.productId, l.qty, capOf(l), true) : '') +
            '<span class="sp-grow"></span>' +
            (ql && !dead ? '<span class="sp-line-t">' + esc(naira(ql.lineNaira)) + '</span>' : '') +
            '<button class="icon-btn sp-bin" data-sp-remove="' + esc(l.productId) + '" aria-label="Remove ' + esc(l.name) + '">' +
              icon('i-trash') + '</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    }).join('') + '</div>';

    if (q && q.lines.length) {
      h += '<div class="price-block sp-sum"><div class="eyebrow" style="margin-bottom:6px">Summary</div>' +
        moneyRow('Items', naira(q.subtotalNaira)) +
        moneyRow('Delivery', q.deliveryNaira ? naira(q.deliveryNaira) : 'Free',
          q.lines.length > 1 ? 'One delivery for the whole order' : null) +
        moneyRow('Total', naira(q.totalNaira), null, true) +
      '</div>';
    }
    if (s.quoteError) h += '<p class="sp-err">' + esc(s.quoteError) + '</p>';

    var blocking = (q ? q.problems : []).filter(function (pr) {
      return ['unavailable', 'unpriced', 'out_of_stock', 'empty', 'too_many_lines'].indexOf(pr.code) !== -1;
    });
    var closed = !s.open;
    var can = q && q.lines.length && !blocking.length && !s.quoteBusy && !closed;
    if (closed) {
      h += '<p class="sp-soon sp-pad">EBUTECH is getting ready to take orders. Your basket is kept for you until then.</p>';
    }
    if (GUEST) {
      /* SIGN IN TO BUY. The basket stays in this browser and joins the
         account's after signing in; the next screen is the checkout. */
      var nextQ = '?next=' + encodeURIComponent(accountHref('checkout'));
      h += '<div class="bk-bar sp-bar">' +
        (can ? '<a class="btn bk-pay" href="' + esc(LINK.login + nextQ) + '"><span>Sign in to check out</span>' + icon('i-lock') + '</a>'
          : '<button class="btn bk-pay" disabled><span>' + esc(closed ? 'Ordering opens soon' : 'Check out') + '</span>' + icon('i-lock') + '</button>') +
        (can ? '<a class="bk-sub" href="' + esc(LINK.create + nextQ) + '">New here? Create an account</a>' : '') +
      '</div>';
      return '<div class="bk">' + h + '</div>';
    }
    h += '<div class="bk-bar sp-bar"><button class="btn bk-pay" data-go="checkout"' + (can ? '' : ' disabled') + '>' +
      '<span>' + esc(closed ? 'Ordering opens soon' : q ? 'Check out · ' + naira(q.totalNaira) : 'Check out') + '</span>' +
      icon('i-lock') + '</button></div>';
    return '<div class="bk">' + h + '</div>';
  }

  /* ── #/checkout ─────────────────────────────────────────────────────── */
  function viewCheckout() {
    var s = state.shop;
    var c = state.client || {};
    var h = subHead('Checkout', null, 'cart');
    if (!cartRead().length && s.leaving) return h + '<div class="skeleton skeleton-card"></div>';
    if (!cartRead().length) {
      return h + '<div class="empty"><div class="empty-title">Your basket is empty</div>' +
        '<p class="empty-text">Add something from the store first.</p></div>';
    }
    var saved = c.addresses || [];
    var home = saved.filter(function (a) { return a.isDefault; })[0] || saved[0] || null;
    if (s.picked === undefined) s.picked = home ? home.id : null;
    var pickedAddr = saved.filter(function (a) { return a.id === s.picked; })[0] || null;
    var q = s.quote;
    var w = state.wallet;
    var total = q ? q.totalNaira : 0;
    var covers = !!w && Number(w.balance || 0) >= total && total > 0;

    /* The fields keep their ids, so a background re-render puts back what was
       typed (captureInputs). Their FIRST value is the account's and the
       chosen saved address. */
    var val = function (id, fallback) {
      var el = document.getElementById(id);
      return el ? el.value : (fallback || '');
    };
    var addrVal = pickedAddr ? pickedAddr.address : val('coAddr');
    var stateVal = pickedAddr ? (pickedAddr.state || '') : val('coState');
    var miss = s.tried ? shopMissing() : {};

    h += '<div class="sp-co"><div class="eyebrow">Deliver to</div>';
    if (saved.length) {
      h += '<div class="sp-chips">' + saved.map(function (a) {
        var on = s.picked === a.id;
        return '<button type="button" class="sp-chip' + (on ? ' is-on' : '') + '" data-sp-pick="' + esc(a.id) + '">' +
          icon('i-pin') + '<span>' + esc(a.label || 'Saved address') + '</span></button>';
      }).join('') +
        '<button type="button" class="sp-chip' + (s.picked === null ? ' is-on' : '') + '" data-sp-pick="">' +
          icon('i-plus') + '<span>Somewhere else</span></button></div>';
    }
    h += shopField('Name', '<input class="field" id="coName" type="text" maxlength="120" autocomplete="name" ' +
        'placeholder="Who receives it" value="' + esc(val('coName', c.fullName)) + '" />', miss.name) +
      shopField('Phone', '<input class="field" id="coPhone" type="tel" maxlength="20" autocomplete="tel" ' +
        'placeholder="0801 234 5678" value="' + esc(val('coPhone', c.phone)) + '" />', miss.phone,
        'The rider calls this number on the way') +
      shopField('Address', '<textarea class="field" id="coAddr" rows="3" maxlength="300" ' +
        'placeholder="House number, street, area">' + esc(addrVal) + '</textarea>', miss.address) +
      shopField('State', '<select class="field" id="coState"><option value="">Choose your state</option>' +
        NG_STATES.map(function (x) {
          return '<option value="' + esc(x) + '"' + (x === stateVal ? ' selected' : '') + '>' + esc(x) + '</option>';
        }).join('') + '</select>', miss.state) +
      shopField('Notes for the rider', '<input class="field" id="coNotes" type="text" maxlength="300" ' +
        'placeholder="Optional" value="' + esc(val('coNotes')) + '" />', null,
        'Optional: a landmark, a gate colour, a time to avoid') +
    '</div>';

    /* Only the rails this client has (payAccess): the card for everybody,
       transfer and EBUPAY for the pilot. A choice the server would refuse is
       moved back to the card before it is drawn. */
    var acc = payAccess();
    /* PAYSTACK SWITCHED OFF: no card and no Paystack transfer; the order is
       paid by bank transfer to EBUTECH's own account, confirmed by staff. */
    var fallbackM = acc.manual ? 'manual' : 'card';
    if ((s.method === 'transfer' && (!acc.payByTransfer || acc.manual)) || (s.method === 'ebupay' && !acc.ebupay)
      || (s.method === 'card' && acc.manual) || (s.method === 'manual' && !acc.manual)) s.method = fallbackM;
    h += '<div class="sp-co"><div class="eyebrow">Pay with</div><div class="sp-opts">' +
      (acc.manual ? shopOpt('manual', 'i-building', 'Bank transfer to EBUTECH', 'From your own bank account', false)
        : acc.payByTransfer ? shopOpt('transfer', 'i-building', 'Bank transfer', 'An account number right here in the app', false) : '') +
      (acc.ebupay ? shopOpt('ebupay', 'i-wallet', 'EBUPAY balance',
        !w ? 'Pay with your PIN'
          : covers ? naira(w.balance) + ' available'
          : naira(w.balance) + ' available, ' + naira(Math.max(0, total - Number(w.balance || 0))) + ' short',
        !!w && !covers) : '') +
      (acc.manual ? '' : shopOpt('card', 'i-card', 'Card', 'On Paystack\'s secure card page', false)) +
    '</div></div>';

    if (q) {
      h += '<div class="price-block sp-sum"><div class="eyebrow" style="margin-bottom:6px">Summary</div>' +
        q.lines.map(function (l) {
          return moneyRow(l.qty > 1 ? l.name + ' × ' + l.qty : l.name, naira(l.lineNaira));
        }).join('') +
        moneyRow('Delivery', q.deliveryNaira ? naira(q.deliveryNaira) : 'Free') +
        moneyRow('Total', naira(q.totalNaira), null, true) +
        (q.problems.length ? '<p class="sp-err">' + esc(q.problems[0].message) + '</p>' : '') +
      '</div>';
    }
    if (s.placeError) h += '<p class="sp-err sp-pad">' + esc(s.placeError) + '</p>';
    h += '<p class="sp-fine">' + (acc.manual
      ? 'Paid to EBUTECH, never to a person. We hold your order for two days.'
      : 'Paid to EBUTECH, never to a person. Your order is held for you for two hours while you pay.') + '</p>';

    var blocked = !q || !q.ok || !s.open || (s.method === 'ebupay' && !!w && !covers);
    h += '<div class="bk-bar sp-bar"><button class="btn bk-pay" data-sp-place' + (blocked || s.placing ? ' disabled' : '') + '>' +
      (s.placing || state.transferStarting ? '<span>Placing your order</span>' + DOTS
        : '<span>' + esc(!s.open ? 'Ordering opens soon' : q ? 'Place order · ' + naira(q.totalNaira) : 'Place order') + '</span>' + icon('i-lock')) +
    '</button></div>';
    /* Placing the order: the EBUTECH loader over the page until the order
       exists and the next page opens (the app's LoaderCover). */
    if (s.placing || state.transferStarting) {
      h += '<div class="ld-cover" role="status" aria-live="polite">' + ebuLoader(80) +
        '<div class="pc-title">Placing your order<span class="pc-dots" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span></div></div>';
    }
    return '<div class="bk">' + h + '</div>';
  }
  function shopField(label, input, error, hint) {
    return '<label class="sp-field"><span class="field-label">' + esc(label) + '</span>' + input +
      (error ? '<span class="sp-field-err">' + esc(error) + '</span>'
        : hint ? '<span class="sp-field-hint">' + esc(hint) + '</span>' : '') + '</label>';
  }
  function shopOpt(key, ic, title, line, warn) {
    var on = state.shop.method === key;
    return '<button type="button" class="sp-opt' + (on ? ' is-on' : '') + '" data-sp-method="' + key + '" ' +
        'role="radio" aria-checked="' + on + '">' +
      '<span class="sp-opt-ic">' + icon(ic) + '</span>' +
      '<span class="sp-opt-b"><span class="sp-opt-t">' + esc(title) + '</span>' +
        '<span class="sp-opt-l' + (warn ? ' is-warn' : '') + '">' + esc(line) + '</span></span>' +
      '<span class="sp-radio"></span>' +
    '</button>';
  }
  function shopMissing() {
    var v = function (id) { var el = document.getElementById(id); return el ? String(el.value || '').trim() : ''; };
    return {
      name: !v('coName') ? 'Who should we hand it to?' : null,
      phone: v('coPhone').replace(/\D/g, '').length < 10 ? 'A phone number the rider can call' : null,
      address: v('coAddr').length < 6 ? 'The full address, so the rider can find it' : null,
      state: !v('coState') ? 'Choose a state' : null,
    };
  }
  function placeOrder() {
    var s = state.shop;
    s.tried = true;
    var miss = shopMissing();
    if (miss.name || miss.phone || miss.address || miss.state) { render(); return; }
    var v = function (id) { var el = document.getElementById(id); return el ? String(el.value || '').trim() : ''; };
    var delivery = { name: v('coName'), phone: v('coPhone'), address: v('coAddr'), state: v('coState'), notes: v('coNotes') };
    s.placing = true;
    s.placeError = null;
    render();
    /* TWO HANDLERS, NOT .then().catch(). A .catch() after the success
       handler also caught anything that went wrong AFTER the order existed
       (opening the transfer, drawing the order), and wrote "could not be
       placed" over an order that was placed and a basket already emptied.
       Only the request's own failure is a failure to place; anything after
       lands on the order, which offers every way to pay it. */
    api('POST', SHOP + '/orders', { items: cartBasket(), delivery: delivery }).then(function (d) {
      var o = d.data;
      try { afterPlaced(o); } catch (err) {
        s.placing = false;
        state.shop.notice[o.number] = { ok: false, message: 'Your order is placed. The payment did not open, so choose how to pay below.' };
        go('order', o.number, { replace: true });
      }
    }, function (e) {
      s.placing = false;
      s.placeError = e.message;
      if (e.code === 'BASKET_CHANGED') loadQuote().then(render);
      render();
    });

    function afterPlaced(o) {
      /* THE ORDER EXISTS. The checkout is on its way out and must not draw
         "Your basket is empty" while the payment opens (viewCheckout). */
      s.leaving = o.number;
      s.placing = false;
      s.tried = false;
      cartWrite([]);
      s.quote = null;
      s.orders = null;
      s.order[o.number] = o;
      if (s.method === 'transfer' || s.method === 'manual') {
        /* The order exists and is held either way: a refused transfer
           rail lands on the order, which says why and offers the rest.
           This history entry becomes the order first, so Back from the
           payment lands on the order, not on an emptied checkout. */
        history.replaceState(history.state, '', '#/order/' + encodeURIComponent(o.number));
        state.shop.notice[o.number] = null;
        startTransfer({ purpose: 'order', order: o.number }, function (e) {
          if (e.code === 'NAME_REQUIRED') { go('pay-name', o.number); return; }
          state.shop.notice[o.number] = { ok: false, message: e.message };
          go('order', o.number);
        });
        return;
      }
      if (s.method === 'ebupay') {
        state.shop.notice[o.number] = null;
        go('order', o.number, { replace: true });
        startPayPin(o.number);
        return;
      }
      /* SAME TAB. Paystack's callback is this order's page
         (LINKS.accountOrder), so leaving in place brings them back to it. */
      if (/^https:\/\//.test(String(o.payment && o.payment.checkoutUrl || '').trim())) {
        /* This entry becomes the order before leaving, as the transfer does
           above: the browser's Back from Paystack then lands on the unpaid
           order and its ways to pay, not on an emptied checkout. */
        history.replaceState(history.state, '', '#/order/' + encodeURIComponent(o.number));
        location.assign(String(o.payment.checkoutUrl).trim());
        return;
      }
      go('order', o.number, { replace: true });
    }
  }

  /* ── #/orders ───────────────────────────────────────────────────────── */
  function viewOrders() {
    var s = state.shop;
    var h = subHead('My orders', null, 'account');
    if (!s.orders && s.ordersError) return h + errorBlock(s.ordersError, 'data-sp-retry');
    if (!s.orders) return h + '<div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div>';
    if (!s.orders.length) {
      return h + '<div class="empty"><div class="empty-title">No orders yet</div>' +
        '<p class="empty-text">What you buy from the EBUTECH STORE appears here, from payment to your door.</p></div>';
    }
    /* AN ORDER HISTORY, as the app's (app/(client)/orders.tsx): newest
       first, under the month each was placed in, and each row two lines,
       the product and where it stands on the left, the amount and the date
       on the right. A cancelled amount is struck through. */
    var sorted = s.orders.slice().sort(function (a, b) {
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });
    var months = [];
    sorted.forEach(function (o) {
      var t = monthOf(o.createdAt);
      if (!months.length || months[months.length - 1].title !== t) months.push({ title: t, orders: [] });
      months[months.length - 1].orders.push(o);
    });
    return h + '<div class="sp-orders">' + months.map(function (g) {
      return '<div class="sp-omonth"><div class="eyebrow sp-omonth-t">' + esc(g.title) + '</div>' +
        '<div class="sp-ocard-list">' + g.orders.map(function (o) {
          var word = HISTORY_WORDS[o.status] || o.status;
          return '<button class="sp-orow is-' + esc(o.status) + '" data-order="' + esc(o.number) + '" aria-label="' +
              esc(orderSummary(o) + ', ' + word + ', ' + naira(o.totalNaira) + ', ' + fmtShort(o.createdAt)) + '">' +
            shopImg(o.items[0] && o.items[0].image, 'sp-thumb is-xs') +
            '<span class="sp-orow-b">' +
              '<span class="sp-orow-w">' + esc(orderSummary(o)) + '</span>' +
              '<span class="sp-orow-s">' + esc(word) + '</span>' +
            '</span>' +
            '<span class="sp-orow-r">' +
              '<span class="sp-orow-t">' + esc(naira(o.totalNaira)) + '</span>' +
              '<span class="sp-orow-d">' + esc(fmtShort(o.createdAt)) + '</span>' +
            '</span>' +
          '</button>';
        }).join('') + '</div></div>';
    }).join('') + '</div>';
  }
  /** Where an order stands, in the word a history uses (the app's HISTORY_WORDS). */
  var HISTORY_WORDS = {
    pending_payment: 'Payment due', paid: 'Paid', processing: 'Processing',
    shipped: 'Shipped', delivered: 'Completed', cancelled: 'Cancelled'
  };
  /** "October", or "October 2025" for a year that is not this one. */
  function monthOf(iso) {
    var d = asDate(iso);
    if (!d) return 'Earlier';
    return d.toLocaleDateString('en-NG', d.getFullYear() === new Date().getFullYear()
      ? { month: 'long' } : { month: 'long', year: 'numeric' });
  }
  function fmtShort(iso) {
    var d = asDate(iso);
    return d ? d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short' }) : '';
  }

  /* ── #/order/EBS-XXXXXX ─────────────────────────────────────────────── */
  function viewOrder() {
    var s = state.shop;
    var acc = payAccess();
    var n = state.param;
    var o = s.order[n];
    var h = subHead('Order', null, 'orders');
    if (!o && s.orderError[n]) return h + errorBlock(s.orderError[n], 'data-sp-retry');
    if (!o) return h + '<div class="skeleton skeleton-card"></div>';

    var words = ORDER_WORDS[o.status] || ORDER_WORDS.pending_payment;
    var owed = o.status === 'pending_payment';
    h += '<div class="sp-ohead">' +
      /* One row, as the app: where the order is, and its number. The big
         title only repeated the word ("Cancelled", "Cancelled"). */
      '<div class="eyebrow' + (owed ? ' is-accent' : '') + '">' + esc(words.tag) + '</div>' +
      '<button type="button" class="code-copy sp-code" data-copy="' + esc(o.number) + '" aria-label="Copy order number">' +
        '<span>' + esc(o.number) + '</span>' + icon('i-copy') + '</button>' +
    '</div>';

    var note = s.notice[n];
    if (note) {
      h += '<div class="sp-notice ' + (note.ok ? 'is-ok' : 'is-bad') + '">' +
        icon(note.ok ? 'i-tick' : 'i-flag') + '<span>' + esc(note.message) + '</span></div>';
    }

    /* What was bought, on top: each one a card that opens its product. */
    h += '<div class="sp-ocards">' + o.items.map(function (l) {
      return '<button type="button" class="sp-ocard" data-product="' + esc(l.slug) + '" aria-label="' +
          esc(l.name + ', ' + naira(l.unitNaira) + ', quantity ' + l.qty + '. Open the product') + '">' +
        shopImg(l.image, 'sp-thumb sp-ocard-img') +
        '<span class="sp-ocard-b"><span class="sp-ocard-n">' + esc(l.name) + '</span>' +
          '<span class="sp-ocard-p">' + esc(naira(l.unitNaira)) + '</span>' +
          '<span class="sp-ocard-q">' + esc('Qty: ' + l.qty) + '</span></span>' +
        icon('i-chev') + '</button>';
    }).join('') + '</div>';

    var oManual = !!(o.payment && o.payment.method === 'manual');
    var oLive = !!(o.payment && manualLive(o.payment.manualPayment));
    if (owed) {
      var confirm = s.confirmCancel === n;
      h += '<div class="sp-owe">' +
        '<div class="sp-owe-l">To pay</div>' +
        '<div class="sp-owe-v">' + esc(naira(o.totalNaira)) + '</div>' +
        (o.expiresAt ? '<div class="sp-owe-h">We hold your items until ' + esc(holdUntil(o.expiresAt)) + '.</div>' : '') +
        /* Paystack off: a bank transfer to EBUTECH, confirmed by staff, and
           no card. EBUPAY still pays (a balance is not Paystack). */
        (oManual || oLive ? manualPayBlock({
          amount: o.totalNaira, manual: o.payment.manual, started: o.payment.manualPayment, signedIn: true,
          startAttr: 'data-sp-paytransfer="' + esc(n) + '"', problem: state.manualProblem[n],
        }) : '') +
        /* By transfer first: an account number on a page of its own, never
           a link (#/transfer). Then EBUPAY, then the card. Transfer and
           EBUPAY only for a client the server lets in (payAccess); the
           card for everybody, and it leads when it is the only way. */
        (acc.payByTransfer && !oManual
          ? '<button class="btn bk-pay" data-sp-paytransfer="' + esc(n) + '"' + (state.transferStarting ? ' disabled' : '') + '>' +
            (state.transferStarting ? DOTS
              : '<span>Pay ' + esc(naira(o.totalNaira)) + ' by transfer</span>' + icon('i-building')) + '</button>'
          : '') +
        /* Not while staff are checking a transfer for it: that would be
           paying twice. */
        (acc.ebupay && !(o.payment && o.payment.manualPayment && o.payment.manualPayment.status === 'processing')
          ? '<button class="btn btn-quiet" data-sp-paywallet="' + esc(n) + '">' + icon('i-wallet', 'inline-ic') + ' Pay from EBUPAY</button>'
          : '') +
        (oManual ? '' : '<button class="btn' + (acc.payByTransfer || acc.ebupay ? ' btn-quiet' : ' bk-pay') + '" data-sp-paycard="' + esc(n) + '"' + (s.paying === n ? ' disabled' : '') + '>' +
          (s.paying === n ? DOTS
            : acc.payByTransfer || acc.ebupay ? icon('i-card', 'inline-ic') + ' Pay by card'
              : '<span>Pay ' + esc(naira(o.totalNaira)) + ' by card</span>' + icon('i-card')) + '</button>') +
        '<button type="button" class="bk-sub" data-sp-cancel="' + esc(n) + '"' + (s.cancelling ? ' disabled' : '') + '>' +
          esc(confirm ? 'Tap again to cancel the order' : 'Cancel order') + '</button>' +
      '</div>';
    }

    /* THE JOURNEY (the app's OrderJourney, the same entries as
       src/orderJourney.ts): the step it is at as a card, every step behind
       it newest first with a check, a tap for its details. */
    var jr = orderJourney(o);
    var heroTone = jr.hero.tone;
    h += '<div class="sp-sec sp-pad"><div class="eyebrow">Progress</div><div class="oj">' +
      '<div class="oj-hero is-' + heroTone + '">' +
        '<span class="oj-hero-mark">' + icon(OJ_ICON[jr.hero.key] || 'i-clock') + '</span>' +
        '<span class="oj-body"><span class="oj-hero-t">' + esc(jr.hero.title) + '</span>' +
          (jr.hero.at ? '<span class="oj-time">' + esc(ojWhen(jr.hero.at)) + '</span>' : '') +
          jr.hero.lines.map(function (l) { return '<span class="oj-line">' + esc(l) + '</span>'; }).join('') +
        '</span></div>' +
      jr.rest.map(function (e, i) {
        var open = s.ojOpen === n + ':' + e.key;
        return '<button type="button" class="oj-row' + (open ? ' is-open' : '') + (i === jr.rest.length - 1 ? ' is-last' : '') + '"' +
            ' data-oj="' + esc(e.key) + '" aria-expanded="' + open + '">' +
          '<span class="oj-spine"><span class="oj-mark">' + icon('i-tick') + '</span></span>' +
          '<span class="oj-body"><span class="oj-title-row"><span class="oj-title">' + esc(e.title) + '</span>' +
            icon('i-down', 'oj-chev') + '</span>' +
            (e.at ? '<span class="oj-time">' + esc(ojWhen(e.at)) + '</span>' : '') +
            (open ? e.lines.map(function (l) { return '<span class="oj-line">' + esc(l) + '</span>'; }).join('') : '') +
          '</span></button>';
      }).join('') + '</div></div>';

    h += '<div class="sp-sec sp-pad"><div class="eyebrow">Summary</div>' +
      '<div style="margin-top:6px">' +
        moneyRow('Items', naira(o.subtotalNaira)) +
        moneyRow('Delivery', o.deliveryNaira ? naira(o.deliveryNaira) : 'Free') +
        moneyRow(owed ? 'Total' : 'Total paid', naira(o.totalNaira), null, true) +
      '</div></div>';

    var d = o.delivery || {};
    h += '<div class="sp-sec sp-pad"><div class="eyebrow">Deliver to</div>' +
      '<div class="sp-addr-n">' + esc(d.name) + '</div>' +
      '<div class="sp-addr">' + esc(d.address + ', ' + d.state) + '</div>' +
      '<div class="sp-addr">' + esc(d.phone) + '</div>' +
      (d.notes ? '<div class="sp-addr-note">' + esc(d.notes) + '</div>' : '') +
    '</div>';
    h += group('Help', [rowBtn('i-help', 'EBUTECH Support', 'A question about this order', 'data-sup-ctx="order:' + esc(o.number) + '"')]);
    return h;
  }

  /* Pay an order by card: the checkout link it already has, or a fresh one. */
  function payOrderByCard(n) {
    var s = state.shop;
    var o = s.order[n];
    var url = o && o.payment && o.payment.checkoutUrl;
    if (/^https:\/\//.test(String(url || '').trim())) { location.assign(String(url).trim()); return; }
    s.paying = n;
    render();
    api('POST', SHOP + '/orders/' + encodeURIComponent(n) + '/checkout').then(function (d) {
      var u = d && d.data && d.data.checkoutUrl;
      if (d && d.data && d.data.alreadyPaid) { s.paying = null; loadOrder(n).then(render); return; }
      if (!/^https:\/\//.test(String(u || '').trim())) throw new Error('The payment page could not be opened.');
      location.assign(String(u).trim());
    }).catch(function (e) {
      s.paying = null;
      s.notice[n] = { ok: false, message: e.message };
      render();
    });
  }
  function cancelOrder(n) {
    var s = state.shop;
    if (s.confirmCancel !== n) { s.confirmCancel = n; render(); return; }
    s.cancelling = true;
    render();
    api('POST', SHOP + '/orders/' + encodeURIComponent(n) + '/cancel').then(function (d) {
      s.order[n] = d.data;
      s.orders = null;
      s.products = null;
    }).catch(function (e) {
      s.notice[n] = { ok: false, message: e.message };
    }).then(function () {
      s.cancelling = false;
      s.confirmCancel = null;
      render();
    });
  }

  /* ── Home: the store's products ───────────────────────────────────────
     THE PRODUCTS THEMSELVES, not a row about them (the owner asked for the
     first products, with their pictures, and no "EBUTECH products"). Up to
     three tiles, two when there are two, one product as a wide card, and
     only a product ready to be shown off (showcaseReady). With nothing ready,
     one plain way into the store stays. The app's Home, the same row. */
  /* Ready to SHOWCASE: a photo, a name, a price and stock. The server says
     (utils/shopShowcase.js, `showcase.ready`); this is the same rule for a
     response that does not carry it. The store itself lists everything. */
  function showcaseReady(p) {
    if (!p) return false;
    if (p.showcase) return !!p.showcase.ready;
    return !!(p.images && p.images[0] && p.images[0].url) &&
      String(p.name || '').trim().length >= 2 &&
      Number(p.priceNaira) > 0 &&
      !(p.availability && p.availability.state === 'out_of_stock');
  }
  function homeShop() {
    var ready = (state.shop.products || []).filter(showcaseReady);
    var head = '<div class="rule is-strong" style="margin-top:22px"></div>' +
      '<div class="sec hs-head"><span class="eyebrow">Store</span>' +
        '<button type="button" class="hs-all" data-go="store" aria-label="Open the EBUTECH STORE">All' + icon('i-chev') + '</button>' +
      '</div>';
    var tile = function (p, wide) {
      var img = p.images[0].url;
      return '<button type="button" class="hs-tile' + (wide ? ' is-wide' : '') + '" data-product="' + esc(p.slug) + '" ' +
          'aria-label="' + esc(p.name + ', ' + naira(p.priceNaira)) + '">' +
        shopImg(img, 'hs-img', { ratio: 1 }) +
        '<span class="hs-b"><span class="hs-name">' + esc(p.name) + '</span>' +
          '<span class="hs-price">' + esc(naira(p.priceNaira)) + '</span></span>' +
        (wide ? '<span class="hs-go">' + icon('i-arrow') + '</span>' : '') +
      '</button>';
    };
    if (ready.length === 1) return head + '<div class="hs-row is-one">' + tile(ready[0], true) + '</div>';
    if (ready.length) {
      var n = ready.length >= 3 ? 3 : 2;
      return head + '<div class="hs-row" style="--cols:' + n + '">' +
        ready.slice(0, n).map(function (p) { return tile(p, false); }).join('') + '</div>';
    }
    return head + '<button class="sp-entry" data-go="store" aria-label="Open the EBUTECH STORE">' +
      '<span class="sp-entry-art is-icon">' + icon('i-bag') + '</span>' +
      '<span class="sp-entry-b"><span class="sp-entry-t">Visit the store</span></span>' +
      '<span class="sp-entry-go">' + icon('i-arrow') + '</span>' +
    '</button>';
  }

  /* ── AN EBUTECH OFFER, NOW AND THEN ─────────────────────────────────────
   *
   * The admin says WHAT is on offer (a product switched on as Hot, Trending or
   * New; GET /api/shop/promo). This browser says WHEN, by the app's rules
   * (src/promo.ts), number for number:
   *
   *   once a session and at most once a day; never while a job is moving, a
   *   bill is waiting or the EBUPAY card is asking something; close or Not now
   *   puts that product away for three days, the third close for a month;
   *   opening it counts as seen for a week; "Hide offers for a week" hides
   *   them all for seven days.
   *
   * Kept in localStorage: which ads somebody closed is not worth a round trip.
   * Drawn OUTSIDE the view, on the body, so a re-render underneath (the live
   * poll redraws Home) can never wipe it out from under a finger. */
  var PROMO_KEY = 'ebutech_promo_v1';
  var PROMO_DAY = 24 * 60 * 60 * 1000;
  var PROMO = {
    delayMs: 1800, gapMs: 20 * 60 * 60 * 1000, laterMs: 3 * PROMO_DAY,
    retireAfter: 3, retireMs: 30 * PROMO_DAY, openedMs: 7 * PROMO_DAY, hideAllMs: 7 * PROMO_DAY,
  };
  var PROMO_TAG = {
    hot: ['Hot right now', 'i-flame'], trending: ['Trending', 'i-trend'], new: ['New from EBUTECH', 'i-spark'],
  };
  var promoSession = false;
  var promoTimer = null;

  function promoStore() {
    try { var v = JSON.parse(window.localStorage.getItem(PROMO_KEY) || '{}'); return v && typeof v === 'object' ? v : {}; }
    catch (e) { return {}; }
  }
  function promoSave(v) {
    try { window.localStorage.setItem(PROMO_KEY, JSON.stringify(v)); } catch (e) { /* best effort */ }
  }
  function promoMayShow(now) {
    if (promoSession) return false;
    var s = promoStore();
    if ((s.hideAllUntil || 0) > now) return false;
    return !(s.lastShownAt && now - s.lastShownAt < PROMO.gapMs);
  }
  function pickPromo(list, now) {
    var mem = promoStore().products || {};
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (!p || !p.promo) continue;
      // Only a product worth showing off: photo, name, price, in stock.
      if (!showcaseReady(p)) continue;
      if (((mem[p.id] || {}).until || 0) > now) continue;
      return p;
    }
    return null;
  }
  function answerPromo(id, how) {
    promoSession = true;
    var now = Date.now();
    var s = promoStore();
    s.products = s.products || {};
    var m = s.products[id] || {};
    if (how === 'week') {
      s.hideAllUntil = now + PROMO.hideAllMs;
      m.until = Math.max(m.until || 0, now + PROMO.hideAllMs);
    } else if (how === 'opened') {
      m.until = now + PROMO.openedMs;
    } else {
      m.closes = (m.closes || 0) + 1;
      m.until = now + (m.closes >= PROMO.retireAfter ? PROMO.retireMs : PROMO.laterMs);
    }
    s.products[id] = m;
    promoSave(s);
  }

  /** Home asks, a beat after it settles. Bookings not in yet: ask again once
      they are, rather than deciding against an empty list. */
  function maybeOffer(tries) {
    if (promoTimer) clearTimeout(promoTimer);
    promoTimer = setTimeout(function () {
      promoTimer = null;
      if (state.view !== 'home' || document.querySelector('[data-promo-root]')) return;
      var all = state.bookings;
      if (!all) { if ((tries || 0) < 3) maybeOffer((tries || 0) + 1); return; }
      var busy = all.some(function (b) {
        return UNDERWAY.indexOf(b.stage) !== -1 || b.stage === 'awaiting_payment';
      });
      if (busy) return;
      if (choosePrompt(state.wallet, all.length, 0)) return;   // one ask at a time
      if (!promoMayShow(Date.now())) return;
      api('GET', '/api/shop/promo').then(function (r) {
        var p = pickPromo((r && r.data) || [], Date.now());
        if (!p || state.view !== 'home') return;
        promoSession = true;
        var s = promoStore(); s.lastShownAt = Date.now(); promoSave(s);
        showPromo(p);
      }).catch(function () { /* an offer that could not be fetched is no offer */ });
    }, PROMO.delayMs);
  }

  function showPromo(p) {
    var tag = PROMO_TAG[(p.promo && p.promo.label) || 'hot'] || PROMO_TAG.hot;
    var line = ((p.promo && p.promo.headline) || '').trim() || p.tagline || '';
    var img = p.images && p.images[0] && (p.images[0].url || p.images[0].thumb);
    var low = p.availability && p.availability.state === 'low' ? 'Only ' + p.availability.left + ' left' : '';
    var root = document.createElement('div');
    root.className = 'of-wrap';
    root.setAttribute('data-promo-root', '');
    var off = p.compareAtNaira && p.compareAtNaira > p.priceNaira
      ? Math.round((1 - p.priceNaira / p.compareAtNaira) * 100) : 0;
    /* THE OWNER CALLED THE OLD ONE GENERIC AND WEIRD: a sheet from the
       bottom with an eyebrow and two lines of buttons. Now the app's card
       (src/components/PromoSheet.tsx): it springs out of the middle while the
       page behind it blurs, the photo edge to edge, the tag on glass, the
       name and price in Manrope, one gold View, and the quiet ways out
       inside it. */
    root.innerHTML =
      '<div class="of-shade" data-promo="later"></div>' +
      '<div class="of-sheet" role="dialog" aria-modal="true" tabindex="-1" aria-label="An offer from the EBUTECH STORE">' +
        '<button type="button" class="of-hero" data-promo="open" aria-label="' + esc('View ' + p.name) + '">' +
          shopImg(img, 'of-img', { ratio: 1.1 }) +
        '</button>' +
        '<span class="of-tag">' + icon(tag[1]) + esc(tag[0]) + '</span>' +
        '<button type="button" class="of-close" data-promo="later" aria-label="Close the offer">' + icon('i-close') + '</button>' +
        '<div class="of-body">' +
          '<div class="of-name">' + esc(p.name) + '</div>' +
          (line ? '<p class="of-line">' + esc(line) + '</p>' : '') +
          '<div class="of-buy">' +
            '<div class="of-price">' +
              '<div><span class="of-now">' + esc(naira(p.priceNaira)) + '</span>' +
                (off >= 5 ? '<span class="of-off">' + off + '% off</span>' : '') + '</div>' +
              (off >= 5 ? '<s class="of-was">' + esc(naira(p.compareAtNaira)) + '</s>'
                : low ? '<span class="of-low">' + esc(low) + '</span>' : '') +
            '</div>' +
            '<button type="button" class="of-go" data-promo="open">View</button>' +
          '</div>' +
          '<div class="of-outs">' +
            '<button type="button" class="of-out" data-promo="later">Not now</button>' +
            '<button type="button" class="of-out is-quiet" data-promo="week">No offers for a week</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    var done = false;
    var close = function (how) {
      if (done) return;
      done = true;
      document.removeEventListener('keydown', onKey);
      answerPromo(p.id, how);
      root.classList.add('is-out');
      setTimeout(function () { if (root.parentNode) root.parentNode.removeChild(root); }, 220);
      if (how === 'opened') go('product', p.slug);
    };
    var onKey = function (e) { if (e.key === 'Escape') close('later'); };
    root.addEventListener('click', function (e) {
      var b = e.target.closest('[data-promo]');
      if (!b) return;
      var how = b.getAttribute('data-promo');
      close(how === 'open' ? 'opened' : how);
    });
    document.addEventListener('keydown', onKey);
    root.querySelectorAll('img[data-sp-img]').forEach(function (im) {
      im.addEventListener('error', function () { spImgFail(im); });
      im.addEventListener('load', function () { im.classList.add('is-in'); });
      if (im.complete && im.naturalWidth) im.classList.add('is-in');
    });
    document.body.appendChild(root);
    /* Focus into the dialog itself, so a keyboard user is inside it and Tab
       reaches "See it" first, without a focus ring painted on a button
       nobody has touched yet. */
    var sheet = root.querySelector('.of-sheet');
    if (sheet) setTimeout(function () { sheet.focus({ preventScroll: true }); }, 60);
  }

  /* ══ BANK TRANSFER TO EBUTECH, while Paystack is switched off ══════════════
   *
   * The same block on a booking and an order (the app's ManualPay). ONE
   * BUTTON, NOT A PAGE OF INSTRUCTIONS: the owner asked more than once for
   * fewer words and a flow, so this only starts the payment, and the
   * payment's own page (#/transfer/<ref>) carries the account. Once started,
   * where it got to in a word or two; for somebody signed out (or a mid-job
   * request), the account in place. A missing name on the profile is one
   * question on its own page (#/pay-name/<bill>). Nothing here is proof of
   * payment: only staff confirming the transfer on the server is
   * (utils/payments/manual.js). */
  var MANUAL_STARTED = {
    processing: 'Checking your payment',
    expired: 'Not received yet',
    review_required: 'Being checked',
    refund_pending: 'Refund on its way',
    refunded: 'Returned to your bank',
  };
  function manualLive(m) { return !!m && !!MANUAL_STARTED[m.status]; }
  function manualAccountHtml(m, amount) {
    if (!m || !m.accountNumber) return '';
    var row = function (k, v, copy) {
      return '<div class="job-row"><span class="lbl">' + esc(k) + '</span><span class="val"><strong>' + esc(v) + '</strong>' +
        (copy ? ' <button class="btn-copy" data-copy="' + esc(v) + '" aria-label="Copy ' + esc(k.toLowerCase()) + '">' + icon('i-copy') + '</button>' : '') +
        '</span></div>';
    };
    return '<div class="pay-acct">' +
      row('Send exactly', naira(amount)) + row('Bank', m.bankName) + row('Account', m.accountNumber, true) +
      row('Name', m.accountName) + row('Description', m.narration, true) +
      (m.payerName ? row('From', m.payerName) : '') +
    '</div>';
  }
  /** opts: { amount, manual, started, startAttr, problem, quiet, signedIn } */
  function manualPayBlock(o) {
    var word = o.started && MANUAL_STARTED[o.started.status];
    if (word) {
      return '<div class="mp-block"><div class="mp-state">' +
          (o.started.status === 'processing' ? '<span class="status-spin"></span>' : icon('i-flag')) +
          '<span>' + esc(word) + '</span></div>' +
        '<button type="button" class="btn btn-quiet" style="margin-top:12px" data-go-transfer="' + esc(o.started.reference) + '">' +
          'See payment</button></div>';
    }
    if (o.signedIn) {
      /* On a booking the sticky bar already carries the button. */
      if (o.quiet && !o.problem) return '';
      return '<div class="mp-block">' +
        (o.quiet ? '' : '<button type="button" class="btn bk-pay" ' + o.startAttr +
          (state.transferStarting ? ' disabled' : '') + '>' +
          '<span>' + esc(state.transferStarting ? 'Opening your payment'
            : (o.started && o.started.status === 'pending' ? 'Continue paying' : 'Pay ' + naira(o.amount) + ' by bank transfer')) + '</span>' +
          icon('i-building') + '</button>') +
        (o.problem ? '<p class="hint is-bad" style="margin-top:10px">' + esc(o.problem.message) + '</p>' : '') +
      '</div>';
    }
    return manualAccountHtml(o.manual, o.amount) ? '<div class="mp-block">' + manualAccountHtml(o.manual, o.amount) + '</div>' : '';
  }
  /** Pending, Processing, Paid, in the booking's ledger markup. The steps are the server's. */
  function payTimelineHtml(tl) {
    if (!tl || !tl.length) return '';
    var open = -1;
    tl.forEach(function (x, i) { if (open === -1 && (x.state === 'current' || x.state === 'attention' || x.state === 'ended')) open = i; });
    var idx = open === -1 ? tl.length - 1 : open;
    var settled = open === -1 || tl[open].state === 'ended';
    return '<div class="tl tr-tl">' + tl.map(function (x, i) {
      var done = i < idx, now = i === idx, end = now && settled;
      var time = x.state === 'todo' || !x.at ? '' : dayClock(x.at);
      return '<div class="tl-row' + (done || end ? ' is-done' : '') + (now && !settled ? ' is-now' : '') + '">' +
        '<span class="tl-spine"><span class="tl-stem' + (i === 0 ? ' is-hidden' : '') + ((done || now) ? ' is-on' : '') + '"></span>' +
          '<span class="tl-mark"></span>' +
          '<span class="tl-stem' + (i === tl.length - 1 ? ' is-hidden' : '') + (done ? ' is-on' : '') + '"></span></span>' +
        '<span class="tl-body"><span class="tl-labelrow"><span class="tl-label">' + esc(x.label) + '</span></span></span>' +
        (time ? '<span class="tl-time">' + esc(time) + '</span>' : '') +
      '</div>';
    }).join('') + '</div>';
  }

  /* ══ #/payments: every payment, and where each got to ═══════════════════════
   * The app's app/(client)/payments.tsx. While Paystack is off a bank transfer
   * to EBUTECH can take hours to be confirmed by hand, and a booking or an
   * order says only whether it is paid: this says what happened to the money.
   * The words and the steps are the server's (utils/payments/attempts.js). */
  var PAY_FOR = {
    wallet: function () { return 'Money added to EBUPAY'; },
    order: function (p) { return 'Order ' + p.target; },
    job: function (p) { return 'Booking ' + p.target; },
    request: function (p) { return 'Payment request on ' + ((p.returnTo && p.returnTo.param) || 'a booking'); },
    charge: function (p) { return 'Extra charge on ' + ((p.returnTo && p.returnTo.param) || 'a booking'); },
    unknown: function () { return 'A payment to EBUTECH'; },
  };
  var PAY_HOW = { manual: 'Bank transfer to EBUTECH', transfer: 'Pay with Transfer', card: 'Card' };
  function loadPayments(more) {
    var before = more ? state.paymentsNext : null;
    if (more) { state.paymentsMore = true; render(); }
    return api('GET', CLIENT + '/transfers' + (before ? '?before=' + encodeURIComponent(before) : '')).then(function (d) {
      var rows = (d && d.data && d.data.payments) || [];
      state.payments = more ? (state.payments || []).concat(rows) : rows;
      state.paymentsNext = d && d.data ? d.data.next : null;
      state.paymentsError = null;
    }).catch(function (e) {
      state.paymentsError = e.message;
      if (!state.payments) state.payments = [];
    }).then(function () { state.paymentsMore = false; });
  }
  function viewPayments() {
    var h = subHead('Payments', null, 'account');
    var rows = state.payments;
    if (rows === null) return h + '<div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div>';
    if (!rows.length) {
      return h + (state.paymentsError ? errorBlock(state.paymentsError, 'data-pay-hist-retry')
        : '<div class="empty"><div class="empty-title">No payments yet</div>' +
          '<p class="empty-text">When you pay EBUTECH by bank transfer, each payment appears here with where it has got to: ' +
          'Pending, Processing, Paid.</p></div>');
    }
    h += '<div class="pay-list">' + rows.map(function (p) {
      var tl = p.timeline || [];
      var open = -1;
      tl.forEach(function (x, i) { if (open === -1 && x.state !== 'done') open = i; });
      var word = !tl.length ? p.status : open === -1 ? 'Paid' : tl[open].label;
      var owed = p.status === 'pending' || p.status === 'expired' || p.status === 'processing';
      var attention = p.status === 'review_required' || p.status === 'refund_pending';
      var done = open === -1 ? tl.length : open;
      var ticks = tl.map(function (x, i) { return '<span class="pay-tick' + (i <= done && i < tl.length && (i < done || open !== -1) ? ' is-on' : '') + '"></span>'; }).join('');
      return '<button type="button" class="pay-row' + (owed ? ' is-owed' : '') + '" data-go-transfer="' + esc(p.reference) + '">' +
        '<span class="pay-row-b">' +
          '<span class="pay-row-top"><span class="pay-row-what">' + esc((PAY_FOR[p.purpose] || PAY_FOR.unknown)(p)) + '</span>' +
            '<span class="pay-row-amt">' + esc(naira(p.amountNaira)) + '</span></span>' +
          '<span class="pay-row-how">' + esc((PAY_HOW[p.method || 'transfer'] || 'Payment') + ' · ' + fmtShortDay(p.createdAt)) + '</span>' +
          '<span class="pay-row-foot"><span class="tag' + (owed || attention ? ' is-accent' : '') + '">' + esc(word) + '</span>' +
            (tl.length ? '<span class="pay-ticks">' + ticks + '</span>' : '') + '</span>' +
        '</span>' +
        '<span class="row-chev">' + icon('i-chev') + '</span>' +
      '</button>';
    }).join('') + '</div>';
    if (state.paymentsNext) {
      h += '<button type="button" class="bk-sub" data-pay-hist-more' + (state.paymentsMore ? ' disabled' : '') + '>' +
        esc(state.paymentsMore ? 'Loading' : 'Show older payments') + '</button>';
    }
    if (state.paymentsError) h += '<p class="hint is-bad" style="margin-top:10px">' + esc(state.paymentsError) + '</p>';
    return h;
  }
  function fmtShortDay(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short',
      year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  }

  /* ══ PAY BY TRANSFER, INSIDE THE ACCOUNT ═══════════════════════════════════
   *
   * The owner's call: paying must not send anybody to a link, because a link
   * is what a scammer copies into an email. The server asks Paystack for a
   * one-off account number for exactly this payment
   * (utils/payments/transfers.js) and #/transfer/<ref> draws it: the
   * bank, the number to copy, the name, the amount and how long it lasts.
   * The client pays from their own bank and comes back. Every status and
   * sentence is the server's, so this page and the app's
   * app/(client)/transfer/[ref].tsx say the same thing.
   */
  /* POLLING by the server's own flags: every four seconds while `live` (an
     account is being made or can be paid into), every thirty while `watch`
     (a late success or a refund can still arrive), never once neither. Paused
     while the tab is hidden, and asked once on the way back. */
  var TRANSFER_LIVE_MS = 4000;
  var TRANSFER_WATCH_MS = 30000;
  var TRANSFER_SENT_COOLDOWN_MS = 6000;
  var trPoll = null;
  var trTick = null;
  var trSentAt = 0;
  var trAskedAtZero = null;
  function stopTransferPoll() {
    if (trPoll) { clearTimeout(trPoll); trPoll = null; }
    if (trTick) { clearInterval(trTick); trTick = null; }
  }
  function trEvery(t) { return !t ? 0 : t.live ? TRANSFER_LIVE_MS : t.watch ? TRANSFER_WATCH_MS : 0; }
  /* ── "VERIFYING PAYMENT…", THEN "PAYMENT SUCCESSFUL" ────────────────────
     The app's components/PaymentConfirm.tsx. When a Paystack payment is
     seen to arrive while its page is open (a transfer going from pending to
     processing or paid, a booking's bill turning paid), the EBUTECH loader
     covers the page with "Verifying payment" and dots that build up one at
     a time, for at least 7 s; once the server says paid, a gold disc springs
     up, a tick draws across it, EBUTECH's own chime plays and "Payment
     successful" sits under it. It only ever shows what the server said. */
  var VERIFY_HOLD_MS = 7000;
  var payConfirm = null; // { key, seenAt, paid, el, done, timer, onDone }
  function payConfirmWatch(key, before, after, opts) {
    if (!after) return;
    var waiting = before != null && (opts.from ? opts.from.indexOf(before) !== -1 : (before !== 'processing' && before !== 'paid'));
    if (!payConfirm && before !== after && waiting && (after === 'processing' || after === 'paid')) {
      payConfirm = { key: key, seenAt: Date.now(), paid: after === 'paid', onDone: opts.onDone };
      payConfirmDraw();
    } else if (payConfirm && payConfirm.key === key) {
      if (after === 'paid') payConfirm.paid = true;
      else if (after !== 'processing') { payConfirmClose(); return; }
    }
    payConfirmTick();
  }
  function payConfirmTick() {
    if (!payConfirm || payConfirm.done || !payConfirm.paid || payConfirm.timer) return;
    payConfirm.timer = setTimeout(payConfirmSuccess,
      Math.max(0, VERIFY_HOLD_MS - (Date.now() - payConfirm.seenAt)));
  }
  function payConfirmDraw() {
    var el = document.createElement('div');
    el.className = 'pc';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.innerHTML = '<div class="pc-c">' + ebuLoader(96) +
      '<div class="pc-title">Verifying payment<span class="pc-dots" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span></div>' +
      '<p class="pc-sub">This takes a few seconds.</p></div>';
    document.body.appendChild(el);
    requestAnimationFrame(function () { el.classList.add('is-in'); });
    payConfirm.el = el;
  }
  function payConfirmSuccess() {
    if (!payConfirm || !payConfirm.el) return;
    payConfirm.done = true;
    var el = payConfirm.el;
    el.innerHTML = '<div class="pc-c is-done">' +
      '<svg class="pc-tick" viewBox="0 0 96 96" aria-hidden="true"><circle cx="48" cy="48" r="46"/>' +
        '<path d="M30 49 L43 62 L67 36"/></svg>' +
      '<div class="pc-title">Payment successful</div>' +
      '<button type="button" class="btn pc-done">Done</button></div>';
    try { var a = new Audio('/sounds/payment-success.wav'); a.volume = 0.7; a.play().catch(function () {}); } catch (e) { /* no sound */ }
    try { if (navigator.vibrate) navigator.vibrate(18); } catch (e) { /* fine */ }
    var done = el.querySelector('.pc-done');
    if (done) {
      setTimeout(function () { done.focus(); }, 400);
      done.addEventListener('click', function () {
        var after = payConfirm && payConfirm.onDone;
        payConfirmClose();
        if (after) after();
      });
    }
  }
  function payConfirmClose() {
    if (!payConfirm) return;
    clearTimeout(payConfirm.timer);
    var el = payConfirm.el;
    payConfirm = null;
    if (el) { el.classList.remove('is-in'); setTimeout(function () { el.remove(); }, 260); }
  }

  function loadTransfer(ref, check) {
    return api('GET', CLIENT + '/transfers/' + encodeURIComponent(ref) + (check ? '?check=1' : ''))
      .then(function (d) {
        var was = state.transfers[ref] && state.transfers[ref].status;
        state.transfers[ref] = d.data;
        if (d.data && d.data.method !== 'manual') {
          payConfirmWatch('tr:' + ref, was, d.data.status, {
            from: ['pending', 'initiating'],
            onDone: function () { var hm = trHome(d.data); go(hm[0], hm[1]); },
          });
        }
        state.transferError = null;
        state.transferOffline = false;
        // Money may have moved: what EBUPAY and the orders said is stale.
        if (d.data && (d.data.final || d.data.status === 'processing')) { state.wallet = null; state.shop.orders = null; }
      })
      .catch(function (e) {
        /* KEEP WHAT IS ON SCREEN. A dropped connection says nothing about
           the payment, and blanking a valid account number mid-transfer is
           the worst moment to do it. No status means no answer at all. */
        if (!e || !e.status) state.transferOffline = true;
        else state.transferError = e.message;
      });
  }
  function startTransferPoll(ref) {
    stopTransferPoll();
    var step = function () {
      trPoll = null;
      if (state.view !== 'transfer' || state.param !== ref) return;
      var every = trEvery(state.transfers[ref]);
      if (!every) return;
      // Hidden: stop; the visibility handler asks once and restarts it.
      if (document.hidden) return;
      loadTransfer(ref).then(function () {
        if (state.view === 'transfer' && state.param === ref) render();
      }).then(function () {
        var next = trEvery(state.transfers[ref]);
        if (next) trPoll = setTimeout(step, next);
      });
    };
    var first = trEvery(state.transfers[ref]);
    if (first) trPoll = setTimeout(step, first);
    trTick = setInterval(function () {
      if (state.view !== 'transfer') { stopTransferPoll(); return; }
      var t = state.transfers[ref];
      if (!t || !t.account || !t.expiresAt) return;
      var el = document.querySelector('[data-tr-left]');
      var lapsed = new Date(t.expiresAt).getTime() <= Date.now();
      if (el) el.textContent = lapsed ? '0:00' : trLeft(t.expiresAt);
      var row = document.querySelector('.tr-timer');
      if (row) row.classList.toggle('is-low', new Date(t.expiresAt).getTime() - Date.now() < 5 * 60000);
      /* ZERO IS A QUESTION, NOT AN ANSWER: ask the server once, which
         decides whether the account expired. */
      if (lapsed && trAskedAtZero !== t.reference) {
        trAskedAtZero = t.reference;
        loadTransfer(ref, true).then(function () {
          if (state.view === 'transfer' && state.param === ref) { render(); startTransferPoll(ref); }
        });
      }
    }, 1000);
  }
  function trLeft(iso) {
    var ms = Math.max(0, new Date(iso).getTime() - Date.now());
    var hr = Math.floor(ms / 3600000);
    var m = Math.floor((ms % 3600000) / 60000);
    var sec = Math.floor((ms % 60000) / 1000);
    return (hr > 0 ? hr + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (sec < 10 ? '0' : '') + sec;
  }
  function trGrouped(n) {
    var d = String(n || '').replace(/\D/g, '');
    return d.length === 10 ? d.slice(0, 3) + ' ' + d.slice(3, 6) + ' ' + d.slice(6) : d;
  }
  /**
   * Ask for an account and open its page. `onFail` decides what a refusal
   * does where it was asked (the card instead, said on that screen).
   */
  function startTransfer(body, onFail) {
    if (state.transferStarting) return Promise.resolve();
    state.transferStarting = true;
    render();
    return api('POST', CLIENT + '/transfers', body).then(function (d) {
      state.transferStarting = false;
      state.transfers[d.data.reference] = d.data;
      /* A booking's bill or a store order opens on "Loading payment
         details": 2 s for EBUTECH's bank account, 3.1 s for a Paystack
         account, then the details settle in (the app's LiquidLoad.tsx). */
      if (body && (body.purpose === 'job' || body.purpose === 'order' || body.purpose === 'request')) {
        state.trIntro = { ref: d.data.reference, at: Date.now(),
          hold: d.data.method === 'manual' ? 2000 : 3100, pourAt: 0 };
      }
      go('transfer', d.data.reference);
    }).catch(function (e) {
      state.transferStarting = false;
      if (onFail) onFail(e); else toast(e.message, 'error');
      render();
    });
  }
  function trHome(t) {
    if (t.returnTo && t.returnTo.view === 'order' && t.returnTo.param) return ['order', t.returnTo.param];
    if (t.returnTo && t.returnTo.view === 'booking' && t.returnTo.param) return ['booking', t.returnTo.param];
    return ['ebupay', null];
  }
  var TR_ICON = {
    initiating: 'i-clock', pending: 'i-clock', processing: 'i-clock', paid: 'i-tick',
    review_required: 'i-flag', rejected: 'i-close', expired: 'i-clock',
    refund_pending: 'i-repeat', refunded: 'i-repeat',
  };
  function trHead(isManual) {
    return '<div class="detail-head is-nav">' +
      '<button class="icon-btn" data-tr-back aria-label="Back">' + icon('i-back') + '</button>' +
      '<div class="h1 detail-title">' + (isManual ? 'Bank transfer' : 'Pay by transfer') + '</div>' +
    '</div>';
  }
  /* ── THE EBUTECH LOADER ───────────────────────────────────────────────
     The app's components/EbuLoader.tsx: a glass of gold liquid, two waves
     drifting at different speeds, the level breathing and now and then
     surging to the rim. All in CSS (portal.css, .ebu-loader). */
  var EBU_WAVE = 'M0 8 C10 2 20 2 30 8 S50 14 60 8 S80 2 90 8 S110 14 120 8 V60 H0 Z';
  function ebuLoader(size) {
    var w = function (cls) {
      return '<svg class="ebu-w ' + cls + '" viewBox="0 0 120 60" preserveAspectRatio="none" aria-hidden="true">' +
        '<path d="' + EBU_WAVE + '"/></svg>';
    };
    return '<span class="ebu-loader" role="progressbar" aria-label="Loading" style="--s:' + (size || 64) + 'px">' +
      '<span class="ebu-lv">' + w('is-back') + w('is-front') + '</span></span>';
  }
  var POUR_MS = 1000; // long enough for the last block's settle to finish
  function viewTransfer() {
    var ref = state.param;
    var it = state.trIntro;
    if (!it || it.ref !== ref) return viewTransferInner();
    var t = state.transfers[ref];
    var left = it.at + it.hold - Date.now();
    /* Hold on the loader until the details are here AND the time has run. */
    if (left > 0 || !t) {
      if (!it.timer) {
        it.timer = setTimeout(function () {
          it.timer = null;
          if (state.view === 'transfer' && state.param === ref) render();
        }, Math.max(60, left));
      }
      return trHead(t ? t.method === 'manual' : false) +
        '<div class="lq-load" role="status">' +
          ebuLoader(64) +
          '<p>Loading payment details</p>' +
        '</div>';
    }
    if (!it.pourAt) it.pourAt = Date.now();
    var since = Date.now() - it.pourAt;
    var full = viewTransferInner();
    if (since > POUR_MS) { state.trIntro = null; return full; }
    var head = trHead(t.method === 'manual');
    return head + '<div class="lq-pour">' + full.slice(head.length) + '</div>';
  }
  function viewTransferInner() {
    var ref = state.param;
    var t = state.transfers[ref];
    var isManual = !!(t && t.method === 'manual');
    var h = trHead(isManual);
    if (!t) {
      if (state.transferError || state.transferOffline) {
        return h + errorBlock(state.transferOffline
          ? "You're offline. Check your connection."
          : state.transferError, 'data-tr-retry');
      }
      return h + '<div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div>';
    }
    if (state.transferOffline) {
      h += '<div class="tr-offline" role="status">' + icon('i-flag') +
        (isManual ? '<span>You\'re offline. Your payment is safe.</span></div>'
          : '<span>You\'re offline. Your payment is safe.</span></div>');
    }
    var what = t.purpose === 'order' ? 'Order ' + t.target : t.purpose === 'job' ? 'Booking ' + t.target
      : t.purpose === 'wallet' ? 'Add money to EBUPAY' : 'A payment to EBUTECH';
    var tone = t.status === 'paid' ? ' is-good'
      : t.status === 'rejected' ? ' is-bad'
        : (t.status === 'review_required' || t.status === 'refund_pending' || t.status === 'expired') ? ' is-warn' : '';
    var spinning = t.status === 'processing' || t.status === 'initiating';
    if (isManual) return h + viewManualTransfer(t, what, tone, spinning);
    h += '<div class="tr-head">' +
      '<span class="tr-badge' + tone + '">' +
        (spinning ? '<span class="status-spin"></span>' : icon(TR_ICON[t.status] || 'i-clock')) + '</span>' +
      '<div class="eyebrow is-sm" style="margin-top:16px">' + esc(what) + '</div>' +
      '<div class="tr-headline">' + esc(t.headline) + '</div>' +
      '<p class="tr-detail">' + esc(t.detail) + '</p>' +
    '</div>';
    // Pending, Processing, Paid.
    if (t.timeline && t.timeline.length) h += '<div class="tr-block">' + payTimelineHtml(t.timeline) + '</div>';

    if (t.account) {
      var a = t.account;
      h += '<div class="tr-block">' +
        '<div class="tr-lbl">Send exactly</div>' +
        '<div class="tr-amount-row"><span class="tr-amount">' + esc(naira(t.amountNaira)) + '</span>' +
          '<button type="button" class="tr-copy-sm" data-copy="' + esc(String(t.amountNaira)) + '" aria-label="Copy the amount">' +
            icon('i-copy') + 'Copy</button></div>' +
      '</div>' +
      '<div class="tr-card">' +
        '<div class="tr-lbl">Bank</div><div class="tr-bank">' + esc(a.bank) + '</div>' +
        '<div class="tr-lbl" style="margin-top:16px">Account number</div>' +
        '<div class="tr-number">' + esc(trGrouped(a.accountNumber)) + '</div>' +
        '<button type="button" class="btn tr-copy" data-copy="' + esc(a.accountNumber) + '">' +
          icon('i-copy') + ' Copy account number</button>' +
        '<div class="tr-lbl" style="margin-top:16px">Account name</div><div class="tr-name">' + esc(a.accountName) + '</div>' +
      '</div>' +
      (t.expiresAt
        ? '<div class="tr-timer">' + icon('i-clock') + '<span>This account works for <span data-tr-left>' +
          esc(trLeft(t.expiresAt)) + '</span></span></div>'
        : '');
      if (t.status === 'pending') {
        h += '<div class="tr-block">' +
          '<div class="eyebrow is-sm">How to pay</div>' +
          ['Open your bank app, or dial your bank\'s USSD code.',
            'Send exactly ' + naira(t.amountNaira) + ' to the account above, in one transfer.',
            'Come back here. This page confirms it on its own.'].map(function (line, i) {
            return '<div class="tr-step"><span class="tr-step-n">' + (i + 1) + '</span><span>' + esc(line) + '</span></div>';
          }).join('') +
          '<button type="button" class="btn btn-quiet" style="margin-top:18px" data-tr-sent' + (state.transferChecking ? ' disabled' : '') + '>' +
            esc(state.transferChecking ? 'Asking Paystack' : 'I have sent it') + '</button>' +
          '<p class="tr-small">This only asks Paystack again. Your payment counts once Paystack confirms it. ' +
            'A different amount, or a transfer after the time runs out, is not accepted: Paystack returns it to your bank. ' +
            'EBUTECH will never send you a payment link.</p>' +
        '</div>';
      }
    }

    if (t.receivedNaira > 0 && (t.final || t.status === 'refund_pending')) {
      var row = function (label, value, cls) {
        return '<div class="tr-row' + (cls || '') + '"><span>' + esc(label) + '</span><span class="val">' + esc(naira(value)) + '</span></div>';
      };
      h += '<div class="tr-block">' +
        row('Asked for', t.amountNaira) +
        row('Received', t.receivedNaira) +
        (t.appliedNaira > 0 && t.purpose !== 'wallet' ? row(t.purpose === 'order' ? 'Paid the order' : 'Paid the booking', t.appliedNaira) : '') +
        (t.walletNaira > 0 ? row('Added to EBUPAY', t.walletNaira) : '') +
        (t.heldNaira > 0 ? row('Being checked by EBUTECH', t.heldNaira, ' is-kept') : '') +
        (t.refundedNaira > 0 ? row('Returned to your bank', t.refundedNaira, ' is-kept') : '') +
      '</div>';
    }
    if (t.status === 'review_required' || t.status === 'refund_pending' || t.status === 'rejected') {
      h += '<div class="tr-block">' +
        '<div class="tr-lbl">Your payment reference</div>' +
        '<div class="tr-ref-row"><span class="tr-ref">' + esc(t.reference) + '</span>' +
          '<button type="button" class="tr-copy-sm" data-copy="' + esc(t.reference) + '" aria-label="Copy the payment reference">' +
            icon('i-copy') + 'Copy</button></div>' +
        '<button type="button" class="btn btn-quiet" style="margin-top:14px" data-tr-care>Contact EBUTECH</button>' +
      '</div>';
    }
    if (t.canRestart) {
      h += '<div class="tr-block">' +
        '<button type="button" class="btn" data-tr-again' + (state.transferStarting ? ' disabled' : '') + '>' +
          esc(state.transferStarting ? 'Getting a new account' : 'Get a new account') + '</button>' +
        '<button type="button" class="bk-sub" data-tr-back>Pay another way</button>' +
      '</div>';
    } else if (t.final) {
      h += '<div class="tr-block"><button type="button" class="btn" data-tr-done>' +
        esc(t.purpose === 'wallet' ? 'Back to EBUPAY' : t.purpose === 'order' ? 'See the order' : 'See the booking') +
      '</button></div>';
    }
    return h;
  }

  /* #/pay-name/<bill>: ONE QUESTION before a bank transfer to EBUTECH, the
   * name on the client's bank account (the app's pay-name). Staff confirm a
   * transfer only when it came from an account in the client's own name, so
   * the server refuses to start one (409 NAME_REQUIRED) while the profile has
   * none. The name is saved to the profile (PATCH /me, as Profile does), the
   * payment is started, and the client lands on its page. The bill is a
   * booking code (EBU-) or an order number (EBS-). */
  function payNameBill() {
    var bill = String(state.param || '').toUpperCase();
    if (/^EBU-[A-Z0-9]{6}-P/.test(bill)) {
      // A payment request's reference starts with its booking's code.
      return { view: 'booking', bill: bill.split('-').slice(0, 2).join('-'), body: { purpose: 'request', request: bill } };
    }
    return /^EBS-/.test(bill) ? { view: 'order', bill: bill, body: { purpose: 'order', order: bill } }
      : { view: 'booking', bill: bill, body: { purpose: 'job', code: bill } };
  }
  function viewPayName() {
    var pn = state.payName || {};
    var value = pn.value != null ? pn.value : ((state.client && state.client.fullName) || '');
    return '<div class="detail-head is-nav">' +
        '<button class="icon-btn" data-pn-back aria-label="Back">' + icon('i-back') + '</button>' +
        '<div class="h1 detail-title">Bank transfer</div>' +
      '</div>' +
      '<div class="tr-head">' +
        '<div class="tr-headline">Name on your bank account</div>' +
        '<p class="tr-detail">Send the money from this name.</p>' +
      '</div>' +
      '<form class="tr-block" id="payNameForm" novalidate>' +
        '<label class="field-label" for="pnName">Full name</label>' +
        '<input class="field" id="pnName" maxlength="120" autocomplete="name" autocapitalize="words" ' +
          'placeholder="Okafor Chief" value="' + esc(value) + '">' +
        (pn.error ? '<p class="hint is-bad" style="margin-top:8px" role="alert">' + esc(pn.error) + '</p>' : '') +
        '<button type="submit" class="btn bk-pay" style="margin-top:18px"' + (pn.busy ? ' disabled' : '') + '>' +
          '<span>' + (pn.busy ? 'Saving' : 'Continue') + '</span></button>' +
      '</form>';
  }
  function savePayName(form) {
    var pn = state.payName = state.payName || {};
    if (pn.busy) return;
    var name = form.querySelector('#pnName').value.trim().replace(/\s+/g, ' ');
    pn.value = name;
    /* Two words at least: the same rule the server applies. */
    if (name.split(' ').filter(function (w) { return w.length > 1; }).length < 2) {
      pn.error = 'Enter your first and last name.';
      render();
      return;
    }
    var b = payNameBill();
    pn.busy = true; pn.error = null;
    render();
    api('PATCH', CLIENT + '/me', { fullName: name }).then(function (d) {
      if (d && d.data && d.data.client) state.client = d.data.client;
      return api('POST', CLIENT + '/transfers', b.body);
    }).then(function (d) {
      state.payName = null;
      state.transfers[d.data.reference] = d.data;
      state.bookings = null; state.shop.orders = null;
      go('transfer', d.data.reference);
    }).catch(function (e) {
      pn.busy = false;
      pn.error = (e && e.message) || 'That did not save. Please try again.';
      render();
    });
  }

  /* A BANK TRANSFER TO EBUTECH (the app's transfer/[ref] in manual mode).
   * SHORT, because the owner asked for fewer words and a flow more than once.
   * Two steps, one at a time:
   *   1 send it     the amount (the headline), the name it must come from (one
   *                 line), one card: bank, account number, account name, the
   *                 description to write. Then "I've sent it".
   *   2 where it is the headline, one line, Pending, Processing, Paid, Done.
   * No how-to list and no small print. "I've sent it" moves it from Pending
   * to Processing and puts it in front of staff; it still proves nothing. */
  function viewManualTransfer(t, what, tone, spinning) {
    var mm = t.manual || {};
    var paying = !!t.account && !!mm.canMarkSent;
    var person = t.status === 'review_required' || t.status === 'refund_pending';
    var sentBtn = function (quiet) {
      return '<button type="button" class="btn ' + (quiet ? 'btn-quiet' : 'bk-pay') + '" data-tr-sent' +
        (state.transferChecking ? ' disabled' : '') + '><span>' +
        esc(state.transferChecking ? 'Sending' : 'I\'ve sent it') + '</span>' + icon('i-tick') + '</button>';
    };
    var h = '<div class="tr-head">' +
      (paying ? '' : '<span class="tr-badge' + tone + '" style="margin-bottom:16px">' +
        (spinning ? '<span class="status-spin"></span>' : icon(TR_ICON[t.status] || 'i-clock')) + '</span>') +
      '<div class="eyebrow is-sm">' + esc(what) + '</div>' +
      '<div class="tr-headline">' + esc(t.headline) + '</div>' +
      '<p class="tr-detail">' + esc(t.detail) + '</p>' +
    '</div>';
    if (paying) {
      var a = t.account;
      var kv = function (k, v, copy, shown) {
        return '<div class="tr-kv"><div class="tr-k">' + esc(k) + '</div>' +
          (copy
            ? '<div class="tr-kv-row"><span class="tr-v is-big">' + esc(shown || v) + '</span>' +
              '<button type="button" class="tr-copy-sm" data-copy="' + esc(v) + '" aria-label="Copy the ' + esc(k.toLowerCase()) + '">' +
                icon('i-copy') + 'Copy</button></div>'
            : '<div class="tr-v">' + esc(v) + '</div>') +
        '</div>';
      };
      return h + '<div class="tr-card">' +
          kv('Bank', a.bank) + kv('Account number', a.accountNumber, true, trGrouped(a.accountNumber)) +
          kv('Account name', a.accountName) + kv('Description', mm.narration, true) +
        '</div>' +
        '<div class="tr-block">' + sentBtn(false) + '</div>';
    }
    if (t.timeline && t.timeline.length) h += '<div class="tr-block">' + payTimelineHtml(t.timeline) + '</div>';
    h += '<div class="tr-block">' +
      (mm.canMarkSent ? sentBtn(false) : '') +
      '<button type="button" class="btn' + (mm.canMarkSent ? ' btn-quiet' : ' bk-pay') + '"' +
        (mm.canMarkSent ? ' style="margin-top:10px"' : '') + ' data-tr-done><span>Done</span></button>' +
      (person || t.status === 'processing' ? '<button type="button" class="bk-sub" data-tr-care>Contact EBUTECH</button>' : '') +
      (person ? '<div class="tr-refq">Reference <span class="tr-ref-q">' + esc(t.reference) + '</span>' +
        '<button type="button" class="btn-copy" data-copy="' + esc(t.reference) + '" aria-label="Copy the payment reference">' +
        icon('i-copy') + '</button></div>' : '') +
    '</div>';
    return h;
  }

  /** Photos that fail give way to the sun behind them; the gallery's dots
      follow the scroll. Called after every render. */
  function bindShop() {
    viewEl.querySelectorAll('img[data-sp-img]').forEach(function (img) {
      if (img.dataset.bound) return;
      img.dataset.bound = '1';
      img.addEventListener('error', function () { spImgFail(img); });
      img.addEventListener('load', function () { img.classList.add('is-in'); });
      if (img.complete && img.naturalWidth) img.classList.add('is-in');
    });
    var gal = viewEl.querySelector('[data-sp-gallery]');
    if (gal && !gal.dataset.bound) {
      gal.dataset.bound = '1';
      gal.addEventListener('scroll', function () {
        var i = Math.round(gal.scrollLeft / Math.max(1, gal.clientWidth));
        viewEl.querySelectorAll('.sp-dot').forEach(function (d, k) { d.classList.toggle('is-on', k === i); });
      }, { passive: true });
    }
  }

  // ── Render / routing ─────────────────────────────────────────────────────
  var VIEWS = {
    home: viewHome, bookings: viewBookings, booking: viewBooking, status: viewStatus, account: viewAccount,
    transfer: viewTransfer, payments: viewPayments, 'pay-name': viewPayName,
    profile: viewProfile, addresses: viewAddresses, notifications: viewNotifications,
    security: viewSecurity, book: viewBook,
    settings: viewSettings, care: viewSupport, support: viewSupport,
    'support-topic': viewSupportTopic, 'support-chat': viewSupportChat, ebupay: viewEbupay, pay: viewPay,
    'wallet-history': viewWalletHistory, 'wallet-receipt': viewWalletReceipt,
    'home-settings': viewHomeSettings, 'payment-settings': viewPaymentSettings,
    'payment-pin': viewPaymentPin,
    legal: viewLegal,
    categories: viewCategories, category: viewCategory, search: viewSearch,
    pro: viewPro,
    chats: viewChats, chat: viewChat, alerts: viewAlerts,
    store: viewShop, product: viewProduct, cart: viewCart, checkout: viewCheckout,
    orders: viewOrders, order: viewOrder,
  };

  /**
   * Which tab lights up for a given view.
   *
   * THE RULE, which is what every app with a tab bar does: a tab lights only
   * when the screen is INSIDE that tab's stack. A detail view keeps its parent
   * lit, because that is where it lives.
   *
   * A screen reached from the TOP BAR is inside no tab, so it lights nothing —
   * it is missing from this map on purpose. Lighting an arbitrary tab tells
   * someone they are somewhere they never went, which is exactly how the
   * notification feed came to claim Account.
   *
   * A view missing here lights no tab at all. Do not add a `|| 'home'`.
   */
  var TAB_FOR = {
    home: 'home', bookings: 'bookings', booking: 'bookings',
    // A booking's Status page is inside the booking, so Bookings stays lit.
    status: 'bookings',
    // Booking is started from Home, so Home stays lit while you fill it in.
    book: 'home',
    // Browse, one category and search are all reached from Home's grid and
    // its search field, so they are inside Home's stack and keep it lit.
    // Missing here, they lit NOTHING — which tells somebody three screens
    // deep in the catalogue that they are nowhere.
    categories: 'home', category: 'home', search: 'home',
    // EBUCHAT owns its own tab now, so it lights itself rather than borrowing
    // Bookings. A conversation keeps EBUCHAT lit for the same reason a booking
    // detail keeps Bookings lit: it is inside that tab's stack.
    // The professional's screen is opened from a conversation, so it is
    // inside EBUCHAT's stack and keeps that tab lit.
    chats: 'chats', chat: 'chats', pro: 'chats',
    /* The history and one receipt are INSIDE EBUPAY's stack — reached from
       the wallet screen and nowhere else — so they keep that tab lit, the
       same way a booking detail keeps Bookings lit. */
    ebupay: 'ebupay', 'wallet-history': 'ebupay', 'wallet-receipt': 'ebupay',
    // EBUPAY is a tab of its own now, so it lights itself. "Pay a job" is
    // opened from it and is inside its stack.
    ebupay: 'ebupay', pay: 'ebupay',
    account: 'account', profile: 'account', addresses: 'account',
    // Settings and Customer care are reached FROM the account and are inside
    // its stack, so they keep it lit — as do the screens inside Settings.
    settings: 'account', care: 'account', support: 'account', 'support-topic': 'account', 'support-chat': 'account',
    'home-settings': 'account', 'payment-settings': 'account', legal: 'account',
    /* The PIN keypad lights NOTHING. It is a full-screen task with one way out
       and one way on — a lit tab under it invites a tap that abandons a
       half-entered secret. */
    notifications: 'account', security: 'account',
    /* The shop is reached from Home's card, so it is inside Home's stack;
       orders are reached from the account (My orders), so they are inside
       that one. The same two homes the app gives them. */
    store: 'home', product: 'home', cart: 'home', checkout: 'home',
    orders: 'account', order: 'account', payments: 'account',
    // `alerts` is DELIBERATELY absent. The notification feed is reached from
    // the bell in the top bar, so it belongs to no tab and lights none.
  };

  function captureInputs() {
    var saved = { values: {}, focusId: null };
    var active = document.activeElement;
    // Selects and textareas as well as inputs. This used to be inputs only,
    // which was invisible while every form here was one line of text — the
    // booking form has both, and losing a half-typed job description to a
    // background refresh is exactly the kind of thing nobody reports, they
    // just stop using it.
    viewEl.querySelectorAll('input[id], select[id], textarea[id]').forEach(function (el) {
      // A file input's value cannot be set back (the browser throws), and the
      // EBUCHAT photo it held is kept in state instead.
      if (el.type === 'file') return;
      if (el.type === 'checkbox' || el.type === 'radio') {
        saved.values[el.id] = el.checked ? '1' : '';
      } else if (el.value) {
        saved.values[el.id] = el.value;
      }
      if (el === active) saved.focusId = el.id;
    });
    /* An open <details> is state a person put there too. This page re-renders
       wholesale on every background refresh, so without this an FAQ answer
       somebody is halfway through reading snaps shut the moment the bookings
       poll comes back — which reads as the page closing itself. */
    saved.open = {};
    viewEl.querySelectorAll('details[id]').forEach(function (el) {
      saved.open[el.id] = el.open;
    });
    return saved;
  }

  function restoreInputs(saved) {
    viewEl.querySelectorAll('input[id], select[id], textarea[id]').forEach(function (el) {
      if (saved.values[el.id] !== undefined) {
        if (el.type === 'checkbox' || el.type === 'radio') el.checked = !!saved.values[el.id];
        else el.value = saved.values[el.id];
      }
      if (saved.focusId === el.id) el.focus();
    });
    viewEl.querySelectorAll('details[id]').forEach(function (el) {
      if (saved.open && saved.open[el.id] !== undefined) el.open = saved.open[el.id];
    });
  }

  /** Show or hide one tab badge. Hidden at zero: a badge reading "0" is worse
      than no badge, because it is a thing to look at that says nothing. */
  function setBadge(id, n, label) {
    var el = document.getElementById(id);
    if (!el) return;
    el.hidden = !n;
    el.textContent = n > 9 ? '9+' : String(n);
    el.setAttribute('aria-label', label);
  }

  /**
   * @param {{reset?: string[]}} [opts]
   *   Field ids whose captured value must NOT be restored, because this render
   *   was triggered by something that deliberately CHANGED them.
   *
   *   THIS IS THE FIX FOR A REAL BUG. captureInputs() saves what is in every
   *   field, render replaces the markup, restoreInputs() puts the saved values
   *   back — which is right for a background refresh landing while somebody is
   *   half-way through typing, and exactly wrong when the state change IS the
   *   point. Tapping a second saved address on the booking form set
   *   state.book.address, rendered it, and then had the old address written
   *   straight back over the top of it. The first tap appeared to work only
   *   because captureInputs skips EMPTY fields, so there was nothing to
   *   restore that time.
   */
  function render(opts) {
    var fn = VIEWS[state.view] || viewHome;
    var saved = captureInputs();
    if (opts && opts.reset) {
      opts.reset.forEach(function (id) { delete saved.values[id]; });
    }
    viewEl.innerHTML = fn();
    restoreInputs(saved);
    watchBeads();
    slideSegs();

    /* WHICH SCREEN THIS IS, on the body, so the SHELL can respond to it.
       The top bar lives outside #view and is the same element on every screen,
       so a screen that wants less of it has no other way to say so — see the
       `body[data-view]` rules in portal.css. One attribute, set in one place;
       anything else would mean the bar and the view disagreeing about where
       you are. */
    document.body.dataset.view = state.view;

    /* AND WHAT THE SHELL SHOULD DO ABOUT IT. One call, one table
       (EbuPortal.CHROME), for both portals — the top bar and the tabs used to
       be decided by a handful of `body[data-view="…"]` rules in the stylesheet
       and a `classList.toggle('bare')` in the worker, which is how a
       conversation, a settings screen and a PIN keypad ended up with three
       different answers to the same question. */
    /* A guest keeps the top bar on every shop screen: it is where Sign in
       and Create account are, and there are no tabs under it to compete. */
    P.chrome('account', GUEST ? 'guest' : state.view);

    // undefined is a real answer here: the screen belongs to no tab, so
    // nothing is selected. See TAB_FOR.
    var tab = TAB_FOR[state.view];
    document.querySelectorAll('.tab').forEach(function (t) {
      t.setAttribute('aria-selected', String(!!tab && t.dataset.view === tab));
      // The EBUPAY tab only for a client EBUPAY is open to (payAccess).
      if (t.dataset.view === 'ebupay') t.hidden = !payAccess().ebupay;
    });

    /* THE TOP BAR MARKS ITSELF TOO. The bell leads to one screen, and pressing
       it while already on that screen is correctly a no-op — but nothing said
       so, to a screen reader or to anybody else. `aria-current` is the right
       answer: it is what a screen reader announces, and it is what tells a
       control sweep the difference between a button that is deliberately inert
       here and one that is broken.

       "Book a service" was the other half of this and has left the bar
       entirely (views/pages/account.ejs) — Home offers it under the search
       field, which is one place rather than two. */
    var bell = document.getElementById('bellBtn');
    if (bell) {
      if (state.view === 'alerts') bell.setAttribute('aria-current', 'page');
      else bell.removeAttribute('aria-current');
    }
    if (GUEST) {
      var backTo = '?next=' + encodeURIComponent(accountHref(state.view, state.param));
      var gIn = document.getElementById('guestSignIn');
      var gJoin = document.getElementById('guestJoin');
      if (gIn) gIn.href = LINK.login + backTo;
      if (gJoin) gJoin.href = LINK.create + backTo;
    }

    /* A badge should mean "something needs you", and now that EBUCHAT has its
       own tab each badge counts the thing its OWN tab is about:
         · EBUCHAT  — unread messages, which are literally waiting on a reply
         · Bookings — jobs that need the client to DO something: read out an
                      arrival code, pay a bill, rate a finished job. Not live
                      bookings in general, which is ambient — you find that out
                      by opening the tab, and a permanent "1" trains people to
                      ignore the badge.
       Unread messages used to sit on Bookings, which is what happens when
       messaging has no home of its own. */
    var unread = (state.conversations || []).reduce(function (t, c) {
      return t + (c.unread || 0);
    }, 0);
    setBadge('chatsBadge', unread,
      unread === 1 ? '1 unread message' : unread + ' unread messages');

    var needsYou = (state.bookings || []).filter(function (b) {
      return b.stage === 'arrived' || b.stage === 'awaiting_payment'
        || (b.stage === 'completed' && !b.rated);
    }).length;
    setBadge('bookingsBadge', needsYou,
      needsYou === 1 ? '1 booking needs you' : needsYou + ' bookings need you');

    // The bell. Loaded separately from the feed itself, because checking a
    // badge must never be the thing that clears it.
    // Home's bell lives in a floating pill instead of the top bar, so it gets
    // the same state — a dot rather than a count, because at 44px a number
    // beside a bell icon is a smudge.
    var mapDot = document.getElementById('mapBellDot');
    if (mapDot) mapDot.hidden = !state.notifUnread;

    var bell = document.getElementById('bellBadge');
    if (bell) {
      bell.hidden = !state.notifUnread;
      bell.textContent = state.notifUnread > 9 ? '9+' : String(state.notifUnread);
      bell.setAttribute('aria-label',
        state.notifUnread === 1 ? '1 new notification' : state.notifUnread + ' new notifications');
    }

    /* `map-home` is gone with the map. It made Home full-bleed and
       scroll-locked so a fixed map could reach all four edges; Home is a feed
       now and scrolls like every other screen. Leaving the class behind would
       keep the tab bar pinned open on the one screen long enough to need it
       out of the way — see autoHideTabs() in portal-chrome.js. */
    document.body.classList.remove('map-home');

    // A conversation owns the screen on a phone: no top bar, no tab bar.
    // Only when one is actually open — the inbox is a normal page.
    P.chatMode(['chats', 'chat'].indexOf(state.view) !== -1,
              state.view === 'chat' && !!state.param);
    P.bindAvatars(viewEl);
    bindShop();
    var form = document.getElementById('chatForm');
    if (form) P.composer(form, function () { sendChat(form); });

  }

  function go(view, param, opts) {
    /* A guest who reaches for anything outside the shop (checkout, orders,
       the account) is asked to sign in, and comes back to it. */
    if (GUEST && !GUEST_VIEWS[view]) { signInTo(view, param); return; }
    /* NOTHING CHOSEN YET: services are chosen on Browse, so Book (the top
       bar, Home, an empty Jobs list) opens the categories rather than a form
       with nothing in it. */
    if (view === 'book' && !(state.basket && state.basket.services.length)) {
      view = 'categories';
      param = null;
      if (opts && opts.fromHash) opts = { replace: true };
    }
    // Arriving at the booking flow from elsewhere: a fresh trail of steps.
    if (view === 'book' && state.view !== 'book') { state.bookTrail = []; state.bookShown = null; }
    // Arriving at EBUTECH Support from elsewhere: the loader covers the page.
    if ((view === 'support' || view === 'care') && !/^support/.test(String(state.view || ''))) supportEntering();
    state.view = view;
    state.param = param || null;
    if (!(opts && opts.fromHash)) writeHash(!!(opts && opts.replace));
    render();
    window.scrollTo(0, 0);
    enterView(view, param);
  }

  /**
   * Whatever a view needs fetching when it becomes the visible one.
   *
   * Extracted because this used to live inside go(), and boot does not call
   * go() — it sets state and renders directly. So a booking opened from a link,
   * a bookmark or a refresh got none of it, and the thread simply never
   * appeared. Anything that loads on arrival belongs here, where both paths
   * can reach it.
   */
  function enterView(view, param) {
    stopThreadPoll();
    stopSupportPoll();
    /* EBUTECH Support. The Help Center needs the articles and the hours, and
       the newest order or booking for "Get help with" (only fetched if this
       session has not got them already). A chat loads itself and polls. */
    if (view === 'support' || view === 'care') {
      var need = [loadSupportMeta(), loadSupportArticles(), loadSupportConvs()];
      if (!state.shop.orders) need.push(loadOrders());
      if (!state.bookings) need.push(loadBookings());
      var entry = state.support.entering;
      Promise.all(need).then(function () {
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
    if (view === 'support-chat') {
      if (!state.support.meta) loadSupportMeta().then(render);
      if (param && param !== 'new') {
        if (!state.support.chat || state.support.chat.id !== param) state.support.chat = null;
        loadSupportChat(param).then(function () { render(); supScrollEnd(); startSupportPoll(param); });
      }
    }
    stopDetailPoll();
    stopTransferPoll();
    /* An in-app transfer: read it (asking Paystack if it is due), then keep
       asking while the money can still arrive. */
    if (view === 'transfer' && param) {
      state.transferChecking = false;
      loadTransfer(param).then(function () { render(); startTransferPoll(param); });
    }
    /* The name step starts clean for each bill: no half-typed name or old
       error from another one. */
    if (view === 'pay-name' && state.payName) { state.payName = null; render(); }
    if (view === 'booking' && param) {
      /* ALWAYS re-fetch, not only when the cache is empty.
         `if (!state.detail[param])` meant a booking opened a second time was
         served from a copy taken the first time — so somebody who checked on
         their job, went to Home, and came back was shown the stage it was at
         several minutes ago. What is already cached still renders instantly
         (viewBooking only draws a skeleton when there is nothing at all), so
         this refreshes behind the screen rather than flashing it. */
      /* THE WALLET, BUT ONLY ON A BOOKING THAT OWES MONEY. The EBUPAY rail is
         drawn from `state.wallet`, so without this a client arriving straight
         at a booking — from a link, a push, a refresh — is offered the bank
         account and the card and never the balance they already hold.
         Chained after the detail rather than fired beside it, because whether
         it is needed at all is a fact the detail carries. */
      loadDetail(param).then(function () {
        var d = state.detail[param];
        var st = d && d.payment && d.payment.status;
        if (st && st !== 'none' && st !== 'paid') return loadWallet();
        return null;
      }).then(render);
      // And keep it live while it is moving — see startDetailPoll.
      startDetailPoll(param);
      // Only the unread badge is needed here now; the conversation itself
      // lives in EBUCHAT.
      if (!state.conversations) loadConversations().then(render);
    }
    /* THE TWO LOADS ARE INDEPENDENT, and gating both on the catalogue was a
       bug people hit constantly: browsing a category loads the catalogue on its
       own, so arriving at the form from Browse meant `!state.catalogue` was
       already false and loadStates() never ran at all. The form rendered with
       "Choose your state" and not one state under it, for the whole session. */
    if (view === 'book') {
      var need = [];
      if (!state.catalogue) need.push(loadCatalogue());
      if (!state.states) need.push(loadStates());
      if (need.length) Promise.all(need).then(function () { render(); });
    }
    /* EBUPAY. Loaded on arrival and RE-loaded every time — a balance is the
       one number on this account that another device, or a transfer that
       landed while the tab sat open, can change without this page doing
       anything. A stale balance is the one thing a wallet must not show.
       Payment settings needs the wallet too, for whether a PIN exists. */
    if (view === 'ebupay') {
      markWalletSeen();
      Promise.all([loadWallet(), loadWalletEntries()]).then(render);
    }
    /* THE HISTORY. Re-fetched on every arrival for the same reason the wallet
       is: another device, or a transfer that landed while this tab sat open,
       can add a row without this page doing anything, and a ledger missing its
       newest entry is the one thing a ledger must not be. */
    if (view === 'wallet-history') {
      if (!state.walletFilter) state.walletFilter = { period: 'all', kind: 'all', q: '' };
      Promise.all([
        loadWalletHistory(false),
        loadWalletSummary(state.walletFilter.period),
      ]).then(render);
    }
    if (view === 'wallet-receipt' && param) loadWalletEntry(param).then(render);
    if (view === 'payment-settings') loadWallet().then(render);
    /* THE KEYPAD ON A COLD OPEN. `param` is the emailed reset token, which
       carries its own flow and needs no wallet; anything else arriving here
       with no step is a refresh or a bookmark, and the wallet is what decides
       whether this is a first PIN or a change. See resumePin. */
    if (view === 'payment-pin' && !param && !pin.step) resumePin();
    /* Pay a job needs both halves and neither is guaranteed: the bookings list
       is loaded at boot but a cold open on this screen has none, and the
       balance decides which rows say "EBUPAY covers this". */
    if (view === 'pay') {
      Promise.all([loadWallet(), loadBookings()]).then(render);
    }
    /* THE SHOP. The catalogue is re-read on arrival (a price or the last
       unit can change while a tab sits open); the basket is re-QUOTED on
       arrival, because the figures on it are the server's and only the
       server's; orders are re-read because payment and delivery move on
       other rails. Paystack returns to #/order/<number>, which is exactly
       when a fresh read matters most. */
    if (!GUEST && ['store', 'product', 'cart', 'checkout'].indexOf(view) !== -1 && !cartSynced) {
      syncCart().then(function () {
        if (view === 'cart' || view === 'checkout') return loadQuote();
        return null;
      }).then(render);
    }
    /* A booking's Status page: the same detail and the same poll as the
       booking, so the page keeps itself current while the job can move. */
    if (view === 'status' && param) {
      loadDetail(param).then(render);
      startDetailPoll(param);
    }
    if (view === 'store') {
      loadProducts().then(render);
      // For the "to pay" count on My orders; a failure leaves the plain hint.
      if (!GUEST) loadOrders().then(function () { if (state.view === 'store') render(); }, function () {});
    }
    if (view === 'product' && param) loadProduct(param).then(render);
    if (view === 'cart') loadQuote().then(render);
    if (view === 'checkout') {
      state.shop.leaving = null;
      state.shop.picked = undefined;
      state.shop.tried = false;
      state.shop.placeError = null;
      Promise.all([loadQuote(), loadWallet()]).then(render);
    }
    if (view === 'orders') loadOrders().then(render);
    if (view === 'payments') loadPayments().then(render);
    if (view === 'order' && param) {
      state.shop.confirmCancel = null;
      loadOrder(param).then(render);
    }

    /* Browse, one category, and search all read the same tree. Without this
       they render their "Loading services…" gate and stay on it, because
       nothing else on those screens fetches. */
    if (['categories', 'category', 'search'].indexOf(view) !== -1 && !state.catalogue) {
      loadCatalogue().then(render);
    }
    // The search box is the whole screen; focus it on arrival rather than
    // making somebody tap a field they came here specifically to type in.
    if (view === 'search') {
      setTimeout(function () {
        var el = document.getElementById('srchQ');
        if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
      }, 0);
    }
    /* HOME NEEDS IT IN EVERY STATE. The browse grid comes from the live
       catalogue rather than a hardcoded list — so a category the admin adds
       shows up without a release — and it is on Home whatever else is
       happening. This used to fetch only when nothing was running, from when
       the grid lived on an idle-only sheet; after Home became a feed, a
       client with a job in progress got a Home with no way to book anything
       at all. */
    if (view === 'home' && !state.catalogue) loadCatalogue().then(render);
    /* The shop card. Quietly: a failure draws no card. */
    if (view === 'home' && !state.shop.products) loadProducts().then(render);
    // An EBUTECH offer, now and then: maybeOffer decides whether, and when.
    if (view === 'home') maybeOffer(0);
    /* THE WALLET, so Home can decide whether to say anything about EBUPAY.
       Only when there is not already one in memory: the prompt is the least
       important thing on this screen and must not cost a request every time
       somebody lands on it. A failure is silent and simply draws no card. */
    if (view === 'home' && !state.wallet) {
      loadWallet().then(render).catch(function () {});
    }
    /* The professional's screen reads the thread's `worker` — rating, jobs
       completed, the photo. Arrived at by a refresh or a bookmark there is no
       thread in memory, so it would render a name and nothing else. */
    if (view === 'pro' && param) {
      if (!state.thread[param]) loadThread(param).then(render);
      if (!state.conversations) loadConversations().then(render);
    }
    if (view === 'chats') {
      loadConversations().then(render);
      // The pinned Assistant's line and count.
      loadSupportConvs().then(render);
    }
    // A photo picked in one conversation never follows you into another.
    if (view !== 'chat' || param !== state.chatPhotoFor) { clearChatPhoto(); state.chatPhotoFor = param; }
    if (view === 'alerts') {
      state.notifications = null;
      loadNotifications().then(render);
    }
    if (view === 'chat' && param) {
      // The conversations may not be loaded if this was opened straight from a
      // booking, and the header reads the counterpart from them.
      if (!state.conversations) loadConversations().then(render);
      loadThread(param).then(function () { render(); P.scrollToEnd(); });
      startThreadPoll(param);
      /* OPENING THE CONVERSATION IS READING WHAT YOU WERE TOLD ABOUT IT.
         The thread marks the other side's MESSAGES read by itself; the
         notification feed is a separate record, and it was only ever cleared
         by opening the feed — so the bell kept a dot for a message that had
         already been read. Best-effort: a badge is never a reason to break a
         chat. Same call, same reason, on the worker portal and in the app. */
      api('POST', CLIENT + '/notifications/read', { code: param })
        .then(function (d) {
          state.notifUnread = (d && d.data && d.data.unread) || 0;
          render();
        })
        .catch(function () {});
    }
  }

  /**
   * Go back, or to a sensible parent if there is nowhere back to go.
   *
   * `depth` counts how many screens deep INSIDE this app the person is. It is
   * not history.length: that counts the page they arrived from and everything
   * before it, so on a cold open at #/alerts history.back() would leave the
   * site entirely — the back button inside a screen must never do that.
   *
   * THE PARENT REPLACES THE SCREEN, IT IS NOT PUSHED ON TOP OF IT. With no
   * history to go back through, Back used to go('orders') as a new entry, so
   * My orders' own Back then had depth 1 and history.back() returned to the
   * order: order, My orders, order, forever, after a refresh. Replacing walks
   * up the parents instead (order, My orders, Account) and ends on a tab.
   * A guest's parents end in the store, never a sign-in page.
   */
  function goBack(fallback) {
    if (state.depth > 0) { history.back(); return; }
    var to = fallback || 'account';
    if (GUEST && !GUEST_VIEWS[to]) to = 'store';
    go(to, null, { replace: true });
  }

  /* `replace` swaps the current history entry instead of adding one: a
     finished flow (a placed order) must not be what Back returns to.

     THE DEPTH TRAVELS WITH THE ENTRY. It was only a variable, so a refresh
     set it to 0 while the browser still held every entry behind it; it now
     rides in history.state, which a reload keeps, and is read back on boot
     and on every popstate (depthOf). */
  function writeHash(replace) {
    var h = '#/' + state.view + (state.param ? '/' + encodeURIComponent(state.param) : '');
    if (location.hash === h) return;
    if (replace) { history.replaceState(history.state, '', h); return; }
    state.depth += 1;
    history.pushState({ ebuDepth: state.depth }, '', h);
  }
  function depthOf(st) {
    var d = st && Number(st.ebuDepth);
    return d > 0 ? Math.floor(d) : 0;
  }

  function readHash() {
    /* THE SHOP IS THE STORE NOW. #/shop is in links people have already
       saved and shared, so it is rewritten to #/store in place (no history
       entry: Back does not bounce them into the old address again). */
    if (/^#\/shop(?=\/|$)/.test(location.hash)) {
      try { history.replaceState(history.state, '', location.pathname + location.search + location.hash.replace(/^#\/shop/, '#/store')); }
      catch (e) { location.replace(location.hash.replace(/^#\/shop/, '#/store')); }
    }
    /* ON THE PUBLIC STORE PAGE the store is the page itself, so its own name
       in the hash is noise: /store#/store (what an old /shop#/shop link
       becomes after the redirect) is tidied to plain /store. A product or
       the basket keeps its hash. */
    if (GUEST && /^#\/store\/?$/.test(location.hash)) {
      // To the store's own address, not the path: on /store/<slug> the path
      // names a product, and a refresh there must open the store it showed.
      try { history.replaceState(history.state, '', LINK.shop + location.search); } catch (e) { /* keep the hash */ }
    }
    /* A PRODUCT'S OWN ADDRESS, /store/<slug>: what a search result links to
       (utils/storeSeo.js). With no hash, the path says which product. */
    var pathSlug = location.pathname.indexOf(LINK.shop + '/') === 0
      ? decodeURIComponent(location.pathname.slice(LINK.shop.length + 1)).replace(/\/+$/, '') : '';
    if (!location.hash && pathSlug) return { view: 'product', param: pathSlug.toLowerCase() };
    var parts = String(location.hash || '').replace(/^#\/?/, '').split('/');
    var v = parts[0] || (GUEST ? 'store' : 'home');
    if (!VIEWS[v]) v = 'home';
    var p = parts[1] ? decodeURIComponent(parts[1]) : null;
    if (v === 'booking' && !/^EBU-[A-Z0-9]{6}$/i.test(String(p || ''))) { v = 'bookings'; p = null; }
    if (v === 'status' && !/^EBU-[A-Z0-9]{6}$/i.test(String(p || ''))) { v = 'bookings'; p = null; }
    if (v === 'transfer' && !/^EBU[TXM]-[A-Z0-9]{12}$/i.test(String(p || ''))) { v = 'ebupay'; p = null; }
    // The name step is addressed by the bill: a booking code or an order number.
    if (v === 'pay-name' && !/^EB[US]-[A-Z0-9]{6}$/i.test(String(p || ''))) { v = 'bookings'; p = null; }
    // A conversation is addressed by booking code too, so anything else is
    // dropped rather than passed into a request.
    if (v === 'chat' && !/^EBU-[A-Z0-9]{6}$/i.test(String(p || ''))) { v = 'chats'; p = null; }
    // The shop's two addressed screens: an order number, a product's slug.
    if (v === 'order' && !/^EBS-[A-Z0-9]{6}$/i.test(String(p || ''))) { v = 'orders'; p = null; }
    if (v === 'product' && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(p || ''))) { v = 'store'; p = null; }
    // Support: a conversation is an id or `new`; a topic is one of five.
    if (v === 'support-chat' && !/^([a-f0-9]{24}|new)$/.test(String(p || ''))) { v = 'support'; p = null; }
    if (v === 'support-topic' && ['orders', 'payments', 'bookings', 'account', 'safety'].indexOf(String(p)) === -1) { v = 'support'; p = null; }
    if (v === 'care') v = 'support';
    // The booking flow's steps; anything else is the flow's first step.
    if (v === 'book' && p && ['describe', 'where', 'place'].indexOf(p) === -1) p = null;
    // A guest sees the shop and nothing else of the account.
    if (GUEST && !GUEST_VIEWS[v]) { v = 'store'; p = null; }

    /* UPPER-CASE THE BOOKING CODES, AND ONLY THOSE.
     *
     * A booking code is case-insensitive — somebody typing `ebu-ab12cd` into
     * the address bar should land on their booking — so those are normalised.
     *
     * This used to upper-case EVERY parameter, from when a booking code was
     * the only one this app took. `#/category/<id>` carries a Mongo ObjectId,
     * which is LOWERCASE HEX: upper-casing it produced an id that matches no
     * category, and the screen said "That category is gone".
     *
     * It only bit on the way BACK, which is what made it look like a
     * navigation bug rather than a parsing one: go('category', id) sets the
     * param directly and renders fine, and it is only popstate — browse, open
     * a service, then press back — and a refresh that re-read the hash. */
    var CODE_PARAM = { booking: 1, status: 1, chat: 1, order: 1, transfer: 1, 'pay-name': 1 };
    return { view: v, param: p ? (CODE_PARAM[v] ? String(p).toUpperCase() : String(p)) : null };
  }

  window.addEventListener('popstate', function (e) {
    state.depth = depthOf(e.state);
    /* A booking just sent: the steps were rewound out of history (sendBooking)
       and the form's first entry is now replaced by the booking itself. */
    if (state.bookLanding !== undefined && state.bookLanding !== null) {
      var landed = state.bookLanding;
      state.bookLanding = null;
      if (landed) go('booking', landed, { replace: true });
      else go('bookings', null, { replace: true });
      return;
    }
    var r = readHash();
    go(r.view, r.param, { fromHash: true });
  });

  document.querySelectorAll('.tab').forEach(function (t) {
    t.addEventListener('click', function () { go(t.dataset.view); });
  });

  var bellBtn = document.getElementById('bellBtn');
  if (bellBtn) bellBtn.addEventListener('click', function () { go('alerts'); });

  /* THE TOP BAR IS NOT INSIDE #view.
   *
   * Every other data-go on this page is handled by a listener delegated on
   * `viewEl`, because #view is replaced wholesale on every render and a
   * listener bound to an element inside it would die with the element. The
   * top bar is chrome: it is rendered once by the EJS shell and never
   * replaced, so it is nowhere near that listener.
   *
   * "Book a service" was an <a href="/book-a-service"> — a hard link out to
   * the public marketing form — and turning it into a data-go button moved it
   * from working-but-wrong to not working at all, because nothing was
   * listening. Its own listener, on the bar that survives. */
  var topbar = document.querySelector('.topbar');
  if (topbar) {
    topbar.addEventListener('click', function (e) {
      var el = e.target.closest('[data-go]');
      if (!el) return;
      e.preventDefault();
      go(el.dataset.go);
    });
  }

  /* Home's bell is inside #view, so it is re-rendered on every render() and a
     listener bound to the element itself would die with it. Delegated instead,
     on the container that survives. */
  viewEl.addEventListener('click', function (e) {
    if (e.target.closest('#mapBell')) go('alerts');
  });

  // ── Interactions ─────────────────────────────────────────────────────────
  viewEl.addEventListener('change', function (e) {
    // EBUCHAT: a photo picked with the +.
    if (e.target.id === 'chatFile') { pickChatPhoto(e.target); return; }
    /* HOME PREFERENCES FIRST, and they never touch the network. They are a
       per-device display choice in localStorage, so there is nothing to fail
       and nothing to roll back — no disabled state, no toast, no request. The
       switch is the whole interaction. */
    var home = e.target.closest('input[data-home-pref]');
    if (home) {
      setHomePref(home.dataset.homePref, home.checked);
      return;
    }

    var box = e.target.closest('input[data-pref]');
    if (!box) return;
    var key = box.dataset.pref;
    var next = box.checked;
    box.disabled = true;
    var patch = {};
    patch[key] = next;
    api('PATCH', CLIENT + '/me/notifications', patch).then(function (d) {
      if (d && d.data && d.data.client) state.client = d.data.client;
      box.disabled = false;
      toast(next ? 'Notifications on.' : 'Notifications off.', 'ok');
    }).catch(function (err) {
      box.checked = !next;
      box.disabled = false;
      toast(err.message, 'error');
    });
  });

  viewEl.addEventListener('submit', function (e) {
    e.preventDefault();
    if (e.target.id === 'profileForm') return saveProfile(e.target);
    if (e.target.id === 'payNameForm') return savePayName(e.target);
    if (e.target.id === 'bookForm') return submitBooking(e.target);
    if (e.target.id === 'chatForm') return sendChat(e.target);
  });

  // Every field on the booking form writes straight into state.book. The view
  // re-renders whenever the catalogue arrives or the service changes shape, and
  // reading values off the DOM at submit time would mean whatever a re-render
  // dropped is simply gone.
  /* Typing an address of one's own is choosing "Somewhere else". */
  viewEl.addEventListener('input', function (e) {
    if (e.target && e.target.id === 'coAddr' && state.shop.picked) {
      state.shop.picked = null;
      viewEl.querySelectorAll('.sp-chip').forEach(function (c) {
        c.classList.toggle('is-on', c.dataset.spPick === '');
      });
    }
  });

  viewEl.addEventListener('input', function (e) {
    /* SEARCH REDRAWS THE RESULTS, NOT THE BOX. render() replaces #view
       wholesale, which would blow away the input and its caret on every
       keystroke, so the results are patched in place and the field is left
       exactly as the person is typing in it. */
    if (e.target.id === 'srchQ') {
      state.searchQ = e.target.value;
      if (state.searchQ.trim()) state.searchAll = false;
      paintSearchResults();
      return;
    }

    /* THE EBUPAY HISTORY SEARCH. Debounced, because unlike the other two this
       one goes to the SERVER: the term is a prefix match on the reference and
       the job code across the whole ledger, which is not something the page
       holds. Patching the list keeps the caret where it is. */
    if (e.target.id === 'walQ') {
      state.walletFilter.q = e.target.value;
      clearTimeout(state.walletSearchTimer);
      state.walletSearchTimer = setTimeout(function () {
        loadWalletHistory(false).then(paintWalletHistory);
      }, 300);
      return;
    }

    /* EBUCHAT's search, for the same reason and by the same method: patch the
       list, leave the box and its caret alone. */
    if (e.target.id === 'chatQ') {
      state.chatQuery = e.target.value;
      paintChatList();
      return;
    }

    /* The new address being typed on the booking flow. Its state tag is the
       only thing that follows the words, repainted without a render. */
    var dr = e.target.closest('[data-bk-draft]');
    if (dr) {
      state.book.draft[dr.dataset.bkDraft] = dr.value;
      if (dr.dataset.bkDraft === 'address') {
        state.book.draft.state = '';
        delete state.book.errors.draftAddress;
        delete state.book.errors.draftState;
        var loc = dr.closest('.bf-loc');
        if (loc) {
          loc.classList.remove('is-bad');
          var le = loc.nextElementSibling;
          if (le && le.classList.contains('bf-err')) le.parentNode.removeChild(le);
        }
        paintBookDraftFacts();
      }
      return;
    }

    var f = e.target.closest('[data-book]');
    if (!f) return;
    var key = f.dataset.book;
    state.book[key] = f.type === 'checkbox' ? f.checked : f.value;
    // The ring and the count are the only things that follow the typing, and
    // re-rendering the whole view for them would fight the cursor.
    if (key === 'message') paintBookCount();
  });

  viewEl.addEventListener('change', function (e) {
    if (e.target.id === 'bkPhotos') {
      addBookPhotos(e.target.files);
      e.target.value = '';
      return;
    }
    var f = e.target.closest('[data-book]');
    if (!f) return;
    var key = f.dataset.book;
    state.book[key] = f.type === 'checkbox' ? f.checked : f.value;
    /* CHANGING THE CATEGORY EMPTIES THE BASKET, and it has to: everything in
       it belongs to the category it was picked under, and one booking goes to
       one professional. A basket carried across would be refused service by
       service with a sentence about a category no longer on the screen.
       It also opens the list again — somebody who has just changed what they
       need is not looking at a summary of what they needed before. */
    if (key === 'category') {
      state.book.service = '';
      state.basket = EBUBasket.empty();
      state.basketHandedOver = false;
      state.pickRefused = null;
      render();
      return;
    }
  });

  /* Hold and slide, for the radial's shortlist. See rdPointerDown. */
  viewEl.addEventListener('pointerdown', rdPointerDown);
  document.addEventListener('pointermove', rdPointerMove);
  document.addEventListener('pointerup', rdPointerUp);
  document.addEventListener('pointercancel', rdPointerUp);

  viewEl.addEventListener('click', function (e) {
    var t = e.target;

    var backEl = t.closest('[data-back]');
    if (backEl) { goBack(backEl.dataset.back); return; }

    /* ── THE SHOP ─────────────────────────────────────────────────────── */
    var ojRow = t.closest('[data-oj]');
    if (ojRow) {
      var ojKey = state.param + ':' + ojRow.dataset.oj;
      state.shop.ojOpen = state.shop.ojOpen === ojKey ? null : ojKey;
      render();
      return;
    }
    var spProduct = t.closest('[data-product]');
    if (spProduct) { go('product', spProduct.dataset.product); return; }
    var spOrder = t.closest('[data-order]');
    if (spOrder) { go('order', spOrder.dataset.order); return; }
    var spQty = t.closest('[data-sp-qty]');
    if (spQty) {
      var spId = spQty.dataset.spQty;
      var spD = Number(spQty.dataset.d) || 0;
      if (state.view === 'product') {
        // On the product page the stepper is how many to ADD, not the basket.
        state.shop.qty[spId] = Math.max(1, (state.shop.qty[spId] || 1) + spD);
        render();
      } else {
        cartSet(spId, Math.max(1, cartQtyOf(spId) + spD));
        render();
        loadQuote().then(render);
      }
      return;
    }
    var spAdd = t.closest('[data-sp-add]');
    if (spAdd) {
      var prod = state.shop.bySlug[spAdd.dataset.spAdd];
      if (!prod) return;
      cartAdd(prod, state.shop.qty[prod.id] || 1);
      state.shop.qty[prod.id] = 1;
      state.shop.added = prod.id;
      render();
      // "Added" is a moment, not a resting state, exactly as the app's button.
      setTimeout(function () {
        if (state.shop.added === prod.id) { state.shop.added = null; if (state.view === 'product') render(); }
      }, 1400);
      return;
    }
    var spRm = t.closest('[data-sp-remove]');
    if (spRm) { cartSet(spRm.dataset.spRemove, 0); render(); loadQuote().then(render); return; }
    var spPick = t.closest('[data-sp-pick]');
    if (spPick) {
      state.shop.picked = spPick.dataset.spPick || null;
      if (state.shop.picked === null) {
        // "Somewhere else" starts the address afresh rather than editing the
        // saved one in place.
        ['coAddr', 'coState'].forEach(function (id) { var el = document.getElementById(id); if (el) el.value = ''; });
      }
      render({ reset: ['coAddr', 'coState'] });
      return;
    }
    var spMethod = t.closest('[data-sp-method]');
    if (spMethod) { state.shop.method = spMethod.dataset.spMethod; render(); return; }
    if (t.closest('[data-sp-place]')) {
      // One order per press: the button is disabled while one is in flight,
      // and this guard covers a second press that lands before it re-renders.
      if (!state.shop.placing) placeOrder();
      return;
    }
    /* ── PAY BY TRANSFER ─────────────────────────────────────────────── */
    if (t.closest('[data-tr-back]')) {
      var trB = state.transfers[state.param];
      if (state.depth > 0) { history.back(); return; }
      var homeB = trB ? trHome(trB) : ['ebupay', null];
      go(homeB[0], homeB[1], { replace: true });
      return;
    }
    if (t.closest('[data-pn-back]')) {
      var pnB = payNameBill();
      state.payName = null;
      if (state.depth > 0) { history.back(); return; }
      go(pnB.view, pnB.bill, { replace: true });
      return;
    }
    if (t.closest('[data-tr-done]')) {
      var trD = state.transfers[state.param];
      var homeD = trD ? trHome(trD) : ['ebupay', null];
      go(homeD[0], homeD[1]);
      return;
    }
    if (t.closest('[data-tr-retry]')) { state.transferError = null; render(); loadTransfer(state.param).then(render); return; }
    if (t.closest('[data-tr-care]')) { go('support'); return; }
    if (t.closest('[data-tr-sent]')) {
      /* "I HAVE SENT IT" ONLY ASKS AGAIN, and not more than every few
         seconds. It is not a claim of payment. */
      if (state.transferChecking || Date.now() - trSentAt < TRANSFER_SENT_COOLDOWN_MS) return;
      trSentAt = Date.now();
      var trRef = state.param;
      state.transferChecking = true;
      render();
      var trNow = state.transfers[trRef];
      /* On a manual payment it tells EBUTECH staff to look (Pending to
         Processing). Still not proof: only their confirmation is. */
      var asked = trNow && trNow.method === 'manual'
        ? api('POST', CLIENT + '/transfers/' + encodeURIComponent(trRef) + '/sent').then(function (d) {
          state.transfers[trRef] = d.data;
          state.transferError = null;
          state.bookings = null; state.shop.orders = null;
        }).catch(function (e) {
          if (!e || !e.status) state.transferOffline = true; else toast(e.message, 'error');
        })
        : loadTransfer(trRef, true);
      asked.then(function () {
        state.transferChecking = false;
        if (state.view === 'transfer') { render(); startTransferPoll(trRef); }
      });
      return;
    }
    if (t.closest('[data-tr-again]')) {
      var trA = state.transfers[state.param];
      // Only when the server says this one can be replaced.
      if (!trA || !trA.canRestart) return;
      if (trA.purpose !== 'wallet' && !trA.target) return;
      startTransfer(trA.purpose === 'wallet' ? { purpose: 'wallet', amount: trA.amountNaira }
        : trA.purpose === 'order' ? { purpose: 'order', order: trA.target } : { purpose: 'job', code: trA.target });
      return;
    }
    var spTr = t.closest('[data-sp-paytransfer]');
    if (spTr) {
      var spTrN = spTr.dataset.spPaytransfer;
      startTransfer({ purpose: 'order', order: spTrN }, function (e) {
        if (e.code === 'NAME_REQUIRED') { go('pay-name', spTrN); return; }
        var spO = state.shop.order[spTrN];
        if (spO && spO.payment && spO.payment.method === 'manual') {
          state.manualProblem[spTrN] = { message: e.message };
          return;
        }
        state.shop.notice[spTrN] = { ok: false, message: e.message };
      });
      return;
    }
    if (t.closest('[data-parts-open]')) {
      var prD = state.detail && state.detail[state.param];
      openParts(partsOf(prD && prD.pricing));
      return;
    }
    var goTr = t.closest('[data-go-transfer]');
    if (goTr) { go('transfer', goTr.dataset.goTransfer); return; }
    if (t.closest('[data-pay-hist-more]')) { if (!state.paymentsMore) loadPayments(true).then(render); return; }
    if (t.closest('[data-pay-hist-retry]')) { state.payments = null; render(); loadPayments().then(render); return; }
    var prq = t.closest('[data-pay-request]');
    if (prq) {
      var prCode = prq.dataset.payRequestCode;
      var prD = state.detail && state.detail[prCode];
      var prR = owedRequest(prD);
      if (!prR) return;
      state.reqProblem = state.reqProblem || {};
      state.reqProblem[prCode] = null;
      if (prR.manualPayment && ['pending', 'processing', 'expired', 'review_required', 'refund_pending'].indexOf(prR.manualPayment.status) !== -1) {
        go('transfer', prR.manualPayment.reference); return;
      }
      state.bookingSection[prCode] = 'pay';
      if (!state.client) { state.reqDetails = prR.id || prR.reference; render(); return; }
      startTransfer({ purpose: 'request', request: prR.reference }, function (e) {
        if (e.code === 'ALREADY_PAID') { loadDetail(prCode).then(render); return; }
        if (e.code === 'NAME_REQUIRED') { go('pay-name', prR.reference); return; }
        state.reqProblem[prCode] = e.message || 'Paying this is not available right now. Please try again.';
      });
      return;
    }
    var bkTr = t.closest('[data-pay-transfer]');
    if (bkTr) {
      var bkTrC = bkTr.dataset.payTransfer;
      startTransfer({ purpose: 'job', code: bkTrC }, function (e) {
        if (e.code === 'ALREADY_PAID') { loadDetail(bkTrC).then(render); return; }
        if (e.code === 'NAME_REQUIRED') { go('pay-name', bkTrC); return; }
        var bkD = state.detail && state.detail[bkTrC];
        if (bkD && bkD.payment && bkD.payment.method === 'manual') {
          state.manualProblem[bkTrC] = { message: e.message };
          state.bookingSection[bkTrC] = 'pay';
          return;
        }
        /* The rail is off: the booking's own account and the card take
           over, and the Payment tab says why. */
        state.transferOff[bkTrC] = e.message;
        state.bookingSection[bkTrC] = 'pay';
      });
      return;
    }

    var spCard = t.closest('[data-sp-paycard]');
    if (spCard) { if (state.shop.paying !== spCard.dataset.spPaycard) payOrderByCard(spCard.dataset.spPaycard); return; }
    var spWal = t.closest('[data-sp-paywallet]');
    if (spWal) {
      var spN = spWal.dataset.spPaywallet;
      // Whether a PIN exists decides which keypad opens, so the wallet is read first.
      loadWallet().then(function () { startPayPin(spN); });
      return;
    }
    var spCancel = t.closest('[data-sp-cancel]');
    if (spCancel) { if (!state.shop.cancelling) cancelOrder(spCancel.dataset.spCancel); return; }
    if (t.closest('[data-sp-retry]')) {
      if (state.view === 'store') { state.shop.productsError = null; loadProducts().then(render); }
      if (state.view === 'product') loadProduct(state.param).then(render);
      if (state.view === 'orders') { state.shop.ordersError = null; loadOrders().then(render); }
      if (state.view === 'order') loadOrder(state.param).then(render);
      render();
      return;
    }

    if (t.closest('[data-action="at-here"]')) { toggleAtAddress(); return; }

    /* EBUPAY. Adding money is a sheet — one account number to copy is not
       worth a route and a back stack. The PIN and a payment are full screens,
       because both are a secret being typed and neither should have the page
       showing through it. */
    if (t.closest('[data-fund]')) { fundSheet(); return; }

    /* ── THE HISTORY'S CONTROLS ────────────────────────────────────────
       Every one of these re-fetches rather than filtering what is already on
       screen. Filtering locally would only ever narrow the page in hand, so
       "August" would mean "August, out of the newest twenty-five" — a total
       that quietly disagrees with itself. */
    var walOpen = t.closest('[data-wal-open]');
    if (walOpen) { go('wallet-receipt', walOpen.dataset.walOpen); return; }

    var walPeriod = t.closest('[data-wal-period]');
    if (walPeriod) {
      state.walletFilter.period = walPeriod.dataset.walPeriod;
      render();
      Promise.all([
        loadWalletHistory(false),
        loadWalletSummary(state.walletFilter.period),
      ]).then(render);
      return;
    }

    var walKind = t.closest('[data-wal-kind]');
    if (walKind) {
      state.walletFilter.kind = walKind.dataset.walKind;
      render();
      loadWalletHistory(false).then(render);
      return;
    }

    if (t.closest('[data-wal-more]')) {
      /* The cursor is left where it is on a failure, so pressing again retries
         the same page rather than stepping over it. */
      state.walletPaging = true;
      render();
      loadWalletHistory(true).then(render);
      return;
    }

    if (t.closest('[data-wal-retry]')) {
      loadWalletHistory(false).then(render);
      return;
    }
    var px = t.closest('[data-prompt-x]');
    if (px) {
      /* Closing is an answer. It is remembered for a fortnight, and after the
         third close for good — see choosePrompt. */
      dismissPrompt(px.dataset.promptX);
      render();
      return;
    }
    if (t.closest('[data-pin-set]')) { startPin(); return; }
    var forgotEl = t.closest('[data-pin-forgot]');
    if (forgotEl) {
      if (forgotEl.disabled) return;
      forgotPin(forgotEl);
      return;
    }
    var payEl = t.closest('[data-pay-wallet]');
    if (payEl) { startPayPin(payEl.dataset.payWallet); return; }
    var pk = t.closest('[data-pin-key]');
    if (pk) { pinPress(pk.dataset.pinKey); return; }
    if (t.closest('[data-pin-cancel]')) {
      /* BACK WHERE THEY CAME FROM. Abandoning a payment returns to the
         booking, not to the wallet — the booking is what they were doing. */
      if (pin.step === 'pay' && pin.code) {
        go(/^EBS-/.test(String(pin.code)) ? 'order' : 'booking', pin.code);
        return;
      }
      /* Abandoning a reset drops the token with it, so the pad cannot be
         re-entered from a stale hash by the back button. */
      if (pin.resetToken) { pin.resetToken = null; go('payment-settings'); return; }
      /* THE SCREEN IT WAS OPENED FROM, recorded at the tap. This read
         `pin.changing ? 'payment-settings' : 'ebupay'`, which is a guess that
         a create flow was started from the wallet — so anybody creating a
         first PIN from Payment settings pressed the close control and landed
         on EBUPAY instead of back where they were. */
      go(pin.from || 'payment-settings');
      return;
    }

    var goEl = t.closest('[data-go]');
    if (goEl) {
      /* A category tile is a shortcut INTO the form, not just a way to open
         it: tapping "Electrical" and then having to pick Electrical again is
         the tile doing nothing. The service is deliberately left blank — the
         category narrows the list, the client still chooses the job. */
      if (goEl.dataset.cat) {
        state.book.category = goEl.dataset.cat;
        state.book.service = '';
      }
      go(goEl.dataset.go);
      return;
    }

    /* A CATEGORY TILE OPENS THE CATEGORY, not the form. This is the whole
       point of the browse flow: see what we do, then request it. */
    var catEl = t.closest('[data-category]');
    if (catEl) { go('category', catEl.dataset.category); return; }

    /* A SERVICE opens the form with BOTH ids already chosen. Setting only the
       category — which is all the old tiles did — left somebody on a form
       still asking the question they had just answered. */
    /* A SERVICE ROW IS A TICK NOW, not a door. It was "go to the form about
       this one thing", which is why a client could only ever book one. */
    var pickEl = t.closest('[data-pick]');
    if (pickEl) {
      pickService(pickEl.dataset.pickCat || '', pickEl.dataset.pick || '',
        pickEl.dataset.pickName || '');
      /* ON SEARCH, REPAINT ONLY THE RESULTS. render() reaches for
         viewEl.innerHTML and would destroy the <input> somebody is typing in:
         the field loses focus, the caret jumps, and on a phone the keyboard
         closes. Same reason paintSearchResults exists at all. */
      if (state.view === 'search') paintSearchResults();
      return;
    }

    /* Carry what was chosen to the form, and tell the form it was already
       chosen so it shows the names instead of the whole list again. */
    if (t.closest('[data-basket-go]')) {
      state.basketHandedOver = true;
      state.pickRefused = null;
      // Change on the form comes back here, ticks in place.
      state.bookFrom = state.view;
      go('book');
      return;
    }
    if (t.closest('[data-basket-clear]')) {
      hushPick();
      state.basket = EBUBasket.empty();
      state.basketHandedOver = false;
      state.pickRefused = null;
      state.book.category = '';
      state.book.service = '';
      render();
      return;
    }

    /* STILL HONOURED, because links into the account carry it: Home's
       "book again" rows and any `#/book` deep link with a service on it. It
       seeds the basket rather than setting a lone service. */
    var svcEl = t.closest('[data-service]');
    if (svcEl) {
      var sCat = svcEl.dataset.serviceCat || '';
      var sId = svcEl.dataset.service || '';
      var sName = (servicesOfId(sCat).filter(function (s) {
        return String(s._id) === String(sId);
      })[0] || {}).name || '';
      state.basket = EBUBasket.empty();
      state.pickRefused = null;
      state.book.category = sCat;
      state.book.service = sId;
      if (sId && sName) {
        state.basket = { categoryId: sCat, services: [{ id: sId, name: sName }] };
      }
      // Chosen already, so the flow opens on describing it.
      state.basketHandedOver = !!(sId && sName);
      state.bookFrom = null;
      go(sId && sName ? 'book' : 'categories');
      return;
    }

    var proEl = t.closest('[data-pro]');
    if (proEl) { go('pro', proEl.dataset.pro); return; }

    // Back to the CONVERSATION rather than the inbox: this screen is only
    // ever reached from a thread somebody is in the middle of.
    var backChat = t.closest('[data-back-chat]');
    /* This screen is only opened from the thread, so back through history
       is the thread. Pushing the thread again made its own Back return here. */
    if (backChat) {
      if (state.depth > 0) history.back();
      else go('chat', backChat.dataset.backChat, { replace: true });
      return;
    }

    if (t.closest('[data-search-all]')) { state.searchAll = true; render(); return; }
    if (t.closest('[data-search-clear]')) {
      state.searchQ = ''; state.searchAll = false; render();
      var box = document.getElementById('srchQ');
      if (box) box.focus();
      return;
    }

    if (t.closest('[data-chat-clear]')) {
      state.chatQuery = '';
      paintChatList();
      var qBox = document.getElementById('chatQ');
      if (qBox) qBox.focus();
      return;
    }

    var chatFilter = t.closest('[data-chat-filter]');
    if (chatFilter) { state.chatFilter = chatFilter.dataset.chatFilter; paintChatList(); return; }
    var chatPin = t.closest('[data-chat-pin]');
    if (chatPin) {
      state.support.draftContext = null; state.support.draftTopic = null;
      go('support-chat', chatPin.dataset.chatPin);
      return;
    }
    if (t.closest('[data-photo-clear]')) {
      var keep = document.getElementById('chatBox');
      var kept = keep ? keep.value : '';
      clearChatPhoto(); render();
      var back = document.getElementById('chatBox');
      if (back) back.value = kept;
      return;
    }

    var chat = t.closest('[data-chat]');
    if (chat) { go('chat', chat.dataset.chat); return; }

    var nDel = t.closest('[data-notif-del]');
    if (nDel) { deleteNotification(nDel.dataset.notifDel); return; }
    var nOpen = t.closest('[data-notif-open]');
    if (nOpen) {
      openNotification({ type: nOpen.dataset.notifType, code: nOpen.dataset.notifCode });
      return;
    }

    if (t.closest('[data-retry-chats]')) {
      state.convError = null; render();
      loadConversations().then(render);
      return;
    }
    if (t.closest('[data-retry-chat]')) {
      state.threadError = null; render();
      loadThread(state.param).then(function () { render(); P.scrollToEnd(); });
      return;
    }

    /* ── The radial ── */
    var rdDet = t.closest('[data-rd-details]');
    if (rdDet) { state.handedOver[rdDet.dataset.rdDetails] = true; state.rdHint = null; render(); return; }
    var rdWatch = t.closest('[data-rd-watch]');
    if (rdWatch) { state.handedOver[rdWatch.dataset.rdWatch] = false; render(); return; }
    var rdCancel = t.closest('[data-rd-cancel]');
    if (rdCancel) { cancelBooking(rdCancel.dataset.rdCancel); return; }
    var rdCand = t.closest('[data-rd-cand]');
    if (rdCand) {
      /* A KEYBOARD PRESS arrives as a click with no pointer behind it
         (`detail` 0). Somebody who cannot drag still gets to choose, through a
         confirm step rather than a single keystroke. A pointer's own click is
         ignored here: the hold-and-slide above is the pointer's way. */
      if (e.detail === 0) {
        var rdc = rdCand.closest('[data-rd]');
        confirmCandidate(rdc ? rdc.getAttribute('data-rd') : state.param, rdCand.dataset.rdCand);
      }
      return;
    }

    var arr = t.closest('[data-arrival]');
    if (arr) { fetchArrivalCode(arr.dataset.arrival); return; }

    var adj = t.closest('[data-adjust]');
    if (adj) { decideAdjust(adj.dataset.adjust, adj.dataset.adjustYes === '1'); return; }

    var repOpen = t.closest('[data-report-open]');
    if (repOpen) { openReport(repOpen.dataset.reportOpen); return; }
    if (t.closest('[data-report-close]')) {
      /* "Back" from the form, "Close" from the list — one button, because
         there is only ever one step behind you. */
      if (state.reportKind) state.reportKind = null;
      else state.reportOpen = null;
      state.reportError = null;
      render();
      return;
    }
    var repKind = t.closest('[data-report-kind]');
    if (repKind) {
      state.reportKind = repKind.dataset.reportKind;
      state.reportError = null;
      render();
      return;
    }
    var repSend = t.closest('[data-report-send]');
    if (repSend) { sendReport(repSend.dataset.reportSend); return; }

    /* Open or fold the Status ledger. Read the CURRENT state the same way
       viewBooking does — through the stage default — so the first tap on a
       finished booking opens it rather than doing nothing. */
    /* The booking's three tabs. */
    var bt = t.closest('[data-btab]');
    if (bt) {
      state.bookingSection[bt.dataset.code] = bt.dataset.btab;
      render();
      window.scrollTo(0, 0);
      return;
    }

    /* A booking's Status, on its own page. Back returns to the booking:
       through history when there is some, straight to it from a cold link. */
    var stPage = t.closest('[data-status-page]');
    if (stPage) { go('status', stPage.dataset.statusPage); return; }
    var stBack = t.closest('[data-back-status]');
    if (stBack) {
      if (state.depth > 0) history.back();
      else go('booking', stBack.dataset.backStatus, { replace: true });
      return;
    }

    var star = t.closest('[data-star]');
    if (star) {
      state.rateStars = Number(star.dataset.star) || 0;
      // WHICH booking these stars are for. Without it they follow you to the
      // next rateable job — see the note in rateCard().
      state.rateStarsFor = state.param;
      state.rateError = null;
      // Full render is right here: picking a star lights the ones below it and
      // enables the submit button, and the comment box is empty at this point
      // in the flow, so there is no typing to interrupt.
      render();
      return;
    }

    /* THE COMPLETION SCREEN'S TWO CONTROLS. Both mark it seen, because closing
       it IS the acknowledgement — "Not now" is a real answer and asking again
       tomorrow would not make it a better one. See jobDoneOverlay. */
    var doneClose = t.closest('[data-done-close]');
    if (doneClose) {
      markDoneSeen(doneClose.dataset.doneClose);
      render();
      return;
    }
    var doneRate = t.closest('[data-done-rate]');
    if (doneRate) {
      markDoneSeen(doneRate.dataset.doneRate);
      render();
      /* AFTER the render that removes the overlay, or there is nothing to
         scroll to yet. `block: 'center'` rather than the default, so the stars
         land in the middle of the screen instead of at the very top edge with
         the comment box below the fold. */
      var card = document.getElementById('rateCard');
      if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    var rate = t.closest('[data-rate]');
    if (rate) { submitRating(rate.dataset.rate); return; }

    var cp = t.closest('[data-copy]');
    if (cp) { copyText(cp.dataset.copy); return; }

    var bk = t.closest('[data-booking]');
    if (bk) { go('booking', bk.dataset.booking); return; }

    var seg = t.closest('[data-seg]');
    if (seg) { state.bookingTab = seg.dataset.seg; render(); return; }

    if (t.closest('#photoBtn')) { photoInput.click(); return; }

    if (t.closest('[data-retry-bookings]')) {
      state.bookingsError = null; render();
      loadBookings().then(render);
      return;
    }
    if (t.closest('[data-retry-detail]')) {
      state.detailError = null; render();
      loadDetail(state.param).then(render);
      return;
    }

    var rebook = t.closest('[data-rebook]');
    if (rebook) {
      // Carried into the form rather than sent out to /book-a-service: the
      // whole appeal of asking for the same person is that it is quick.
      state.book.repeatFrom = rebook.dataset.rebook;
      state.book.repeatName = rebook.dataset.rebookName || '';
      /* The same services as last time, already chosen, so the form opens on
         describing the job; if they cannot be found, Browse to choose. */
      var rbCode = rebook.dataset.rebook;
      (state.catalogue ? Promise.resolve() : loadCatalogue()).then(function () {
        go(rebookBasket(rbCode) ? 'book' : 'categories');
      });
      return;
    }

    if (t.closest('[data-verify-email]')) { requestVerify(t.closest('[data-verify-email]')); return; }
    if (t.closest('[data-invite]')) { invite(); return; }
    if (t.closest('[data-signout]')) { signOut(); return; }
    if (t.closest('[data-delete-account]')) { deleteAccount(); return; }

    /* ── The booking flow's taps ── */
    var bkGo = t.closest('[data-bk-go]');
    if (bkGo) { bookGo(bkGo.dataset.bkGo); return; }
    if (t.closest('[data-bk-change]')) { bookChangeServices(); return; }
    var bkAddr = t.closest('[data-bk-addr]');
    if (bkAddr) {
      var bkb = state.book;
      if (String(bkb.addrId) !== String(bkAddr.dataset.bkAddr)) {
        bkb.addrId = bkAddr.dataset.bkAddr;
        state.bookPicked = bkb.addrId;
        // A different address: its own state and building, and not "here".
        bkb.stateFix = ''; bkb.typeFix = ''; bkb.atAddress = false;
        delete bkb.errors.address; delete bkb.errors.state; delete bkb.errors.propertyType;
        render();
        state.bookPicked = null;
      }
      return;
    }
    var bkNeed = t.closest('[data-bk-need]');
    if (bkNeed) {
      state.book.needBy = state.book.needBy === bkNeed.dataset.bkNeed ? null : bkNeed.dataset.bkNeed;
      render();
      return;
    }
    var bkName = t.closest('[data-bk-name]');
    if (bkName) {
      state.bookCustomName = !bkName.dataset.bkName;
      state.book.draft.label = bkName.dataset.bkName;
      render();
      if (state.bookCustomName) { var own = document.getElementById('bkDraftLabel'); if (own) own.focus(); }
      return;
    }
    var bkType = t.closest('[data-bk-type]');
    if (bkType) {
      state.book.draft.propertyType = bkType.dataset.bkType;
      delete state.book.errors.draftType; delete state.book.errors.propertyType;
      render();
      return;
    }
    var bkSheet = t.closest('[data-bk-sheet]');
    if (bkSheet) { openBookSheet(bkSheet.dataset.bkSheet); return; }
    var bkX = t.closest('[data-bk-photo-x]');
    if (bkX) {
      var gone = state.book.photos.splice(Number(bkX.dataset.bkPhotoX), 1)[0];
      if (gone) { try { URL.revokeObjectURL(gone.url); } catch (err) { /* gone */ } }
      render();
      return;
    }

    if (t.closest('[data-book-clear-repeat]')) {
      state.book.repeatFrom = null; state.book.repeatName = null; render();
      return;
    }

    if (t.closest('[data-retry-catalogue]')) {
      state.catalogueError = null; render();
      Promise.all([loadCatalogue(), loadStates()]).then(function () { render(); });
      return;
    }

    if (t.closest('[data-addr-new]')) { openAddressSheet(); return; }
    var mk = t.closest('[data-addr-default]');
    if (mk) {
      // A hold that just opened the remove question is not also a tap.
      if (addrHeld) { addrHeld = false; return; }
      if (!mk.classList.contains('is-on')) setDefaultAddress(mk.dataset.addrDefault);
      return;
    }
  });

  // ── Actions ──────────────────────────────────────────────────────────────

  /* ── The booking flow's one button ─────────────────────────────────────
     Continue on the first two steps, Save address on the Add address page,
     Submit request on Where. Each checks its own step first and puts any
     refusal under the field it is about, rather than in a toast. */
  function submitBooking() {
    var b = state.book;
    var step = bookStep();
    var e = {};
    if (step === 'describe') {
      var n = String(b.message || '').trim().length;
      if (!n) e.message = 'Say what needs doing.';
      else if (n < 10) e.message = 'A little more, please: at least 10 characters.';
      return bookChecked(e, function () { bookGo('where'); });
    }
    if (step === 'place') return bookChecked(checkBookDraft(), saveBookDraft);
    return bookChecked(checkBookWhere(), sendBookingNow);
  }

  function bookChecked(e, then) {
    state.book.errors = e;
    if (Object.keys(e).length) {
      render();
      var first = document.querySelector('.bf-err');
      if (first) first.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
    then();
  }

  function checkBookDraft() {
    var d = state.book.draft;
    var e = {};
    var a = String(d.address || '').trim();
    if (!a) e.draftAddress = 'Where is it?';
    else if (a.length < 5 || a.length > 300) e.draftAddress = 'An address is 5 to 300 characters.';
    if (!bookIsRemote() && !d.propertyType) e.draftType = 'What kind of building is it?';
    var st = bookDraftState();
    if (!bookIsRemote() && a && !st) e.draftState = 'Which state is it in?';
    else if (st && !bookServed(st)) e.draftState = 'EBUTECH is not in ' + st + ' yet.';
    return e;
  }

  function checkBookWhere() {
    var c = state.client || {};
    var remote = bookIsRemote();
    var e = bookTypedHere() && !remote ? checkBookDraft() : {};
    var place = bookPlace();
    if (!remote && !bookTypedHere()) {
      if (!place) e.address = 'Choose where the job is.';
      else if (String(place.address || '').trim().length < 5) e.address = 'This address is too short to find. Add a new one.';
    }
    if (!remote && !bookPropertyType()) e.propertyType = 'What kind of building is it?';
    var st = bookState();
    if (!st) e.state = 'Which state is it in?';
    else if (!bookServed(st)) e.state = 'EBUTECH is not in ' + st + ' yet.';
    if (!String(c.fullName || '').trim() || !String(c.phone || '').trim() || !String(c.email || '').trim()) {
      e.contact = 'Add your name and phone number in Personal details. Your professional needs them.';
    }
    return e;
  }

  /** Save the new address to the account, choose it, and go back to Where. */
  function saveBookDraft() {
    var b = state.book;
    var d = b.draft;
    var entry = {
      label: String(d.label || '').trim() || undefined,
      address: String(d.address).trim(),
      state: bookDraftState() || undefined,
      propertyType: d.propertyType || undefined,
    };
    state.bookSaving = true;
    state.bookNote = null;
    render();
    api('POST', CLIENT + '/addresses', entry).then(function (res) {
      var list = (res && res.data) || [];
      if (state.client) state.client.addresses = list;
      var mine = list.filter(function (a) {
        return String(a.address).trim().toLowerCase() === entry.address.toLowerCase();
      })[0];
      if (mine) { b.addrId = mine.id; state.bookPicked = mine.id; } else { b.once = entry; b.addrId = 'once'; }
    }).catch(function (err) {
      // Still this booking's address: only the saving failed.
      b.once = entry;
      b.addrId = 'once';
      state.bookNote = (err && err.message ? err.message + ' ' : '') + 'It is used for this booking only.';
    }).then(function () {
      state.bookSaving = false;
      b.stateFix = '';
      b.typeFix = '';
      bookGo('where');
    });
  }

  /** Photos chosen with Upload: kept as files, shown as thumbnails. */
  function addBookPhotos(files) {
    var b = state.book;
    var skipped = 0;
    Array.prototype.forEach.call(files || [], function (f) {
      if (b.photos.length >= BOOK_PHOTO_MAX || !/^image\//.test(f.type)) return;
      if (f.size > BOOK_PHOTO_BYTES) { skipped += 1; return; }
      b.photos.push({ file: f, url: URL.createObjectURL(f) });
    });
    b.errors = skipped ? { photos: skipped + ' photo' + (skipped === 1 ? '' : 's') + ' skipped. Each must be under 8MB.' } : {};
    render();
  }

  /* A list in a sheet: the state, or every kind of building. The add-address
     sheet's shape, with the gold mark on the current answer. */
  function openBookSheet(which) {
    if (document.querySelector('.ad-sheet-wrap')) return;
    var b = state.book;
    var isState = which === 'state' || which === 'draftState';
    var actives = (state.states && state.states.active) || null;
    var all = (state.states && state.states.all) || (window.EBUPlaceState ? window.EBUPlaceState.STATES : []);
    var current = which === 'state' ? bookState() : which === 'draftState' ? bookDraftState()
      : which === 'type' ? b.typeFix : b.draft.propertyType;
    var options = isState ? all : PROPERTY_TYPES;
    var root = document.createElement('div');
    root.className = 'ad-sheet-wrap';
    root.innerHTML =
      '<div class="ad-shade" data-ad-close></div>' +
      '<div class="ad-sheet bf-sheet" role="dialog" aria-modal="true" aria-label="' + (isState ? 'State' : 'Kind of building') + '">' +
        '<span class="ad-grab" aria-hidden="true"></span>' +
        '<div class="ad-sheet-title">' + (isState ? 'State' : 'Kind of building') + '</div>' +
        options.map(function (o) {
          var off = isState && !bookIsRemote() && actives && actives.length && actives.indexOf(o) === -1;
          var on = o === current;
          return '<button type="button" class="bf-sheet-row" role="radio" aria-checked="' + on + '" data-bk-pick="' + esc(o) + '"' + (off ? ' disabled' : '') + '>' +
            '<span class="bf-sheet-name">' + esc(o) + (off ? '<small>Not available yet</small>' : '') + '</span>' +
            '<span class="smark' + (on ? ' is-on is-still' : '') + '" aria-hidden="true"></span></button>';
        }).join('') +
      '</div>';
    document.body.appendChild(root);
    var close = function () {
      document.removeEventListener('keydown', onKey);
      root.classList.add('is-out');
      setTimeout(function () { if (root.parentNode) root.parentNode.removeChild(root); }, 220);
    };
    var onKey = function (e) { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    root.addEventListener('click', function (e) {
      if (e.target.closest('[data-ad-close]')) { close(); return; }
      var row = e.target.closest('[data-bk-pick]');
      if (!row || row.disabled) return;
      var v = row.getAttribute('data-bk-pick');
      if (which === 'state') { b.stateFix = v; delete b.errors.state; }
      if (which === 'draftState') {
        b.draft.state = v;
        if (bookTypedHere()) b.stateFix = v;
        delete b.errors.draftState; delete b.errors.state;
      }
      if (which === 'type') { b.typeFix = v; delete b.errors.propertyType; }
      if (which === 'draftType') { b.draft.propertyType = v; delete b.errors.draftType; delete b.errors.propertyType; }
      close();
      render();
    });
  }

  /** The draft's state tag, repainted as the address is typed (no render: the
   *  caret and the keyboard stay where they are). */
  function paintBookDraftFacts() {
    var box = document.getElementById('bkDraftFacts');
    if (!box) return;
    var d = state.book.draft;
    var st = bookDraftState();
    box.hidden = String(d.address || '').trim().length < 3;
    var tag = box.querySelector('.bf-fact');
    if (!tag) return;
    tag.classList.toggle('is-missing', !st);
    tag.querySelector('span').textContent = st || 'Which state?';
  }

  /** The description's ring and count, repainted as it is typed. */
  function paintBookCount() {
    var ta = document.getElementById('bkMessage');
    var count = document.getElementById('bkCount');
    if (!ta || !count) return;
    var n = String(ta.value || '').trim().length;
    count.textContent = n >= 10 ? n + '/2000' : (10 - n) + ' more';
    var ring = document.querySelector('.bf-ring');
    if (ring) {
      var tmp = document.createElement('div');
      tmp.innerHTML = bookRing(n);
      ring.parentNode.replaceChild(tmp.firstChild, ring);
    }
    // Words written: the refusal under the box has been answered.
    var box = ta.closest('.bf-describe');
    if (box && n) {
      box.classList.remove('is-bad');
      delete state.book.errors.message;
      var err = box.nextElementSibling;
      if (err && err.classList.contains('bf-err')) err.parentNode.removeChild(err);
    }
  }

  function sendBookingNow() {
    var b = state.book;
    var remote = bookIsRemote();
    state.booking = true;
    render();
    // Take the fix at SUBMIT, not when the toggle was flipped.
    var coords = b.atAddress && !remote ? whereAmI() : Promise.resolve(null);
    coords.then(function (at) { sendBooking(state.client || {}, b, remote, at); });
  }

  /**
   * "I'm at this address now."
   *
   * Turning it ON asks the browser for the permission there and then, because
   * that is the moment the ask makes sense. A prompt fired on page load, before
   * anyone knows what it is for, is the kind that gets blocked forever.
   *
   * A refusal turns the switch back OFF rather than leaving it on and silently
   * sending nothing — a control that says yes while doing no is worse than one
   * that admits it could not.
   */
  function toggleAtAddress() {
    var b = state.book;
    if (b.atAddress) { b.atAddress = false; b.atBusy = false; paintAtAddress(); return; }

    // WHAT THIS USED TO DO, AND WHY IT WAS WRONG:
    // it called whereAmI() — a full GPS fix, up to five seconds — just to
    // decide whether to move a switch. For those five seconds the control did
    // nothing at all: no knob movement, no spinner, no text. A sweep measured
    // 5025ms from tap to any visible response. A control that looks dead for
    // five seconds is a control people press again, and then give up on.
    //
    // Two fixes. First, ask the PERMISSION rather than take a FIX — that is
    // the only thing the switch actually needs to know, and for anyone who has
    // said yes before it is instant. The fix itself is taken at submit, where
    // it belongs and where it was already being taken a second time anyway.
    // Second, when we genuinely have to wait — the first time, while the
    // browser shows its own prompt — say so.
    permissionState().then(function (st) {
      if (st === 'denied') {
        b.atAddress = false;
        paintAtAddress();
        toast('Location is blocked for this site, so we cannot use it. '
            + 'Your booking works fine without it.', 'error');
        return;
      }
      if (st === 'granted') {           // instant: nothing to wait for
        b.atAddress = true;
        paintAtAddress();
        return;
      }

      // 'prompt', or a browser with no Permissions API. The only way to raise
      // the permission dialog is to ask for a position, so this one does wait
      // — and shows that it is waiting.
      b.atBusy = true;
      paintAtAddress();
      whereAmI().then(function (at) {
        b.atBusy = false;
        b.atAddress = !!at;
        paintAtAddress();
        if (!at) {
          toast('We could not get your location. Your booking works fine without it.', 'error');
        }
      });
    });
  }

  /**
   * 'granted' | 'denied' | 'prompt' — without asking for anything.
   *
   * Never rejects: a browser without the Permissions API, or one that refuses
   * to answer for geolocation, resolves to 'prompt', which takes the slow path
   * that works everywhere.
   */
  function permissionState() {
    return new Promise(function (resolve) {
      if (!navigator.permissions || !navigator.permissions.query) return resolve('prompt');
      try {
        navigator.permissions.query({ name: 'geolocation' })
          .then(function (r) { resolve(r && r.state ? r.state : 'prompt'); })
          .catch(function () { resolve('prompt'); });
      } catch (e) { resolve('prompt'); }
    });
  }

  /**
   * Repaint just the switch.
   *
   * Not a full render(): this sits in the middle of a form somebody is filling
   * in, and redrawing the lot to move one knob would throw away their cursor
   * and their scroll position. Same reasoning as the character counter above.
   */
  function paintAtAddress() {
    var el = document.querySelector('[data-action="at-here"]');
    if (!el) return;
    var on = !!state.book.atAddress;
    var busy = !!state.book.atBusy;
    el.classList.toggle('is-on', on);
    el.classList.toggle('is-busy', busy);
    el.setAttribute('aria-checked', on ? 'true' : 'false');
    // A second press while the browser's own prompt is up would queue another
    // request behind the first.
    el.disabled = busy;
    var hint = el.querySelector('.duty-hint');
    if (hint) {
      hint.textContent = busy
        ? 'Waiting for your browser to allow location…'
        : on
        ? "We'll use your location to show how far away your professional is."
        : 'Optional. Turn on for a live distance while your professional travels.';
    }
  }

  /** The browser's position, or null. Never rejects, never waits past 5s. */
  function whereAmI() {
    return new Promise(function (resolve) {
      if (!navigator.geolocation) return resolve(null);
      var done = false;
      var finish = function (v) { if (!done) { done = true; resolve(v); } };
      setTimeout(function () { finish(null); }, 5000);
      try {
        navigator.geolocation.getCurrentPosition(
          function (p) { finish({ lat: p.coords.latitude, lng: p.coords.longitude }); },
          function () { finish(null); },
          { enableHighAccuracy: false, timeout: 5000, maximumAge: 60000 },
        );
      } catch (e) { finish(null); }
    });
  }

  var BOOK_NEED_BY = [
    { key: 'week', label: 'This week', days: 7 },
    { key: 'fortnight', label: 'In two weeks', days: 14 },
    { key: 'month', label: 'This month', days: 30 },
    { key: 'open', label: 'No rush', days: 0 },
  ];
  function bookNeedByDate(key) {
    var n = BOOK_NEED_BY.filter(function (x) { return x.key === key; })[0];
    if (!n || !n.days) return null;
    return new Date(Date.now() + n.days * 86400000).toISOString().slice(0, 10);
  }

  function sendBooking(c, b, remote, at) {
    var place = bookPlace();
    var fields = {
      // Who is booking is the account, never typed on the form.
      name: c.fullName,
      email: c.email,
      phone: c.phone,
      serviceCategoryId: b.category,
      /* EVERY SERVICE, in the order they were ticked. `specificServiceId` goes
         too, as the first of them: the server accepts it from older clients
         and a few of its own readers still reach for it. Same pair the app and
         the public form send. */
      specificServiceIds: state.basket.services.map(function (s) { return s.id; }),
      specificServiceId: b.service,
      state: bookState(),
      // Sent empty on a remote job rather than omitted, so the server sees the
      // same absence it would from any other client.
      address: remote ? '' : String((place && place.address) || '').trim(),
      propertyType: remote ? '' : bookPropertyType(),
      message: String(b.message || '').trim(),
      preferredDate: remote ? (bookNeedByDate(b.needBy) || undefined) : undefined,
      consent: true,
      // Booked from inside an account, not from an audience page.
      segment: 'general',
      // "Send me the same person as last time". A booking code, never a worker
      // id — the server proves the booking is this client's before honouring it.
      repeatFromCode: b.repeatFrom || undefined,
      // Only present when the client said they are standing at the address —
      // the key name is the contract. See controllers/contactController.js.
      atAddressLat: at ? String(at.lat) : undefined,
      atAddressLng: at ? String(at.lng) : undefined,
    };
    /* PHOTOS GO AS MULTIPART, the same `attachments` field the app sends;
       without any, the JSON body is exactly what it always was. */
    var body = fields;
    if (b.photos.length) {
      body = new FormData();
      Object.keys(fields).forEach(function (k) {
        var v = fields[k];
        if (v === undefined || v === null || v === '') return;
        body.append(k, Array.isArray(v) ? v.join(',') : String(v));
      });
      b.photos.forEach(function (p) { body.append('attachments', p.file, p.file.name); });
    }
    var typed = bookTypedHere() && !remote;
    api('POST', '/api/contact', body).then(function (d) {
      var code = (d && d.data && (d.data.trackingCode || d.data.code)) || null;
      /* An address typed on the Where step goes onto the account, so the next
         booking starts with it chosen. Best-effort. */
      if (typed && place && place.address) {
        api('POST', CLIENT + '/addresses', {
          label: String(place.label || '').trim() || 'Home',
          address: String(place.address).trim(),
          state: bookState() || undefined,
          propertyType: bookPropertyType() || undefined,
        }).then(function (r) { if (state.client && r && r.data) state.client.addresses = r.data; })
          .catch(function () { /* the booking already exists */ });
      }
      b.photos.forEach(function (p) { try { URL.revokeObjectURL(p.url); } catch (e) { /* gone */ } });
      // How many step entries sit above the form's first: rewound below.
      var stepsWalked = Math.max(0, (state.bookTrail || []).length - 1);
      state.booking = false;
      state.book = freshBook();
      state.bookTrail = [];
      state.bookShown = null;
      state.bookFrom = null;
      /* The basket goes with it. Left behind, the next booking opens with
         three services already ticked from the one that just succeeded. */
      state.basket = EBUBasket.empty();
      state.basketHandedOver = false;
      state.pickRefused = null;
      toast('Booking received.', 'ok');
      /* THE FLOW IS SPENT: the booking REPLACES the form's entry, so Back
         from it does not walk into a form that has already been sent. */
      loadBookings().then(function () {
        var to = code ? String(code).toUpperCase() : '';
        /* THE FLOW IS SPENT. Every step is rewound out of history and the
           form's first entry becomes the booking (the popstate handler does
           the replace), so Back from the booking leaves to wherever the client
           came from instead of walking into a form already sent. */
        if (stepsWalked > 0 && state.depth >= stepsWalked) {
          state.bookLanding = to;
          history.go(-stepsWalked);
          return;
        }
        if (to) go('booking', to, { replace: true });
        else go('bookings', null, { replace: true });
      });
    }).catch(function (err) {
      state.booking = false;
      render();
      toast(err.message, 'error');
    });
  }

  function saveProfile(form) {
    var btn = form.querySelector('button[type="submit"]');
    var name = form.querySelector('#pName').value.trim();
    var phone = form.querySelector('#pPhone').value.trim();
    var email = form.querySelector('#pEmail').value.trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      toast('That email address does not look right.', 'error');
      return;
    }
    /* THE BUTTON SAYS HOW IT WENT. It used to go disabled and hand the answer
       to a toast in the corner, so the control you pressed went back to
       looking exactly as it did before you pressed it. */
    var before = String((state.client && state.client.email) || '').toLowerCase();
    P.btnState(btn, 'working', { working: 'Saving' });
    api('PATCH', CLIENT + '/me', { fullName: name, phone: phone, email: email })
      .then(function (d) {
        if (d && d.data && d.data.client) state.client = d.data.client;
        /* A NEW ADDRESS IS UNVERIFIED (NEW-49): the server cleared the seal
           and mailed the new address a code and a link. Say where it went,
           so the missing seal on the profile is not a surprise. */
        if (email && email.toLowerCase() !== before && state.client && state.client.emailVerified === false) {
          P.btnState(btn, 'done', { done: 'Saved' });
          toast('Saved. We sent a link to ' + email + ' to verify it.', 'ok');
          setTimeout(function () { go('account'); }, 420);
          return;
        }
        /* THE CONFIRMATION HAS TO BE SEEN. `go('account')` used to run in this
           same tick, which tears down the form and the button with it — so
           "Saved" existed in the DOM for zero frames and the state was
           decoration. check-dead-css.js is what found it: the rule styled
           nothing, on a sweep that pressed the button.
           One `control` step is long enough to read a word and short enough
           that nobody notices waiting. */
        P.btnState(btn, 'done', { done: 'Saved' });
        toast('Saved.', 'ok');
        setTimeout(function () { go('account'); }, 420);
      })
      .catch(function (err) {
        toast(err.message, 'error');
        P.btnState(btn, 'failed');
      });
  }

  /* HOLD AN ADDRESS to remove it, as in the app (a long press there lifts it
     into a preview). A pointer held for the app's long-press delay, or a
     right-click, asks the same question the app's Remove does. */
  var addrHeld = false;
  var addrHoldTimer = null;
  viewEl.addEventListener('pointerdown', function (e) {
    var c = e.target.closest && e.target.closest('[data-addr-hold]');
    if (!c) return;
    addrHeld = false;
    clearTimeout(addrHoldTimer);
    addrHoldTimer = setTimeout(function () {
      addrHeld = true;
      c.classList.add('is-held');
      deleteAddress(c.getAttribute('data-addr-hold'));
      setTimeout(function () { c.classList.remove('is-held'); }, 400);
    }, 380);
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
    viewEl.addEventListener(ev, function () { clearTimeout(addrHoldTimer); }, true);
  });
  viewEl.addEventListener('contextmenu', function (e) {
    var c = e.target.closest && e.target.closest('[data-addr-hold]');
    if (!c) return;
    e.preventDefault();
    deleteAddress(c.getAttribute('data-addr-hold'));
  });

  function setDefaultAddress(id) {
    api('PATCH', CLIENT + '/addresses/' + encodeURIComponent(id) + '/default')
      .then(function (d) {
        if (d && d.data) state.client.addresses = d.data;
        render();
      })
      .catch(function (err) { toast(err.message, 'error'); });
  }

  function deleteAddress(id) {
    sheet({
      title: 'Remove this address?',
      text: 'It will no longer be offered when you book.',
      confirm: 'Remove', danger: true,
    }).then(function (okd) {
      if (okd === null) return;
      api('DELETE', CLIENT + '/addresses/' + encodeURIComponent(id))
        .then(function (d) {
          if (d && d.data) state.client.addresses = d.data;
          toast('Address removed.', 'ok');
          render();
        })
        .catch(function (err) { toast(err.message, 'error'); });
    });
  }

  function requestVerify(btn) {
    if (btn) btn.disabled = true;
    api('POST', AUTH + '/verify-email/request')
      .then(function () { toast('Check your email for the link.', 'ok'); })
      .catch(function (err) { toast(err.message, 'error'); })
      .then(function () { if (btn) btn.disabled = false; });
  }

  function invite() {
    var origin = (state.config && state.config.origin) || location.origin;
    var text = 'I use EBUTECH to book verified electricians, plumbers, cleaners and ' +
      'technicians. Every professional is checked before they turn up. ' + origin;
    if (navigator.share) {
      navigator.share({ text: text }).catch(function () {});
      return;
    }
    // No share sheet (most desktop browsers): copy instead, which is the next
    // most useful thing rather than a dead button.
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text)
        .then(function () { toast('Invite copied to your clipboard.', 'ok'); })
        .catch(function () { toast(origin, 'ok'); });
    } else {
      toast(origin, 'ok');
    }
  }

  /**
   * Copy one value to the clipboard.
   *
   * Falls back to showing the value in a toast, which is not a consolation
   * prize: on a browser that blocks the clipboard the number is still on
   * screen, large, in a place the user just tapped for it.
   */
  function copyText(text) {
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text)
        .then(function () { toast('Copied.', 'ok'); })
        .catch(function () { toast(text, 'ok'); });
    } else {
      toast(text, 'ok');
    }
  }

  function signOut() {
    sheet({
      title: 'Sign out?',
      text: 'You will need your email and password to sign back in.',
      confirm: 'Sign out', danger: true,
    }).then(function (okd) {
      if (okd === null) return;
      /* The prompt's closes stay: they are kept per account (claimPrompts),
         so this person keeps theirs and the next person starts clean. */
      /* BACK TO THE ACCOUNT'S OWN DOOR, not the marketing site: signing out
         of the web app should leave somebody where they can sign in again
         or create another account. The path is the server's
         (siteConfig.LINKS.login, via /api/app-config), with the same
         fallback toLogin() uses. */
      var door = (state.config && state.config.links && state.config.links.login) || '/login';
      var leave = function () { location.href = door; };
      api('POST', AUTH + '/logout').catch(function () {}).then(leave, leave);
    });
  }

  function deleteAccount() {
    sheet({
      title: 'Delete your account?',
      text: 'This removes your profile, saved addresses and notification settings.',
      confirm: 'Continue', danger: true,
    }).then(function (first) {
      if (first === null) return;
      sheet({
        title: 'This cannot be undone',
        text: 'Your bookings and payment records are kept where the law requires it, ' +
          'but your account and personal details are deleted and your phone number ' +
          'is released. Type DELETE to confirm.',
        input: true, placeholder: 'DELETE',
        confirm: 'Delete my account', danger: true,
      }).then(function (typed) {
        if (typed === null) return;
        if (String(typed).trim().toUpperCase() !== 'DELETE') {
          toast('Account not deleted.', 'error');
          return;
        }
        api('DELETE', CLIENT + '/me')
          .then(function () { location.href = '/home'; })
          .catch(function (err) { toast(err.message, 'error'); });
      });
    });
  }

  // ── Photo upload ─────────────────────────────────────────────────────────
  /* Cropped and shrunk in the browser first (EbuPortal.shrinkAvatar: a 640px
     JPEG, tens of KB), shown at once in the circle, then sent with a ring
     that fills as it goes. The old path sent the file as it came off the
     camera, so a phone photo over 5MB was refused before it started and the
     rest took as long as a 5MB upload takes on a Nigerian mobile network. */
  photoInput.addEventListener('change', function () {
    var file = photoInput.files && photoInput.files[0];
    photoInput.value = '';
    if (!file) return;
    P.shrinkAvatar(file).then(function (blob) {
      if (!blob) { toast('That photo could not be opened. Try a JPG or PNG.', 'error'); return null; }
      if (state.photoPreview) URL.revokeObjectURL(state.photoPreview);
      state.photoPreview = URL.createObjectURL(blob);
      state.uploading = true;
      state.photoProgress = 0;
      render();
      return P.sendPhoto({
        url: CLIENT + '/me/photo',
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
        if (d && d.data && d.data.client) state.client = d.data.client;
        // The preview stays: it is the picture just stored, already here.
        toast('Photo updated.', 'ok');
      }, function (err) {
        if (state.photoPreview) URL.revokeObjectURL(state.photoPreview);
        state.photoPreview = null;
        toast(err.message || 'Could not update your photo.', 'error');
      });
    }).then(function () { state.uploading = false; state.photoProgress = null; render(); });
  });

  // ── Boot ─────────────────────────────────────────────────────────────────
  P.rail(RAIL_KEY);
  P.viewport();
  P.autoHideTabs();
  // The EBUCHAT splitter: delegated, so it survives every re-render.
  P.initChatGrip();

  /* A SIGNED-IN CLIENT ON THE PUBLIC SHOP belongs in the account's own
     shop, at whatever #/product they opened. Only the browser has the hash,
     so the move happens here rather than as a server redirect. */
  if (!GUEST && location.pathname === LINK.shop) {
    location.replace(LINK.account + (/^#\/[\w-]+/.test(location.hash) ? location.hash : '#/store'));
    return;
  }
  // From a search result straight to a product, signed in: the account's own copy of it.
  if (!GUEST && location.pathname.indexOf(LINK.shop + '/') === 0) {
    var signedSlug = location.pathname.slice(LINK.shop.length + 1).replace(/\/+$/, '');
    location.replace(LINK.account + (/^[a-z0-9-]+$/.test(signedSlug) ? '#/product/' + signedSlug : '#/store'));
    return;
  }
  var start = readHash();
  // A refresh keeps the history behind this entry; the depth comes with it.
  state.depth = depthOf(history.state);
  /* A guest: the shop, from public endpoints only. No account, no bookings,
     no conversations, no poll. */
  if (GUEST) {
    state.view = start.view;
    state.param = start.param;
    render();
    enterView(start.view, start.param);
    loadConfig().then(render).catch(function () {});
    return;
  }
  loadClient()
    .then(function () {
      if (start.view === 'support') supportEntering();
      state.view = start.view;
      state.param = start.param;
      render();
      // The same arrival work go() does, because this path never calls it.
      enterView(start.view, start.param);
      return Promise.all([
        loadBookings(),
        loadConfig(),
        // The inbox drives the unread badge, which has to be right before
        // anyone opens EBUCHAT — that is the whole point of a badge.
        loadConversations().catch(function () {}),
        loadNotifUnread(),
        start.view === 'booking' && start.param ? loadDetail(start.param) : Promise.resolve(),
      ]);
    })
    .then(render)
    .then(startLivePoll)
    .catch(function () { /* a 401 has already redirected */ });

  /* ── LIVE, WHILE THE TAB IS IN FRONT ──────────────────────────────────────
   *
   * The booking DETAIL has polled since its stage pill was found frozen.
   * Nothing else did: the list of bookings and the unread badge both waited
   * for the tab to be left and returned to. So a client sitting on Bookings
   * while their electrician arrived read "Assigned" until they clicked away
   * and back.
   *
   * ONLY WHILE SOMETHING CAN MOVE, unlike the worker's, which is always on.
   * Two years of finished bookings must not cost a request every twenty
   * seconds for ever.
   */
  var LIVE_MS = 20000;

  function anythingLive() {
    return (state.bookings || []).some(function (b) {
      return WORKING_STAGES.indexOf(b.stage) !== -1
        || b.stage === 'requested'
        || b.stage === 'awaiting_payment';
    });
  }

  function stopLivePoll() {
    if (state.liveTimer) { clearInterval(state.liveTimer); state.liveTimer = null; }
  }

  function startLivePoll() {
    stopLivePoll();
    if (document.visibilityState !== 'visible' || !state.client) return;
    /* THE TIMER RUNS, THE FETCH IS WHAT IS GATED. Stopping the timer when
       nothing is live would be tidier and wrong: a booking made later in the
       same session would then never start it again, because nothing restarts
       it except a tab return. An empty tick costs nothing and this heals. */
    state.liveTimer = setInterval(function () {
      if (document.visibilityState !== 'visible' || !state.client) { stopLivePoll(); return; }
      if (!anythingLive()) return;
      /* The list and the badge. The detail screen has its own timer, which is
         the one that knows whether the booking on show is still moving. */
      Promise.all([loadBookings(), loadNotifUnread()]).then(render);
    }, LIVE_MS);
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') { stopLivePoll(); return; }
    if (state.client) {
      var jobs = [loadClient().catch(function () {}), loadBookings(), loadNotifUnread()];
      /* AND THE BOOKING BEING LOOKED AT. This refreshed the list and the badge
         but not the detail screen on show — so a client who put their phone
         down while a professional was on the way, and picked it up when the
         doorbell went, came back to the same stage they left. The one screen
         they were actually watching was the one that did not update. */
      if (state.view === 'booking' && state.param) jobs.push(loadDetail(state.param));
      /* AND A PAYMENT BEING WATCHED. Its poll waits while the tab is hidden;
         coming back asks once and starts it again (startTransferPoll). */
      var trRef = state.view === 'transfer' && state.param && trEvery(state.transfers[state.param]) ? state.param : null;
      if (trRef) jobs.push(loadTransfer(trRef));
      Promise.all(jobs).then(render).then(startLivePoll).then(function () {
        if (trRef && state.view === 'transfer' && state.param === trRef) startTransferPoll(trRef);
      });
    }
  });
})();
