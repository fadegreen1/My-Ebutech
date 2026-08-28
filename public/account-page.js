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
  var photoInput = document.getElementById('photoInput');

  var state = {
    view: 'home',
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
    // The rating being composed. One at a time — you are looking at one job.
    rateStars: 0,
    rateBusy: null,
    rateError: null,
    // Book-a-service, held in state rather than read off the DOM: this view
    // re-renders whenever the catalogue or the state list arrives, and a form
    // that reads itself from the DOM loses half of what was typed each time.
    catalogue: null,       // null = not loaded
    catalogueError: null,
    states: null,          // { active: [...], all: [...] }
    book: { category: '', service: '', state: '', address: '', propertyType: '',
            preferredDate: '', message: '', consent: false,
            // "I'm at this address now" — off unless the client says otherwise.
            // atBusy is the moment between the tap and the browser answering.
            atAddress: false, atBusy: false },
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
    return '₦' + Number(n || 0).toLocaleString('en-NG');
  }

  function fmtDate(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
    } catch (e) { return ''; }
  }

  function fmtMonthYear(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleDateString('en-NG', { month: 'long', year: 'numeric' });
    } catch (e) { return ''; }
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
      'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<use href="#' + id + '" /></svg>';
  }

  function avatarHtml(c, cls) {
    var k = 'avatar ' + (cls || 'avatar-sm');
    var url = c && c.avatarUrl;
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

  function api(method, url, body) {
    var opts = { method: method, credentials: 'same-origin', headers: {} };
    if (body !== undefined) {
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
        if (r.status === 401) { toLogin(); throw new Error('Your session has expired.'); }
        if (!r.ok) throw new Error(friendly(data, r.status));
        return data;
      });
    }).catch(function (err) {
      clearTimeout(timer);
      // An abort we caused, and a genuine network failure, both need to say
      // something a person can act on rather than "Failed to fetch".
      if (timedOut) {
        throw new Error('That took too long. Check your connection and try again.');
      }
      if (err && (err.name === 'AbortError' || err.name === 'TypeError')) {
        throw new Error('No connection. Check your network and try again.');
      }
      throw err;
    });
  }

  function friendly(data, status) {
    var msg = data && data.message;
    if (msg && !/^request failed/i.test(msg)) return msg;
    if (status === 429) return 'Too many attempts. Please wait a moment and try again.';
    if (status >= 500) return 'Something went wrong on our end. Please try again shortly.';
    return 'Something went wrong. Please try again.';
  }

  function toLogin() {
    location.href = '/login?next=' + encodeURIComponent('/account');
  }

  // ── Theme ────────────────────────────────────────────────────────────────
  // The customer account is DARK ONLY. The shell writes data-theme="dark"
  // before first paint and there is no button to change it — see the account
  // gloss layer in portal.css for why, and views/pages/account.ejs where the
  // toggle used to live.
  //
  // This is left as a no-op function rather than deleted because the previous
  // version ended with an UNGUARDED
  // `document.getElementById('themeBtn').addEventListener(...)` at module
  // scope. Removing the button from the template turns that line into a
  // TypeError at load, which kills the whole script before boot() ever runs —
  // the account would render as a permanently empty page with nothing in the
  // console pointing here. That exact failure is the reason scripts/ exists;
  // see its README.
  function currentTheme() { return 'dark'; }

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
          (opts.input
            ? '<div style="margin-top:14px"><input class="field" data-in placeholder="' +
              esc(opts.placeholder || '') + '" maxlength="200" /></div>'
            : '') +
          '<div class="sheet-actions">' +
            '<button class="btn' + (opts.danger ? ' btn-ghost' : '') + '" data-ok>' +
              esc(opts.confirm || 'Confirm') + '</button>' +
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
    });
  }

  // ── Loading ──────────────────────────────────────────────────────────────
  function loadClient() {
    return api('GET', AUTH + '/me').then(function (d) {
      state.client = (d && d.data && d.data.client) || null;
    });
  }

  function loadBookings() {
    return api('GET', CLIENT + '/bookings').then(function (d) {
      state.bookings = (d && d.data) || [];
      state.bookingsError = null;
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
      .then(function (d) { state.detail[code] = (d && d.data) || null; })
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

  function journeyFor(remote) { return remote ? JOURNEY_REMOTE : JOURNEY; }

  function journeyIndex(stage, remote) {
    var j = journeyFor(remote);
    if (stage === 'awaiting_payment') return j.length - 2;
    if (stage === 'closed') return j.length - 1;
    for (var i = 0; i < j.length; i++) if (j[i].key === stage) return i;
    return 0;
  }

  function isActive(b) { return ACTIVE_STAGES.indexOf(b.stage) !== -1; }

  /**
   * The live card — one dark surface for the one thing happening right now.
   *
   * The headline is the ETA, because that is the number somebody opens this
   * page for. It was already being computed and was already on the wire; it
   * just was not on this screen. When there is no estimate the stage takes the
   * headline slot at the same size, so the card never shrinks into a smaller,
   * apologetic version of itself while it waits for a number that may never
   * come (no Maps key, a worker with GPS off, a remote job with no journey).
   *
   * `full` draws the professional and the CTA. The detail screen passes false:
   * it has its own, roomier blocks for both a few hundred pixels below, and
   * repeating them at the top would be noise.
   */
  function liveCard(b, full) {
    if (!b) return '';
    var stage = b.stage || 'requested';
    var t = b.travel || null;

    /* THE HEADLINE, in two pieces.
     *
     * A figure and its unit, so the figure alone can take the gold ramp
     * (background-clip:text) at 56px while the unit sits beside it at 16px.
     * One run of text cannot do that — the gradient would stretch across the
     * whole line and the word would come out gold too.
     *
     * When there is no estimate the stage label takes the slot as a plain
     * unit with no figure, at the same weight, so the card never shrinks into
     * a smaller version of itself while it waits for a number that may never
     * arrive (no Maps key, GPS off, a remote job with no journey). */
    var fig = null;
    var unit;
    if (t && typeof t.etaMinutes === 'number' && t.etaMinutes > 0) {
      fig = String(t.etaMinutes);
      unit = 'min away';
    } else if (t && typeof t.distanceKm === 'number' && t.distanceKm > 0) {
      fig = String(Math.round(t.distanceKm * 10) / 10);
      unit = 'km away';
    } else {
      unit = STAGE_LABEL[stage] || stage;
    }

    /* Subline: the job and where it is going. NEVER the stage — that is
       already the eyebrow two lines above, and the first cut printed "On the
       way to you" twice on the same card. */
    var sub = esc(serviceName(b)) +
      (b.isRemote ? ' · Remote' : (b.address ? ' · ' + esc(b.address) : ''));

    var j = journeyFor(b.isRemote);
    var at = journeyIndex(stage, b.isRemote);

    // SPANS, not divs: `full` renders this whole card inside a <button>, and a
    // <button> may not contain a <div>. The browser silently hoists one out of
    // the button, which breaks both the layout and the click target.
    var w = b.worker || null;
    var pro = (full && w && w.name)
      ? '<span class="live-pro">' +
          avatarHtml({ avatarUrl: w.photoUrl, fullName: w.name }, 'avatar-md') +
          '<span class="live-pro-body">' +
            '<span class="live-pro-name">' + esc(w.name) + '</span>' +
            '<span class="live-pro-meta">' +
              (w.profession ? esc(w.profession) : 'Verified professional') +
              (w.rating && w.rating.count
                ? ' ' + icon('i-star') + ' ' + esc(Number(w.rating.avg).toFixed(1))
                : '') +
            '</span>' +
          '</span>' +
        '</span>'
      : '';

    /* Four named beats rather than one tick per lifecycle stage. Seven
       unlabelled ticks told a client how many steps the SYSTEM has; four
       words tell them where their job is. */
    var BEATS = [
      { label: 'Accepted', at: 1 },
      { label: 'En route', at: 2 },
      { label: 'Arrived', at: 3 },
      { label: 'Done', at: j.length - 1 },
    ];
    var beats = BEATS.map(function (s) {
      return '<span class="' + (at >= s.at ? 'on' : '') + '">' + esc(s.label) + '</span>';
    }).join('');
    var pct = Math.round(Math.min(1, Math.max(0.04, at / Math.max(1, j.length - 1))) * 100);

    var el = full ? 'button' : 'div';
    return '<' + el + ' class="live"' +
        (full ? ' data-booking="' + esc(b.code) + '" aria-label="Track this booking"' : '') + '>' +
      // The gradient EDGE needs an inner element to sit inside it: the outer
      // .live is 1px of gradient, this is the card.
      '<span class="live-inner">' +
        '<span class="live-top">' +
          '<span class="live-dot"></span>' +
          '<span class="live-stage">' + esc(STAGE_LABEL[stage] || stage) + '</span>' +
          '<span class="live-code">' + esc(b.code || '') + '</span>' +
        '</span>' +
        '<span class="live-eta">' +
          (fig ? '<span class="live-fig">' + esc(fig) + '</span>' : '') +
          '<span class="live-unit">' + esc(unit) + '</span>' +
        '</span>' +
        '<span class="live-sub">' + icon('i-pin') + sub + '</span>' +
        '<span class="live-rail" role="img" aria-label="Step ' + (at + 1) +
          ' of ' + j.length + ': ' + esc(j[at] ? j[at].label : '') + '">' +
          '<span class="tick-fill" style="right:' + (100 - pct) + '%"></span>' +
          '<span class="tick-sweep"></span>' +
        '</span>' +
        '<span class="live-steps">' + beats + '</span>' +
        pro +
        (full
          ? '<span class="live-cta">Track this booking ' + icon('i-arrow') + '</span>'
          : '') +
      '</span>' +
    '</' + el + '>';
  }

  /**
   * The live DECK — every job that is happening, not just the first one.
   *
   * The bug this fixes was reported in one sentence: "it can't be just one job,
   * there are other jobs that the worker is on his way to also or have started".
   * It was right. Home rendered `liveCard(list[0])`, so a client with an
   * electrician on the road, a cleaner already working and a remote developer
   * mid-build saw the electrician and no sign the other two existed.
   *
   * One job: the card alone, exactly as before — no rail, no dots, no chrome
   * for a deck of one. More than one: a horizontal snap rail, one full card per
   * job, so no job is demoted to a summary of itself, and Home stays one card
   * tall however many are running. The dots and the "1 of 3" are the only way a
   * client knows to swipe, so they are not decoration.
   */
  function liveDeck(list) {
    if (!list.length) return '';
    if (list.length === 1) return liveCard(list[0], true);

    var dots = list.map(function (b, i) {
      return '<span class="deck-dot' + (i === 0 ? ' on' : '') + '"></span>';
    }).join('');

    return '<div class="deck" data-deck>' +
      '<div class="deck-head">' +
        '<span class="deck-title">Happening now</span>' +
        '<span class="deck-count" data-deck-count>1 of ' + list.length + '</span>' +
      '</div>' +
      '<div class="deck-rail" data-deck-rail>' +
        list.map(function (b) {
          return '<div class="deck-item">' + liveCard(b, true) + '</div>';
        }).join('') +
      '</div>' +
      '<div class="deck-dots" data-deck-dots>' + dots + '</div>' +
    '</div>';
  }

  /**
   * Keep the dots and the "n of m" honest while the rail is swiped.
   *
   * Called after every render that can contain a deck. It reads scrollLeft
   * rather than using IntersectionObserver because the rail is snap-aligned and
   * the item width is known — the index is arithmetic, not a guess — and
   * because this file supports the same browsers the rest of the account does.
   */
  function mountDecks(root) {
    var decks = (root || document).querySelectorAll('[data-deck]');
    Array.prototype.forEach.call(decks, function (deck) {
      var rail = deck.querySelector('[data-deck-rail]');
      var dots = deck.querySelectorAll('[data-deck-dots] .deck-dot');
      var count = deck.querySelector('[data-deck-count]');
      if (!rail || !dots.length) return;
      var sync = function () {
        var item = rail.firstElementChild;
        var step = item ? item.getBoundingClientRect().width + 10 : rail.clientWidth;
        var i = step > 0 ? Math.round(rail.scrollLeft / step) : 0;
        i = Math.max(0, Math.min(dots.length - 1, i));
        Array.prototype.forEach.call(dots, function (d, k) {
          if (k === i) d.classList.add('on'); else d.classList.remove('on');
        });
        if (count) count.textContent = (i + 1) + ' of ' + dots.length;
      };
      rail.addEventListener('scroll', function () {
        if (rail._deckRaf) cancelAnimationFrame(rail._deckRaf);
        rail._deckRaf = requestAnimationFrame(sync);
      }, { passive: true });
    });
  }

  function stagePill(stage) {
    return '<span class="pill pill-stage" style="--stage-c: var(--stage-' + esc(stage) +
      ', var(--text-dim))">' + esc(STAGE_LABEL[stage] || stage) + '</span>';
  }

  function serviceName(b) {
    return b.service || b.serviceCategory || 'Service request';
  }

  // ── Views ────────────────────────────────────────────────────────────────
  function viewHome() {
    var c = state.client || {};
    var all = state.bookings || [];
    var live = all.filter(isActive);
    var past = all.filter(function (b) { return !isActive(b); });
    var h = '';

    // One line, not two. The greeting used to take a "Good evening," label
    // above a display-sized first name and ~100px of the first screen to say
    // something the client already knows. It is now a single line, and the
    // space goes to the job that is actually happening.
    h += '<div class="row row-static" style="padding:0 0 14px;gap:12px">' +
      '<div class="row-body">' +
        '<div class="h1">' + esc(greeting()) + ', ' + esc(firstName(c)) + '</div>' +
      '</div>' +
      '<button class="icon-btn" style="width:42px;height:42px;padding:0;border:none;background:none" ' +
        'data-go="account" aria-label="Your account">' + avatarHtml(c) + '</button>' +
    '</div>';

    h += verifyBanner();

    if (state.bookingsError) {
      h += '<div class="card" style="border-color:var(--danger)">' +
        '<div class="row-label" style="color:var(--danger)">Could not load your bookings</div>' +
        '<p class="hint" style="margin-top:4px">' + esc(state.bookingsError) + '</p>' +
        '<button class="btn btn-quiet btn-sm" style="margin-top:12px" data-retry-bookings>Try again</button>' +
      '</div>';
    }

    // The live bookings are the whole reason someone opens this page mid-job,
    // so they get the one loud surface on the screen. See liveDeck().
    if (live.length) {
      h += liveDeck(live);
    } else if (!state.bookingsError) {
      h += '<div class="empty">' +
        '<div class="empty-circle">' + icon('i-plus') + '</div>' +
        '<div class="empty-title">Nothing in progress</div>' +
        '<p class="empty-text">Book an electrician, a plumber, a cleaner or a technician. ' +
          'Every one is verified, and you can follow them to your door.</p>' +
        '<button class="btn" style="margin-top:18px;display:inline-flex;width:auto" data-go="book">' +
          'Book a service ' + icon('i-arrow') + '</button>' +
      '</div>';
    }

    // Three things a client actually does, replacing a row of stat tiles that
    // read "2 Bookings / 2 Saved addresses" — numbers nobody needs at a glance
    // and, worse, nothing you could press.
    var unread = (state.conversations || []).reduce(function (t, x) { return t + (x.unread || 0); }, 0);
    h += '<div class="qa">' +
      '<button class="qa-btn" data-go="book">' +
        '<span class="qa-ic">' + icon('i-plus') + '</span>' +
        '<span class="qa-label">Book a<br>service</span>' +
      '</button>' +
      '<button class="qa-btn" data-go="chats">' +
        (unread ? '<span class="qa-badge">' + esc(String(unread)) + '</span>' : '') +
        '<span class="qa-ic">' + icon('i-chat') + '</span>' +
        '<span class="qa-label">EBUCHAT</span>' +
      '</button>' +
      '<button class="qa-btn" data-go="bookings">' +
        '<span class="qa-ic">' + icon('i-jobs') + '</span>' +
        '<span class="qa-label">Your<br>bookings</span>' +
      '</button>' +
    '</div>';

    // Rebooking the professional who last did a good job is the single most
    // asked-for thing in this sector, so it gets a place on the home screen
    // rather than being buried in history.
    var lastWithWorker = past.filter(function (b) { return b.worker && b.worker.name; })[0];
    if (lastWithWorker) {
      h += '<button class="card" data-rebook="' + esc(lastWithWorker.code) + '" ' +
        'data-rebook-name="' + esc(lastWithWorker.worker.name) + '" ' +
        'style="display:flex;align-items:center;gap:12px;width:100%;text-align:left;cursor:pointer;font-family:inherit;color:inherit">' +
        '<span class="row-icon row-icon-gold">' + icon('i-repeat') + '</span>' +
        '<span style="flex:1">' +
          '<span class="row-label" style="display:block">Book ' +
            esc(lastWithWorker.worker.name.split(' ')[0]) + ' again</span>' +
          '<span class="row-hint" style="display:block">They handled your ' +
            esc(serviceName(lastWithWorker).toLowerCase()) + '</span>' +
        '</span>' +
        '<span class="row-chev">' + icon('i-chev') + '</span>' +
      '</button>';
    }

    // EBUCHAT and "Book a service" moved up into the quick actions, so this
    // group carries only what is left.
    h += '<div class="group" style="margin-top:4px"><div class="group-body">' +
      rowExt('i-shield', 'Safety', 'How we verify every professional', '/community-standards') +
    '</div></div>';

    return h;
  }

  function tile(ic, value, label) {
    return '<div class="tile">' +
      '<span class="tile-icon">' + icon(ic) + '</span>' +
      '<span class="tile-value">' + esc(value) + '</span>' +
      '<span class="tile-label">' + esc(label) + '</span>' +
    '</div>';
  }

  function verifyBanner() {
    var c = state.client || {};
    if (c.emailVerified !== false) return '';
    return '<div class="card card-gold" style="display:flex;gap:12px;align-items:flex-start">' +
      '<span style="color:var(--gold-deep);flex:0 0 auto">' + icon('i-mail') + '</span>' +
      '<span style="flex:1">' +
        '<span class="row-label" style="display:block">Verify your email to book</span>' +
        '<span class="row-hint" style="display:block;white-space:normal">' +
          'Confirm ' + esc(c.email || 'your address') + ' so you can request a service.</span>' +
        '<button class="btn btn-sm" style="margin-top:12px" data-verify-email>Send me the link</button>' +
      '</span>' +
    '</div>';
  }

  /** "3 unread messages", or what EBUCHAT is for when nothing is waiting. */
  function chatRowHint() {
    var n = (state.conversations || []).reduce(function (t, c) { return t + (c.unread || 0); }, 0);
    return n ? n + ' unread message' + (n === 1 ? '' : 's') : 'Message your professional';
  }

  function viewBookings() {
    var all = state.bookings;
    var h = '<h1 class="screen-title">Bookings</h1>';

    if (state.bookingsError && !all) {
      return h + errorBlock(state.bookingsError, 'data-retry-bookings');
    }
    if (!all) return h + '<div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div>';

    var active = all.filter(isActive);
    var past = all.filter(function (b) { return !isActive(b); });
    var list = state.bookingTab === 'active' ? active : past;

    h += '<div class="seg">' +
      segBtn('active', 'Active', active.length) +
      segBtn('past', 'Past', past.length) +
    '</div>';

    if (!list.length) {
      h += '<div class="empty">' +
        '<div class="empty-circle">' + icon('i-jobs') + '</div>' +
        '<div class="empty-title">' +
          (state.bookingTab === 'active' ? 'No bookings in progress' : 'No past bookings yet') + '</div>' +
        '<p class="empty-text">' +
          (state.bookingTab === 'active'
            ? 'Anything you book will appear here while it is being handled.'
            : 'Finished bookings are kept here so you can look one up later.') + '</p>' +
        // data-go, NOT an href. This was the one "Book a service" in the whole
        // account that was a hard link to the public marketing page: tapping it
        // threw you out of your account and onto the website, losing the SPA,
        // the sign-in context and any back stack you had. The booking form
        // lives at #/book, inside here, which is where it has been since the
        // account gained one — every other button already went there.
        '<button class="btn" style="margin-top:18px;display:inline-flex;width:auto" data-go="book">' +
          'Book a service ' + icon('i-arrow') + '</button>' +
      '</div>';
      return h + bookingsFooter(false);
    }

    /* A LIST, not a second copy of Home's hero.
     *
     * This screen used to open with `liveCard(list[0], true)` — the identical
     * 460px hero card Home leads with — and the repetition was the first thing
     * called out about the redesign. Worse, it repeated only the FIRST job, so
     * the two lines under it were the only trace of the other live ones.
     *
     * Home answers "what is happening right now" and owns the hero. Bookings
     * answers "show me my jobs" and owns the list. Every active job gets the
     * same card here, and an active card carries what a hero carries minus the
     * theatre: the face, the stage, the ETA and a progress rail. */
    h += list.map(bookingCard).join('');

    // Below the list, not above it. EBUCHAT used to sit between the screen
    // title and the tabs, which pushed the job a client opened this screen for
    // below the fold on a small phone. What is happening comes first; the ways
    // to act on it come after.
    h += bookingsFooter();
    return h;
  }

  /**
   * EBUCHAT and "book another", under the list where they belong.
   *
   * `withBook` is false from the empty state, which already has a Book a
   * service button of its own — but EBUCHAT still has to appear there, or a
   * client with messages and no active job loses the way into them entirely.
   */
  function bookingsFooter(withBook) {
    var convos = state.conversations || [];
    var unread = convos.reduce(function (t, c) { return t + (c.unread || 0); }, 0);
    if (!convos.length && withBook === false) return '';
    var h = '<div class="group" style="margin-top:14px"><div class="group-body">';
    if (convos.length) {
      h += '<button class="row" data-go="chats">' +
        '<span class="row-icon row-icon-gold">' + icon('i-chat') + '</span>' +
        '<span class="row-body">' +
          '<span class="row-label">EBUCHAT</span>' +
          '<span class="row-hint">' + esc(chatRowHint()) + '</span>' +
        '</span>' +
        (unread ? '<span class="chat-badge">' + esc(String(unread > 9 ? '9+' : unread)) + '</span>' : '') +
        '<span class="row-chev">' + icon('i-chev') + '</span>' +
      '</button>';
    }
    if (withBook !== false) {
      h += rowBtn('i-plus', 'Book another service', 'Tell us what you need', 'data-go="book"');
    }
    return h + '</div></div>';
  }

  function segBtn(key, label, count) {
    var on = state.bookingTab === key;
    return '<button class="seg-btn' + (on ? ' is-on' : '') + '" data-seg="' + key + '">' +
      esc(label) + (count ? ' <span class="seg-count">' + count + '</span>' : '') + '</button>';
  }

  /**
   * A booking in the list — the only card the Bookings screen draws.
   *
   * An ACTIVE one carries what the hero carries minus the theatre: a live
   * eyebrow, the face, the professional, the ETA figure on the right and a
   * progress rail across the bottom. That is what lets Bookings stop repeating
   * Home's hero and still show every running job as a running job.
   *
   * A PAST one stays deliberately quiet — face, service, who did it, what it
   * cost — so a finished job never competes with a live one for attention.
   */
  function bookingCard(b) {
    var w = b.worker || null;
    var t = b.travel || null;
    var live = isActive(b);
    var stage = b.stage || 'closed';

    var face = (w && w.name)
      ? avatarHtml({ avatarUrl: w.photoUrl, fullName: w.name }, 'avatar-md')
      : '<span class="avatar avatar-md">' + icon('i-jobs') + '</span>';

    /* Who is on it, or where it is going when nobody is assigned yet. Remote
       is called out here rather than in the eyebrow: two remote and on-site
       jobs at the same stage share a stage label, so this line is the only
       place a client can tell "someone is at my house" from "someone is
       building my website". */
    var who = (w && w.name)
      ? esc(w.name) + (w.profession ? ' · ' + esc(w.profession) : '') +
        (b.isRemote ? ' · Remote' : '')
      : (b.isRemote ? 'Remote · finding your professional'
                    : esc(b.address || 'Finding your professional'));

    /* THE RIGHT-HAND FIGURE.
     *
     * Live and travelling: the ETA, small but gold, because it is the number
     * that changes. Live without a journey (on site, or remote): no figure at
     * all rather than a fake one — the stage eyebrow already says what is
     * happening. Finished: the money. */
    var figure = '';
    if (live && t && typeof t.etaMinutes === 'number' && t.etaMinutes > 0) {
      figure = '<span class="bcard-fig"><span class="bcard-fig-n">' + esc(String(t.etaMinutes)) +
        '</span><span class="bcard-fig-u">min</span></span>';
    } else if (live && t && typeof t.distanceKm === 'number' && t.distanceKm > 0) {
      figure = '<span class="bcard-fig"><span class="bcard-fig-n">' +
        esc(String(Math.round(t.distanceKm * 10) / 10)) +
        '</span><span class="bcard-fig-u">km</span></span>';
    } else if (b.amount) {
      figure = '<span class="bcard-amount">' + esc(naira(b.amount)) + '</span>';
    }

    var badge = b.unreadMessages
      ? '<span class="chat-badge">' + esc(String(b.unreadMessages > 9 ? '9+' : b.unreadMessages)) + '</span>'
      : '';

    // The same four beats the hero uses, as a bare rail — no labels. A list is
    // scanned, not read, and four words per card times five cards is a wall.
    var rail = '';
    if (live) {
      var j = journeyFor(b.isRemote);
      var at = journeyIndex(stage, b.isRemote);
      var pct = Math.round(Math.min(1, Math.max(0.06, at / Math.max(1, j.length - 1))) * 100);
      rail = '<span class="bcard-rail"><span class="bcard-rail-fill" style="right:' +
        (100 - pct) + '%"></span></span>';
    }

    return '<button class="bcard' + (live ? ' bcard-live' : '') + '" ' +
        'data-booking="' + esc(b.code) + '" ' +
        'style="--stage-c: var(--stage-' + esc(stage) + ', var(--border))">' +
      (live
        ? '<span class="bcard-eyebrow">' +
            '<span class="bcard-dot"></span>' +
            '<span class="bcard-stage">' + esc(STAGE_LABEL[stage] || stage) + '</span>' +
            '<span class="bcard-code">' + esc(b.code || '') + '</span>' +
          '</span>'
        : '') +
      '<span class="bcard-main">' +
        face +
        '<span class="bcard-body">' +
          '<span class="bcard-service">' + esc(serviceName(b)) + '</span>' +
          '<span class="bcard-meta">' + who + '</span>' +
        '</span>' +
        '<span class="bcard-right">' +
          figure +
          (live ? badge : stagePill(stage)) +
        '</span>' +
      '</span>' +
      rail +
    '</button>';
  }

  function viewBooking() {
    var code = state.param;
    var d = state.detail[code];
    var h = '<div class="detail-head">' +
      '<button class="icon-btn" data-back="bookings" aria-label="Back">' + icon('i-back') + '</button>' +
      '<div><div class="h1">Booking</div><div class="small faint">' + esc(code || '') + '</div></div>' +
    '</div>';

    if (state.detailError) return h + errorBlock(state.detailError, 'data-retry-detail');
    if (!d) return h + '<div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div>';

    var cancelled = d.stage === 'cancelled';
    var remote = !!d.isRemote;
    var journey = journeyFor(remote);
    var idx = journeyIndex(d.stage, remote);

    h += '<div class="card">' +
      '<div class="job-head">' +
        '<div style="min-width:0">' +
          '<div class="job-service">' + esc(d.service || d.serviceCategory || 'Service request') + '</div>' +
          '<div class="job-meta">' + esc(d.serviceCategory || '') +
            (d.state ? ' · ' + esc(d.state) : '') + '</div>' +
        '</div>' +
        stagePill(d.stage) +
      '</div>' +
      (d.appointmentDate
        ? '<div class="job-rows"><div class="job-row"><span class="lbl">Scheduled</span>' +
          '<span class="val">' + esc(fmtDate(d.appointmentDate)) + '</span></div></div>'
        : '') +
    '</div>';

    // The journey. A cancelled booking gets a plain statement instead — walking
    // someone through steps that will never happen is worse than saying so.
    if (cancelled) {
      h += '<div class="card"><div class="row-label" style="color:var(--danger)">This booking was cancelled</div>' +
        '<p class="hint" style="margin-top:4px">Nothing further will happen on it. ' +
        'You can book again whenever you are ready.</p></div>';
    } else {
      h += '<div class="card"><div class="group-title" style="margin:0 0 12px 0">Progress</div>';
      h += journey.map(function (step, i) {
        var done = i < idx, now = i === idx;
        // How far off they are, hung on the step it describes rather than
        // floated somewhere else on the screen. Only while it is the CURRENT
        // step: once they have arrived, "about 6 km away" is a fossil.
        var eta = (now && step.key === 'en_route' && d.travel && d.travel.line)
          ? '<span class="tl-eta">' + esc(d.travel.line)
            + (d.travel.startedAt ? ' · set off ' + esc(P.clockOf(d.travel.startedAt)) : '')
            + '</span>'
          : '';
        return '<div class="tl-row' + (done ? ' is-done' : '') + (now ? ' is-now' : '') + '">' +
          '<span class="tl-rail"><span class="tl-dot"></span>' +
            (i < journey.length - 1 ? '<span class="tl-line"></span>' : '') + '</span>' +
          '<span class="tl-label">' + esc(step.label) + eta + '</span>' +
        '</div>';
      }).join('');
      if (remote) {
        h += '<p class="hint" style="margin-top:10px">This job is delivered online, ' +
          'so there are no travel steps. Work starts when you give your professional ' +
          'your start code.</p>';
      }
      h += '</div>';
    }

    // The professional — the face and the code the customer checks at the door.
    if (d.assignedWorker && d.assignedWorker.name) {
      var w = d.assignedWorker;
      h += '<div class="card">' +
        '<div class="group-title" style="margin:0 0 12px 0">Your professional</div>' +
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
        (w.verificationCode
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
        (w.phone && isActive({ stage: d.stage })
          ? '<a class="btn btn-quiet" style="margin-top:12px" href="tel:' + esc(w.phone) + '">' +
            icon('i-phone') + ' Call ' + esc(w.name.split(' ')[0]) + '</a>'
          : '') +
      '</div>';
    }

    h += arrivalSection(code, d, remote);
    h += chatLink(code, d);

    // Payment.
    if (d.payment && d.payment.status && d.payment.status !== 'none') {
      var paid = d.payment.status === 'paid';
      h += '<div class="card">' +
        '<div class="group-title" style="margin:0 0 8px 0">Payment</div>' +
        '<div class="pay-amount">' + esc(naira(d.payment.amount)) + '</div>' +
        '<div class="small ' + (paid ? '' : 'dim') + '" style="' + (paid ? 'color:var(--success)' : '') + '">' +
          (paid ? 'Paid — thank you.' : 'Payment requested.') + '</div>' +
        // Pay HERE, not on the public tracker. This used to be a link to
        // /track, which threw a signed-in client out of their account to do
        // the single most important thing on it — and the account already has
        // every field it needs, because it loads the same tracker payload.
        (!paid
          ? payDetails(d.payment) +
            '<p class="hint" style="margin-top:10px">EBUTECH collects every payment. ' +
            'Never pay a professional directly, and never send money to anyone who ' +
            'contacts you claiming to be from EBUTECH.</p>'
          // The receipt is a server-rendered page with no API behind it, so it
          // stays a link — but a NEW TAB, so the account survives reading it.
          : '<a class="btn btn-quiet" style="margin-top:14px" target="_blank" rel="noopener noreferrer" ' +
            'href="/receipt?code=' + encodeURIComponent(code) + '">' +
            icon('i-receipt') + ' View receipt</a>') +
      '</div>';
    }

    // Rate, and rebook. The rating form is HERE now; it used to be a link to
    // the public tracker, which is a strange place to send somebody who is
    // already signed in and looking at the job they want to rate.
    if (d.rateable && !d.rated) h += rateCard(code);
    if (d.rated) {
      h += '<div class="card"><div class="row-label">' +
        icon('i-star', 'inline-ic') + ' Thank you for rating this job</div></div>';
    }
    if (d.assignedWorker && d.assignedWorker.name && !isActive({ stage: d.stage }) && !cancelled) {
      h += '<button class="btn btn-quiet" data-rebook="' + esc(code) + '" ' +
        'data-rebook-name="' + esc(d.assignedWorker.name) + '">' +
        icon('i-repeat') + ' Book ' + esc(d.assignedWorker.name.split(' ')[0]) + ' again</button>';
    }

    return h;
  }


  /* ── Paying, inside the account ───────────────────────────────────────────
   * Both routes EBUTECH offers: a per-job virtual account for a bank transfer,
   * which is how most of Nigeria pays, and a card checkout for those who
   * prefer it. Whichever the server supplied; usually both. */
  function payDetails(p) {
    var out = '';
    if (p.virtualAccount && p.virtualAccount.accountNumber) {
      var v = p.virtualAccount;
      out += '<div class="pay-acct">' +
        '<div class="group-title" style="margin:0 0 8px 0">Bank transfer to</div>' +
        '<div class="job-row"><span class="lbl">Bank</span>' +
          '<span class="val">' + esc(v.bank || '—') + '</span></div>' +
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
    if (p.checkoutUrl) {
      // Paystack's own hosted page, so this one genuinely does leave: a card
      // form must live on the processor's origin, never ours.
      out += '<a class="btn" style="margin-top:12px" target="_blank" rel="noopener noreferrer" ' +
        'href="' + esc(p.checkoutUrl) + '">Pay by card ' + icon('i-arrow') + '</a>';
    }
    if (!out) {
      out = '<p class="hint" style="margin-top:10px">Payment details are being prepared. ' +
        'Refresh in a moment, or check the email we sent you.</p>';
    }
    return out;
  }

  /* ── Rating, inside the account ───────────────────────────────────────── */
  function rateCard(code) {
    var picked = state.rateStars || 0;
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
    return '<div class="card">' +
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
    if (!state.rateStars) return;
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
  function arrivalSection(code, d, remote) {
    var wanted = remote
      ? (d.stage === 'assigned' && d.startCodeSent)
      : d.stage === 'arrived';
    if (!wanted) return '';

    var got = state.arrivalCode[code];
    var label = remote ? 'Your start code' : 'Your arrival code';

    return '<div class="card card-gold">' +
      '<div class="group-title" style="margin:0 0 6px 0">' +
        (remote ? 'Ready to start' : 'Your professional has arrived') + '</div>' +
      '<p class="hint" style="margin-bottom:12px">' +
        (remote
          ? 'Give this code to your professional when you are happy for work to begin. '
            + 'It is what starts the job on your booking.'
          : 'Give this code to the person at your door so they can confirm they are '
            + 'the professional EBUTECH sent. <strong>Only give it to the person at '
            + 'your door.</strong>') +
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

  function fetchArrivalCode(code) {
    var c = state.client || {};
    // Phone first: bookings are matched to an account by VERIFIED phone, so it
    // is the field guaranteed to match. The email is a fallback for a booking
    // made with the account address but a different number.
    var proof = c.phone || c.email;
    if (!proof) {
      state.arrivalError = 'Add your phone number to your profile first.';
      state.arrivalErrorFor = code;
      render();
      return;
    }
    state.arrivalBusy = code;
    state.arrivalError = null;
    render();

    api('POST', '/api/contact/track/' + encodeURIComponent(code) + '/arrival-code',
      c.phone ? { phone: c.phone } : { email: c.email })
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
  function chatLink(code, d) {
    if (!d.assignedWorker) return '';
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
        '<div class="empty-circle">' + icon('i-bell') + '</div>' +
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

  /** Tapping a row lands where tapping the push would have. */
  function openNotification(code) {
    if (/^EBU-[A-Z0-9]{6}$/i.test(String(code || ''))) {
      go('booking', String(code).toUpperCase());
      return;
    }
    go('bookings');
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
    var head = openCode ? '' : subHead('EBUCHAT', 'Your conversations', 'bookings');
    return head + P.chatShell({
      list: chatList(openCode),
      thread: thread,
      blankIcon: icon('i-chat'),
      blankTitle: 'Your conversations',
      blankText: 'Pick a booking on the left to read it, or start a new message '
        + 'to the professional working on it.',
    });
  }

  function chatList(openCode) {
    if (state.convError && !(state.conversations || []).length) {
      return errorBlock(state.convError, 'data-retry-chats');
    }
    if (!state.conversations) {
      return '<div class="chat-list"><div class="skeleton skeleton-card"></div>' +
        '<div class="skeleton skeleton-card"></div></div>';
    }
    if (!state.conversations.length) {
      return '<div class="empty">' +
        '<div class="empty-circle">' + icon('i-chat') + '</div>' +
        '<div class="empty-title">No conversations yet</div>' +
        '<p class="empty-text">Once a professional is assigned to a booking, ' +
          'you can message them here.</p>' +
      '</div>';
    }

    return '<div class="chat-list">' + state.conversations.map(function (c) {
      var last = c.lastMessage;
      var mine = last && last.from === 'client';
      var unread = c.unread > 0;
      var cp = c.counterpart || {};
      var who = cp.name || 'Your professional';
      return '<button class="chat-row' + (c.id === openCode ? ' is-open' : '') +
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

  // ── EBUCHAT: one conversation ────────────────────────────────────────────
  function threadPane(code) {
    var t = state.thread[code];
    var conv = (state.conversations || []).filter(function (c) { return c.id === code; })[0];
    var cp = (conv && conv.counterpart) || {};
    var w = (t && t.worker) || {};
    var who = w.name || cp.name || 'Conversation';
    var role = w.profession || cp.profession || '';
    var phone = w.phone || cp.phone || '';
    var photo = w.photoUrl || cp.photoUrl || null;

    var h = '<section class="chat-thread">' +
      '<div class="chat-head">' +
        '<button class="icon-btn chat-back" data-back="chats" aria-label="Back">' +
          icon('i-back') + '</button>' +
        P.avatar(who, photo, { small: true }) +
        '<span class="chat-head-body">' +
          '<span class="chat-head-name">' + esc(who) + '</span>' +
          (role ? '<span class="chat-head-role">' + esc(role) + '</span>' : '') +
        '</span>' +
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
        '<div class="empty-circle">' + icon('i-chat') + '</div>' +
        '<div class="empty-title">No messages yet</div>' +
        '<p class="empty-text">' +
          (t.canSend
            ? 'Anything you agree with ' + esc(String(who).split(' ')[0]) +
              ' is worth putting in writing — this thread is the record if it is ever queried.'
            : 'No messages were sent on this job.') +
        '</p></div>';
    } else {
      h += P.messages(msgs, 'client');
    }
    h += '</div>';

    if (t.canSend) {
      h += '<form class="chat-composer" id="chatForm">' +
        '<textarea class="chat-input" id="chatBox" rows="1" maxlength="2000" ' +
          'placeholder="Message" aria-label="Message"></textarea>' +
        '<button class="chat-send" type="submit" aria-label="Send"' +
          (state.sending ? ' disabled' : '') + '>' + icon('i-arrow') + '</button>' +
      '</form>';
    } else {
      h += '<div class="chat-closed-bar">' +
        'This job is finished. The conversation is kept as a record.</div>';
    }

    return h + '</section>';
  }

  function sendChat(form) {
    var box = form.querySelector('#chatBox');
    var body = String(box.value || '').trim();
    if (!body || state.sending) return;
    var code = state.param;
    state.sending = true;
    form.querySelector('.chat-send').disabled = true;

    api('POST', CLIENT + '/bookings/' + encodeURIComponent(code) + '/messages', { body: body })
      .then(function () {
        // Cleared only once it is stored. Losing what someone wrote because
        // the network blinked is the one thing a chat must never do.
        box.value = '';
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

  function errorBlock(msg, retryAttr) {
    return '<div class="empty">' +
      '<div class="empty-circle">' + icon('i-globe') + '</div>' +
      '<div class="empty-title">Could not load this</div>' +
      '<p class="empty-text">' + esc(msg) + '</p>' +
      '<button class="btn btn-quiet btn-sm" style="margin-top:16px" ' + retryAttr + '>Try again</button>' +
    '</div>';
  }

  // ── Account hub ──────────────────────────────────────────────────────────
  function viewAccount() {
    var c = state.client || {};
    var cfg = state.config || {};
    var support = cfg.support || {};
    var links = cfg.links || {};
    var h = '<h1 class="screen-title">Account</h1>';

    // The identity block. It used to be an outlined circle, a name and two
    // lines of grey text — correct, and completely without presence. The
    // avatar now carries a gold ring so the client's own face is the one warm
    // thing on a screen of settings rows, and "Verified" is a chip rather than
    // a green word in a sentence.
    h += '<div class="ident">' +
      '<span class="avatar-wrap">' +
        '<button class="avatar-edit" id="photoBtn" aria-label="Change your profile photo" ' +
          'style="border:none;background:none;padding:0;cursor:pointer">' +
          avatarHtml(c) +
          '<span class="avatar-edit-badge">' +
            (state.uploading ? '<span class="small">…</span>' : icon('i-camera')) + '</span>' +
        '</button>' +
      '</span>' +
      '<div class="ident-name">' + esc(c.fullName || 'Your account') + '</div>' +
      (c.email
        ? '<div class="ident-line">' +
            '<span>' + esc(c.email) + '</span>' +
            (c.emailVerified
              ? '<span class="ident-chip">' + icon('i-check') + ' Verified</span>'
              : '') +
          '</div>'
        : '') +
      (c.createdAt ? '<div class="ident-since">EBUTECH member since ' +
        esc(fmtMonthYear(c.createdAt)) + '</div>' : '') +
    '</div>';

    // Each row that HAS a current state now shows it on the right, the way a
    // considered settings screen does. Not decoration: it answers "how many
    // addresses have I saved / how many bookings do I have / are my alerts on"
    // without opening anything, and it gives a column of otherwise identical
    // grey rows something to differ by.
    var addrN = (c.addresses || []).length;
    var bookN = (state.bookings || []).length;
    var prefs = c.notificationPrefs || {};
    var prefKeys = ['jobUpdates', 'payments', 'messages', 'offers'];
    var prefOn = prefKeys.filter(function (k) { return prefs[k] !== false; }).length;

    h += group('Your account', [
      rowBtn('i-person', 'Personal details', 'Name, email, phone', 'data-go="profile"'),
      rowBtn('i-pin', 'Saved addresses',
             addrN ? 'Home, work, anywhere you book for' : 'Save a place for faster booking',
             'data-go="addresses"', addrN ? String(addrN) : ''),
      rowBtn('i-jobs', 'Booking history', 'Everything you have booked',
             'data-go="bookings"', bookN ? String(bookN) : ''),
      rowBtn('i-bell', 'Notifications', 'Choose what we tell you about',
             'data-go="notifications"', prefOn + ' of ' + prefKeys.length),
      rowBtn('i-key', 'Sign-in and security', 'Password and connected accounts', 'data-go="security"'),
    ]);

    // The Appearance row is gone. The account is one designed dark surface
    // now — gradient edges, gradient numerals, gold on near-black — and half
    // of that vocabulary does not survive a light ground. A switch that
    // quietly downgrades the design is worse than no switch, and a row that
    // sits there doing nothing is worse still. The WORKER portal keeps its
    // toggle: a worker is outdoors at night and has a real reason to want it.

    var supportRows = [];
    supportRows.push(rowBtn('i-gift', 'Invite a friend',
      'Send them a verified professional, not a guess', 'data-invite'));
    if (support.whatsapp) {
      supportRows.push(rowExt('i-chat', 'Chat on WhatsApp', support.phone || '', support.whatsapp));
    }
    if (support.email) {
      supportRows.push(rowExt('i-mail', 'Email support', support.email,
        'mailto:' + String(support.email).replace(/[^A-Za-z0-9@._+-]/g, '')));
    }
    supportRows.push(rowExt('i-shield', 'Safety', 'How we verify every professional',
      links.standards || '/community-standards'));
    h += group('Help and safety', supportRows);

    var legalRows = (cfg.legal || []).map(function (d) {
      return rowExt('i-doc', d.title, '', d.url);
    });
    if (legalRows.length) h += group('Legal', legalRows);

    h += '<div class="group"><div class="group-body">' +
      rowLink('i-globe', 'Back to the website', '', '/home') +
      '<button class="row row-danger" data-signout>' +
        '<span class="row-icon" style="color:var(--danger)">' + icon('i-logout') + '</span>' +
        '<span class="row-body"><span class="row-label">Sign out</span></span>' +
      '</button>' +
    '</div></div>';

    h += '<p class="hint" style="text-align:center;padding:0 10px">' +
      'EBUTECH will never email or text you a payment link, and will never ask ' +
      'for your password. Every payment happens here or in the app.</p>';

    return h;
  }

  function group(title, rows) {
    var body = rows.filter(Boolean).join('');
    if (!body) return '';
    return '<div class="group"><div class="group-title">' + esc(title) + '</div>' +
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
  function subHead(title, sub, fallback) {
    return '<div class="detail-head">' +
      '<button class="icon-btn" data-back="' + esc(fallback || 'account') + '" aria-label="Back">' +
        icon('i-back') + '</button>' +
      '<div><div class="h1">' + esc(title) + '</div>' +
      (sub ? '<div class="small faint">' + esc(sub) + '</div>' : '') + '</div>' +
    '</div>';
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

  function viewBook() {
    var c = state.client || {};
    var b = state.book;
    var h = subHead('Book a service', 'Tell us what you need', 'home');

    if (state.catalogueError) {
      return h + errorBlock(state.catalogueError, 'data-retry-catalogue');
    }
    if (!state.catalogue) {
      return h + '<div class="card"><p class="hint">Loading services…</p></div>';
    }

    // Who this is booked as. Read, not retyped — and the one thing that might
    // actually be missing (a phone number) is called out rather than silently
    // failing on submit.
    var missing = [];
    if (!String(c.fullName || '').trim()) missing.push('name');
    if (!String(c.phone || '').trim()) missing.push('phone number');
    h += '<div class="card" style="display:flex;align-items:center;gap:12px">' +
      '<span class="row-icon row-icon-gold">' + icon('i-person') + '</span>' +
      '<span style="flex:1;min-width:0">' +
        '<span class="row-label" style="display:block">' + esc(c.fullName || 'Your details') + '</span>' +
        '<span class="row-hint" style="display:block">' +
          esc([c.phone, c.email].filter(Boolean).join(' · ') || 'No contact details yet') + '</span>' +
      '</span>' +
      '<button class="btn btn-quiet btn-sm" data-go="profile" style="width:auto;flex:0 0 auto">Edit</button>' +
    '</div>';
    if (missing.length) {
      h += '<p class="hint" style="color:var(--danger);margin:-4px 0 14px">' +
        'Add your ' + esc(missing.join(' and ')) + ' before booking — your professional needs it.</p>';
    }

    if (b.repeatFrom) {
      h += '<div class="card card-gold" style="display:flex;align-items:center;gap:12px">' +
        '<span class="row-icon row-icon-gold">' + icon('i-repeat') + '</span>' +
        '<span style="flex:1;min-width:0">' +
          '<span class="row-label" style="display:block">Asking for ' +
            esc(b.repeatName || 'your previous professional') + '</span>' +
          '<span class="row-hint" style="display:block;white-space:normal">We will try. ' +
            'If they are not free, we will send someone else who is.</span>' +
        '</span>' +
        '<button class="icon-btn" type="button" data-book-clear-repeat aria-label="Cancel this request">' +
          icon('i-close') + '</button>' +
      '</div>';
    }

    h += '<form class="card" id="bookForm">';

    // ── What ──
    h += '<label class="field-label" for="bkCategory">What do you need?</label>';
    h += '<select class="field" id="bkCategory" data-book="category">' +
      '<option value="">Choose a service category</option>' +
      (state.catalogue || []).map(function (cat) {
        return '<option value="' + esc(cat._id) + '"' +
          (String(cat._id) === String(b.category) ? ' selected' : '') + '>' +
          esc(cat.name) + '</option>';
      }).join('') + '</select>';

    var cat = bookCategory();
    h += '<label class="field-label" for="bkService" style="margin-top:14px">Which service?</label>';
    h += '<select class="field" id="bkService" data-book="service"' + (cat ? '' : ' disabled') + '>' +
      '<option value="">' + (cat ? 'Choose the service you need' : 'Pick a category first') + '</option>' +
      (cat ? (cat.services || []).map(function (svc) {
        return '<option value="' + esc(svc._id) + '"' +
          (String(svc._id) === String(b.service) ? ' selected' : '') + '>' +
          esc(svc.name) + '</option>';
      }).join('') : '') + '</select>';

    var remote = bookIsRemote();
    if (remote && b.service) {
      // Said before the address question disappears, so its absence reads as
      // deliberate rather than as a form that failed to load.
      h += '<div class="card card-gold" style="margin:14px 0 0;padding:14px">' +
        '<div class="row-label">Delivered online</div>' +
        '<p class="hint" style="margin-top:4px">Nobody travels to you. Your professional ' +
        'accepts the job, you get a start code, and you can message or call them ' +
        'from your booking.</p>' +
      '</div>';
    }

    // ── Where — on-site work only ──
    if (!remote) {
      var saved = (c.addresses || []);
      if (saved.length) {
        h += '<div style="margin-top:16px"><span class="field-label">Saved addresses</span>' +
          '<div style="display:flex;flex-wrap:wrap;gap:8px">' +
          saved.map(function (a) {
            var on = b.address === a.address;
            return '<button type="button" class="pill' + (on ? ' pill-gold' : '') +
              '" data-book-addr="' + esc(a.id) + '" style="cursor:pointer;border:none;font-family:inherit">' +
              esc(a.label || 'Address') + '</button>';
          }).join('') + '</div></div>';
      }
      h += '<label class="field-label" for="bkAddress" style="margin-top:14px">Address</label>';
      h += '<input class="field" id="bkAddress" data-book="address" maxlength="300" ' +
        'placeholder="Plot 23, Mbaise Road, New Owerri" value="' + esc(b.address) + '" />';

      // "I'm at this address now" — the same opt-in as the app, worded the
      // same. A browser's position is not the job's position: somebody books
      // their mother's flat from their office and the fix is the office.
      // Attaching it anyway would put a confident wrong distance in front of
      // the client AND keep a record of where they were sitting. Default off,
      // and the permission is asked at the tap, not on page load.
      // `type="button"` matters: this sits INSIDE #bookForm, and a bare
      // <button> in a form defaults to type="submit" — tapping the toggle
      // would submit a half-filled booking.
      h += '<button type="button" class="duty at-here' + (b.atAddress ? ' is-on' : '') + '" ' +
        'data-action="at-here" role="switch" aria-checked="' + (b.atAddress ? 'true' : 'false') + '">' +
        '<span class="duty-body">' +
          '<span class="duty-label">I\'m at this address now</span>' +
          '<span class="duty-hint">' +
            (b.atAddress
              ? 'We\'ll use your location to show how far away your professional is.'
              : 'Optional. Turn on for a live distance while your professional travels.') +
          '</span>' +
        '</span>' +
        '<span class="duty-switch"><span class="duty-knob"></span></span>' +
      '</button>';

      h += '<label class="field-label" for="bkProperty" style="margin-top:14px">Property type</label>';
      h += '<select class="field" id="bkProperty" data-book="propertyType">' +
        '<option value="">Choose one</option>' +
        PROPERTY_TYPES.map(function (p) {
          return '<option value="' + esc(p) + '"' + (b.propertyType === p ? ' selected' : '') +
            '>' + esc(p) + '</option>';
        }).join('') + '</select>';
    }

    // ── State — asked either way; it is on every receipt ──
    var actives = (state.states && state.states.active) || null;
    var allStates = (state.states && state.states.all) || [];
    h += '<label class="field-label" for="bkState" style="margin-top:14px">State</label>';
    h += '<select class="field" id="bkState" data-book="state">' +
      '<option value="">Choose your state</option>' +
      allStates.map(function (st) {
        // Greyed out where EBUTECH has nobody — but only for on-site work,
        // since a remote professional can serve any state.
        var off = !remote && actives && actives.indexOf(st) === -1;
        return '<option value="' + esc(st) + '"' + (off ? ' disabled' : '') +
          (b.state === st ? ' selected' : '') + '>' + esc(st) +
          (off ? ' — not available yet' : '') + '</option>';
      }).join('') + '</select>';

    // ── When + what exactly ──
    h += '<label class="field-label" for="bkDate" style="margin-top:14px">Preferred date (optional)</label>';
    h += '<input class="field" id="bkDate" type="date" data-book="preferredDate" value="' +
      esc(b.preferredDate) + '" min="' + esc(new Date().toISOString().slice(0, 10)) + '" />';

    h += '<label class="field-label" for="bkMessage" style="margin-top:14px">Describe the job</label>';
    h += '<textarea class="field" id="bkMessage" data-book="message" rows="4" maxlength="2000" ' +
      'style="resize:vertical;min-height:96px" placeholder="' +
      esc(remote
        ? 'What are you looking to build, and what does it need to do?'
        : 'What needs doing? Anything the professional should know before arriving?') +
      '">' + esc(b.message) + '</textarea>';
    h += '<p class="hint" style="margin-top:6px">' +
      esc(String(b.message || '').trim().length) + ' / 2000 · at least 10 characters</p>';

    // Styled in portal.css rather than inline: the box was 18px square, which
    // is a target you miss on a phone, and the label around it was only 21px
    // tall so it did not rescue it. `.consent` gives the whole row the 40px
    // floor. See scripts/check-type-floors.js.
    h += '<label class="consent">' +
      '<input type="checkbox" id="bkConsent" data-book="consent"' +
      (b.consent ? ' checked' : '') + ' />' +
      '<span class="consent-text">I agree to be contacted by EBUTECH about this request.</span>' +
    '</label>';

    h += '<button class="btn" type="submit" style="margin-top:18px"' +
      (state.booking ? ' disabled' : '') + '>' +
      (state.booking ? 'Sending…' : 'Request this service ' + icon('i-arrow')) + '</button>';
    h += '</form>';

    return h;
  }

  function viewProfile() {
    var c = state.client || {};
    return subHead('Personal details', 'What we call you, and how we reach you') +
      // The SAME wrap the Account screen uses. Without it this button got no
      // gradient ring and no tucked badge, so the client's face was a plain
      // circle with a bright yellow disc hanging off it here and a ringed
      // squircle with a dark chip one screen away — the same photo, styled two
      // different ways, two taps apart. The wrap is what the gloss hangs on.
      '<div class="ident" style="text-align:center;padding:4px 0 20px">' +
        '<span class="avatar-wrap">' +
          '<button class="avatar-edit" id="photoBtn" aria-label="Change your profile photo" ' +
            'style="border:none;background:none;padding:0;cursor:pointer">' +
            avatarHtml(c, 'avatar-lg') +
            '<span class="avatar-edit-badge">' +
              (state.uploading ? '<span class="small">…</span>' : icon('i-camera')) + '</span>' +
          '</button>' +
        '</span>' +
        '<p class="hint" style="margin-top:10px">Your professional sees this when they arrive.</p>' +
      '</div>' +
      '<form class="card" id="profileForm">' +
        '<label class="field-label" for="pName">Full name</label>' +
        '<input class="field" id="pName" maxlength="120" autocomplete="name" ' +
          'value="' + esc(c.fullName || '') + '" placeholder="Add your name" />' +
        '<label class="field-label" for="pPhone" style="margin-top:14px">Phone number</label>' +
        '<input class="field" id="pPhone" maxlength="20" inputmode="tel" autocomplete="tel" ' +
          'value="' + esc(c.phone || '') + '" placeholder="080..." />' +
        '<label class="field-label" for="pEmail" style="margin-top:14px">Email</label>' +
        '<input class="field" id="pEmail" type="email" maxlength="200" autocomplete="email" ' +
          'value="' + esc(c.email || '') + '" />' +
        (c.emailVerified === false
          ? '<p class="hint" style="margin-top:8px;color:var(--gold-deep)">This address is not verified yet.</p>'
          : '') +
        '<button class="btn" style="margin-top:18px" type="submit">Save changes</button>' +
      '</form>' +
      (c.createdAt
        ? '<p class="hint" style="text-align:center">EBUTECH member since ' +
          esc(fmtMonthYear(c.createdAt)) + '</p>'
        : '');
  }

  // ── Addresses ────────────────────────────────────────────────────────────
  function viewAddresses() {
    var list = (state.client && state.client.addresses) || [];
    var h = subHead('Saved addresses', 'So booking is two taps next time');

    if (list.length) {
      h += '<div class="group"><div class="group-body">' + list.map(function (a) {
        return '<div class="row row-static">' +
          '<span class="row-icon' + (a.isDefault ? ' row-icon-gold' : '') + '">' + icon('i-pin') + '</span>' +
          '<span class="row-body">' +
            '<span class="row-label">' + esc(a.label || 'Address') +
              (a.isDefault ? ' <span class="pill pill-gold" style="margin-left:6px">Default</span>' : '') + '</span>' +
            '<span class="row-hint" style="white-space:normal">' + esc(a.address) +
              (a.state ? ', ' + esc(a.state) : '') + '</span>' +
          '</span>' +
          '<span style="display:flex;gap:6px;flex:0 0 auto">' +
            (a.isDefault ? '' : '<button class="icon-btn" data-addr-default="' + esc(a.id) +
              '" aria-label="Make default" title="Make default">' + icon('i-check') + '</button>') +
            '<button class="icon-btn" data-addr-del="' + esc(a.id) +
              '" aria-label="Delete address" title="Delete">' + icon('i-trash') + '</button>' +
          '</span>' +
        '</div>';
      }).join('') + '</div></div>';
    } else {
      h += '<div class="empty">' +
        '<div class="empty-circle">' + icon('i-pin') + '</div>' +
        '<div class="empty-title">No saved addresses</div>' +
        '<p class="empty-text">Save the places you book for and they will be one tap away.</p>' +
      '</div>';
    }

    h += '<form class="card" id="addrForm">' +
      '<div class="group-title" style="margin:0 0 10px 0">Add an address</div>' +
      '<input class="field" id="aLabel" maxlength="40" placeholder="Label (Home, Office…)" />' +
      '<input class="field" id="aLine" maxlength="300" placeholder="Address" required style="margin-top:10px" />' +
      '<input class="field" id="aState" maxlength="60" placeholder="State (optional)" style="margin-top:10px" />' +
      '<button class="btn" type="submit" style="margin-top:14px">' + icon('i-plus') + ' Add address</button>' +
    '</form>';

    return h;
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

  // ── Render / routing ─────────────────────────────────────────────────────
  var VIEWS = {
    home: viewHome, bookings: viewBookings, booking: viewBooking, account: viewAccount,
    profile: viewProfile, addresses: viewAddresses, notifications: viewNotifications,
    security: viewSecurity, book: viewBook,
    chats: viewChats, chat: viewChat, alerts: viewAlerts,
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
    // Booking is started from Home, so Home stays lit while you fill it in.
    book: 'home',
    // A conversation is *about* a booking, so Bookings stays lit inside
    // EBUCHAT. It sat under Account first, which put messages about a live job
    // in the same place as changing your password.
    chats: 'bookings', chat: 'bookings',
    account: 'account', profile: 'account', addresses: 'account',
    notifications: 'account', security: 'account',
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
      if (el.type === 'checkbox' || el.type === 'radio') {
        saved.values[el.id] = el.checked ? '1' : '';
      } else if (el.value) {
        saved.values[el.id] = el.value;
      }
      if (el === active) saved.focusId = el.id;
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
  }

  function render() {
    var fn = VIEWS[state.view] || viewHome;
    var saved = captureInputs();
    viewEl.innerHTML = fn();
    restoreInputs(saved);
    mountDecks(viewEl);

    // undefined is a real answer here: the screen belongs to no tab, so
    // nothing is selected. See TAB_FOR.
    var tab = TAB_FOR[state.view];
    document.querySelectorAll('.tab').forEach(function (t) {
      t.setAttribute('aria-selected', String(!!tab && t.dataset.view === tab));
    });

    // A badge should mean "something needs you". It used to count live
    // bookings, which is ambient — you find that out by opening the tab, and a
    // permanent "1" trains people to ignore the badge. Unread messages are the
    // thing that is actually waiting on a reply.
    var badge = document.getElementById('bookingsBadge');
    if (badge) {
      var n = (state.conversations || []).reduce(function (t, c) {
        return t + (c.unread || 0);
      }, 0);
      badge.hidden = !n;
      badge.textContent = n > 9 ? '9+' : String(n);
      badge.setAttribute('aria-label', n === 1 ? '1 unread message' : n + ' unread messages');
    }

    // The bell. Loaded separately from the feed itself, because checking a
    // badge must never be the thing that clears it.
    var bell = document.getElementById('bellBadge');
    if (bell) {
      bell.hidden = !state.notifUnread;
      bell.textContent = state.notifUnread > 9 ? '9+' : String(state.notifUnread);
      bell.setAttribute('aria-label',
        state.notifUnread === 1 ? '1 new notification' : state.notifUnread + ' new notifications');
    }

    // A conversation owns the screen on a phone: no top bar, no tab bar.
    // Only when one is actually open — the inbox is a normal page.
    P.chatMode(['chats', 'chat'].indexOf(state.view) !== -1,
              state.view === 'chat' && !!state.param);
    P.bindAvatars(viewEl);
    var form = document.getElementById('chatForm');
    if (form) P.composer(form, function () { sendChat(form); });

  }

  function go(view, param, opts) {
    state.view = view;
    state.param = param || null;
    if (!(opts && opts.fromHash)) writeHash();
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
    if (view === 'booking' && param) {
      if (!state.detail[param]) loadDetail(param).then(render);
      // Only the unread badge is needed here now; the conversation itself
      // lives in EBUCHAT.
      if (!state.conversations) loadConversations().then(render);
    }
    if (view === 'book' && !state.catalogue) {
      Promise.all([loadCatalogue(), loadStates()]).then(render);
    }
    if (view === 'chats') {
      loadConversations().then(render);
    }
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
    }
  }

  /**
   * Go back, or to a sensible parent if there is nowhere back to go.
   *
   * `depth` counts how many screens deep INSIDE this app the person is. It is
   * not history.length: that counts the page they arrived from and everything
   * before it, so on a cold open at #/alerts history.back() would leave the
   * site entirely — the back button inside a screen must never do that.
   */
  function goBack(fallback) {
    if (state.depth > 0) { history.back(); return; }
    go(fallback || 'account');
  }

  function writeHash() {
    var h = '#/' + state.view + (state.param ? '/' + encodeURIComponent(state.param) : '');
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
    // A booking code is the only parameter this app takes, so anything that is
    // not one is dropped rather than passed into a request.
    if (v === 'booking' && !/^EBU-[A-Z0-9]{6}$/i.test(String(p || ''))) { v = 'bookings'; p = null; }
    // A conversation is addressed by booking code too, so anything else is
    // dropped rather than passed into a request.
    if (v === 'chat' && !/^EBU-[A-Z0-9]{6}$/i.test(String(p || ''))) { v = 'chats'; p = null; }
    return { view: v, param: p ? String(p).toUpperCase() : null };
  }

  window.addEventListener('popstate', function () {
    state.depth = Math.max(0, state.depth - 1);
    var r = readHash();
    go(r.view, r.param, { fromHash: true });
  });

  document.querySelectorAll('.tab').forEach(function (t) {
    t.addEventListener('click', function () { go(t.dataset.view); });
  });

  var bellBtn = document.getElementById('bellBtn');
  if (bellBtn) bellBtn.addEventListener('click', function () { go('alerts'); });

  // ── Interactions ─────────────────────────────────────────────────────────
  viewEl.addEventListener('change', function (e) {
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
    if (e.target.id === 'addrForm') return addAddress(e.target);
    if (e.target.id === 'bookForm') return submitBooking(e.target);
    if (e.target.id === 'chatForm') return sendChat(e.target);
  });

  // Every field on the booking form writes straight into state.book. The view
  // re-renders whenever the catalogue arrives or the service changes shape, and
  // reading values off the DOM at submit time would mean whatever a re-render
  // dropped is simply gone.
  viewEl.addEventListener('input', function (e) {
    var f = e.target.closest('[data-book]');
    if (!f) return;
    var key = f.dataset.book;
    state.book[key] = f.type === 'checkbox' ? f.checked : f.value;
    // The character counter is the only thing that needs redrawing as you
    // type, and re-rendering the whole view for it would fight the cursor.
    if (key === 'message') {
      var counter = document.querySelector('#bookForm .hint');
      if (counter) counter.textContent = String(f.value).trim().length + ' / 2000 · at least 10 characters';
    }
  });

  viewEl.addEventListener('change', function (e) {
    var f = e.target.closest('[data-book]');
    if (!f) return;
    var key = f.dataset.book;
    state.book[key] = f.type === 'checkbox' ? f.checked : f.value;
    // Changing the category invalidates the service under it, and changing
    // either can flip the form between on-site and remote — so both redraw.
    if (key === 'category') { state.book.service = ''; render(); return; }
    if (key === 'service') { render(); }
  });

  viewEl.addEventListener('click', function (e) {
    var t = e.target;

    var backEl = t.closest('[data-back]');
    if (backEl) { goBack(backEl.dataset.back); return; }

    if (t.closest('[data-action="at-here"]')) { toggleAtAddress(); return; }

    var goEl = t.closest('[data-go]');
    if (goEl) { go(goEl.dataset.go); return; }

    var chat = t.closest('[data-chat]');
    if (chat) { go('chat', chat.dataset.chat); return; }

    var nDel = t.closest('[data-notif-del]');
    if (nDel) { deleteNotification(nDel.dataset.notifDel); return; }
    var nOpen = t.closest('[data-notif-open]');
    if (nOpen) { openNotification(nOpen.dataset.notifCode); return; }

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

    var arr = t.closest('[data-arrival]');
    if (arr) { fetchArrivalCode(arr.dataset.arrival); return; }

    var star = t.closest('[data-star]');
    if (star) {
      state.rateStars = Number(star.dataset.star) || 0;
      state.rateError = null;
      // Full render is right here: picking a star lights the ones below it and
      // enables the submit button, and the comment box is empty at this point
      // in the flow, so there is no typing to interrupt.
      render();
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
      go('book');
      return;
    }

    if (t.closest('[data-verify-email]')) { requestVerify(t.closest('[data-verify-email]')); return; }
    if (t.closest('[data-invite]')) { invite(); return; }
    if (t.closest('[data-signout]')) { signOut(); return; }
    if (t.closest('[data-delete-account]')) { deleteAccount(); return; }

    var pick = t.closest('[data-book-addr]');
    if (pick) {
      var a = ((state.client && state.client.addresses) || []).filter(function (x) {
        return String(x.id) === String(pick.dataset.bookAddr);
      })[0];
      if (a) {
        state.book.address = a.address || '';
        // A saved address carries its state and property type; taking them too
        // is the difference between a saved address being a shortcut and being
        // one line of a form you still have to finish.
        if (a.state) state.book.state = a.state;
        if (a.propertyType) state.book.propertyType = a.propertyType;
        render();
      }
      return;
    }

    if (t.closest('[data-book-clear-repeat]')) {
      state.book.repeatFrom = null; state.book.repeatName = null; render();
      return;
    }

    if (t.closest('[data-retry-catalogue]')) {
      state.catalogueError = null; render();
      Promise.all([loadCatalogue(), loadStates()]).then(render);
      return;
    }

    var mk = t.closest('[data-addr-default]');
    if (mk) { setDefaultAddress(mk.dataset.addrDefault); return; }
    var del = t.closest('[data-addr-del]');
    if (del) { deleteAddress(del.dataset.addrDel); return; }
  });

  // ── Actions ──────────────────────────────────────────────────────────────

  function submitBooking(form) {
    var c = state.client || {};
    var b = state.book;
    var remote = bookIsRemote();

    // Checked here so the message names the field, rather than letting the
    // server answer with whichever rule it happened to hit first.
    if (!b.category) { toast('Choose a service category.', 'error'); return; }
    if (!b.service) { toast('Choose the service you need.', 'error'); return; }
    if (!String(c.fullName || '').trim()) { toast('Add your name in your profile first.', 'error'); return; }
    if (!String(c.phone || '').trim()) { toast('Add your phone number in your profile first.', 'error'); return; }
    if (!String(c.email || '').trim()) { toast('Add your email in your profile first.', 'error'); return; }
    if (!b.state) { toast('Choose your state.', 'error'); return; }
    if (!remote && String(b.address || '').trim().length < 5) {
      toast('Enter the address for this job.', 'error'); return;
    }
    if (!remote && !b.propertyType) { toast('Choose a property type.', 'error'); return; }
    if (String(b.message || '').trim().length < 10) {
      toast('Describe the job in at least 10 characters.', 'error'); return;
    }
    if (!b.consent) { toast('Please agree to be contacted about this request.', 'error'); return; }

    state.booking = true;
    render();

    // Take the fix at SUBMIT, not when the toggle was flipped. They may have
    // turned it on, then spent two minutes typing — and a browser is free to
    // hand back a cached position anyway, which is why maximumAge is short.
    var coords = b.atAddress && !remote ? whereAmI() : Promise.resolve(null);
    coords.then(function (at) { sendBooking(form, c, b, remote, at); });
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

  function sendBooking(form, c, b, remote, at) {
    api('POST', '/api/contact', {
      name: c.fullName,
      email: c.email,
      phone: c.phone,
      serviceCategoryId: b.category,
      specificServiceId: b.service,
      state: b.state,
      // Sent empty on a remote job rather than omitted, so the server sees the
      // same absence it would from any other client.
      address: remote ? '' : b.address.trim(),
      propertyType: remote ? '' : b.propertyType,
      preferredDate: b.preferredDate || undefined,
      message: b.message.trim(),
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
    }).then(function (d) {
      var code = (d && d.data && (d.data.trackingCode || d.data.code)) || null;
      state.booking = false;
      state.book = { category: '', service: '', state: '', address: '', propertyType: '',
                     preferredDate: '', message: '', consent: false,
                     atAddress: false, atBusy: false,
                     repeatFrom: null, repeatName: null };
      toast('Booking received.', 'ok');
      // Straight to the new booking — the thing they now want to look at is
      // its progress, not an empty form they have just finished with.
      loadBookings().then(function () {
        if (code) go('booking', String(code).toUpperCase());
        else go('bookings');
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
    btn.disabled = true;
    api('PATCH', CLIENT + '/me', { fullName: name, phone: phone, email: email })
      .then(function (d) {
        if (d && d.data && d.data.client) state.client = d.data.client;
        toast('Saved.', 'ok');
        go('account');
      })
      .catch(function (err) { toast(err.message, 'error'); btn.disabled = false; });
  }

  function addAddress(form) {
    var btn = form.querySelector('button[type="submit"]');
    var address = form.querySelector('#aLine').value.trim();
    if (!address) { toast('Enter the address.', 'error'); return; }
    btn.disabled = true;
    api('POST', CLIENT + '/addresses', {
      label: form.querySelector('#aLabel').value.trim(),
      address: address,
      state: form.querySelector('#aState').value.trim(),
    }).then(function (d) {
      if (d && d.data) state.client.addresses = d.data;
      toast('Address saved.', 'ok');
      render();
    }).catch(function (err) { toast(err.message, 'error'); btn.disabled = false; });
  }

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
      api('POST', AUTH + '/logout').catch(function () {}).then(function () {
        location.href = '/home';
      }, function () { location.href = '/home'; });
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
  photoInput.addEventListener('change', function () {
    var file = photoInput.files && photoInput.files[0];
    photoInput.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { toast('That photo is too large. Use one under 5MB.', 'error'); return; }

    state.uploading = true;
    render();

    var fd = new FormData();
    fd.append('photo', file);
    // No Content-Type header — the browser must set the multipart boundary.
    fetch(CLIENT + '/me/photo', { method: 'POST', credentials: 'same-origin', body: fd })
      .then(function (r) {
        return r.text().then(function (t) {
          var d = null; try { d = t ? JSON.parse(t) : null; } catch (e) {}
          if (!r.ok) throw new Error(friendly(d, r.status));
          return d;
        });
      })
      .then(function (d) {
        if (d && d.data && d.data.client) state.client = d.data.client;
        toast('Photo updated.', 'ok');
      })
      .catch(function (err) { toast(err.message || 'Could not update your photo.', 'error'); })
      .then(function () { state.uploading = false; render(); });
  });

  // ── Boot ─────────────────────────────────────────────────────────────────
  P.rail(RAIL_KEY);
  P.viewport();
  P.autoHideTabs();

  var start = readHash();
  loadClient()
    .then(function () {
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
    .catch(function () { /* a 401 has already redirected */ });

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && state.client) {
      Promise.all([
        loadClient().catch(function () {}), loadBookings(), loadNotifUnread(),
      ]).then(render);
    }
  });
})();
