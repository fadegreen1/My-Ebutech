/* Worker portal — login + first-time PIN setup.
 * Setup mode is triggered by the emailed link: /worker?setup=<token> */
(function () {
  var TOKEN_KEY = 'ebutech_worker_token';
  var params = new URLSearchParams(location.search);
  var setupToken = params.get('setup');

  var loginForm = document.getElementById('loginForm');
  var setupForm = document.getElementById('setupForm');
  var msg = document.getElementById('msg');

  /* THE ANSWER, IN THE SYSTEM'S ONE CONSTRUCTION FOR IT: a faint ground
     between two rules — red when something went wrong, gold when a link was
     sent. `hidden` rather than a class of its own, so an empty message takes
     no space rather than leaving a bordered strip with nothing in it. */
  function setMsg(text, type) {
    msg.textContent = text || '';
    msg.hidden = !text;
    msg.className = type === 'success' ? 'auth-note' : 'auth-alert';
  }

  /* Show one of the three forms. `hidden` rather than style.display, because
     the markup declares its initial state with the attribute and mixing the
     two means a form can end up hidden by one and shown by the other. */
  function show(form) {
    [loginForm, setupForm, document.getElementById('requestForm')].forEach(function (f) {
      if (f) f.hidden = f !== form;
    });
    var toSetup = document.getElementById('needPinLink');
    var toLogin = document.getElementById('backToLogin');
    if (toSetup) toSetup.hidden = form !== loginForm;
    if (toLogin) toLogin.hidden = form === loginForm;
  }

  function go() { location.href = '/worker/dashboard'; }

  /* A CEILING ON EVERY REQUEST ON THIS PAGE.
   *
   * There was none, so a request that hung left the button reading "Please
   * wait…", disabled, for as long as the connection stayed open — with no way
   * to try again and nothing said. On a Nigerian mobile connection that is not
   * an edge case, it is Tuesday. Twenty seconds, then an error somebody can
   * act on. Same rule the client account has used for months. */
  var REQUEST_TIMEOUT_MS = 20000;

  function timedFetch(url, opts) {
    var ctrl = window.AbortController ? new AbortController() : null;
    var timedOut = false;
    if (ctrl) opts.signal = ctrl.signal;
    var timer = setTimeout(function () { timedOut = true; if (ctrl) ctrl.abort(); }, REQUEST_TIMEOUT_MS);
    return fetch(url, opts).then(function (r) {
      clearTimeout(timer);
      return r;
    }).catch(function (err) {
      clearTimeout(timer);
      // Short, the app's words (src/errors.ts): slow, offline, or not answering.
      if (timedOut) throw new Error('Connection is slow. Please try again.');
      throw new Error(navigator.onLine === false
        ? "You're offline. Check your connection."
        : "Can't reach EBUTECH. Please try again.");
    });
  }

  function post(url, payload, btn, label) {
    btn.disabled = true;
    var original = btn.textContent;
    btn.textContent = 'Please wait…';
    return timedFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
      .then(function (res) { return res.json().then(function (d) { return { ok: res.ok, d: d }; }); })
      .then(function (r) {
        if (!r.ok) throw new Error((r.d && r.d.message) || 'Something went wrong.');
        if (r.d.token) { try { localStorage.setItem(TOKEN_KEY, r.d.token); } catch (e) {} }
        setMsg('Success! Loading your profile…', 'success');
        go();
      })
      .catch(function (err) { setMsg(err.message, 'error'); })
      .finally(function () { btn.disabled = false; btn.textContent = original; });
  }

  if (setupToken) {
    show(setupForm);
    setupForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var pin = document.getElementById('newPin').value;
      var confirmPin = document.getElementById('confirmPin').value;
      if (!pin || pin.length < 4) return setMsg('Your PIN must be at least 4 characters.', 'error');
      if (pin !== confirmPin) return setMsg('The two PINs do not match.', 'error');
      post('/api/worker/auth/setup-pin', { token: setupToken, pin: pin, confirmPin: confirmPin }, document.getElementById('setupBtn'));
    });
  } else {
    var requestForm = document.getElementById('requestForm');
    loginForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var workerNumber = document.getElementById('workerNumber').value.trim().toUpperCase();
      var pin = document.getElementById('loginPin').value;
      if (!workerNumber || !pin) return setMsg('Enter your Worker Number and PIN.', 'error');
      post('/api/worker/auth/login', { workerNumber: workerNumber, pin: pin }, document.getElementById('loginBtn'));
    });

    // Toggle to the "set up my PIN" view and back.
    document.getElementById('needPinLink').addEventListener('click', function (e) {
      e.preventDefault(); setMsg(''); show(requestForm);
    });
    document.getElementById('backToLogin').addEventListener('click', function (e) {
      e.preventDefault(); setMsg(''); show(loginForm);
    });

    // Request a setup link (stays on the page and shows a generic confirmation).
    requestForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var num = document.getElementById('reqWorkerNumber').value.trim().toUpperCase();
      if (!num) return setMsg('Enter your Worker Number.', 'error');
      var btn = document.getElementById('requestBtn');
      btn.disabled = true; var orig = btn.textContent; btn.textContent = 'Sending…';
      timedFetch('/api/worker/auth/request-setup', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workerNumber: num }),
      })
        .then(function (res) { return res.json(); })
        .then(function (d) { setMsg((d && d.message) || 'If that number is registered, a link has been sent.', 'success'); })
        /* THE REAL REASON, not "try again". This swallowed every failure into
           one sentence, which is what a worker saw several times over while the
           route sat waiting on a mail server — and "please try again" is
           precisely the wrong advice there, because each retry mints a new
           setup token and kills the link the previous attempt may already have
           sent. The route answers immediately now; if this still fails, the
           message says whether it was the connection or the wait. */
        .catch(function (err) { setMsg(err.message || 'Could not send right now.', 'error'); })
        .finally(function () { btn.disabled = false; btn.textContent = orig; });
    });
  }
})();
