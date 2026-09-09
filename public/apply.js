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

  /* ── THE FORM TAKES THE SHAPE OF THE PROFESSION ──────────────────────────
   *
   * Every applicant used to get the same sixty questions, so a Full Stack
   * Developer named the towns they could travel to and how they got there
   * (both required, neither answerable), and a cleaner was stopped at step
   * four by a required CV they have never owned. Both are the same bug: the
   * form was shaped like a site trade, and every profession that is not one
   * had to invent an answer or give up.
   *
   * `requirements` comes down with each profession from
   * GET /api/professions?forApplication=1 — admin-managed data, not a table in
   * this file, for the same reason the profession LIST is not one: a hardcoded
   * map here would mean a deploy every time EBUTECH hires for something new.
   *
   * THE SERVER ENFORCES THE SAME SHAPE. This is the convenience half; nothing
   * here is a control. professionalApplicationController re-reads the same
   * document and refuses a submission that is genuinely missing something.
   */
  var SHAPES = {};                       // profession name -> requirements
  var DEFAULT_SHAPE = {
    workMode: 'onsite', cv: 'optional', certificate: 'optional',
    licence: 'none', driversLicence: 'none', portfolio: 'none',
  };

  function shapeFor(name) {
    return SHAPES[String(name || '')] || DEFAULT_SHAPE;
  }

  /* Show or hide one field, and take its `required` with it.
     THIS IS THE WHOLE TRAP: a hidden input that keeps `required` blocks Next
     with a validation message pointing at a field nobody can see, which is a
     form that cannot be finished and no way to find out why. `data-was-req`
     remembers the original so turning a field back on restores it. */
  function setField(el, shown, needed) {
    if (!el) return;
    el.classList.toggle('jw-hidden', !shown);
    var explicit = needed !== undefined;
    var anyRequired = false;

    el.querySelectorAll('input, select, textarea').forEach(function (input) {
      // The authored requirement, remembered once, so turning a field back on
      // restores what the markup asked for rather than guessing.
      if (!input.hasAttribute('data-was-req')) {
        input.setAttribute('data-was-req', input.required ? '1' : '');
      }
      var authored = input.getAttribute('data-was-req') === '1';
      input.required = shown && (explicit ? !!needed : authored);
      if (input.required) anyRequired = true;
      /* A hidden file input keeps whatever was already chosen, and that file
         would still be uploaded — an applicant who picked "Electrician", added
         a certificate, then switched to "Cleaner" would silently send it under
         a profession that never asked. Clear it as it goes away. */
      if (!shown && input.type === 'file') input.value = '';
    });

    /* The markers follow the requirement instead of being written into the
       markup, because they have to agree with it: a star over a field nothing
       checks is the same lie as a missing star over one that blocks Next. */
    el.querySelectorAll('.req-star').forEach(function (s) {
      s.classList.toggle('jw-hidden', !anyRequired);
    });
    el.querySelectorAll('[data-need-opt], [data-need-hint]').forEach(function (n) {
      n.classList.toggle('jw-hidden', anyRequired);
    });
  }

  var toolsLabel = document.getElementById('jwToolsLabel');
  var toolsDescLabel = document.getElementById('jwToolsDescLabel');
  var docsNone = document.getElementById('jwDocsNone');

  function applyShape() {
    var s = shapeFor(prof && prof.value);
    var onsite = s.workMode !== 'remote';
    var siteRequired = s.workMode === 'onsite';

    /* The questions that only make sense if somebody has to arrive.
       `onsite` shows them and keeps what the markup asked for; `either` shows
       them and requires none, because a role that is sometimes remote must not
       force a town list out of the half doing it from home; `remote` drops
       them entirely. */
    document.querySelectorAll('[data-need="site"]').forEach(function (el) {
      setField(el, onsite, siteRequired ? undefined : false);
    });

    /* The tools question stays for everybody, re-worded. A developer with no
       working computer cannot take a job either — that is the same question,
       and hiding it would lose a real answer. */
    if (toolsLabel) {
      toolsLabel.textContent = onsite
        ? 'Own the tools for your profession?'
        : 'Do you have a working computer?';
    }
    if (toolsDescLabel) {
      toolsDescLabel.textContent = onsite ? 'Describe your tools' : 'What do you work on?';
    }

    var needsDoc = false;
    [['cv', s.cv], ['certificate', s.certificate], ['licence', s.licence],
      ['driversLicence', s.driversLicence], ['portfolio', s.portfolio],
    ].forEach(function (pair) {
      var key = pair[0];
      var mode = pair[1];
      var shown = mode !== 'none';
      var needed = mode === 'required';
      if (needed && key !== 'portfolio') needsDoc = true;
      document.querySelectorAll('[data-need="' + key + '"]').forEach(function (el) {
        setField(el, shown, needed);
      });
    });

    /* Say so out loud when the documents step asks for nothing. An empty-
       looking step reads as broken, and somebody hunting for a certificate
       they do not need is the exact stall this whole change is about. */
    if (docsNone) docsNone.classList.toggle('jw-hidden', needsDoc);

    updateHeight();
    refreshNav();
  }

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
    // The draft may have been restored before this list arrived over the
    // network, in which case the applicant's saved profession had nowhere to
    // go. Put it back now that the options exist.
    if (pendingProfession) {
      prof.value = pendingProfession;
      if (prof.value) {
        otherWrap.classList.toggle('jw-hidden', prof.value !== 'Other');
        refreshNav();
      }
      pendingProfession = null;
    }
    fillSubProfessions(names);
    // The shape belongs to a profession, so it can only be settled once the
    // list has arrived and any restored draft has been put back.
    applyShape();
  }
  var pendingProfession = null;

  /* ── The other trades they cover ────────────────────────────────────────
     Checkboxes with NO `name`, plus one hidden field that carries the answer.

     That split is not decoration. The draft serialiser walks every named input
     and stores `el.value` under `el.name`, so six checkboxes sharing a name
     would collapse to one entry and come back wrong; a `<select multiple>` has
     the same problem, since `.value` is only ever the first selection. A hidden
     text field is a shape both the draft and FormData already handle correctly,
     and the server splits it on commas.

     The tick list is rebuilt whenever the major changes, because the major must
     not appear in it — "I am a plumber and I can also plumb" is not an answer. */
  var subWrap = document.getElementById('jwSubProfsWrap');
  var subList = document.getElementById('jwSubProfs');
  var subValue = document.getElementById('jwSubProfsValue');
  var subNames = [];

  function subEscape(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function subSelected() {
    return String((subValue && subValue.value) || '')
      .split(',')
      .map(function (s) { return s.trim(); })
      .filter(Boolean);
  }

  function fillSubProfessions(names) {
    if (!subWrap || !subList || !subValue) return;
    if (Array.isArray(names) && names.length) subNames = names;

    var major = String(prof.value || '').trim().toLowerCase();
    var chosen = {};
    subSelected().forEach(function (v) { chosen[v.toLowerCase()] = true; });

    var html = [];
    subNames.forEach(function (n) {
      var name = String(n || '').trim();
      if (!name || name.toLowerCase() === 'other') return;
      if (name.toLowerCase() === major) return;   // never offer their own trade
      var esc = subEscape(name);
      html.push(
        '<label class="jw-subprof"><input type="checkbox" value="' + esc + '"'
        + (chosen[name.toLowerCase()] ? ' checked' : '') + ' />'
        + '<span>' + esc + '</span></label>'
      );
    });

    subList.innerHTML = html.join('');
    // Nothing to offer (the list never loaded, or every profession IS theirs) —
    // an empty box with a heading reads as broken.
    subWrap.hidden = html.length === 0;
    syncSubProfessions();
  }

  function syncSubProfessions() {
    if (!subList || !subValue) return;
    var picked = [];
    Array.prototype.forEach.call(
      subList.querySelectorAll('input[type="checkbox"]'),
      function (cb) { if (cb.checked) picked.push(cb.value); }
    );
    // Twelve is what the server keeps. Silently posting more would let somebody
    // believe they had claimed a trade the record does not carry.
    subValue.value = picked.slice(0, 12).join(',');
  }

  if (subList) {
    // Bubbles to the form's own `change` listener afterwards, which is what
    // saves the draft — so the hidden field is already up to date by then.
    subList.addEventListener('change', syncSubProfessions);
  }

  fetch('/api/professions?forApplication=1', { credentials: 'same-origin' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      var rows = (d && d.data) || [];
      if (!rows.length) throw new Error('empty');
      rows.forEach(function (p) { if (p && p.name && p.requirements) SHAPES[p.name] = p.requirements; });
      fillProfessions(rows.map(function (p) { return p.name; }));
    })
    .catch(function () {
      /* Never leave the applicant staring at "Loading professions…" — and
         note what the fallback does to the shape: with no requirements, every
         profession falls back to DEFAULT_SHAPE, which is an onsite trade
         asking for nothing beyond identity. A form somebody can finish is the
         right thing to degrade to; a form demanding a CV nobody said was
         needed is not. */
      fillProfessions([]);
    });

  prof.addEventListener('change', function () {
    otherWrap.classList.toggle('jw-hidden', prof.value !== 'Other');
    // Their own trade must leave the "what else" list, and anything they had
    // already ticked has to survive the rebuild.
    fillSubProfessions();
    applyShape();
  });
  var owns = document.getElementById('jwOwnsTools');
  var toolsWrap = document.getElementById('jwToolsWrap');
  owns.addEventListener('change', function () { toolsWrap.classList.toggle('jw-hidden', owns.value !== 'Yes'); updateHeight(); });

  /* No smartphone: say so, immediately, and do not block them.
     The whole job lifecycle happens in the app, so this genuinely rules the
     work out — but the honest thing is to explain that at the moment they
     answer, not to lock the form and leave them wondering, and not to let them
     upload thirteen documents first. They can still submit; we simply both
     know where it stands, and the answer is on the record for the reviewer. */
  var smartphone = document.getElementById('jwSmartphone');
  var smartphoneWarn = document.getElementById('jwSmartphoneWarn');
  if (smartphone && smartphoneWarn) {
    smartphone.addEventListener('change', function () {
      smartphoneWarn.classList.toggle('jw-hidden', smartphone.value !== 'No');
      updateHeight();
    });
  }

  /* ── Email typo guard ───────────────────────────────────────
     Every reply about this application goes to one address. A slip in the
     domain — gmial, yahooo, hotmial — is silent: the form accepts it, the
     confirmation bounces into nothing, and the applicant concludes EBUTECH
     ignored them. Nobody ever finds out.

     A suggestion, never a correction. "gmail.co" is a real domain in some
     countries and an applicant's address is theirs to get right; this offers
     the fix and they tap it or ignore it. */
  var emailEl = document.getElementById('jwEmail');
  var emailFix = document.getElementById('jwEmailFix');
  var emailFixBtn = document.getElementById('jwEmailFixBtn');

  var COMMON_DOMAINS = ['gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'icloud.com', 'live.com', 'aol.com'];

  // Levenshtein, capped: only a domain within two edits of a common one is a
  // plausible typo. Anything further away is somebody's real company domain.
  function editDistance(a, b) {
    if (Math.abs(a.length - b.length) > 2) return 99;
    var prev = [];
    for (var j = 0; j <= b.length; j++) prev[j] = j;
    for (var i = 1; i <= a.length; i++) {
      var cur = [i];
      for (var k = 1; k <= b.length; k++) {
        cur[k] = Math.min(prev[k] + 1, cur[k - 1] + 1, prev[k - 1] + (a[i - 1] === b[k - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[b.length];
  }

  function suggestEmail(value) {
    var at = String(value || '').lastIndexOf('@');
    if (at < 1) return null;
    var local = value.slice(0, at);
    var domain = value.slice(at + 1).toLowerCase();
    if (!domain || COMMON_DOMAINS.indexOf(domain) !== -1) return null;
    for (var i = 0; i < COMMON_DOMAINS.length; i++) {
      var d = COMMON_DOMAINS[i];
      if (editDistance(domain, d) <= 2) return local + '@' + d;
    }
    return null;
  }

  if (emailEl && emailFix && emailFixBtn) {
    var showSuggestion = function () {
      var s = suggestEmail(emailEl.value.trim());
      emailFixBtn.textContent = s || '';
      emailFix.classList.toggle('jw-hidden', !s);
      updateHeight();
    };
    // On blur, not on every keystroke — "chidi@g" is not a typo, it is someone
    // halfway through typing.
    emailEl.addEventListener('blur', showSuggestion);
    emailFixBtn.addEventListener('click', function () {
      emailEl.value = emailFixBtn.textContent;
      emailFix.classList.add('jw-hidden');
      mark(emailEl, false);
      refreshNav();
      saveDraft();
      updateHeight();
    });
  }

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
      // A required field left blank is one thing; a required field the browser
      // filled with whitespace is another. Both are caught above.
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

  /* ── The draft ──────────────────────────────────────────────────────────
     This is the single biggest silent loss on the form, and it was invisible
     because the people it happened to never came back to say so. Seven steps
     is fifteen minutes of typing; a phone ringing, a browser tab reclaimed by
     Android to free memory, a flaky connection reloading the page, an
     accidental Back — and every answer was gone. Nobody retypes fifteen
     minutes of forms. They just do not apply.

     Answers are kept on the applicant's own device and never sent anywhere.
     Deliberately NOT saved:
       • Files. They cannot be serialised, and a half-restored form that
         claims to still hold your ID would be worse than one that asks again.
       • The ID number. A NIN sitting in localStorage on a shared or borrowed
         phone — most Nigerian internet cafés, and plenty of households — is
         a real exposure for a convenience worth very little.
     The draft is cleared the moment the application is submitted.

     Every localStorage access is wrapped: it throws outright in Safari private
     mode and where a browser is set to block site data, and a form that dies
     because it could not save a draft is far worse than one that never saved. */
  var DRAFT_KEY = 'ebutech.apply.draft.v1';
  var DRAFT_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000; // a fortnight, then it is stale
  var SKIP_FIELDS = ['idNumber'];

  var draftBox = document.getElementById('jwDraft');
  var draftText = document.getElementById('jwDraftText');
  var draftClear = document.getElementById('jwDraftClear');

  function draftFields() {
    return Array.prototype.filter.call(
      form.querySelectorAll('input, select, textarea'),
      function (el) {
        if (!el.name || el.type === 'file') return false;
        return SKIP_FIELDS.indexOf(el.name) === -1;
      }
    );
  }

  var saveTimer = null;
  function saveDraft() {
    clearTimeout(saveTimer);
    // Debounced: this fires on every keystroke, and serialising ~60 fields on
    // each one is wasted work on a low-end phone.
    saveTimer = setTimeout(function () {
      try {
        var data = { at: Date.now(), step: current, values: {} };
        draftFields().forEach(function (el) {
          if (el.type === 'checkbox') { if (el.checked) data.values[el.name] = true; return; }
          if (el.value) data.values[el.name] = el.value;
        });
        window.localStorage.setItem(DRAFT_KEY, JSON.stringify(data));
      } catch (e) { /* private mode, quota, blocked storage — carry on */ }
    }, 400);
  }

  function clearDraft() {
    try { window.localStorage.removeItem(DRAFT_KEY); } catch (e) { /* ignore */ }
  }

  function restoreDraft() {
    var data;
    try {
      var raw = window.localStorage.getItem(DRAFT_KEY);
      if (!raw) return;
      data = JSON.parse(raw);
    } catch (e) { return; }
    if (!data || !data.values || !Date.now || (Date.now() - (data.at || 0)) > DRAFT_MAX_AGE_MS) {
      clearDraft();
      return;
    }

    var filled = 0;
    draftFields().forEach(function (el) {
      if (!Object.prototype.hasOwnProperty.call(data.values, el.name)) return;
      var v = data.values[el.name];
      if (el.type === 'checkbox') { el.checked = !!v; filled += 1; return; }
      // A <select> whose options load over the network (profession) may not
      // hold this value yet — fillProfessions() re-applies the draft when it
      // finishes, so skipping it here is not a loss.
      if (el.tagName === 'SELECT' && !Array.prototype.some.call(el.options, function (o) { return o.value === v; })) {
        if (el === prof) pendingProfession = v;
        return;
      }
      el.value = v;
      filled += 1;
    });
    if (!filled) return;

    // Fields whose visibility depends on an answer have to catch up.
    if (prof) otherWrap.classList.toggle('jw-hidden', prof.value !== 'Other');
    /* AND THE WHOLE SHAPE, if the list is already here. Setting a select's
       value fires no change event, so nothing else would notice.

       ORDERING, HONESTLY: on a real load this is BELT AND BRACES. restoreDraft
       runs synchronously at init and the professions arrive over the network,
       so the saved profession is always still in `pendingProfession` at this
       point and it is fillProfessions that ends up applying the shape. This
       line covers the ordering changing under it, and verify-apply-shape
       deliberately does NOT carry a fault for deleting it, because the check
       cannot see a difference and a fault a check cannot see is a lie about
       coverage. The load-bearing call is the one in fillProfessions. */
    applyShape();
    // The hidden sub-professions field has been restored; re-tick the boxes to
    // match it. Same belt-and-braces as applyShape above — on a real load the
    // list has not arrived yet and fillProfessions does this — but a restored
    // answer that shows no ticks reads as an answer that was lost.
    fillSubProfessions();
    if (owns) toolsWrap.classList.toggle('jw-hidden', owns.value !== 'Yes');
    if (smartphone && smartphoneWarn) smartphoneWarn.classList.toggle('jw-hidden', smartphone.value !== 'No');
    if (dob.value) dob.dispatchEvent(new Event('change'));

    if (draftBox && draftText) {
      draftText.textContent = 'We brought back what you had already filled in. '
        + 'Your files are the one thing we could not keep — please attach them again.';
      draftBox.hidden = false;
    }
    // Back to the step they were on, but never onto a step whose files are
    // now missing: land them one step earlier rather than on a locked screen.
    var step = Math.max(0, Math.min(steps.length - 1, Number(data.step) || 0));
    if (step > 0) goTo(step);
    updateHeight();
    refreshNav();
  }

  if (draftClear) {
    draftClear.addEventListener('click', function () {
      clearDraft();
      window.location.reload();
    });
  }

  // Live gating: re-check the current step as the user edits it.
  form.addEventListener('input', function (e) { mark(e.target, false); wizMsg.textContent = ''; refreshNav(); saveDraft(); });
  form.addEventListener('change', function () { refreshNav(); saveDraft(); });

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
        // It is submitted; the draft has done its job and the answers should
        // not sit on the device (often a shared one) any longer.
        clearDraft();
        if (draftBox) draftBox.hidden = true;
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
  // After goTo(0), so restoring can move the applicant back to their step.
  restoreDraft();
})();
