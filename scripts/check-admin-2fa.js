/**
 * check-admin-2fa.js — two-step verification on the admin sign-in.
 *
 * The owner asked for Google Authenticator on the admin panel. This holds
 * the whole of it, against the real controller and middleware with a
 * stand-in Admin model (no database):
 *   1. The codes are RFC 6238's (the standard's own published vectors).
 *   2. With it on, the password alone returns a challenge and creates no
 *      session; the challenge is refused as a session token.
 *   3. The right code signs in; the same code twice is refused (replay); a
 *      backup code works once; five wrong codes lock the step for 15 minutes.
 *   4. Setup needs the password again, the secret is stored encrypted, the
 *      first code turns it on and returns ten backup codes stored as hashes.
 *   5. Turning it off needs the password AND a code.
 *   6. A password-reset link no longer signs anybody in past it.
 *   7. Nothing secret reaches the browser: no secret, no backup hashes, no
 *      reset token, no session list.
 *   8. The admin login validator keeps a Gmail address as typed (the dots in
 *      "ebutech.global@gmail.com" were stripped, so such an admin could never
 *      sign in).
 *
 * Run: node scripts/check-admin-2fa.js
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-secret-for-2fa';
const jwt = require('jsonwebtoken');
const totp = require('../utils/totp');
const { encrypt, decrypt } = require('../utils/fieldCrypto');

let problems = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { problems += 1; console.log(`  FAIL  ${m}`); };

// ── A stand-in Admin model ────────────────────────────────────────────────
const Admin = require('../models/Admin');
let DB;
function makeAdmin(over) {
  const doc = Object.assign({
    _id: 'a1', name: 'Ada', email: 'ada@ebutech.test', role: 'admin', isActive: true,
    password: 'hash:right-password', sessions: [], twoFactor: { enabled: false },
    passwordResetToken: 'resethash', passwordResetExpires: new Date(Date.now() + 3600e3),
  }, over);
  doc.correctPassword = async (cand) => cand === 'right-password';
  doc.save = async () => doc;
  doc.markModified = () => {};
  doc.toObject = () => { const o = JSON.parse(JSON.stringify(doc)); return o; };
  doc.changedPasswordAfter = () => false;
  return doc;
}
const q = (v) => ({ select() { return this; }, then(r, j) { return Promise.resolve(v).then(r, j); } });
Admin.findOne = (f) => q(f._id ? (String(f._id) === String(DB._id) ? DB : null) : (f.email === DB.email ? DB : null));
Admin.findById = (id) => q(String(id) === String(DB._id) ? DB : null);
require('../utils/requestContext').geolocateIp = async () => 'Port Harcourt';

const ctl = require('../controllers/authController');
const { protect } = require('../middleware/auth');

function call(fn, body, extra) {
  return new Promise((resolve) => {
    const req = Object.assign({ body: body || {}, params: {}, headers: { 'user-agent': 'check' }, ip: '1.2.3.4', socket: {}, cookies: {} }, extra || {});
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      cookie() { return this; },
      json(b) { resolve({ status: this.statusCode, body: b }); return this; },
    };
    fn(req, res, (err) => resolve({ status: err ? err.statusCode || 500 : 200, error: err ? err.message : null }));
  });
}

(async () => {
  console.log('\n1. RFC 6238 codes');
  const key = Buffer.from('12345678901234567890');
  const vec = [[59, '94287082'], [1111111109, '07081804'], [1234567890, '89005924'], [20000000000, '65353130']];
  if (vec.every(([t, w]) => totp.codeAt(key, Math.floor(t / 30), 'sha1', 8) === w)) ok('the standard\'s published test values all match');
  else bad('a published RFC 6238 value does not match');

  console.log('\n2. The password alone is not enough');
  const secret = totp.newSecret();
  DB = makeAdmin({ twoFactor: { enabled: true, secret: encrypt(secret), backupCodes: ['x', totp.hashBackup('abcd-efgh')], failures: 0 } });
  const first = await call(ctl.login, { email: 'ada@ebutech.test', password: 'right-password' });
  if (first.body && first.body.status === '2fa_required' && first.body.challenge && !first.body.token && DB.sessions.length === 0) ok('the right password answers with a challenge, and no session exists');
  else bad(`password step: ${JSON.stringify(first.body || first.error)}`);
  const asSession = await call(protect, {}, { headers: { authorization: 'Bearer ' + first.body.challenge } });
  if (asSession.status === 401) ok('the challenge is refused as a session token');
  else bad('the challenge was accepted as a session');
  const wrongPw = await call(ctl.login, { email: 'ada@ebutech.test', password: 'nope' });
  if (wrongPw.status === 401) ok('a wrong password is still a plain refusal');
  else bad('a wrong password was not refused');

  console.log('\n3. The code');
  const now = totp.codeAt(secret, totp.stepOf());
  const good = await call(ctl.loginTwoFactor, { challenge: first.body.challenge, code: now });
  const sent = good.body && good.body.data && good.body.data.admin;
  if (good.body && good.body.status === 'success' && good.body.token && DB.sessions.length === 1) ok('the right code signs in and creates the session');
  else bad(`right code: ${JSON.stringify(good.body || good.error)}`);
  const replay = await call(ctl.loginTwoFactor, { challenge: first.body.challenge, code: now });
  if (replay.status === 401) ok('the same code a second time is refused');
  else bad('a used code was accepted again');
  const backup = await call(ctl.loginTwoFactor, { challenge: first.body.challenge, code: 'ABCD-EFGH' });
  const backupAgain = await call(ctl.loginTwoFactor, { challenge: first.body.challenge, code: 'abcd-efgh' });
  if (backup.body && backup.body.status === 'success' && backupAgain.status === 401) ok('a backup code works once, then never again');
  else bad(`backup code: ${JSON.stringify([backup.body && backup.body.status, backupAgain.status])}`);
  for (let i = 0; i < 5; i += 1) await call(ctl.loginTwoFactor, { challenge: first.body.challenge, code: '000000' });
  const locked = await call(ctl.loginTwoFactor, { challenge: first.body.challenge, code: totp.codeAt(secret, totp.stepOf() + 1) });
  if (locked.status === 429 && /Try again in/.test(locked.error || '')) ok('five wrong codes lock the step, even against a right one');
  else bad(`after five wrong codes: ${locked.status} ${locked.error}`);
  const expired = jwt.sign({ id: 'a1', purpose: 'admin-2fa' }, process.env.JWT_SECRET, { expiresIn: -10 });
  DB.twoFactor.lockedUntil = undefined;
  if ((await call(ctl.loginTwoFactor, { challenge: expired, code: now })).status === 401) ok('an expired challenge is refused');
  else bad('an expired challenge was accepted');

  console.log('\n7. Nothing secret reaches the browser');
  const leaked = JSON.stringify(sent || {});
  if (sent && !/secret|backupCodes|password|sessions|passwordReset/.test(leaked) && sent.twoFactor && sent.twoFactor.enabled === true) ok('the signed-in admin carries only "two-step: on"');
  else bad(`sent to the browser: ${leaked.slice(0, 300)}`);

  console.log('\n4. Setting it up');
  DB = makeAdmin();
  const auth = { admin: DB, sessionId: 's1' };
  DB.sessions = [{ sid: 's1' }, { sid: 's2' }];
  const noPw = await call(ctl.twoFactorSetup, { password: 'nope' }, auth);
  if (noPw.status === 401) ok('setup asks for the password again');
  else bad('setup did not ask for the password');
  const setup = await call(ctl.twoFactorSetup, { password: 'right-password' }, auth);
  const d = setup.body && setup.body.data;
  if (d && /^[A-Z2-7]{32}$/.test(d.secret) && /^otpauth:\/\/totp\/EBUTECH(:|%3A)/.test(d.otpauth) && /[?&]issuer=EBUTECH(&|$)/.test(d.otpauth) && /^data:image\/png;base64,/.test(d.qr)) ok('a key, the authenticator link and its QR code');
  else bad(`setup answered ${JSON.stringify(setup.body || setup.error).slice(0, 200)}`);
  if (DB.twoFactor.pendingSecret && DB.twoFactor.pendingSecret !== d.secret && decrypt(DB.twoFactor.pendingSecret) === d.secret && !DB.twoFactor.enabled) ok('the secret is stored encrypted, and nothing is on until a code comes back');
  else bad('the pending secret is stored in the clear, or it switched on early');
  const en = await call(ctl.twoFactorEnable, { code: totp.codeAt(d.secret, totp.stepOf()) }, auth);
  const codes = en.body && en.body.data && en.body.data.backupCodes;
  if (DB.twoFactor.enabled && codes && codes.length === 10 && DB.twoFactor.backupCodes.every((h) => /^[0-9a-f]{64}$/.test(h)) && !DB.twoFactor.pendingSecret)
    ok('the first code turns it on; ten backup codes, stored only as hashes');
  else bad(`enable: ${JSON.stringify(en.body || en.error).slice(0, 200)}`);
  if (DB.sessions.length === 1 && DB.sessions[0].sid === 's1') ok('every other device is signed out');
  else bad(`sessions after enabling: ${JSON.stringify(DB.sessions)}`);

  console.log('\n5. Turning it off');
  const offPwOnly = await call(ctl.twoFactorDisable, { password: 'right-password', code: '000000' }, auth);
  DB.twoFactor.lockedUntil = undefined; DB.twoFactor.failures = 0;
  const off = await call(ctl.twoFactorDisable, { password: 'right-password', code: codes[0] }, auth);
  if (offPwOnly.status === 400 && off.body && off.body.status === 'success' && !DB.twoFactor.enabled && !DB.twoFactor.secret) ok('it takes the password and a code; then the secret is gone');
  else bad(`disable: ${offPwOnly.status}, ${JSON.stringify(off.body || off.error)}`);

  console.log('\n6. A reset link is not the second step');
  DB = makeAdmin({ twoFactor: { enabled: true, secret: encrypt(secret) } });
  const Real = Admin.findOne;
  Admin.findOne = (f) => q(f.passwordResetToken ? DB : Real(f));
  const reset = await call(ctl.resetPassword, { newPassword: 'brand-new-pass', confirmPassword: 'brand-new-pass' }, { params: { token: 'tok' } });
  Admin.findOne = Real;
  if (reset.body && reset.body.status === '2fa_required' && !reset.body.token && DB.sessions.length === 0) ok('after a reset, the code is still asked for and every device is signed out');
  else bad(`reset with two-step on: ${JSON.stringify(reset.body || reset.error).slice(0, 200)}`);

  console.log('\n8. A Gmail address as typed');
  const v = require('../middleware/validators');
  const req = { body: { email: 'Ebutech.Global@Gmail.com', password: '12345678' } };
  for (const r of v.adminLoginRules) await r.run(req);
  if (req.body.email === 'ebutech.global@gmail.com') ok('"Ebutech.Global@Gmail.com" is looked up as ebutech.global@gmail.com');
  else bad(`the login looks up "${req.body.email}"`);

  console.log(problems ? `\n${problems} problem(s).` : '\nAll good.');
  process.exit(problems ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
