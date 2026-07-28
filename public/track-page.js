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
      '</div>';
    result.hidden = false;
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
