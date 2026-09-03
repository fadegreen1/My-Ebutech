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
      arrivalSection(data) +
      paymentSection(data) +
      ratingSection(data) +
      cancelSection(data);
    result.hidden = false;
    wireRating(data);
    wireArrival(data);
    wireCancel(data);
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
