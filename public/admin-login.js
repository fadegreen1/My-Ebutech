// admin-login.js — Login + Forgot Password panels

(function () {
  // ── Brand logo fallback ──────────────────────────────────────────────────
  // Shows the dashed "LOGO HERE" placeholder until a real image URL is set
  // on the <img id="brandLogoImg"> src attribute in admin-login.html.
  const brandLogoImg  = document.getElementById('brandLogoImg');
  const brandLogoWrap = document.getElementById('brandLogoWrap');
  if (brandLogoImg && brandLogoWrap) {
    const markLoaded  = () => brandLogoWrap.classList.add('has-logo');
    const markMissing = () => brandLogoWrap.classList.remove('has-logo');
    if (brandLogoImg.getAttribute('src')) {
      if (brandLogoImg.complete && brandLogoImg.naturalWidth > 0) markLoaded();
    }
    brandLogoImg.addEventListener('load', markLoaded);
    brandLogoImg.addEventListener('error', markMissing);
  }

  // ── Element refs ──────────────────────────────────────────────────────────
  const panelLogin  = document.getElementById('panelLogin');
  const panelForgot = document.getElementById('panelForgot');

  // Login panel
  const loginForm      = document.getElementById('loginForm');
  const emailInput     = document.getElementById('email');
  const passwordInput  = document.getElementById('password');
  const loginAlert     = document.getElementById('loginAlert');
  const loginBtn       = document.getElementById('loginBtn');
  const togglePassBtn  = document.getElementById('togglePassword');
  const showForgotBtn  = document.getElementById('showForgotBtn');

  // Forgot panel
  const forgotForm    = document.getElementById('forgotForm');
  const forgotEmail   = document.getElementById('forgotEmail');
  const forgotAlert   = document.getElementById('forgotAlert');
  const forgotSuccess = document.getElementById('forgotSuccess');
  const forgotBtn     = document.getElementById('forgotBtn');
  const backToLogin   = document.getElementById('backToLoginBtn');

  // ── Helpers ───────────────────────────────────────────────────────────────
  // Two-step verification panel
  const panel2fa   = document.getElementById('panel2fa');
  const tfaForm    = document.getElementById('tfaForm');
  const tfaCode    = document.getElementById('tfaCode');
  const tfaAlert   = document.getElementById('tfaAlert');
  const tfaBtn     = document.getElementById('tfaBtn');
  const tfaLabel   = document.getElementById('tfaLabel');
  const tfaLead    = document.getElementById('tfaLead');
  let challenge = null;
  let backupMode = false;

  const showPanel = (name) => {
    panelLogin.classList.toggle('hidden', name !== 'login');
    panelForgot.classList.toggle('hidden', name !== 'forgot');
    panel2fa.classList.toggle('hidden', name !== '2fa');
  };

  const showAlert = (el, msg, isError = true) => {
    el.textContent = msg;
    el.classList.toggle('login-alert', isError);
    el.classList.toggle('success-alert', !isError);
    el.classList.add('show');
  };

  const hideAlert = (el) => { el.classList.remove('show'); el.textContent = ''; };

  /* WHERE TO GO AFTER SIGNING IN. A page that needed a session first (the
     company account's confirmation link, emailed to the company mailbox)
     sends the admin here with ?next=. Only a path under /admin/ on THIS site
     is honoured, so the parameter can never send anybody elsewhere. */
  const nextPath = (() => {
    try {
      const n = new URLSearchParams(window.location.search).get('next') || '';
      return /^\/admin\/[A-Za-z0-9/_-]*(\?[A-Za-z0-9=&_%-]*)?$/.test(n) ? n : null;
    } catch { return null; }
  })();
  const afterLogin = () => nextPath || '/admin/dashboard';

  const setLoading = (btn, loading) => {
    btn.disabled = loading;
    btn.classList.toggle('loading', loading);
  };

  // ── Show / hide password ──────────────────────────────────────────────────
  togglePassBtn.addEventListener('click', () => {
    const isPass = passwordInput.type === 'password';
    passwordInput.type = isPass ? 'text' : 'password';
    togglePassBtn.classList.toggle('active', isPass);
    togglePassBtn.setAttribute('aria-label', isPass ? 'Hide password' : 'Show password');
  });

  // ── Panel switching ───────────────────────────────────────────────────────
  showForgotBtn.addEventListener('click', () => {
    hideAlert(loginAlert);
    showPanel('forgot');
    forgotEmail.focus();
  });
  backToLogin.addEventListener('click', () => {
    hideAlert(forgotAlert);
    hideAlert(forgotSuccess);
    showPanel('login');
    emailInput.focus();
  });

  // ── Login submit ──────────────────────────────────────────────────────────
  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideAlert(loginAlert);

    const email    = emailInput.value.trim();
    const password = passwordInput.value;

    if (!email || !password) {
      showAlert(loginAlert, 'Please enter both your email and password.');
      return;
    }

    setLoading(loginBtn, true);

    try {
      const res  = await fetch('/api/admin/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();

      /* The password was right and the second step is on: ask for the
         code. Nothing is signed in until it comes back. */
      if (res.ok && data.status === '2fa_required' && data.challenge) {
        challenge = data.challenge;
        setLoading(loginBtn, false);
        passwordInput.value = '';
        setBackupMode(false);
        showPanel('2fa');
        tfaCode.value = '';
        tfaCode.focus();
        return;
      }

      if (!res.ok || data.status !== 'success') {
        showAlert(loginAlert, data.message || 'Login failed. Please check your credentials.');
        setLoading(loginBtn, false);
        return;
      }

      if (data.token) sessionStorage.setItem('ebutech_admin_token', data.token);
      window.location.href = afterLogin();
    } catch {
      showAlert(loginAlert, 'Could not reach the server. Please check your connection.');
      setLoading(loginBtn, false);
    }
  });

  // ── Two-step verification ─────────────────────────────────────────────────
  function setBackupMode(on) {
    backupMode = on;
    hideAlert(tfaAlert);
    tfaCode.value = '';
    tfaCode.setAttribute('inputmode', on ? 'text' : 'numeric');
    tfaCode.setAttribute('maxlength', on ? '12' : '7');
    tfaCode.setAttribute('placeholder', on ? 'abcd-efgh' : '123 456');
    tfaCode.setAttribute('autocomplete', on ? 'off' : 'one-time-code');
    tfaLabel.textContent = on ? 'Backup code' : 'Authentication code';
    tfaLead.textContent = on
      ? 'Enter one of the backup codes you saved when you turned on two-step verification. Each works once.'
      : 'Open your authenticator app (Google Authenticator or similar) and enter the 6-digit code for EBUTECH.';
    document.getElementById('tfaBackupBtn').textContent = on ? 'Use the code from my app' : 'Lost your phone? Use a backup code';
  }
  document.getElementById('tfaBackupBtn').addEventListener('click', () => { setBackupMode(!backupMode); tfaCode.focus(); });
  document.getElementById('tfaBackBtn').addEventListener('click', () => {
    challenge = null;
    hideAlert(tfaAlert);
    showPanel('login');
    passwordInput.focus();
  });
  // Six digits submit themselves, as an authenticator code does on a phone.
  tfaCode.addEventListener('input', () => {
    if (backupMode) return;
    tfaCode.value = tfaCode.value.replace(/[^\d]/g, '').slice(0, 6);
    if (tfaCode.value.length === 6 && !tfaBtn.disabled) tfaForm.requestSubmit();
  });
  tfaForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideAlert(tfaAlert);
    const code = tfaCode.value.trim();
    if (!backupMode && !/^\d{6}$/.test(code)) { showAlert(tfaAlert, 'Enter the 6-digit code from your app.'); return; }
    if (backupMode && code.replace(/[^a-z0-9]/gi, '').length < 8) { showAlert(tfaAlert, 'Enter a backup code, like abcd-efgh.'); return; }
    setLoading(tfaBtn, true);
    try {
      const res = await fetch('/api/admin/auth/login/2fa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ challenge, code }),
      });
      const data = await res.json();
      if (!res.ok || data.status !== 'success') {
        showAlert(tfaAlert, data.message || 'That code did not work.');
        setLoading(tfaBtn, false);
        tfaCode.value = '';
        tfaCode.focus();
        // A timed-out challenge: back to the password.
        if (res.status === 401 && /timed out/i.test(data.message || '')) { challenge = null; setTimeout(() => showPanel('login'), 1600); }
        return;
      }
      if (data.token) sessionStorage.setItem('ebutech_admin_token', data.token);
      window.location.href = afterLogin();
    } catch {
      showAlert(tfaAlert, 'Could not reach the server. Please check your connection.');
      setLoading(tfaBtn, false);
    }
  });

  // ── Forgot password submit ────────────────────────────────────────────────
  forgotForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideAlert(forgotAlert);
    hideAlert(forgotSuccess);

    const email = forgotEmail.value.trim();
    if (!email) { showAlert(forgotAlert, 'Please enter your email address.'); return; }

    setLoading(forgotBtn, true);

    try {
      const res  = await fetch('/api/admin/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();

      if (!res.ok) {
        showAlert(forgotAlert, data.message || 'Something went wrong. Please try again.');
        setLoading(forgotBtn, false);
        return;
      }

      // Show success
      forgotSuccess.classList.remove('hidden');
      showAlert(forgotSuccess, data.message || 'If that email is registered, a reset link has been sent.', false);
      forgotForm.style.display = 'none';

      // Dev mode: show the reset URL directly
      if (data.devResetURL) {
        const devBox = document.createElement('div');
        devBox.className = 'dev-reset-url';
        devBox.innerHTML = `<strong>⚠️ Dev Mode – Reset URL:</strong><br><a href="${data.devResetURL}">${data.devResetURL}</a>`;
        forgotSuccess.insertAdjacentElement('afterend', devBox);
      }
    } catch {
      showAlert(forgotAlert, 'Could not reach the server. Please check your connection.');
      setLoading(forgotBtn, false);
    }
  });

  // ── Skip login if already authenticated ───────────────────────────────────
  (async () => {
    try {
      const res = await fetch('/api/admin/auth/me', { method: 'GET', credentials: 'include' });
      if (res.ok) window.location.href = afterLogin();
    } catch { /* show login form normally */ }
  })();

  // ── Footer year ───────────────────────────────────────────────────────────
  const footYear = document.getElementById('footYear');
  if (footYear) footYear.textContent = new Date().getFullYear();

})();
