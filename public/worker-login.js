/* Worker portal — login + first-time PIN setup.
 * Setup mode is triggered by the emailed link: /worker-login.html?setup=<token> */
(function () {
  var TOKEN_KEY = 'ebutech_worker_token';
  var params = new URLSearchParams(location.search);
  var setupToken = params.get('setup');

  var loginForm = document.getElementById('loginForm');
  var setupForm = document.getElementById('setupForm');
  var msg = document.getElementById('msg');

  function setMsg(text, type) {
    msg.textContent = text || '';
    msg.className = 'msg' + (type ? ' ' + type : '');
  }

  function go() { location.href = '/worker-dashboard.html'; }

  function post(url, payload, btn, label) {
    btn.disabled = true;
    var original = btn.textContent;
    btn.textContent = 'Please wait…';
    return fetch(url, {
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
    loginForm.style.display = 'none';
    setupForm.style.display = 'block';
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
      e.preventDefault(); setMsg(''); loginForm.style.display = 'none'; requestForm.style.display = 'block';
    });
    document.getElementById('backToLogin').addEventListener('click', function (e) {
      e.preventDefault(); setMsg(''); requestForm.style.display = 'none'; loginForm.style.display = 'block';
    });

    // Request a setup link (stays on the page and shows a generic confirmation).
    requestForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var num = document.getElementById('reqWorkerNumber').value.trim().toUpperCase();
      if (!num) return setMsg('Enter your Worker Number.', 'error');
      var btn = document.getElementById('requestBtn');
      btn.disabled = true; var orig = btn.textContent; btn.textContent = 'Sending…';
      fetch('/api/worker/auth/request-setup', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workerNumber: num }),
      })
        .then(function (res) { return res.json(); })
        .then(function (d) { setMsg((d && d.message) || 'If that number is registered, a link has been sent.', 'success'); })
        .catch(function () { setMsg('Could not send right now. Please try again.', 'error'); })
        .finally(function () { btn.disabled = false; btn.textContent = orig; });
    });
  }
})();
