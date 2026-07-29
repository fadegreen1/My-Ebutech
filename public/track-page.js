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
      case 'en_route': return { index: 2, live: 'Your professional is on the way' };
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
      workerHtml =
        '<div class="track-worker">' +
          '<span class="track-worker-label">Your assigned professional</span>' +
          '<p class="track-worker-name">' + esc(w.name) + (w.profession ? ' · ' + esc(w.profession) : '') + '</p>' +
          (w.phone ? '<a class="track-worker-call" href="tel:' + esc(w.phone) + '">' + esc(w.phone) + '</a>' : '') +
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
        '<ul class="track-steps">' + stepsHtml + '</ul>' +
        workerHtml +
        (data.appointmentDate ? '<p class="track-appt">Scheduled for <strong>' + esc(fmtDate(data.appointmentDate)) + '</strong></p>' : '') +
        '<p class="track-updated">Submitted ' + esc(fmtDate(data.createdAt)) + '</p>' +
      '</div>' +
      paymentSection(data) +
      ratingSection(data);
    result.hidden = false;
    wireRating(data);
  }

  function naira(n) { return '₦' + Number(n || 0).toLocaleString('en-NG'); }

  function paymentSection(data) {
    var p = data.payment;
    if (!p) return '';
    if (p.status === 'paid') {
      return '<div class="track-card track-paid"><span class="track-paid-check">✓</span>' +
             '<div><strong>Payment received</strong><p>' + naira(p.amount) + ' — thank you for choosing EBUTECH.</p></div></div>';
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
      (p.checkoutUrl ? '<a class="btn btn-primary pay-btn" href="' + esc(p.checkoutUrl) + '">Pay securely online</a>' : '') +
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
