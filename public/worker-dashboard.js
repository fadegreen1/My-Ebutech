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

  var TOKEN_KEY = 'ebutech_worker_token';
  var THEME_KEY = 'ebutech_worker_theme';

  var token = null;
  try { token = localStorage.getItem(TOKEN_KEY); } catch (e) {}

  var viewEl = document.getElementById('view');
  var toastHost = document.getElementById('toastHost');
  var photoInput = document.getElementById('photoInput');
  var hasScanner = ('BarcodeDetector' in window);

  // ── State ────────────────────────────────────────────────────────────────
  var state = {
    view: 'home',
    worker: null,
    jobs: null,        // null = not loaded yet, [] = loaded and empty
    earnings: null,
    config: null,
    jobsError: null,
    earningsError: null,
    uploading: false,
    // Job threads, keyed by job id. Opened on demand rather than fetched for
    // every job in the list: a worker with eight jobs does not want eight
    // conversations loaded to look at one of them.
    threads: {},       // id -> { messages: [...] }
    threadOpen: null,  // id of the thread showing its full history
    threadError: null,
    sending: false,
  };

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

  // ── API ──────────────────────────────────────────────────────────────────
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
      return res.json().then(function (d) {
        if (!res.ok) throw new Error((d && d.message) || 'Request failed.');
        return d;
      });
    });
  }

  function signOutLocal() {
    try { localStorage.removeItem(TOKEN_KEY); } catch (e) {}
    toLogin();
  }

  // ── Theme ────────────────────────────────────────────────────────────────
  // Three states: an explicit 'light'/'dark' stamped on <html>, or nothing at
  // all, which means "follow the device". The button cycles the two explicit
  // ones, since a worker reaching for it wants a specific look.
  function currentTheme() {
    var t = document.documentElement.getAttribute('data-theme');
    if (t === 'light' || t === 'dark') return t;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function applyTheme(t) {
    document.documentElement.setAttribute('data-theme', t);
    try { localStorage.setItem(THEME_KEY, t); } catch (e) {}
    syncThemeButton();
  }

  function syncThemeButton() {
    var dark = currentTheme() === 'dark';
    var use = document.querySelector('#themeBtn use');
    if (use) use.setAttribute('href', dark ? '#i-sun' : '#i-moon');
    var btn = document.getElementById('themeBtn');
    if (btn) btn.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
  }

  document.getElementById('themeBtn').addEventListener('click', function () {
    applyTheme(currentTheme() === 'dark' ? 'light' : 'dark');
  });
  syncThemeButton();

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

  function loadConfig() {
    return fetch('/api/app-config')
      .then(function (r) { return r.json(); })
      .then(function (d) { state.config = (d && d.data) || null; })
      .catch(function () {});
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

    h += '<div class="row row-static" style="padding:0 0 18px;gap:12px">' +
      '<div class="row-body">' +
        '<div class="small dim">' + esc(greeting()) + ',</div>' +
        '<div class="display">' + esc(firstName(w.fullName)) + '</div>' +
      '</div>' +
      '<button class="icon-btn" style="width:46px;height:46px;padding:0;border:none;background:none" ' +
        'data-go="account" aria-label="Your account">' + avatarHtml(w.photoUrl, w.fullName) + '</button>' +
    '</div>';

    if (state.jobsError) {
      h += '<p class="hint" style="color:var(--danger);margin-bottom:12px">' + esc(state.jobsError) + '</p>';
    }

    // 1. Needs a decision — the client is waiting on it, so it outranks all.
    if (d.needsDecision) {
      var n = d.needsDecision;
      h += '<div class="card card-gold" data-open="' + esc(n.id) + '" style="cursor:pointer">' +
        '<div class="job-head">' +
          '<span class="pill pill-gold"><span class="pill-dot"></span>New assignment</span>' +
        '</div>' +
        '<div class="job-service">' + esc(n.service && (n.service.specific || n.service.category) || 'Service request') + '</div>' +
        '<div class="job-meta">' + esc(placeLine(n)) + '</div>' +
        '<button class="btn" style="margin-top:14px" data-open="' + esc(n.id) + '">' +
          'Accept or decline ' + icon('i-arrow') + '</button>' +
      '</div>';
    }

    // 2. The job under way.
    if (d.inProgress) {
      var p = d.inProgress;
      h += '<div class="card" data-open="' + esc(p.id) + '" style="cursor:pointer">' +
        '<div class="eyebrow" style="color:var(--gold-deep)">' + esc(NEXT_ACTION[p.stage] || 'In progress') + '</div>' +
        '<div class="job-service" style="margin-top:4px">' +
          esc(p.service && (p.service.specific || p.service.category) || 'Service request') + '</div>' +
        '<div class="job-meta">' + esc((p.client && p.client.name) || '') +
          (p.address ? ' · ' + esc(p.address) : '') + '</div>' +
        '<button class="btn btn-quiet" style="margin-top:14px" data-open="' + esc(p.id) + '">' +
          'Continue ' + icon('i-arrow') + '</button>' +
      '</div>';
    }

    if (!d.needsDecision && !d.inProgress) {
      h += '<div class="empty">' +
        '<div class="empty-circle">' + icon('i-check') + '</div>' +
        '<div class="empty-title">Nothing needs you right now</div>' +
        '<p class="empty-text">New jobs in ' + esc(w.state || 'your area') +
          ' will appear here as soon as EBUTECH assigns one to you.</p>' +
      '</div>';
    }

    // 3. Today.
    h += '<div class="tiles">' +
      tile('i-calendar', String(d.todayCount), 'Today') +
      tile('i-jobs', String(d.active.length), 'Active jobs') +
    '</div>';

    // 4. Standing.
    h += '<button class="card" data-go="earnings" style="display:flex;align-items:center;gap:12px;width:100%;text-align:left;cursor:pointer;font-family:inherit;color:inherit">' +
      '<span style="flex:1">' +
        '<span class="eyebrow" style="display:block">Next payout (estimated)</span>' +
        '<span style="display:block;font-size:27px;font-weight:var(--fw-figure);color:var(--gold-deep);margin-top:2px">' +
          usd(e.estimatedNextPayoutUsd) + '</span>' +
        '<span class="small dim" style="display:block;margin-top:2px">' +
          (e.estimatedFromJobs
            ? 'From ' + e.estimatedFromJobs + ' paid job' + (e.estimatedFromJobs === 1 ? '' : 's') + ' awaiting payout'
            : 'Complete a job to start earning') +
        '</span>' +
      '</span>' +
      '<span class="row-chev">' + icon('i-chev') + '</span>' +
    '</button>';

    h += '<div class="tiles">' +
      tile('i-star', hasRating ? w.rating.avg.toFixed(1) : '—',
           hasRating ? w.rating.count + ' review' + (w.rating.count === 1 ? '' : 's') : 'No reviews yet') +
      tile('i-check', String(w.jobsCompleted || 0), 'Jobs completed') +
    '</div>';

    // A missing photo is a trust gap at the client's door, so it is nudged
    // here rather than left buried in the account tab.
    if (!w.photoUrl) {
      h += '<button class="card card-gold" data-go="account" style="display:flex;align-items:center;gap:12px;width:100%;text-align:left;cursor:pointer;font-family:inherit;color:inherit;margin-top:2px">' +
        '<span style="color:var(--gold-deep);flex:0 0 auto">' + icon('i-camera') + '</span>' +
        '<span class="small dim" style="flex:1">Add your profile photo. Clients see it before they open the door.</span>' +
        '<span class="row-chev">' + icon('i-chev') + '</span>' +
      '</button>';
    }

    return h;
  }

  function tile(ic, value, label) {
    return '<div class="tile">' +
      '<span class="tile-icon">' + icon(ic) + '</span>' +
      '<span class="tile-value">' + esc(value) + '</span>' +
      '<span class="tile-label">' + esc(label) + '</span>' +
    '</div>';
  }

  function viewJobs() {
    var d = derived();
    var h = '<h1 class="screen-title">Your jobs</h1>';

    if (state.jobsError) {
      h += '<p class="hint" style="color:var(--danger);margin-bottom:12px">' + esc(state.jobsError) + '</p>';
    }
    if (!d.all.length) {
      return h + '<div class="empty">' +
        '<div class="empty-circle">' + icon('i-jobs') + '</div>' +
        '<div class="empty-title">No jobs yet</div>' +
        '<p class="empty-text">Jobs assigned to you will appear here. Keep your ' +
          'phone nearby so you can accept quickly.</p>' +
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

    return '<div class="card" data-job="' + esc(j.id) + '">' +
      '<div class="job-head">' +
        '<div style="min-width:0">' +
          '<div class="job-service">' + esc(j.service && (j.service.specific || j.service.category) || 'Service') + '</div>' +
          '<div class="job-meta">' + esc((j.service && j.service.category) || '') +
            (j.trackingCode ? ' · ' + esc(j.trackingCode) : '') + '</div>' +
        '</div>' +
        stagePill(j.stage) +
      '</div>' +
      '<div class="job-rows">' + rows + '</div>' +
      '<div class="job-actions">' + jobActions(j) + '</div>' +
      threadBlock(j) +
      '<p class="job-msg" data-msg="' + esc(j.id) + '"></p>' +
    '</div>';
  }


  // ── The job thread, from the worker's side ───────────────────────────────
  // Collapsed to a single line until opened, because a job card is a thing you
  // scan on a phone between other jobs, not a place to read a conversation by
  // accident. The unread count is what makes it worth a glance.
  function threadBlock(j) {
    var id = esc(j.id);
    var open = state.threadOpen === j.id;
    var t = state.threads[j.id];
    var unread = j.unreadMessages || 0;

    // Nothing to say to anyone once the job is closed and nothing was said.
    if (['closed', 'cancelled'].indexOf(j.stage) !== -1 && !unread && !(t && t.messages && t.messages.length)) {
      return '';
    }

    if (!open) {
      return '<button class="btn btn-quiet" data-action="thread" data-id="' + id + '" ' +
        'style="margin-top:10px">' + icon('i-chat') + ' Messages' +
        (unread ? ' <span class="seg-count">' + esc(String(unread)) + '</span>' : '') +
      '</button>';
    }

    var h = '<div style="margin-top:12px">';
    h += '<div class="group-title" style="margin:0 0 10px 0">Messages</div>';

    if (state.threadError) {
      h += '<p class="hint hint-error">' + esc(state.threadError) + '</p>';
    }
    if (!t) {
      h += '<p class="hint">Loading…</p>';
    } else if (!(t.messages || []).length) {
      h += '<p class="hint">Nothing here yet. Anything you agree with the client is ' +
        'worth putting in writing — this thread is the record if it is ever queried.</p>';
    } else {
      h += '<div class="thread">' + t.messages.map(function (m) {
        var mine = m.from === 'worker';
        return '<div class="msg' + (mine ? ' msg-mine' : '') + '">' +
          '<div class="msg-body">' + esc(m.body) + '</div>' +
          '<div class="msg-meta">' + esc(mine ? 'You' : (m.authorName || 'Client')) +
            ' · ' + esc(fmtDate(m.createdAt)) + '</div>' +
        '</div>';
      }).join('') + '</div>';
    }

    if (['closed', 'cancelled'].indexOf(j.stage) === -1) {
      h += '<div class="inline-form" style="margin-top:12px">' +
        '<input class="field" type="text" maxlength="2000" placeholder="Write a message…" ' +
          'data-thread-input="' + id + '" aria-label="Message to the client" />' +
        '<button class="btn" data-action="send-message" data-id="' + id + '"' +
          (state.sending ? ' disabled' : '') + '>Send</button>' +
      '</div>';
    } else {
      h += '<p class="hint" style="margin-top:10px">This job is finished, so the thread ' +
        'is kept as a record but closed to new messages.</p>';
    }

    h += '<button class="btn btn-ghost" data-action="thread-close" data-id="' + id + '" ' +
      'style="margin-top:8px">Hide messages</button>';
    return h + '</div>';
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
        return '<button class="btn" data-action="arrived" data-id="' + id + '">I\'ve arrived at the location</button>' +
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
               '<div class="inline-form">' +
                 '<input class="field" type="number" min="1" step="1" inputmode="numeric" ' +
                   'placeholder="Agreed amount (₦)" data-amount="' + id + '" aria-label="Agreed amount in naira" />' +
                 '<button class="btn" data-action="complete" data-id="' + id + '">Job done</button>' +
               '</div>' +
               '<p class="hint">Enter the agreed amount. EBUTECH collects the payment from the client — never take cash into your own account.</p>';
      default:
        return '<p class="hint hint-ok">✓ Completed' +
                 (j.quotedAmount ? ' · ' + naira(j.quotedAmount) : '') + '</p>' +
               '<p class="hint">Payment is handled by EBUTECH. Your earnings appear under Earnings.</p>';
    }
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
               '<div class="inline-form">' +
                 '<input class="field" type="number" min="1" step="1" inputmode="numeric" ' +
                   'placeholder="Agreed amount (₦)" data-amount="' + id + '" aria-label="Agreed amount in naira" />' +
                 '<button class="btn" data-action="complete" data-id="' + id + '">Job done</button>' +
               '</div>' +
               '<p class="hint">Enter the agreed amount. EBUTECH collects the payment from the ' +
               'client — never take money into your own account.</p>';
      default:
        return '<p class="hint hint-ok">✓ Completed' +
                 (j.quotedAmount ? ' · ' + naira(j.quotedAmount) : '') + '</p>' +
               '<p class="hint">Payment is handled by EBUTECH. Your earnings appear under Earnings.</p>';
    }
  }

  function viewEarnings() {
    var e = state.earnings;
    var h = '<h1 class="screen-title">Earnings</h1>';
    if (!e) {
      if (state.earningsError) {
        return h + '<div class="empty">' +
          '<div class="empty-circle">' + icon('i-wallet') + '</div>' +
          '<div class="empty-title">Could not load your earnings</div>' +
          '<p class="empty-text">' + esc(state.earningsError) + '</p>' +
          '<button class="btn btn-quiet btn-sm" style="margin-top:16px" data-retry-earnings>Try again</button>' +
        '</div>';
      }
      return h + '<div class="skeleton skeleton-card"></div>';
    }

    var payouts = e.payouts || [];
    var processing = payouts.filter(function (p) { return p.status === 'processing' || p.status === 'pending'; });
    var procTotal = processing.reduce(function (s, p) { return s + (p.amountUsd || 0); }, 0);
    var hasRating = !!(e.rating && e.rating.count);

    h += '<div class="earn-hero">' +
      '<div class="eyebrow" style="color:var(--gold-deep)">Estimated earnings (unpaid jobs)</div>' +
      '<div class="earn-amount">' + usd(e.estimatedNextPayoutUsd) + '</div>' +
      '<div class="earn-sub">From ' + (e.estimatedFromJobs || 0) + ' completed &amp; paid job' +
        (e.estimatedFromJobs === 1 ? '' : 's') + ' awaiting payout.</div>' +
      (procTotal > 0 ? '<div class="earn-processing">' + usd(procTotal) + ' is being processed</div>' : '') +
    '</div>';

    h += '<div class="tiles">' +
      tile('i-check', String(e.jobsCompleted || 0), 'Jobs done') +
      tile('i-star', hasRating ? e.rating.avg.toFixed(1) : '—', 'Rating') +
    '</div>';
    h += '<div class="tiles" style="grid-template-columns:1fr">' +
      tile('i-wallet', String(e.lifetimeJobsPaid || 0), 'Paid jobs, lifetime') +
    '</div>';

    if (payouts.length) {
      h += '<div class="group"><div class="group-title">Payout history</div><div class="group-body" style="padding:4px 15px">';
      h += payouts.map(function (p) {
        var label = p.status === 'paid' ? 'Paid' : (p.status === 'processing' ? 'Processing' : 'Pending');
        var color = p.status === 'paid' ? 'var(--success)'
          : (p.status === 'processing' ? 'var(--gold-deep)' : 'var(--text-faint)');
        return '<div class="payout-row">' +
          '<span><span style="display:block">' + esc(fmtDate(p.paidAt || p.createdAt)) + '</span>' +
          '<span class="small faint">' + (p.jobs || 0) + ' job' + (p.jobs === 1 ? '' : 's') + '</span></span>' +
          '<span style="text-align:right"><span class="payout-amt" style="display:block">' + usd(p.amountUsd) + '</span>' +
          '<span class="small" style="color:' + color + '">' + esc(label) + '</span></span>' +
        '</div>';
      }).join('');
      h += '</div></div>';
    }

    h += '<p class="hint" style="text-align:center">Payouts are processed periodically and reach your account within 2 business days.</p>';
    return h;
  }

  function viewAccount() {
    var w = state.worker || {};
    var hasRating = !!(w.rating && w.rating.count);
    var cfg = state.config || {};
    var support = cfg.support || {};
    var agreement = (cfg.legal || []).filter(function (d) { return d.key === 'worker_agreement'; })[0];
    var h = '<h1 class="screen-title">Account</h1>';

    // Identity.
    h += '<div style="text-align:center;padding:6px 0 20px">' +
      '<button class="avatar-edit" id="photoBtn" aria-label="Change your profile photo" ' +
        'style="border:none;background:none;padding:0;cursor:pointer">' +
        avatarHtml(w.photoUrl, w.fullName, 'avatar-lg') +
        '<span class="avatar-edit-badge">' +
          (state.uploading ? '<span class="small">…</span>' : icon('i-camera')) +
        '</span>' +
      '</button>' +
      '<div class="h1" style="margin-top:14px">' + esc(w.fullName || 'Professional') + '</div>' +
      '<div class="small dim" style="margin-top:2px">' + esc(w.profession || 'Professional') +
        (w.state ? ' · ' + esc(w.state) : '') + '</div>' +
      (!w.photoUrl
        ? '<p class="hint" style="margin-top:10px">Add a photo. Your client sees it before they open the door.</p>'
        : '') +
    '</div>';

    // Standing.
    h += '<div class="tiles">' +
      tile('i-star', hasRating ? w.rating.avg.toFixed(1) : '—',
           hasRating ? w.rating.count + ' review' + (w.rating.count === 1 ? '' : 's') : 'No reviews yet') +
      tile('i-check', String(w.jobsCompleted || 0), 'Jobs completed') +
    '</div>';

    // Work.
    h += group('Work', [
      rowBtn('i-jobs', 'My jobs', 'Assigned, active and finished', 'data-go="jobs"'),
      rowBtn('i-wallet', 'Earnings and payouts', "What you've earned and been paid", 'data-go="earnings"'),
      rowBtn('i-id', 'My EBUTECH ID', 'The code your client checks', 'data-go="id"'),
    ]);

    // Details.
    h += group('Your details', [
      rowStatic('i-id', 'Worker Number', w.workerNumber || '—'),
      w.email ? rowStatic('i-mail', 'Email', w.email) : '',
      w.phone ? rowStatic('i-phone', 'Phone', w.phone) : '',
      w.state ? rowStatic('i-pin', 'Area', w.state) : '',
    ]);

    // Preferences — the theme lives here as well as in the top bar, because
    // that is where someone looks for it. Notification switches sit alongside
    // it so the portal offers the same control the app does; they are enforced
    // server-side at send time, so turning one off really does stop the push.
    var dark = currentTheme() === 'dark';
    var prefs = w.notificationPrefs || {};
    h += group('Preferences', [
      '<button class="row" data-theme-toggle>' +
        '<span class="row-icon row-icon-gold">' + icon(dark ? 'i-moon' : 'i-sun') + '</span>' +
        '<span class="row-body"><span class="row-label">Appearance</span>' +
        '<span class="row-hint">' + (dark ? 'Dark' : 'Light') + ' · tap to switch</span></span>' +
        '<span class="row-chev">' + icon('i-chev') + '</span>' +
      '</button>',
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

  function viewId() {
    var w = state.worker || {};
    return '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px">' +
        '<h1 class="h1">My EBUTECH ID</h1>' +
        '<button class="btn btn-quiet btn-sm" data-go="account">Done</button>' +
      '</div>' +
      '<div class="idcard">' +
        '<div class="idcard-logo"><img src="/images/logo36.png" alt="" /></div>' +
        '<div class="idcard-word">EBUTECH</div>' +
        avatarHtml(w.photoUrl, w.fullName, 'avatar-lg idcard-photo') +
        '<div class="idcard-name">' + esc(w.fullName || 'Professional') + '</div>' +
        '<div class="idcard-role">' + esc(w.profession || 'Professional') +
          (w.state ? ' · ' + esc(w.state) : '') + '</div>' +
        '<div class="idcard-code-label">Verification code</div>' +
        '<div class="idcard-code">' + esc(w.verificationCode || '—') + '</div>' +
        '<p class="idcard-hint">Show this to your client. It matches the code EBUTECH ' +
          'sent them and proves you are the professional they are expecting.</p>' +
      '</div>' +
      '<div class="notice">' +
        '<span class="notice-icon">' + icon('i-shield') + '</span>' +
        '<span class="notice-text">Your client will also give you a 6-digit arrival code ' +
          'to enter. Never ask them to pay you directly, and never share your PIN with ' +
          'anyone, including someone claiming to be from EBUTECH.</span>' +
      '</div>';
  }

  // ── Render ───────────────────────────────────────────────────────────────
  var VIEWS = { home: viewHome, jobs: viewJobs, earnings: viewEarnings, account: viewAccount, id: viewId };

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
  var KEEP_INPUTS = 'input[data-code], input[data-amount], input[data-thread-input]';
  function inputKey(el) {
    if (el.hasAttribute('data-code')) return 'c:' + el.getAttribute('data-code');
    if (el.hasAttribute('data-amount')) return 'a:' + el.getAttribute('data-amount');
    return 'm:' + el.getAttribute('data-thread-input');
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

    // The ID card is reached from Account, so keep that tab lit while on it.
    var navView = state.view === 'id' ? 'account' : state.view;
    document.querySelectorAll('.tab').forEach(function (t) {
      t.setAttribute('aria-selected', String(t.dataset.view === navView));
    });

    var d = derived();
    var badge = document.getElementById('jobsBadge');
    if (badge) {
      var n = d.active.length;
      badge.hidden = !n;
      badge.textContent = n > 9 ? '9+' : String(n);
    }

    syncThemeButton();
  }

  function go(view) {
    state.view = view;
    render();
    // Scroll to the top only when the worker actually moves to another view.
    // Doing it inside render() yanked the page back up on every background
    // refresh, including the one that fires on every tab-return.
    window.scrollTo(0, 0);
  }

  document.querySelectorAll('.tab').forEach(function (t) {
    t.addEventListener('click', function () { go(t.dataset.view); });
  });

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
  viewEl.addEventListener('change', function (e) {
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

  viewEl.addEventListener('click', function (e) {
    var goEl = e.target.closest('[data-go]');
    if (goEl) { go(goEl.dataset.go); return; }

    if (e.target.closest('[data-retry-earnings]')) {
      state.earningsError = null;
      render();                                  // show the skeleton again
      loadEarnings().then(render);
      return;
    }

    if (e.target.closest('[data-theme-toggle]')) {
      applyTheme(currentTheme() === 'dark' ? 'light' : 'dark');
      render();
      return;
    }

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

    if (e.target.closest('#photoBtn')) { photoInput.click(); return; }

    // Tapping a home card opens the Jobs view where its actions live.
    var open = e.target.closest('[data-open]');
    if (open && !e.target.closest('[data-action]')) { go('jobs'); return; }

    var btn = e.target.closest('button[data-action]');
    if (!btn) return;
    handleAction(btn);
  });

  function handleAction(btn) {
    var id = btn.dataset.id;
    var action = btn.dataset.action;

    if (action === 'scan') { scanQr(id); return; }

    if (action === 'thread') {
      state.threadOpen = id;
      render();
      // Fetched on open, and re-fetched each time: the point of opening it is
      // to see what is there now.
      loadThread(id).then(render);
      return;
    }
    if (action === 'thread-close') { state.threadOpen = null; render(); return; }

    if (action === 'send-message') {
      var box = viewEl.querySelector('[data-thread-input="' + cssEscape(id) + '"]');
      var body = String((box && box.value) || '').trim();
      if (!body) { setJobMsg(id, 'Type a message first.', 'error'); return; }
      state.sending = true;
      btn.disabled = true;
      api('/api/worker/jobs/' + encodeURIComponent(id) + '/messages', 'POST', { body: body })
        .then(function () {
          // Cleared only on success — losing what someone typed because the
          // network blinked is unforgivable on a message.
          if (box) box.value = '';
          return loadThread(id);
        })
        .then(function () { state.sending = false; render(); })
        .catch(function (err) {
          state.sending = false;
          render();
          setJobMsg(id, err.message, 'error');
        });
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
      var amtInput = viewEl.querySelector('[data-amount="' + cssEscape(id) + '"]');
      var raw = String((amtInput && amtInput.value) || '').trim();
      var amount = Number(raw);
      // An empty box is Number('') === 0, so "greater than zero" is the check
      // that matters: without it a mis-tap completes the job at zero naira and
      // the client is billed nothing.
      if (!raw || !isFinite(amount) || amount <= 0) {
        setJobMsg(id, 'Enter the agreed amount.', 'error');
        return;
      }
      if (amount > 100000000) { setJobMsg(id, 'That amount looks too large.', 'error'); return; }
      sheet({
        title: 'Complete this job?',
        text: 'The client will be asked to pay ' + naira(amount) + '. This cannot be undone.',
        confirm: 'Yes, job done',
      }).then(function (ok) {
        if (ok === null) return;
        run(btn, id, api('/api/worker/jobs/' + encodeURIComponent(id) + '/complete', 'POST', { amount: amount }));
      });
      return;
    }

    var paths = {
      accept: '/accept', 'on-my-way': '/on-my-way', arrived: '/arrived',
    };
    if (!paths[action]) return;
    run(btn, id, api('/api/worker/jobs/' + encodeURIComponent(id) + paths[action], 'PATCH'));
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
    return Promise.all([loadJobs(), loadEarnings(), loadWorker().catch(function () {})])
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
  loadWorker()
    .then(function () {
      render();                               // paint as soon as we know who they are
      return Promise.all([loadJobs(), loadEarnings(), loadConfig()]);
    })
    .then(render)
    .catch(function () { signOutLocal(); });

  // Coming back to the tab after a while: refresh quietly so a job assigned in
  // the meantime is already there.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && state.worker) refresh().catch(function () {});
  });
})();
