/* ============================================================
   EBUTECH – Application wizard (/apply)
   Multi-step form: horizontal manual slide, per-step gating
   (Next stays dim and won't advance until the section is valid),
   live selfie capture, and multipart submission.
   ============================================================ */
(function () {
  'use strict';

  var form = document.getElementById('jwForm');
  if (!form) return;

  var API_BASE = '';
  var track = document.getElementById('wizTrack');
  var viewport = document.getElementById('wizViewport');
  var steps = Array.prototype.slice.call(track.querySelectorAll('.wizard-step'));
  var bar = document.getElementById('wizBar');
  var label = document.getElementById('wizLabel');
  var backBtn = document.getElementById('wizBack');
  var nextBtn = document.getElementById('wizNext');
  var submitBtn = document.getElementById('jwSubmit');
  var wizMsg = document.getElementById('wizMsg');
  var msgEl = document.getElementById('jwMsg');
  var current = 0;
  var capturedSelfie = null;

  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  // ── States ─────────────────────────────────────────────────
  var NIGERIA_STATES = ['Abia','Adamawa','Akwa Ibom','Anambra','Bauchi','Bayelsa','Benue','Borno','Cross River','Delta','Ebonyi','Edo','Ekiti','Enugu','FCT - Abuja','Gombe','Imo','Jigawa','Kaduna','Kano','Katsina','Kebbi','Kogi','Kwara','Lagos','Nasarawa','Niger','Ogun','Ondo','Osun','Oyo','Plateau','Rivers','Sokoto','Taraba','Yobe','Zamfara'];
  var stateSel = document.getElementById('jwState');
  NIGERIA_STATES.forEach(function (s) { var o = document.createElement('option'); o.value = s; o.textContent = s; stateSel.appendChild(o); });

  // ── Age auto-calc ──────────────────────────────────────────
  var dob = document.getElementById('jwDob');
  var ageEl = document.getElementById('jwAge');
  dob.addEventListener('change', function () {
    if (!dob.value) { ageEl.value = ''; return; }
    var d = new Date(dob.value), t = new Date(), age = t.getFullYear() - d.getFullYear(), m = t.getMonth() - d.getMonth();
    if (m < 0 || (m === 0 && t.getDate() < d.getDate())) age--;
    ageEl.value = (age >= 0 && age < 120) ? age + ' years' : '';
  });

  // ── Professions ────────────────────────────────────────────
  // Loaded from the server rather than baked into the page. The list used to
  // be thirty hardcoded <option>s, which meant EBUTECH could add a whole
  // service category and still have nobody able to apply to work on it until
  // someone edited this file and redeployed.
  //
  // "Other" is always kept last and always present: if the fetch fails, an
  // applicant can still tell us what they do rather than being stuck on a form
  // that will not let them past.
  var prof = document.getElementById('jwProfession');
  var otherWrap = document.getElementById('jwOtherWrap');

  function fillProfessions(names) {
    var opts = ['<option value="" disabled selected>Select your profession</option>'];
    names.forEach(function (n) {
      if (String(n).toLowerCase() === 'other') return; // added last, once
      opts.push('<option>' + String(n).replace(/[&<>"]/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
      }) + '</option>');
    });
    opts.push('<option>Other</option>');
    prof.innerHTML = opts.join('');
  }

  fetch('/api/professions?forApplication=1', { credentials: 'same-origin' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      var rows = (d && d.data) || [];
      if (!rows.length) throw new Error('empty');
      fillProfessions(rows.map(function (p) { return p.name; }));
    })
    .catch(function () {
      // Never leave the applicant staring at "Loading professions…".
      fillProfessions([]);
    });

  prof.addEventListener('change', function () { otherWrap.classList.toggle('jw-hidden', prof.value !== 'Other'); updateHeight(); refreshNav(); });
  var owns = document.getElementById('jwOwnsTools');
  var toolsWrap = document.getElementById('jwToolsWrap');
  owns.addEventListener('change', function () { toolsWrap.classList.toggle('jw-hidden', owns.value !== 'Yes'); updateHeight(); });

  // ── Live selfie capture ────────────────────────────────────
  var video = document.getElementById('jwVideo');
  var canvas = document.getElementById('jwCanvas');
  var preview = document.getElementById('jwSelfiePreview');
  var startBtn = document.getElementById('jwStartCam');
  var captureBtn = document.getElementById('jwCapture');
  var retakeBtn = document.getElementById('jwRetake');
  var selfieStatus = document.getElementById('jwSelfieStatus');
  var stream = null;
  function setSelfieStatus(t, ok) { selfieStatus.textContent = t; selfieStatus.style.color = ok ? '#1a7340' : ''; }
  function stopStream() { if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; } }
  startBtn.addEventListener('click', function () {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { setSelfieStatus('Camera not supported on this device/browser.', false); return; }
    setSelfieStatus('Requesting camera…');
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 640, height: 480 }, audio: false })
      .then(function (s) { stream = s; video.srcObject = s; video.classList.remove('jw-hidden'); preview.classList.add('jw-hidden'); startBtn.classList.add('jw-hidden'); captureBtn.classList.remove('jw-hidden'); retakeBtn.classList.add('jw-hidden'); setSelfieStatus('Camera ready — position your face and capture.'); })
      .catch(function () { setSelfieStatus('Camera access was blocked. Please allow it and try again.', false); });
  });
  captureBtn.addEventListener('click', function () {
    var w = video.videoWidth || 640, h = video.videoHeight || 480;
    canvas.width = w; canvas.height = h; canvas.getContext('2d').drawImage(video, 0, 0, w, h);
    canvas.toBlob(function (blob) {
      capturedSelfie = blob; preview.src = URL.createObjectURL(blob);
      preview.classList.remove('jw-hidden'); video.classList.add('jw-hidden');
      captureBtn.classList.add('jw-hidden'); retakeBtn.classList.remove('jw-hidden');
      stopStream(); setSelfieStatus('Selfie captured.', true); refreshNav();
    }, 'image/jpeg', 0.9);
  });
  retakeBtn.addEventListener('click', function () { capturedSelfie = null; preview.classList.add('jw-hidden'); refreshNav(); startBtn.click(); });

  // ── Per-step validation ────────────────────────────────────
  function mark(el, bad) { if (el) el.style.borderColor = bad ? '#e53935' : ''; }

  // Returns '' if the step is complete, else a friendly message.
  function stepError(stepEl, markFields) {
    var msg = '';
    function fail(m) { if (!msg) msg = m; }
    // required inputs/selects/files
    stepEl.querySelectorAll('[required]').forEach(function (el) {
      var bad;
      if (el.type === 'file') bad = !(el.files && el.files.length);
      else if (el.type === 'checkbox') bad = !el.checked;
      else bad = !el.value || !el.value.trim();
      if (el.id === 'jwEmail' && el.value && el.value.trim() && !EMAIL_RE.test(el.value.trim())) { bad = true; fail('Please enter a valid email address, e.g. name@example.com'); }
      if (markFields) mark(el, bad);
      if (bad && !msg) fail(el.type === 'file' ? 'Please upload the required file(s) in this step.' : 'Please complete the required fields in this step.');
    });
    // "Other" profession
    if (stepEl.contains(prof) && prof.value === 'Other') {
      var other = document.querySelector('[name="otherProfession"]');
      var bad = !other.value.trim(); if (markFields) mark(other, bad);
      if (bad) fail('Please specify your profession.');
    }
    // Selfie step
    if (stepEl.querySelector('#jwSelfie') && !capturedSelfie) fail('Please take a live selfie to continue.');
    // Declarations step
    if (stepEl.querySelector('#jwCertify')) {
      var c1 = document.getElementById('jwCertify'), c2 = document.getElementById('jwConsent');
      if (!c1.checked || !c2.checked) fail('Please accept both declarations to submit.');
    }
    return msg;
  }

  function updateHeight() {
    // Height animates to the active step so the slide looks clean.
    viewport.style.height = steps[current].offsetHeight + 'px';
  }

  function refreshNav() {
    var isLast = current === steps.length - 1;
    var err = stepError(steps[current], false);
    var locked = err !== '';
    backBtn.style.visibility = current === 0 ? 'hidden' : 'visible';
    nextBtn.style.display = isLast ? 'none' : 'inline-flex';
    submitBtn.style.display = isLast ? 'inline-flex' : 'none';
    nextBtn.classList.toggle('is-locked', locked);
    submitBtn.classList.toggle('is-locked', locked);
    wizMsg.textContent = '';
  }

  function goTo(i) {
    current = Math.max(0, Math.min(steps.length - 1, i));
    track.style.transform = 'translateX(-' + (current * 100) + '%)';
    bar.style.width = ((current + 1) / steps.length * 100) + '%';
    label.innerHTML = 'Step ' + (current + 1) + ' of ' + steps.length + ' &middot; ' + steps[current].getAttribute('data-step');
    updateHeight();
    refreshNav();
    window.scrollTo({ top: (document.querySelector('.wizard-wrap').offsetTop - 20), behavior: 'smooth' });
    if (current !== steps.length - 1) stopStream();
  }

  backBtn.addEventListener('click', function () { if (current > 0) goTo(current - 1); });
  nextBtn.addEventListener('click', function () {
    var err = stepError(steps[current], true);
    if (err) { wizMsg.textContent = err; return; } // dim + won't advance
    goTo(current + 1);
  });

  // Live gating: re-check the current step as the user edits it.
  form.addEventListener('input', function (e) { mark(e.target, false); wizMsg.textContent = ''; refreshNav(); });
  form.addEventListener('change', refreshNav);

  // ── Submit ─────────────────────────────────────────────────
  function showMsg(text, type) {
    msgEl.style.display = 'block';
    if (type === 'success') { msgEl.style.background = '#e8f8e8'; msgEl.style.borderColor = '#4caf50'; msgEl.style.color = '#2e7d32'; }
    else { msgEl.style.background = '#fdecea'; msgEl.style.borderColor = '#e53935'; msgEl.style.color = '#c62828'; }
    msgEl.textContent = text; msgEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  submitBtn.addEventListener('click', function () {
    // Validate every step; jump to the first incomplete one.
    for (var i = 0; i < steps.length; i++) {
      var err = stepError(steps[i], true);
      if (err) { goTo(i); wizMsg.textContent = err; return; }
    }
    var fd = new FormData(form);
    fd.append('selfie', capturedSelfie, 'selfie.jpg');
    fd.set('certifyTrue', document.getElementById('jwCertify').checked ? 'true' : 'false');
    fd.set('consentNDPA', document.getElementById('jwConsent').checked ? 'true' : 'false');

    submitBtn.disabled = true; var original = submitBtn.innerHTML; submitBtn.textContent = 'Submitting…';
    fetch(API_BASE + '/api/careers/apply', { method: 'POST', body: fd })
      .then(function (res) { return res.text().then(function (t) { return { ok: res.ok, status: res.status, data: t ? JSON.parse(t) : null }; }); })
      .then(function (r) {
        if (!r.ok) throw new Error((r.data && r.data.message) || ('Submission failed (status ' + r.status + ').'));
        stopStream();
        document.getElementById('wizViewport').style.display = 'none';
        document.querySelector('.wizard-nav').style.display = 'none';
        document.querySelector('.wizard-progress').style.display = 'none';
        label.textContent = 'Application submitted';
        showMsg("Application received. We'll review it and be in touch by email. Thank you for applying to EBUTECH.", 'success');
      })
      .catch(function (e) { showMsg(e.message, 'error'); submitBtn.disabled = false; submitBtn.innerHTML = original; });
  });

  // ── Init ───────────────────────────────────────────────────
  window.addEventListener('resize', updateHeight);
  window.addEventListener('load', updateHeight);
  window.addEventListener('beforeunload', stopStream);
  goTo(0);
})();
