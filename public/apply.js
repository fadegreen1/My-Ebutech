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
  var counter = document.getElementById('wizCount');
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
  [document.getElementById('jwState'), document.getElementById('jwStateOrigin')].forEach(function (sel) {
    if (!sel) return;
    NIGERIA_STATES.forEach(function (s) {
      var o = document.createElement('option'); o.value = s; o.textContent = s; sel.appendChild(o);
    });
  });

  // ── Age auto-calc ──────────────────────────────────────────
  var dob = document.getElementById('jwDob');
  var ageEl = document.getElementById('jwAge');
  var MIN_AGE = 18;

  function ageAt(value) {
    if (!value) return null;
    var d = new Date(value), t = new Date();
    if (isNaN(d.getTime())) return null;
    var age = t.getFullYear() - d.getFullYear(), m = t.getMonth() - d.getMonth();
    if (m < 0 || (m === 0 && t.getDate() < d.getDate())) age--;
    return age;
  }

  /* An empty <input type="date"> accepts anything — 2019, or 1890. The age box
     is filled in as you go and says why a date is wrong, right there, rather
     than letting an under-age applicant fill in eleven steps and thirteen
     documents before anyone notices. min/max also stop the picker offering
     impossible years in the first place. */
  (function boundDob() {
    var t = new Date();
    var iso = function (d) { return d.toISOString().slice(0, 10); };
    dob.max = iso(new Date(t.getFullYear() - MIN_AGE, t.getMonth(), t.getDate()));
    dob.min = iso(new Date(t.getFullYear() - 80, t.getMonth(), t.getDate()));
  })();

  dob.addEventListener('change', function () {
    var age = ageAt(dob.value);
    if (age === null) { ageEl.value = ''; return; }
    if (age < MIN_AGE) { ageEl.value = 'Must be ' + MIN_AGE + '+'; return; }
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

  // ── Photo of the applicant: camera, OR upload ──────────────
  //
  // The upload path is the important one. getUserMedia is unavailable or
  // blocked in every in-app browser (WhatsApp, Facebook, Instagram — where most
  // of this form's traffic arrives), on any non-HTTPS origin, on a desktop with
  // no webcam, and permanently for anyone who once tapped Deny. This step used
  // to accept a capture and nothing else, so in all of those cases Next and
  // Submit stayed locked and the application could not be finished.
  var video = document.getElementById('jwVideo');
  var canvas = document.getElementById('jwCanvas');
  var preview = document.getElementById('jwSelfiePreview');
  var startBtn = document.getElementById('jwStartCam');
  var captureBtn = document.getElementById('jwCapture');
  var retakeBtn = document.getElementById('jwRetake');
  var selfieFile = document.getElementById('jwSelfieFile');
  var selfieStatus = document.getElementById('jwSelfieStatus');
  var stream = null;

  function setSelfieStatus(t, ok) {
    selfieStatus.textContent = t;
    selfieStatus.style.color = ok ? '#1a7340' : '';
  }
  function stopStream() {
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
  }

  /** One place to accept a photo, whichever way it arrived. */
  function acceptSelfie(blob, note) {
    capturedSelfie = blob;
    preview.src = URL.createObjectURL(blob);
    preview.classList.remove('jw-hidden');
    video.classList.add('jw-hidden');
    captureBtn.classList.add('jw-hidden');
    retakeBtn.classList.remove('jw-hidden');
    stopStream();
    setSelfieStatus(note, true);
    updateHeight();
    refreshNav();
  }

  // Camera is unavailable before anyone even presses: say so up front and point
  // at the upload, rather than letting them press and be told no.
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    startBtn.classList.add('jw-hidden');
    setSelfieStatus('Your browser cannot open the camera here. Upload a photo instead.');
  }

  startBtn.addEventListener('click', function () {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setSelfieStatus('Your browser cannot open the camera here. Upload a photo instead.', false);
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
        updateHeight();
      })
      .catch(function () {
        // Blocked, dismissed, or no camera. Never a dead end.
        setSelfieStatus('Camera was blocked. Upload a photo instead, or allow camera access and try again.', false);
      });
  });

  captureBtn.addEventListener('click', function () {
    var w = video.videoWidth || 640, h = video.videoHeight || 480;
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').drawImage(video, 0, 0, w, h);
    canvas.toBlob(function (blob) { acceptSelfie(blob, 'Photo captured.'); }, 'image/jpeg', 0.9);
  });

  selfieFile.addEventListener('change', function () {
    var f = selfieFile.files && selfieFile.files[0];
    if (!f) return;
    if (!/^image\//.test(f.type)) {
      setSelfieStatus('That file is not an image. Choose a JPG or PNG.', false);
      return;
    }
    // Shrunk before it is sent. A modern phone photo is 3-8MB, and this step
    // only has to show a face — sending the original is minutes of somebody's
    // data for no extra information.
    downscaleImage(f, 900, function (blob) { acceptSelfie(blob || f, 'Photo added.'); });
  });

  retakeBtn.addEventListener('click', function () {
    capturedSelfie = null;
    selfieFile.value = '';
    preview.classList.add('jw-hidden');
    startBtn.classList.remove('jw-hidden');
    retakeBtn.classList.add('jw-hidden');
    setSelfieStatus('Take a photo, or upload one.');
    updateHeight();
    refreshNav();
  });

  /** Draw an image file onto a canvas at a capped edge length and re-encode it.
   *  Falls back to the original on any failure — a smaller file is a nicety,
   *  finishing the application is not. */
  function downscaleImage(file, maxEdge, done) {
    try {
      var img = new Image();
      var url = URL.createObjectURL(file);
      img.onload = function () {
        try {
          var scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
          var w = Math.round(img.width * scale), h = Math.round(img.height * scale);
          var c = document.createElement('canvas');
          c.width = w; c.height = h;
          c.getContext('2d').drawImage(img, 0, 0, w, h);
          URL.revokeObjectURL(url);
          c.toBlob(function (b) { done(b); }, 'image/jpeg', 0.85);
        } catch (e) { URL.revokeObjectURL(url); done(null); }
      };
      img.onerror = function () { URL.revokeObjectURL(url); done(null); };
      img.src = url;
    } catch (e) { done(null); }
  }

  /* ── Shrink photos before they are ever sent ────────────────
   *
   * The single biggest thing that made this form slow. A photo of an ID or a
   * utility bill off a modern phone is 4-8MB, and an applicant sends up to
   * thirteen of them. Re-encoded at 1600px they are ~300KB each and still
   * comfortably legible for verification — the difference between a submission
   * that takes minutes of somebody's mobile data and one that takes seconds.
   *
   * PDFs and Word files are left alone; only image parts are touched. A failure
   * anywhere here keeps the original: a smaller file is a nicety, finishing the
   * application is not.
   */
  var shrunk = new WeakMap(); // input element -> DataTransfer of shrunk files

  function shrinkFileInput(input) {
    var files = Array.prototype.slice.call(input.files || []);
    if (!files.length || typeof DataTransfer === 'undefined') return;
    var images = files.filter(function (f) { return /^image\//.test(f.type); });
    if (!images.length) return;

    var done = 0;
    var out = [];
    files.forEach(function (f, i) {
      if (!/^image\//.test(f.type)) { out[i] = f; finish(); return; }
      downscaleImage(f, 1600, function (blob) {
        // Only keep the re-encode if it actually saved something.
        out[i] = (blob && blob.size < f.size)
          ? new File([blob], f.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' })
          : f;
        finish();
      });
    });

    function finish() {
      if (++done < files.length) return;
      try {
        var dt = new DataTransfer();
        out.forEach(function (f) { dt.items.add(f); });
        input.files = dt.files;
        shrunk.set(input, true);
      } catch (e) { /* keep the originals */ }
    }
  }

  Array.prototype.slice.call(form.querySelectorAll('input[type="file"]')).forEach(function (input) {
    if (input.id === 'jwSelfieFile') return; // handled by its own path above
    input.addEventListener('change', function () { shrinkFileInput(input); });
  });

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
    // Age. Caught on step 1, not at submit — nobody should fill in eleven
    // steps and thirteen documents to be told they are too young.
    if (stepEl.contains(dob) && dob.value) {
      var yrs = ageAt(dob.value);
      var young = yrs !== null && yrs < MIN_AGE;
      if (markFields) mark(dob, young);
      if (young) fail('You must be at least ' + MIN_AGE + ' to apply.');
    }
    // "Other" profession
    if (stepEl.contains(prof) && prof.value === 'Other') {
      var other = document.querySelector('[name="otherProfession"]');
      var bad = !other.value.trim(); if (markFields) mark(other, bad);
      if (bad) fail('Please specify your profession.');
    }
    // Selfie step
    if (stepEl.querySelector('#jwSelfie') && !capturedSelfie) fail('Add a photo of yourself — take one with your camera, or upload one.');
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
    if (counter) counter.innerHTML = (current + 1) + '<i>/</i>' + steps.length;
    updateHeight();
    refreshNav();
    // Back to the top of the step. The bar is sticky, so scrolling to 0 keeps
    // it in place and puts the first field of the new step under it.
    window.scrollTo({ top: 0, behavior: 'smooth' });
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

    submitBtn.disabled = true;
    var original = submitBtn.innerHTML;

    /* XHR, not fetch, for ONE reason: fetch cannot report upload progress.
     *
     * This request carries several megabytes over a mobile connection to an
     * instance that may have cold-started. The old version showed "Submitting…"
     * and then nothing, sometimes for a minute or more — so people assumed it
     * had hung, refreshed, and lost eleven steps of typing. A percentage that
     * moves is the difference between waiting and giving up.
     */
    var xhr = new XMLHttpRequest();
    xhr.open('POST', API_BASE + '/api/careers/apply', true);
    // Generous, because the alternative is worse: a cold instance plus a slow
    // link genuinely can take a while, and cutting it off at 30s would fail
    // submissions that were going to succeed. But NOT unbounded — a request
    // that will never finish has to end in a message, not a spinner forever.
    xhr.timeout = 180000;

    function restore() { submitBtn.disabled = false; submitBtn.innerHTML = original; }

    xhr.upload.onprogress = function (e) {
      if (!e.lengthComputable) { submitBtn.textContent = 'Submitting…'; return; }
      var pct = Math.round((e.loaded / e.total) * 100);
      // 100% uploaded is not 100% done — the server still has to store the
      // documents. Saying "Uploading 100%" and then sitting there is the same
      // dead pause this replaced, so the last stretch says what is happening.
      submitBtn.textContent = pct < 100 ? 'Uploading ' + pct + '%' : 'Finishing…';
    };

    xhr.onload = function () {
      var data = null;
      try { data = xhr.responseText ? JSON.parse(xhr.responseText) : null; } catch (e) { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) {
        stopStream();
        document.getElementById('wizViewport').style.display = 'none';
        document.querySelector('.wizard-nav').style.display = 'none';
        document.querySelector('.wizard-progress').style.display = 'none';
        label.textContent = 'Application submitted';
        // The reference goes on screen as well as in the email, so someone on a
        // borrowed phone or a mistyped address still leaves with it.
        var ref = data && data.data && data.data.reference;
        showMsg(
          "Application received. We'll review it and be in touch by email."
          + (ref ? '\n\nYour reference: ' + ref + '\nWrite it down — quote it if you contact us.' : ''),
          'success'
        );
        return;
      }
      showMsg(
        (data && data.message) || 'Submission failed (status ' + xhr.status + '). Please try again.',
        'error'
      );
      restore();
    };

    // Every failure path ends in a sentence. NOTHING here leaves the button
    // spinning, because a form that looks stuck is a form people abandon.
    xhr.onerror = function () {
      showMsg(
        'We could not reach EBUTECH. Check your connection and press Submit again — '
        + 'nothing you typed has been lost.',
        'error'
      );
      restore();
    };
    xhr.ontimeout = function () {
      showMsg(
        'That took too long, usually a slow connection. Press Submit again — '
        + 'nothing you typed has been lost.',
        'error'
      );
      restore();
    };

    xhr.send(fd);
  });

  // ── Init ───────────────────────────────────────────────────
  window.addEventListener('resize', updateHeight);
  window.addEventListener('load', updateHeight);
  window.addEventListener('beforeunload', stopStream);
  goTo(0);
})();
