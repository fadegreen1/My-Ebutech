/* Worker portal — dashboard: list assigned jobs and drive the lifecycle
 * (On my way → Arrived → Validate arrival code → Job completed). */
(function () {
  var TOKEN_KEY = 'ebutech_worker_token';
  var token = null;
  try { token = localStorage.getItem(TOKEN_KEY); } catch (e) {}

  var jobsEl = document.getElementById('jobs');
  // Native QR scanning (Chrome/Android). Where unsupported, workers type the code.
  var hasScanner = ('BarcodeDetector' in window);

  function toLogin() { location.href = '/worker-login.html'; }
  if (!token) return toLogin();

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function naira(n) { return '₦' + Number(n || 0).toLocaleString('en-NG'); }

  function api(path, method, body) {
    return fetch(path, {
      method: method || 'GET',
      headers: Object.assign({ 'Authorization': 'Bearer ' + token }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (res) {
      if (res.status === 401) { toLogin(); throw new Error('Session expired.'); }
      return res.json().then(function (d) { if (!res.ok) throw new Error((d && d.message) || 'Request failed.'); return d; });
    });
  }

  var STAGE_LABEL = {
    assigned: 'New', en_route: 'On the way', arrived: 'Arrived', in_progress: 'In progress',
    completed: 'Completed', awaiting_payment: 'Payment', paid: 'Paid', closed: 'Closed',
  };

  function actionsFor(j) {
    switch (j.stage) {
      case 'assigned':
        // Accepting is a timestamp, not a stage — the job stays 'assigned'
        // either way, so both buttons remain valid until the worker sets off.
        return (j.accepted
                 ? '<p class="hint accepted">✓ You accepted this job.</p>'
                 : '<button class="btn" data-action="accept" data-id="' + j.id + '">Accept this job</button>') +
               '<button class="btn" data-action="on-my-way" data-id="' + j.id + '">I\'m on my way →</button>' +
               '<button class="btn ghost" data-action="decline" data-id="' + j.id + '">Can\'t take this job</button>' +
               '<p class="hint">Tap when you set off. Please do this quickly, or the job may be reassigned.</p>';
      case 'en_route':
        return '<button class="btn" data-action="arrived" data-id="' + j.id + '">I\'ve arrived at the location</button>' +
               '<p class="hint">The client will get a 6-digit code to confirm it\'s really you.</p>';
      case 'arrived':
        return (hasScanner ? '<button class="btn secondary" data-action="scan" data-id="' + j.id + '">📷 Scan client\'s QR code</button>' : '') +
               '<div class="inline">' +
                 '<input type="text" inputmode="numeric" maxlength="6" placeholder="Enter client\'s 6-digit code" data-code="' + j.id + '" />' +
                 '<button class="btn" data-action="validate" data-id="' + j.id + '">Validate</button>' +
               '</div>' +
               '<p class="hint">Scan the QR in the client\'s message, or ask them for the 6-digit code, then validate before starting.</p>';
      case 'in_progress':
        return (j.arrivalValidated ? '<span class="validated">✓ Arrival validated — work started</span>' : '') +
               '<div class="inline">' +
                 '<input type="number" min="0" placeholder="Agreed amount (₦)" data-amount="' + j.id + '" />' +
                 '<button class="btn" data-action="complete" data-id="' + j.id + '">Job done</button>' +
               '</div>' +
               '<p class="hint">Enter the agreed amount. EBUTECH sends the client the payment link — never collect cash to your own account.</p>';
      default:
        return '<span class="validated">✓ Completed' + (j.quotedAmount ? ' · ' + naira(j.quotedAmount) : '') + '</span>' +
               '<p class="hint">Payment is being handled by EBUTECH.</p>';
    }
  }

  function jobCard(j) {
    var stageClass = 'stage-' + j.stage;
    var rows = '';
    rows += '<div class="job-row"><span class="lbl">Client</span><span>' + esc(j.client.name) + '</span></div>';
    if (j.client.phone) rows += '<div class="job-row"><span class="lbl">Phone</span><a href="tel:' + esc(j.client.phone) + '">' + esc(j.client.phone) + '</a></div>';
    rows += '<div class="job-row"><span class="lbl">Address</span><span>' + esc(j.address) + (j.state ? ', ' + esc(j.state) : '') + '</span></div>';
    if (j.propertyType) rows += '<div class="job-row"><span class="lbl">Property</span><span>' + esc(j.propertyType) + '</span></div>';
    if (j.message) rows += '<div class="job-row"><span class="lbl">Details</span><span>' + esc(j.message) + '</span></div>';

    return '<div class="job" data-job="' + j.id + '">' +
      '<div class="job-head">' +
        '<div><div class="job-service">' + esc(j.service.specific || j.service.category || 'Service') + '</div>' +
        '<div class="job-cat">' + esc(j.service.category || '') + (j.trackingCode ? ' · ' + esc(j.trackingCode) : '') + '</div></div>' +
        '<span class="stage-pill ' + stageClass + '">' + (STAGE_LABEL[j.stage] || j.stage) + '</span>' +
      '</div>' +
      '<div class="job-rows">' + rows + '</div>' +
      '<div class="job-actions">' + actionsFor(j) + '</div>' +
      '<p class="job-msg" data-msg="' + j.id + '"></p>' +
    '</div>';
  }

  function loadJobs() {
    api('/api/worker/jobs').then(function (d) {
      var jobs = d.data || [];
      if (!jobs.length) {
        jobsEl.innerHTML = '<div class="state-msg">No jobs assigned to you yet. You\'ll see new jobs here as soon as they\'re assigned.</div>';
        return;
      }
      jobsEl.innerHTML = jobs.map(jobCard).join('');
    }).catch(function (err) {
      jobsEl.innerHTML = '<div class="state-msg">' + esc(err.message) + '</div>';
    });
  }

  function setJobMsg(id, text, type) {
    var el = document.querySelector('[data-msg="' + id + '"]');
    if (el) { el.textContent = text || ''; el.className = 'job-msg' + (type ? ' ' + type : ''); }
  }

  // Event delegation for all job action buttons.
  jobsEl.addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-action]');
    if (!btn) return;
    var id = btn.dataset.id;
    var action = btn.dataset.action;
    btn.disabled = true;

    var req;
    if (action === 'accept') req = api('/api/worker/jobs/' + id + '/accept', 'PATCH');
    else if (action === 'decline') {
      // Declining hands the job back to EBUTECH and can't be undone from here,
      // so make the worker confirm rather than lose a job to a mis-tap.
      if (!window.confirm('Decline this job?\n\nIt goes back to EBUTECH to be reassigned, and it will disappear from your list.')) {
        btn.disabled = false;
        return;
      }
      var why = (window.prompt('Briefly, why can\'t you take it? (optional)') || '').trim();
      req = api('/api/worker/jobs/' + id + '/decline', 'PATCH', why ? { reason: why } : {});
    }
    else if (action === 'on-my-way') req = api('/api/worker/jobs/' + id + '/on-my-way', 'PATCH');
    else if (action === 'arrived') req = api('/api/worker/jobs/' + id + '/arrived', 'PATCH');
    else if (action === 'validate') {
      var codeInput = document.querySelector('[data-code="' + id + '"]');
      var code = (codeInput && codeInput.value || '').trim();
      if (!/^\d{6}$/.test(code)) { setJobMsg(id, 'Enter the 6-digit code from the client.', 'error'); btn.disabled = false; return; }
      req = api('/api/worker/jobs/' + id + '/validate', 'POST', { code: code });
    } else if (action === 'complete') {
      var amtInput = document.querySelector('[data-amount="' + id + '"]');
      var amount = Number(amtInput && amtInput.value);
      if (!(amount >= 0)) { setJobMsg(id, 'Enter the agreed amount.', 'error'); btn.disabled = false; return; }
      req = api('/api/worker/jobs/' + id + '/complete', 'POST', { amount: amount });
    } else if (action === 'scan') {
      btn.disabled = false;
      scanQr(id);
      return;
    } else { btn.disabled = false; return; }

    req.then(function (d) {
      setJobMsg(id, d.message || 'Done.', 'success');
      setTimeout(loadJobs, 700);
    }).catch(function (err) {
      setJobMsg(id, err.message, 'error');
      btn.disabled = false;
    });
  });

  // Open the camera and scan the client's arrival QR (native BarcodeDetector).
  // On a valid 6-digit QR, fill the code field and auto-validate. Falls back to
  // manual entry if the camera or detector fails.
  function scanQr(id) {
    if (!hasScanner) return;
    var detector = new window.BarcodeDetector({ formats: ['qr_code'] });
    var overlay = document.createElement('div');
    overlay.className = 'scan-overlay';
    overlay.innerHTML = '<video autoplay playsinline muted></video>' +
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
                var inp = document.querySelector('[data-code="' + id + '"]');
                if (inp) inp.value = v;
                stop();
                var vbtn = document.querySelector('button[data-action="validate"][data-id="' + id + '"]');
                if (vbtn) vbtn.click();
                return;
              }
            }
            raf = requestAnimationFrame(loop);
          }).catch(function () { raf = requestAnimationFrame(loop); });
        })();
      })
      .catch(function () { stop(); setJobMsg(id, 'Could not open the camera. Enter the code manually.', 'error'); });
  }

  document.getElementById('logoutBtn').addEventListener('click', function () {
    api('/api/worker/auth/logout', 'POST').catch(function () {}).finally(function () {
      try { localStorage.removeItem(TOKEN_KEY); } catch (e) {}
      toLogin();
    });
  });

  function usd(n) { return '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function fmtDate(iso) { try { return new Date(iso).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' }); } catch (e) { return ''; } }

  function loadEarnings() {
    var el = document.getElementById('earnings');
    if (!el) return;
    api('/api/worker/earnings').then(function (r) {
      var d = r.data || {};
      var processing = (d.payouts || []).filter(function (p) { return p.status === 'processing' || p.status === 'pending'; });
      var procTotal = processing.reduce(function (s, p) { return s + (p.amountUsd || 0); }, 0);
      var stars = d.rating && d.rating.count ? (d.rating.avg.toFixed(1) + '★') : '—';

      var histRows = (d.payouts || []).slice(0, 6).map(function (p) {
        var cls = p.status === 'paid' ? 'eb-paid' : (p.status === 'processing' ? 'eb-processing' : 'eb-pending');
        return '<div class="earn-hist-row"><span>' + esc(fmtDate(p.createdAt)) + ' · ' + p.jobs + ' job' + (p.jobs === 1 ? '' : 's') +
               '</span><span><span class="earn-hist-amt">' + usd(p.amountUsd) + '</span> <span class="earn-hist-badge ' + cls + '">' + esc(p.status) + '</span></span></div>';
      }).join('');

      el.innerHTML =
        '<div class="earn">' +
          '<div class="earn-label">Estimated earnings (unpaid jobs)</div>' +
          '<div class="earn-amount">' + usd(d.estimatedNextPayoutUsd) + '</div>' +
          '<div class="earn-sub">From ' + (d.estimatedFromJobs || 0) + ' completed & paid job' + (d.estimatedFromJobs === 1 ? '' : 's') + ' awaiting payout.</div>' +
          (procTotal > 0 ? '<span class="earn-processing">🎉 ' + usd(procTotal) + ' is being processed</span>' : '') +
          '<div class="earn-stats">' +
            '<div class="earn-stat"><b>' + (d.jobsCompleted || 0) + '</b><span>Jobs done</span></div>' +
            '<div class="earn-stat"><b>' + stars + '</b><span>Rating</span></div>' +
            '<div class="earn-stat"><b>' + (d.lifetimeJobsPaid || 0) + '</b><span>Paid jobs</span></div>' +
          '</div>' +
          (histRows ? '<div class="earn-hist">' + histRows + '</div>' : '') +
          '<p class="earn-note">Payouts are processed periodically and deposited to your account within 2 business days.</p>' +
        '</div>';
    }).catch(function () { /* earnings are non-critical; leave the section empty */ });
  }

  // Boot: greet the worker, then load earnings + jobs.
  api('/api/worker/auth/me').then(function (d) {
    var w = d.data.worker;
    document.getElementById('wName').textContent = w.fullName || 'Worker';
    document.getElementById('wNum').textContent = w.workerNumber || '';
    document.getElementById('helloSub').textContent = (w.profession || 'Professional') + (w.state ? ' · ' + w.state : '');
    loadEarnings();
    loadJobs();
  }).catch(function () { toLogin(); });
})();
