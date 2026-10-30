/* Public booking-status tracker.
 * Looks up a booking by its reference code and renders a status timeline.
 * Reads ?code= from the URL for one-tap tracking from the confirmation email. */
(function () {
  var form = document.getElementById('trackForm');
  if (!form) return;

  var input = document.getElementById('trackInput');
  var btn = document.getElementById('trackBtn');
  var msg = document.getElementById('trackMsg');
  var result = document.getElementById('trackResult');

  var STEPS = [
    { key: 'received', label: 'Request received', desc: 'We have your booking and are reviewing it.' },
    { key: 'matched', label: 'Professional matched', desc: 'A verified pro has been assigned to your job.' },
    { key: 'onsite', label: 'On the way & on site', desc: 'Your professional is heading over and doing the work.' },
    { key: 'completed', label: 'Job completed', desc: 'The work is done and backed by our support.' },
  ];

  // Map the granular lifecycle stage (falling back to coarse status) to how far
  // along the 4-step timeline it is, plus a live label for the current activity.
  function progressFor(data) {
    var stage = data.stage || data.status;
    switch (stage) {
      case 'requested':
      case 'pending': return { index: 0, live: 'Reviewing your request' };
      case 'assigned': return { index: 1, live: 'A professional has been assigned' };
      // The one stage where the client is waiting and watching, so it is the
      // one stage that earns a second line. `travel.line` is written by the
      // server (utils/travelEstimate.js) so the tracker, the account, the app
      // and the email cannot drift into four different answers — and so this
      // page never turns a straight-line distance into a time.
      case 'en_route': return {
        index: 2,
        live: 'Your professional is on the way',
        sub: (data.travel && data.travel.line) || '',
        since: data.travel && data.travel.startedAt,
      };
      case 'arrived': return { index: 2, live: 'Arrived — confirming with your code' };
      case 'in_progress':
      case 'in-progress': return { index: 2, live: 'Work in progress' };
      case 'completed':
      case 'awaiting_payment':
      case 'paid':
      case 'closed': return { index: 3, live: 'Job completed' };
      case 'cancelled': return { index: -1, live: '', cancelled: true };
      default: return { index: 0, live: '' };
    }
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /** "09:12" in the reader's own timezone — a worker in Lagos, a client abroad. */
  function clockOf(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch (e) { return ''; }
  }

  function fmtDate(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleDateString('en-NG', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
    } catch (e) { return ''; }
  }

  function setMsg(text, type) {
    msg.textContent = text || '';
    msg.className = 'track-msg' + (type ? ' is-' + type : '');
  }

  function render(data) {
    var prog = progressFor(data);
    var statusLabel = {
      pending: 'Pending', 'in-progress': 'In progress', completed: 'Completed', cancelled: 'Cancelled',
    }[data.status] || data.status;

    var stepsHtml = STEPS.map(function (step, i) {
      var state = prog.cancelled ? 'muted' : (i < prog.index ? 'done' : (i === prog.index ? 'current' : 'todo'));
      return (
        '<li class="track-step is-' + state + '">' +
          '<span class="track-step-dot">' + (state === 'done' ? '✓' : (i + 1)) + '</span>' +
          '<div class="track-step-body">' +
            '<span class="track-step-label">' + esc(step.label) + '</span>' +
            '<span class="track-step-desc">' + esc(step.desc) + '</span>' +
          '</div>' +
        '</li>'
      );
    }).join('');

    var workerHtml = '';
    if (data.assignedWorker && data.assignedWorker.name) {
      var w = data.assignedWorker;
      // A face and a rating do more for trust than any amount of copy, so this
      // leads with them. Falls back to initials when no photo is set.
      var initials = String(w.name).trim().split(/\s+/).slice(0, 2)
        .map(function (p) { return p.charAt(0).toUpperCase(); }).join('');
      var avatar = w.photoUrl
        ? '<img class="track-worker-photo" src="' + esc(w.photoUrl) + '" alt="" loading="lazy" ' +
          'onerror="this.outerHTML=\'<span class=&quot;track-worker-initials&quot;>' + esc(initials) + '</span>\'" />'
        : '<span class="track-worker-initials">' + esc(initials) + '</span>';
      var ratingHtml = (w.rating && w.rating.count)
        ? '<span class="track-worker-rating">★ ' + Number(w.rating.avg).toFixed(1) +
          ' <span>(' + Number(w.rating.count) + ')</span></span>'
        : '<span class="track-worker-rating is-new">Newly verified</span>';

      workerHtml =
        '<div class="track-worker">' +
          '<span class="track-worker-label">Your assigned professional</span>' +
          '<div class="track-worker-row">' +
            avatar +
            '<div class="track-worker-meta">' +
              '<p class="track-worker-name">' + esc(w.name) + '</p>' +
              '<p class="track-worker-trade">' + esc(w.profession || 'Professional') + '</p>' +
              ratingHtml +
            '</div>' +
          '</div>' +
          (w.verificationCode
            ? '<div class="track-worker-verify">' +
                '<span>Ask them to confirm this ID before they start</span>' +
                '<strong>' + esc(w.verificationCode) + '</strong>' +
              '</div>'
            : '') +
          (w.phone ? '<a class="track-worker-call" href="tel:' + esc(w.phone) + '">Call ' + esc(w.phone) + '</a>' : '') +
        '</div>';
    }

    var cancelledBanner = prog.cancelled
      ? '<div class="track-cancelled">This booking was cancelled. If this is a mistake, please contact us.</div>'
      : '';

    result.innerHTML =
      '<div class="track-card">' +
        '<div class="track-card-head">' +
          '<div>' +
            '<span class="track-code">' + esc(data.code) + '</span>' +
            '<h3>' + esc(data.service || data.serviceCategory || 'Your service request') + '</h3>' +
            (data.state ? '<p class="track-loc">' + esc(data.state) + '</p>' : '') +
          '</div>' +
          '<span class="track-badge track-badge-' + esc(data.status) + '">' + esc(statusLabel) + '</span>' +
        '</div>' +
        cancelledBanner +
        (prog.live && !prog.cancelled ? '<p class="track-live">' + esc(prog.live) + '</p>' : '') +
        (prog.sub && !prog.cancelled
          ? '<p class="track-eta">' + esc(prog.sub)
            // The time they set off, next to the estimate. An estimate with no
            // "as of" is how a number goes stale without anyone noticing: half
            // an hour later "about 6 km away" still reads as now.
            + (prog.since ? ' <span class="track-eta-since">· set off ' + esc(clockOf(prog.since)) + '</span>' : '')
            + '</p>'
          : '') +
        '<ul class="track-steps">' + stepsHtml + '</ul>' +
        workerHtml +
        (data.appointmentDate ? '<p class="track-appt">Scheduled for <strong>' + esc(fmtDate(data.appointmentDate)) + '</strong></p>' : '') +
        '<p class="track-updated">Submitted ' + esc(fmtDate(data.createdAt)) + '</p>' +
      '</div>' +
      /* THE ADJUSTMENT FIRST, above everything. It is the only panel on this
         page that blocks the job until it is answered — nobody travels on a
         price the client has not agreed to — so it must not sit below a
         payment panel somebody has to scroll past. */
      adjustmentSection(data) +
      arrivalSection(data) +
      estimateSection(data) +
      paymentSection(data) +
      requestsSection(data) +
      ratingSection(data) +
      reportSection(data) +
      cancelSection(data);
    result.hidden = false;
    wireRating(data);
    wireArrival(data);
    wireCancel(data);
    wireAdjustment(data);
    wireReport(data);
  }

  /* ── Arrival code ────────────────────────────────────────────────────────
     The worker is at the door and the client needs the 6-digit code. It is
     NOT part of the tracker payload on purpose: the assigned worker is given
     the tracking code, so a code on this response would let them validate
     their own arrival with nobody present. Fetching it requires confirming the
     email/phone on the booking, which the worker does not have. */
  function arrivalSection(data) {
    if (data.stage !== 'arrived') return '';
    return '<div class="track-card track-arrival" id="arrivalBox">' +
      '<span class="track-arrival-label">Your professional has arrived</span>' +
      '<p class="track-arrival-copy">Give them your 6-digit code so they can confirm they are the professional EBUTECH sent. ' +
      '<strong>Only give it to the person at your door.</strong></p>' +
      '<div class="track-arrival-form">' +
        '<input type="email" id="arrivalEmail" placeholder="Email on your booking" autocomplete="email" />' +
        '<button type="button" class="btn btn-primary" id="arrivalBtn">Show my code</button>' +
      '</div>' +
      '<p class="track-arrival-msg" id="arrivalMsg"></p>' +
      '<div class="track-arrival-code" id="arrivalCode" hidden></div>' +
    '</div>';
  }

  function wireArrival(data) {
    var btn = document.getElementById('arrivalBtn');
    if (!btn) return;
    btn.addEventListener('click', function () {
      var emailEl = document.getElementById('arrivalEmail');
      var out = document.getElementById('arrivalCode');
      var m = document.getElementById('arrivalMsg');
      var email = (emailEl.value || '').trim();
      if (!email) { m.textContent = 'Enter the email or phone number you booked with.'; m.className = 'track-arrival-msg error'; return; }
      btn.disabled = true;
      m.textContent = 'Checking…'; m.className = 'track-arrival-msg';

      fetch('/api/contact/track/' + encodeURIComponent(data.code) + '/arrival-code', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email }),
      })
        .then(function (r) { return r.json().then(function (b) { return { ok: r.ok, b: b }; }); })
        .then(function (res) {
          if (!res.ok) {
            m.textContent = (res.b && res.b.message) || 'We could not show your code.';
            m.className = 'track-arrival-msg error';
            btn.disabled = false;
            return;
          }
          m.textContent = '';
          out.textContent = res.b.data.code;
          out.hidden = false;
          document.querySelector('.track-arrival-form').hidden = true;
        })
        .catch(function () {
          m.textContent = 'Network error. Please try again.';
          m.className = 'track-arrival-msg error';
          btn.disabled = false;
        });
    });
  }

  /* ── Cancel ──────────────────────────────────────────────────────────────
     Identity-checked for the same reason as the arrival code: the assigned
     worker knows the tracking code and must not be able to cancel their own
     job. Only offered before work has started. */
  function cancelSection(data) {
    var cancellable = ['requested', 'assigned', 'en_route', 'arrived'].indexOf(data.stage) !== -1;
    if (!cancellable) return '';
    return '<div class="track-cancel-wrap">' +
      '<button type="button" class="track-cancel-link" id="cancelToggle">Cancel this booking</button>' +
      '<div class="track-cancel-box" id="cancelBox" hidden>' +
        '<p>Cancelling is free before work begins. Confirm the email on your booking:</p>' +
        '<input type="email" id="cancelEmail" placeholder="Email on your booking" autocomplete="email" />' +
        '<input type="text" id="cancelReason" placeholder="Reason (optional)" maxlength="200" />' +
        '<div class="track-cancel-actions">' +
          '<button type="button" class="btn btn-ghost" id="cancelBack">Keep booking</button>' +
          '<button type="button" class="btn btn-danger" id="cancelGo">Cancel booking</button>' +
        '</div>' +
        '<p class="track-cancel-msg" id="cancelMsg"></p>' +
      '</div>' +
    '</div>';
  }

  function wireCancel(data) {
    var toggle = document.getElementById('cancelToggle');
    if (!toggle) return;
    var box = document.getElementById('cancelBox');
    toggle.addEventListener('click', function () { box.hidden = false; toggle.hidden = true; });
    document.getElementById('cancelBack').addEventListener('click', function () { box.hidden = true; toggle.hidden = false; });

    document.getElementById('cancelGo').addEventListener('click', function () {
      var m = document.getElementById('cancelMsg');
      var email = (document.getElementById('cancelEmail').value || '').trim();
      var reason = (document.getElementById('cancelReason').value || '').trim();
      if (!email) { m.textContent = 'Enter the email or phone number you booked with.'; m.className = 'track-cancel-msg error'; return; }
      if (!window.confirm('Cancel booking ' + data.code + '?')) return;

      var go = document.getElementById('cancelGo');
      go.disabled = true;
      m.textContent = 'Cancelling…'; m.className = 'track-cancel-msg';

      fetch('/api/contact/track/' + encodeURIComponent(data.code) + '/cancel', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email, reason: reason }),
      })
        .then(function (r) { return r.json().then(function (b) { return { ok: r.ok, b: b }; }); })
        .then(function (res) {
          if (!res.ok) {
            m.textContent = (res.b && res.b.message) || 'We could not cancel this booking.';
            m.className = 'track-cancel-msg error';
            go.disabled = false;
            return;
          }
          lookup(data.code); // re-render in the cancelled state
        })
        .catch(function () {
          m.textContent = 'Network error. Please try again.';
          m.className = 'track-cancel-msg error';
          go.disabled = false;
        });
    });
  }

  function naira(n) { return '₦' + Number(n || 0).toLocaleString('en-NG'); }


  /* ── WHAT EBUTECH SAID THIS WOULD COST ───────────────────────────────────
     Here from the moment the booking exists, which means it is on screen while
     a professional is being chosen and still there while somebody is on the
     way — the Bolt shape: you know the fare before you accept the driver.

     The SENTENCE is written server-side (utils/estimator.js) and says what the
     figure is and what it is not in one breath. Those two facts arriving
     separately is how an estimate becomes a grievance, so this renders the
     sentence rather than composing one from the numbers. */
  function estimateSection(data) {
    var e = data.estimate;
    if (!e || !e.typical) return '';
    /* Once the real bill exists there is no reason to keep showing a guess
       beside it — two figures on one screen is a client working out which one
       they owe. */
    if (data.payment && (data.payment.status === 'paid' || data.payment.status === 'pending')) return '';
    return '<div class="track-card track-est">' +
      '<div class="track-est-head">' +
        '<span class="track-est-label">EBUTECH estimate</span>' +
        '<span class="track-est-amt">' + naira(e.typical) + '</span>' +
      '</div>' +
      (e.min && e.max && e.min !== e.max
        ? '<p class="track-est-range">usually ' + naira(e.min) + ' – ' + naira(e.max) + '</p>'
        : '') +
      '<p class="track-est-note">' + esc(e.sentence || '') + '</p>' +
    '</div>';
  }

  /* ── THE WORKER HAS ASKED ABOUT THE PRICE ────────────────────────────────
     The one thing on this page that BLOCKS the job until the client answers:
     nobody travels on an adjusted price they have not agreed to. So it sits
     above everything else and leads with the reason, because the reason is the
     whole of what is being decided on — a panel showing only a figure asks
     somebody to agree to nothing. */
  function adjustmentSection(data) {
    var a = data.priceAdjustment;
    if (!a || a.status !== 'proposed') return '';
    return '<div class="track-card track-adj" id="adjBox">' +
      '<span class="track-adj-label">Your answer is needed</span>' +
      '<h4 class="track-adj-title">' +
        esc((data.assignedWorker && data.assignedWorker.name
          ? data.assignedWorker.name.split(' ')[0]
          : 'Your professional')) +
        ' has asked to add ' + naira(a.amount) + '</h4>' +
      '<p class="track-adj-why">' + esc(a.reason || '') + '</p>' +
      '<p class="track-adj-note">Nobody is travelling until you answer, and you can say no — ' +
        'the original price stands if you do. ' + naira(a.cap || 10000) + ' is the most a ' +
        'professional can ever add, and they can only ask once.</p>' +
      '<label class="track-adj-mail" for="adjEmail">Confirm the email on this booking</label>' +
      '<input class="form-input" id="adjEmail" type="email" inputmode="email" ' +
        'autocomplete="email" placeholder="you@example.com" />' +
      '<div class="track-adj-acts">' +
        '<button class="btn btn-primary" id="adjYes">Accept ' + naira(a.amount) + '</button>' +
        '<button class="btn btn-ghost" id="adjNo">No thanks</button>' +
      '</div>' +
      '<p class="track-adj-msg" id="adjMsg" role="status"></p>' +
    '</div>';
  }

  /* ── MONEY THE PROFESSIONAL HAS ASKED FOR ────────────────────────────────
     The itemised list is the point of this whole panel. "Pay ₦180,000" is a
     demand a client cannot evaluate; "1 × 200Ah battery, 1 × 1.5kVA inverter,
     4 × mounting rails" is something they can check against a shop price,
     question on the spot, and recognise later on a receipt.

     `pending_admin` rows are shown too. A worker who has told the client "I
     have sent it" and a client who sees nothing is the worst version of this,
     so the panel says EBUTECH is checking it rather than showing nothing. */
  function requestsSection(data) {
    var list = (data.paymentRequests || []).filter(function (r) {
      return r.status !== 'cancelled' && r.status !== 'rejected';
    });
    if (!list.length) return '';

    var STATE = {
      pending_admin: ['EBUTECH is checking this', 'is-wait'],
      awaiting_payment: ['To pay', 'is-due'],
      paid: ['Paid', 'is-ok'],
    };

    return '<div class="track-card track-reqs">' +
      '<div class="pay-head"><span class="pay-head-label">Payments on this job</span></div>' +
      list.map(function (r) {
        var st = STATE[r.status] || [r.status, ''];
        return '<div class="treq">' +
          '<div class="treq-top">' +
            '<span class="treq-what">' + esc(r.label || r.purpose) + '</span>' +
            '<span class="treq-amt">' + naira(r.amount) + '</span>' +
          '</div>' +
          '<span class="treq-st ' + st[1] + '">' + esc(st[0]) + '</span>' +
          ((r.items || []).length
            ? '<ul class="treq-items">' + r.items.map(function (i) {
              return '<li><span>' + (Number(i.qty) > 1 ? esc(String(i.qty)) + ' × ' : '') +
                esc(i.name) + '</span>' +
                (Number(i.amount) > 0 ? '<span>' + naira(i.amount) + '</span>' : '') + '</li>';
            }).join('') + '</ul>'
            : '') +
          (r.reason ? '<p class="treq-why">' + esc(r.reason) + '</p>' : '') +
          (r.blocksWork && r.status !== 'paid'
            ? '<p class="treq-note">Work starts as soon as this is paid.</p>' : '') +
          (r.status === 'awaiting_payment' && r.checkoutUrl
            ? '<a class="btn btn-primary pay-btn" href="' + esc(r.checkoutUrl) + '">Pay ' +
              naira(r.amount) + '</a>'
            : '') +
          // Paystack off: this request's own reference, to EBUTECH's account.
          (r.status === 'awaiting_payment' && r.manual ? manualAcct(r.manual, r.amount) : '') +
        '</div>';
      }).join('') +
      /* Once per panel rather than once per request: the warning has to be
         read, and five copies of it is five things nobody reads. */
      '<p class="pay-warn">These are collected by EBUTECH. Never pay a worker or a personal ' +
        'account directly, and if anyone asks you to, tell us.</p>' +
    '</div>';
  }

  /* ── TELLING EBUTECH SOMETHING WENT WRONG ────────────────────────────────
     A worker could report seven kinds of problem; a client could report none,
     and their only route was a phone number at the bottom of an email — which
     puts the complaint in a call log and nowhere near the booking.

     Collapsed by default. It is not an invitation; it is a door that is there
     when somebody needs it, and a complaint form open on a screen somebody is
     happy with reads as EBUTECH expecting trouble. */
  function reportSection(data) {
    var answered = (data.reports || []).filter(function (r) { return r.status !== 'open'; });
    var open = (data.reports || []).filter(function (r) { return r.status === 'open'; });

    var answers = answered.map(function (r) {
      return '<div class="trep-ans">' +
        '<span class="trep-ans-h">' + esc(r.label || r.kind) + '</span>' +
        (r.answer ? '<p>' + esc(r.answer) + '</p>' : '') +
        (r.refundAmount
          ? '<p class="trep-ans-money">Refund agreed: <strong>' + naira(r.refundAmount) +
            '</strong>. It goes back to the account you paid from, usually within 3–5 working ' +
            'days. We will never ask you for your bank details.</p>'
          : '') +
      '</div>';
    }).join('');

    var pending = open.length
      ? '<p class="trep-open">EBUTECH is looking at what you reported. We will email you.</p>'
      : '';

    return '<div class="track-card track-report">' +
      answers + pending +
      '<details class="trep">' +
        '<summary>Something wrong with this job?</summary>' +
        '<div class="trep-body">' +
          '<label for="repKind">What happened?</label>' +
          '<select class="form-input" id="repKind"><option value="">Choose one</option></select>' +
          '<label for="repNote">Tell us about it</label>' +
          '<textarea class="form-input" id="repNote" rows="4" ' +
            'placeholder="A sentence or two is enough."></textarea>' +
          '<div class="trep-amt-wrap" id="repAmtWrap" hidden>' +
            '<label for="repAmt">How much was wrong? (optional)</label>' +
            '<input class="form-input" id="repAmt" type="text" inputmode="numeric" ' +
              'placeholder="₦" />' +
          '</div>' +
          '<label for="repEmail">Confirm the email on this booking</label>' +
          '<input class="form-input" id="repEmail" type="email" inputmode="email" ' +
            'autocomplete="email" placeholder="you@example.com" />' +
          '<button class="btn btn-primary" id="repSend">Send to EBUTECH</button>' +
          '<p class="trep-note">A person reads every one of these. Where money is involved we ' +
            'look at the job and what was charged on it, and we email you what we find — ' +
            'refunds are never automatic.</p>' +
          '<p class="trep-msg" id="repMsg" role="status"></p>' +
        '</div>' +
      '</details>' +
    '</div>';
  }

  /** The client's answer to a capped adjustment. */
  function wireAdjustment(data) {
    var box = document.getElementById('adjBox');
    if (!box) return;
    var msg = document.getElementById('adjMsg');

    function answer(accept) {
      var email = (document.getElementById('adjEmail') || {}).value || '';
      if (!email.trim()) {
        msg.textContent = 'Please enter the email address this booking was made with.';
        msg.className = 'track-adj-msg is-bad';
        return;
      }
      msg.textContent = 'Sending…';
      msg.className = 'track-adj-msg';
      fetch('/api/contact/track/' + encodeURIComponent(data.code) + '/adjustment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accept: accept, email: email.trim() }),
      }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (res) {
          if (!res.ok) {
            msg.textContent = (res.j && res.j.message) || 'Could not send that.';
            msg.className = 'track-adj-msg is-bad';
            return;
          }
          msg.textContent = (res.j && res.j.message) || 'Thank you.';
          msg.className = 'track-adj-msg is-ok';
          /* Refetch, so the panel goes and the worker's state is current —
             leaving an answered question on screen reads as nothing having
             happened. */
          setTimeout(function () { if (typeof lookup === 'function') lookup(data.code); }, 900);
        })
        .catch(function () {
          msg.textContent = 'Could not reach EBUTECH. Please try again.';
          msg.className = 'track-adj-msg is-bad';
        });
    }

    var yes = document.getElementById('adjYes');
    var no = document.getElementById('adjNo');
    if (yes) yes.addEventListener('click', function () { answer(true); });
    if (no) no.addEventListener('click', function () { answer(false); });
  }

  /** Reporting a problem. The kinds come from the server — the stage and
   *  whether anything has been paid decide what applies. */
  function wireReport(data) {
    var send = document.getElementById('repSend');
    var kindSel = document.getElementById('repKind');
    if (!send || !kindSel) return;
    var msg = document.getElementById('repMsg');
    var amtWrap = document.getElementById('repAmtWrap');
    var loaded = false;

    function loadKinds() {
      if (loaded) return;
      loaded = true;
      fetch('/api/contact/track/' + encodeURIComponent(data.code) + '/report-kinds')
        .then(function (r) { return r.json(); })
        .then(function (j) {
          var kinds = (j && j.data && j.data.kinds) || [];
          kinds.forEach(function (k) {
            var o = document.createElement('option');
            o.value = k.kind;
            o.textContent = k.label;
            o.dataset.needsAmount = k.needsAmount ? '1' : '';
            o.dataset.hint = k.hint || '';
            o.disabled = !!k.alreadyOpen;
            kindSel.appendChild(o);
          });
        })
        .catch(function () { /* the select stays with its placeholder */ });
    }

    /* Loaded when the panel is OPENED, not on every page render: most clients
       never open it, and this is one request per booking view otherwise. */
    var det = send.closest('details');
    if (det) det.addEventListener('toggle', function () { if (det.open) loadKinds(); });

    kindSel.addEventListener('change', function () {
      var opt = kindSel.selectedOptions && kindSel.selectedOptions[0];
      if (amtWrap) amtWrap.hidden = !(opt && opt.dataset.needsAmount);
      var note = document.querySelector('#repNote');
      if (note && opt && opt.dataset.hint) note.placeholder = opt.dataset.hint;
    });

    send.addEventListener('click', function () {
      var kind = kindSel.value;
      var note = (document.getElementById('repNote') || {}).value || '';
      var email = (document.getElementById('repEmail') || {}).value || '';
      var amt = (document.getElementById('repAmt') || {}).value || '';
      if (!kind) { msg.textContent = 'Please choose what happened.'; msg.className = 'trep-msg is-bad'; return; }
      if (note.trim().length < 10) {
        msg.textContent = 'Please tell us a little more — a sentence or two.';
        msg.className = 'trep-msg is-bad';
        return;
      }
      if (!email.trim()) {
        msg.textContent = 'Please enter the email address this booking was made with.';
        msg.className = 'trep-msg is-bad';
        return;
      }
      msg.textContent = 'Sending…';
      msg.className = 'trep-msg';
      fetch('/api/contact/track/' + encodeURIComponent(data.code) + '/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: kind, note: note.trim(), email: email.trim(),
          amount: amt ? amt.replace(/[^\d]/g, '') : undefined,
        }),
      }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (res) {
          msg.textContent = (res.j && res.j.message) || (res.ok ? 'Thank you.' : 'Could not send that.');
          msg.className = 'trep-msg ' + (res.ok ? 'is-ok' : 'is-bad');
          if (res.ok) {
            send.disabled = true;
            document.getElementById('repNote').value = '';
          }
        })
        .catch(function () {
          msg.textContent = 'Could not reach EBUTECH. Please try again.';
          msg.className = 'trep-msg is-bad';
        });
    });
  }

  function paymentSection(data) {
    var p = data.payment;
    if (!p) return '';
    if (p.status === 'paid') {
      return '<div class="track-card track-paid"><span class="track-paid-check">✓</span>' +
             '<div><strong>Payment received</strong><p>' + naira(p.amount) + ' — thank you for choosing EBUTECH.</p>' +
             '<a class="track-receipt-link" href="/receipt?code=' + encodeURIComponent(data.code) + '">View receipt</a>' +
             '</div></div>';
    }
    if (p.status !== 'pending') return '';
    /* PAYSTACK SWITCHED OFF (utils/paymentMode.js): EBUTECH's own account,
       the booking code to write as the description, and the name the transfer
       must come from. Staff confirm it by hand (utils/payments/manual.js). */
    if (p.method === 'manual' || p.manual) {
      var mp = p.manualPayment;
      var said = mp && mp.status === 'processing'
        ? '<p class="pay-note"><strong>EBUTECH is checking your transfer.</strong> This page shows the payment as received once staff confirm it.</p>'
        : mp && mp.status === 'review_required'
          ? '<p class="pay-note"><strong>Your transfer is being checked.</strong> It did not match the bill or the name, and EBUTECH will contact you. Nothing is lost.</p>'
          : '';
      return '<div class="track-card track-pay">' + availableAmount(p) + said +
        (p.manual ? manualAcct(p.manual, p.amount) : '') +
        '<p class="pay-warn">Pay only this amount, only to the EBUTECH account above. Never pay a worker or a personal account directly.</p>' +
      '</div>';
    }
    var acct = '';
    if (p.virtualAccount && p.virtualAccount.accountNumber) {
      var v = p.virtualAccount;
      acct =
        '<div class="pay-acct">' +
          '<div class="pay-acct-label">Bank transfer to</div>' +
          '<div class="pay-acct-row"><span>Bank</span><strong>' + esc(v.bank || '—') + '</strong></div>' +
          '<div class="pay-acct-row"><span>Account number</span><strong class="pay-acct-num">' + esc(v.accountNumber) + '</strong></div>' +
          '<div class="pay-acct-row"><span>Account name</span><strong>' + esc(v.accountName || 'EBUTECH') + '</strong></div>' +
        '</div>';
    }
    return '<div class="track-card track-pay">' +
availableAmount(p) +
      acct +
      // The same words as the account's button (`payDetails` in
      // account-page.js). It is the same action against the same Paystack
      // page, and a client who sees one surface today and the other tomorrow
      // should not have to work out whether they are the same thing.
      (p.checkoutUrl ? '<a class="btn btn-primary pay-btn" href="' + esc(p.checkoutUrl) + '">Make payment</a>' +
        '<p class="pay-note">Card, transfer, USSD or bank — choose on the next screen.</p>' : '') +
      '<p class="pay-warn">Pay only this amount, only to the EBUTECH account or secure link above. Never pay a worker or a personal account directly.</p>' +
    '</div>';
  }

  /** EBUTECH's company account and the two rules, while Paystack is off. */
  function manualAcct(m, amount) {
    if (!m || !m.accountNumber) return '';
    return '<div class="pay-acct">' +
        '<div class="pay-acct-label">Bank transfer to EBUTECH</div>' +
        '<div class="pay-acct-row"><span>Bank</span><strong>' + esc(m.bankName) + '</strong></div>' +
        '<div class="pay-acct-row"><span>Account number</span><strong class="pay-acct-num">' + esc(m.accountNumber) + '</strong></div>' +
        '<div class="pay-acct-row"><span>Account name</span><strong>' + esc(m.accountName) + '</strong></div>' +
        '<div class="pay-acct-row"><span>Write as the description</span><strong class="pay-acct-num">' + esc(m.narration) + '</strong></div>' +
        (m.payerName ? '<div class="pay-acct-row"><span>Send it from an account named</span><strong>' + esc(m.payerName) + '</strong></div>' : '') +
      '</div>' +
      '<p class="pay-note">Send exactly ' + naira(amount) + ' in one transfer, from a bank account in your own name. ' +
        'EBUTECH staff confirm it by hand, and only when the amount and the name match: anything else is returned to you.</p>';
  }

  function availableAmount(p) {
    return '<div class="pay-head"><span class="pay-head-label">Amount to pay</span>' +
           '<span class="pay-amount">' + naira(p.amount) + '</span></div>';
  }

  function starRow(n) {
    var out = '';
    for (var i = 1; i <= 5; i++) out += '<span class="rstar' + (i <= n ? ' on' : '') + '">★</span>';
    return out;
  }

  function ratingSection(data) {
    if (data.rated) {
      return '<div class="track-card track-rated"><span class="track-rated-stars">' + starRow(data.reviewStars || 0) + '</span>' +
             '<p>Thanks for rating this job.</p></div>';
    }
    if (!data.rateable) return '';
    return '' +
      '<div class="track-card track-rate" id="rateCard">' +
        '<h3>Rate your professional</h3>' +
        '<p class="track-rate-sub">Your feedback keeps quality high and rewards our best workers.</p>' +
        '<div class="rate-stars" id="rateStars" role="radiogroup" aria-label="Star rating">' +
          [1,2,3,4,5].map(function (i) { return '<button type="button" class="rate-star" data-star="' + i + '" aria-label="' + i + ' stars">★</button>'; }).join('') +
        '</div>' +
        '<div class="rate-q"><span>Did they complete the job?</span>' +
          '<label><input type="radio" name="completed" value="true"> Yes</label>' +
          '<label><input type="radio" name="completed" value="false"> No</label>' +
        '</div>' +
        '<div class="rate-q"><span>Were you satisfied?</span>' +
          '<label><input type="radio" name="satisfied" value="true"> Yes</label>' +
          '<label><input type="radio" name="satisfied" value="false"> No</label>' +
        '</div>' +
        '<label class="rate-flag"><input type="checkbox" id="flagPay"> They asked me to pay into a personal account</label>' +
        '<label class="rate-flag"><input type="checkbox" id="flagPolite"> They were not polite</label>' +
        '<textarea id="rateComment" class="form-input" rows="3" maxlength="1000" placeholder="Anything else? (optional)"></textarea>' +
        '<button type="button" class="btn btn-primary" id="rateSubmit">Submit rating</button>' +
        '<p class="track-msg" id="rateMsg" role="status" aria-live="polite"></p>' +
      '</div>';
  }

  function wireRating(data) {
    if (data.rated || !data.rateable) return;
    var chosen = 0;
    var starsWrap = document.getElementById('rateStars');
    var submit = document.getElementById('rateSubmit');
    var rmsg = document.getElementById('rateMsg');
    if (!starsWrap || !submit) return;

    starsWrap.addEventListener('click', function (e) {
      var b = e.target.closest('.rate-star');
      if (!b) return;
      chosen = Number(b.dataset.star);
      Array.prototype.forEach.call(starsWrap.children, function (el, idx) {
        el.classList.toggle('on', idx < chosen);
      });
    });

    submit.addEventListener('click', function () {
      if (!chosen) { rmsg.textContent = 'Please tap a star rating.'; rmsg.className = 'track-msg is-error'; return; }
      var pick = function (name) { var el = document.querySelector('input[name="' + name + '"]:checked'); return el ? el.value : undefined; };
      var payload = {
        stars: chosen,
        completedJob: pick('completed'),
        satisfied: pick('satisfied'),
        paymentDiversion: document.getElementById('flagPay').checked,
        impolite: document.getElementById('flagPolite').checked,
        comment: document.getElementById('rateComment').value,
      };
      submit.disabled = true;
      rmsg.textContent = 'Submitting…'; rmsg.className = 'track-msg';
      fetch('/api/contact/track/' + encodeURIComponent(data.code) + '/rate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      })
        .then(function (res) { return res.json().then(function (d) { return { ok: res.ok, d: d }; }); })
        .then(function (r) {
          if (!r.ok) throw new Error((r.d && r.d.message) || 'Could not submit.');
          var card = document.getElementById('rateCard');
          if (card) card.innerHTML = '<div class="track-rated"><span class="track-rated-stars">' + starRow(chosen) + '</span><p>Thank you for your feedback!</p></div>';
        })
        .catch(function (err) { rmsg.textContent = err.message; rmsg.className = 'track-msg is-error'; submit.disabled = false; });
    });
  }

  function lookup(code) {
    code = String(code || '').trim().toUpperCase();
    if (!/^EBU-[A-Z0-9]{6}$/.test(code)) {
      setMsg('Please enter a valid booking code, e.g. EBU-K7M2QP.', 'error');
      result.hidden = true;
      return;
    }
    setMsg('Checking…', '');
    btn.disabled = true;
    result.hidden = true;

    fetch('/api/contact/track/' + encodeURIComponent(code))
      .then(function (res) { return res.text().then(function (t) { return { ok: res.ok, body: t }; }); })
      .then(function (r) {
        var data = null;
        try { data = JSON.parse(r.body); } catch (e) {}
        if (!r.ok || !data || !data.data) {
          throw new Error((data && data.message) || 'We couldn\'t find that booking.');
        }
        setMsg('', '');
        render(data.data);
      })
      .catch(function (err) {
        setMsg(err.message, 'error');
        result.hidden = true;
      })
      .finally(function () { btn.disabled = false; });
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    lookup(input.value);
  });

  // Auto-lookup when arriving from the confirmation email (?code=EBU-XXXXXX).
  var params = new URLSearchParams(window.location.search);
  var pre = params.get('code');
  if (pre) {
    input.value = pre.toUpperCase();
    lookup(pre);
  }
})();
