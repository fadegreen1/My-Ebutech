/* ============================================================
   EBUTECH – Become a Professional (application form)
   States, age auto-calc, conditional fields, live selfie
   capture, validation, and multipart submission.
   ============================================================ */
(function () {
  'use strict';

  var form = document.getElementById('jwForm');
  if (!form) return;

  var API_BASE = '';
  var msgEl = document.getElementById('jwMsg');
  var submitBtn = document.getElementById('jwSubmit');
  var capturedSelfie = null; // Blob

  var NIGERIA_STATES = [
    'Abia','Adamawa','Akwa Ibom','Anambra','Bauchi','Bayelsa','Benue','Borno','Cross River','Delta',
    'Ebonyi','Edo','Ekiti','Enugu','FCT - Abuja','Gombe','Imo','Jigawa','Kaduna','Kano','Katsina',
    'Kebbi','Kogi','Kwara','Lagos','Nasarawa','Niger','Ogun','Ondo','Osun','Oyo','Plateau','Rivers',
    'Sokoto','Taraba','Yobe','Zamfara'
  ];

  // ── Populate states ────────────────────────────────────────
  var stateSel = document.getElementById('jwState');
  NIGERIA_STATES.forEach(function (s) {
    var o = document.createElement('option'); o.value = s; o.textContent = s; stateSel.appendChild(o);
  });

  // ── Age auto-calc ──────────────────────────────────────────
  var dob = document.getElementById('jwDob');
  var ageEl = document.getElementById('jwAge');
  dob.addEventListener('change', function () {
    if (!dob.value) { ageEl.value = ''; return; }
    var d = new Date(dob.value); var t = new Date();
    var age = t.getFullYear() - d.getFullYear();
    var m = t.getMonth() - d.getMonth();
    if (m < 0 || (m === 0 && t.getDate() < d.getDate())) age--;
    ageEl.value = (age >= 0 && age < 120) ? age + ' years' : '';
  });

  // ── Conditional fields ─────────────────────────────────────
  var prof = document.getElementById('jwProfession');
  var otherWrap = document.getElementById('jwOtherWrap');
  prof.addEventListener('change', function () {
    otherWrap.classList.toggle('jw-hidden', prof.value !== 'Other');
  });
  var owns = document.getElementById('jwOwnsTools');
  var toolsWrap = document.getElementById('jwToolsWrap');
  owns.addEventListener('change', function () {
    toolsWrap.classList.toggle('jw-hidden', owns.value !== 'Yes');
  });

  // ── Live selfie capture ────────────────────────────────────
  var video = document.getElementById('jwVideo');
  var canvas = document.getElementById('jwCanvas');
  var preview = document.getElementById('jwSelfiePreview');
  var startBtn = document.getElementById('jwStartCam');
  var captureBtn = document.getElementById('jwCapture');
  var retakeBtn = document.getElementById('jwRetake');
  var selfieStatus = document.getElementById('jwSelfieStatus');
  var stream = null;

  function setSelfieStatus(text, ok) {
    selfieStatus.textContent = text;
    selfieStatus.style.color = ok ? '#1a7340' : '';
  }
  function stopStream() {
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
  }

  startBtn.addEventListener('click', function () {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setSelfieStatus('Camera not supported on this device/browser. Please use a device with a camera.', false);
      return;
    }
    setSelfieStatus('Requesting camera…');
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 640, height: 480 }, audio: false })
      .then(function (s) {
        stream = s; video.srcObject = s;
        video.classList.remove('jw-hidden');
        preview.classList.add('jw-hidden');
        startBtn.classList.add('jw-hidden');
        captureBtn.classList.remove('jw-hidden');
        retakeBtn.classList.add('jw-hidden');
        setSelfieStatus('Camera ready — position your face and capture.');
      })
      .catch(function () {
        setSelfieStatus('Camera access was blocked. Please allow camera access and try again.', false);
      });
  });

  captureBtn.addEventListener('click', function () {
    var w = video.videoWidth || 640, h = video.videoHeight || 480;
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').drawImage(video, 0, 0, w, h);
    canvas.toBlob(function (blob) {
      capturedSelfie = blob;
      preview.src = URL.createObjectURL(blob);
      preview.classList.remove('jw-hidden');
      video.classList.add('jw-hidden');
      captureBtn.classList.add('jw-hidden');
      retakeBtn.classList.remove('jw-hidden');
      stopStream();
      setSelfieStatus('Selfie captured.', true);
    }, 'image/jpeg', 0.9);
  });

  retakeBtn.addEventListener('click', function () {
    capturedSelfie = null;
    preview.classList.add('jw-hidden');
    startBtn.click();
  });

  // ── Validation + submit ────────────────────────────────────
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  function showMsg(text, type) {
    msgEl.style.display = 'block';
    if (type === 'success') { msgEl.style.background = '#e8f8e8'; msgEl.style.borderColor = '#4caf50'; msgEl.style.color = '#2e7d32'; }
    else { msgEl.style.background = '#fdecea'; msgEl.style.borderColor = '#e53935'; msgEl.style.color = '#c62828'; }
    msgEl.textContent = text;
    msgEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  function field(name) { return form.querySelector('[name="' + name + '"]'); }
  function mark(el, bad) { if (el) el.style.borderColor = bad ? '#e53935' : ''; }

  var REQUIRED_TEXT = ['firstName','lastName','dateOfBirth','gender','stateOfResidence','residentialAddress','phone','email','profession','idType'];
  var REQUIRED_FILES = ['cv','governmentId','proofOfAddress'];

  function validate() {
    var first = '';
    function fail(m) { if (!first) first = m; }

    REQUIRED_TEXT.forEach(function (n) {
      var el = field(n); var v = el && el.value ? el.value.trim() : '';
      var bad = !v;
      mark(el, bad); if (bad) fail('Please complete all required fields marked with *.');
    });

    var email = field('email');
    if (email.value.trim() && !EMAIL_RE.test(email.value.trim())) {
      mark(email, true); fail('Please enter a valid email address, e.g. name@example.com');
    }

    if (prof.value === 'Other' && !field('otherProfession').value.trim()) {
      mark(field('otherProfession'), true); fail('Please specify your profession.');
    }

    REQUIRED_FILES.forEach(function (n) {
      var el = field(n); var bad = !(el && el.files && el.files.length);
      mark(el, bad); if (bad) fail('Please upload your CV, government ID, and proof of address.');
    });

    if (!capturedSelfie) fail('Please take a live selfie before submitting.');

    var certify = document.getElementById('jwCertify');
    var consent = document.getElementById('jwConsent');
    if (!certify.checked || !consent.checked) fail('Please accept both declarations at the end of the form.');

    return first;
  }

  submitBtn.addEventListener('click', function () {
    var err = validate();
    if (err) { showMsg(err, 'error'); return; }

    var fd = new FormData(form);
    fd.append('selfie', capturedSelfie, 'selfie.jpg');
    // Checkboxes: ensure booleans are sent explicitly
    fd.set('certifyTrue', document.getElementById('jwCertify').checked ? 'true' : 'false');
    fd.set('consentNDPA', document.getElementById('jwConsent').checked ? 'true' : 'false');

    submitBtn.disabled = true;
    var original = submitBtn.innerHTML;
    submitBtn.textContent = 'Submitting…';

    fetch(API_BASE + '/api/careers/apply', { method: 'POST', body: fd })
      .then(function (res) { return res.text().then(function (t) { return { ok: res.ok, status: res.status, data: t ? JSON.parse(t) : null }; }); })
      .then(function (r) {
        if (!r.ok) throw new Error((r.data && r.data.message) || ('Submission failed (status ' + r.status + ').'));
        showMsg("Application received. We'll review it and be in touch by email. Thank you for applying to EBUTECH.", 'success');
        stopStream();
        form.reset();
        capturedSelfie = null;
        preview.classList.add('jw-hidden');
        video.classList.add('jw-hidden');
        captureBtn.classList.add('jw-hidden');
        retakeBtn.classList.add('jw-hidden');
        startBtn.classList.remove('jw-hidden');
        ageEl.value = '';
        setSelfieStatus('Camera not started.');
      })
      .catch(function (e) { showMsg(e.message, 'error'); })
      .then(function () { submitBtn.disabled = false; submitBtn.innerHTML = original; });
  });

  // Clear the error tint as the user corrects a field
  form.addEventListener('input', function (e) { mark(e.target, false); });
  window.addEventListener('beforeunload', stopStream);
})();
