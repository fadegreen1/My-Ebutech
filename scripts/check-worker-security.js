#!/usr/bin/env node
/* check-worker-security.js: the worker panel's loopholes, closed and kept so.
 *
 * The owner asked for a full security audit of the worker side, from signing
 * in to inside the app. These are the holes it found, each driven against the
 * REAL middleware and controllers with the database calls stubbed (no Mongo is
 * needed, so this runs anywhere):
 *
 *   1. a token signed with another algorithm, or with none, is refused
 *   2. a signed-out token is refused (logout revokes it; it used to only clear
 *      the cookie, so a copied token worked for the rest of its week)
 *   3. the email-gate grant (kind worker_access) is not a session
 *   4. a PIN that is not text is refused before it reaches bcrypt
 *   5. a wrong PIN on the payout form counts against the sign-in lockout, and a
 *      locked account is refused there without the PIN being checked
 *   6. fifty arrival-code guesses at once get at most five tries
 *   7. Job done sent twice at once completes once
 *   8. I've arrived sent twice at once mints one code
 */
'use strict';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-worker-security-secret';
const jwt = require('jsonwebtoken');
const path = require('path');

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { failures += 1; console.log(`  FAIL  ${m}`); };
const check = (cond, good, why) => (cond ? ok(good) : bad(why));

// The payment step after completion is not under test: make it a no-op.
const pmPath = require.resolve(path.join(__dirname, '../utils/paymentMode'));
require.cache[pmPath] = { id: pmPath, filename: pmPath, loaded: true, exports: { paymentMode: async () => ({ mode: 'none' }) } };

const Worker = require('../models/Worker');
const RevokedToken = require('../models/RevokedToken');
const ContactInquiry = require('../models/ContactInquiry');
const { protectWorker } = require('../middleware/workerAuth');
const auth = require('../controllers/workerAuthController');
const jobs = require('../controllers/workerJobController');
const payout = require('../controllers/workerPayoutAccountController');

const WID = '64b000000000000000000001';
const run = (fn, req) => new Promise((resolve) => {
  const res = {
    statusCode: 200, body: null, cookies: {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; resolve({ res: this, err: null }); return this; },
    cookie(k, v) { this.cookies[k] = v; return this; },
  };
  Promise.resolve(fn(req, res, (err) => resolve({ res, err: err || null }))).catch((e) => resolve({ res, err: e }));
});
const errStatus = (r) => (r.err ? (r.err.statusCode || 500) : r.res.statusCode);

(async () => {
  console.log('\ncheck-worker-security: the worker panel, signing in to inside the app');
  const liveWorker = { _id: WID, isActive: true, accessEnabled: true, pinChangedAt: null };
  Worker.findById = async () => liveWorker;
  const revoked = new Set();
  RevokedToken.exists = async (q) => (revoked.has(q.jti) ? { _id: 1 } : null);
  RevokedToken.updateOne = async (q, u) => { revoked.add(u.$setOnInsert.jti); return { upsertedCount: 1 }; };
  const viaHeader = (t) => ({ headers: { authorization: `Bearer ${t}` }, cookies: {} });

  // 1. algorithms
  {
    const none = jwt.sign({ id: WID, kind: 'worker' }, '', { algorithm: 'none' });
    const r = await run(protectWorker, viaHeader(none));
    check(r.err && r.err.statusCode === 401, 'a token with no signature is refused', 'an unsigned token was accepted');
    const hs512 = jwt.sign({ id: WID, kind: 'worker' }, process.env.JWT_SECRET, { algorithm: 'HS512' });
    const r2 = await run(protectWorker, viaHeader(hs512));
    check(r2.err && r2.err.statusCode === 401, 'a token signed with another algorithm is refused', 'the algorithm is not pinned');
  }

  // 2. sign-in mints a session id; sign out revokes it
  let token;
  {
    const w = {
      ...liveWorker, workerNumber: 'EBW-AAAA1111', fullName: 'Test Worker', accessEnabled: true,
      correctPin: async (p) => p === 'right1', save: async () => {},
    };
    Worker.findOne = () => ({ select: async () => w });
    const r = await run(auth.login, { body: { workerNumber: 'EBW-AAAA1111', pin: 'right1' }, headers: {}, ip: '1' });
    token = r.res.body && r.res.body.token;
    const d = token ? jwt.decode(token) : {};
    check(!!(d && d.jti), 'a session carries its own id (jti)', 'sign-in issued a token with no jti, so it cannot be revoked');

    const before = await run(protectWorker, viaHeader(token));
    check(!before.err, 'and that session opens the panel', `a fresh session was refused: ${before.err && before.err.message}`);
    // Sign out reads req.workerSession, which protectWorker sets on the request.
    const req2 = viaHeader(token);
    await run(protectWorker, req2);
    await run(auth.logout, req2);
    const after = await run(protectWorker, viaHeader(token));
    check(after.err && after.err.statusCode === 401, 'after Sign out the same token is refused', 'a signed-out token still opens the panel');
  }

  // 3. the email-gate grant is not a session
  {
    const grant = jwt.sign({ id: WID, kind: 'worker_access' }, process.env.JWT_SECRET, { algorithm: 'HS256' });
    const r = await run(protectWorker, viaHeader(grant));
    check(r.err && r.err.statusCode === 401, 'the email-verification grant is not a session', 'a worker_access grant opened the panel');
  }

  // 4. a PIN that is not text
  {
    let compared = false;
    const w = { ...liveWorker, workerNumber: 'EBW-BBBB2222', correctPin: async () => { compared = true; return false; }, save: async () => {} };
    Worker.findOne = () => ({ select: async () => w });
    const r = await run(auth.login, { body: { workerNumber: 'EBW-BBBB2222', pin: { $gt: '' } }, headers: {}, ip: '1' });
    check(errStatus(r) === 400 && !compared, 'a PIN that is an object is refused before it is compared', `an object PIN got status ${errStatus(r)}${compared ? ' and was compared' : ''}`);
  }

  // 5. the payout form's PIN shares the lockout
  {
    process.env.PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY || 'sk_test_check';
    const w = {
      _id: WID, workerNumber: 'EBW-CCCC3333', fullName: 'Pay Worker', pinAttempts: 0, pinLockedUntil: null,
      correctPin: async () => false, save: async () => {}, payout: {},
    };
    Worker.findById = () => ({ select: async () => w });
    const body = { accountNumber: '0123456789', bankCode: '058', pin: '0000' };
    let last;
    for (let i = 0; i < 5; i += 1) last = await run(payout.setPayoutAccount, { body, worker: { _id: WID }, ip: '1' });
    check(w.pinAttempts === 5, 'five wrong PINs on the payout form count as five failures', `the payout form counted ${w.pinAttempts} of 5 wrong PINs`);
    const locked = await run(payout.setPayoutAccount, { body: { ...body, pin: 'right1' }, worker: { _id: WID }, ip: '1' });
    check(locked.res.statusCode === 429 && locked.res.body && locked.res.body.code === 'PIN_LOCKED',
      'and the sixth is refused as locked, even with the right PIN', `after five wrong PINs the payout form answered ${locked.res.statusCode} ${JSON.stringify(locked.res.body)}`);
    Worker.findById = async () => liveWorker;
    void last;
  }

  // 6. fifty arrival guesses at once
  {
    let attempts = 0;
    const job = {
      _id: 'j1', stage: 'arrived', isRemote: false, trackingCode: 'EBT-X',
      assignedWorker: { id: WID }, arrival: { codeHash: 'not-this', attempts: 0 }, save: async () => {},
    };
    ContactInquiry.findById = () => ({ select: async () => ({ ...job, arrival: { ...job.arrival } }) });
    ContactInquiry.updateOne = async (q) => {
      if (q.$or) { if (attempts < 5) { attempts += 1; return { modifiedCount: 1 }; } return { modifiedCount: 0 }; }
      return { modifiedCount: 0 };
    };
    const guesses = Array.from({ length: 50 }, (_, i) => run(jobs.validateArrival, {
      params: { id: 'j1' }, worker: { _id: WID, workerNumber: 'EBW-X' }, body: { code: String(100000 + i) },
    }));
    const out = await Promise.all(guesses);
    const checked = out.filter((r) => errStatus(r) === 400).length;
    const refused = out.filter((r) => errStatus(r) === 429).length;
    check(checked <= 5 && refused >= 45, `fifty guesses at once: ${checked} checked, ${refused} refused`, `fifty simultaneous guesses got ${checked} checks (more than five)`);
  }

  // 7. Job done twice at once
  {
    let stage = 'in_progress';
    const mk = () => ({
      _id: 'j2', stage: 'in_progress', isRemote: false, trackingCode: 'EBT-Y', assignedWorker: { id: WID },
      stageTimes: {}, save: async () => {},
    });
    ContactInquiry.findById = () => ({ select: async () => mk() });
    ContactInquiry.updateOne = async (q, u) => {
      if (q.stage === 'in_progress' && stage === 'in_progress') { stage = u.$set.stage; return { modifiedCount: 1 }; }
      return { modifiedCount: 0 };
    };
    const req = () => ({ params: { id: 'j2' }, worker: { _id: WID, workerNumber: 'EBW-X' }, body: { amount: 5000 }, headers: {} });
    const [a, b] = await Promise.all([run(jobs.complete, req()), run(jobs.complete, req())]);
    const wins = [a, b].filter((r) => !r.err && r.res.statusCode === 200).length;
    const lost = [a, b].filter((r) => errStatus(r) === 409).length;
    check(wins === 1 && lost === 1, 'Job done sent twice at once completes once', `two simultaneous completions: ${wins} succeeded, ${lost} refused`);
  }

  // 8. I've arrived twice at once
  {
    let stage = 'en_route';
    ContactInquiry.findById = () => ({ select: async () => ({
      _id: 'j3', stage: 'en_route', isRemote: false, trackingCode: 'EBT-Z', assignedWorker: { id: WID },
      stageTimes: {}, save: async () => {}, phone: null, email: null,
    }) });
    ContactInquiry.updateOne = async (q, u) => {
      if (q.stage && q.stage.$in && q.stage.$in.includes(stage)) { stage = u.$set.stage; return { modifiedCount: 1 }; }
      return { modifiedCount: 0 };
    };
    const req = () => ({ params: { id: 'j3' }, worker: { _id: WID, workerNumber: 'EBW-X' }, body: {}, headers: {} });
    const [a, b] = await Promise.all([run(jobs.arrived, req()), run(jobs.arrived, req())]);
    const wins = [a, b].filter((r) => !r.err && r.res.statusCode === 200).length;
    check(wins === 1, 'I have arrived sent twice at once mints one code', `two simultaneous arrivals: ${wins} succeeded`);
  }

  // 9. Change PIN with the current PIN: shares the lockout, rotates the session
  {
    let pinSet = null;
    const w = {
      _id: WID, workerNumber: 'EBW-DDDD4444', fullName: 'Pin Worker', email: null, pinAttempts: 0, pinLockedUntil: null,
      correctPin: async (p) => p === 'old123', setPin: async (p) => { pinSet = p; }, save: async () => {},
    };
    Worker.findById = () => ({ select: async () => w });
    const req = (body) => ({ body, worker: { _id: WID }, headers: {} });
    const obj = await run(auth.changePin, req({ method: 'pin', currentPin: 'old123', newPin: { $ne: '' } }));
    check(errStatus(obj) === 400 && pinSet === null, 'a new PIN that is not text is refused', `an object new PIN got ${errStatus(obj)}`);
    for (let i = 0; i < 5; i += 1) await run(auth.changePin, req({ method: 'pin', currentPin: 'nope', newPin: 'new4567' }));
    check(w.pinAttempts === 5, 'five wrong current PINs count against the sign-in lockout', `change PIN counted ${w.pinAttempts} of 5`);
    const locked = await run(auth.changePin, req({ method: 'pin', currentPin: 'old123', newPin: 'new4567' }));
    check(locked.res.statusCode === 429 && locked.res.body.code === 'PIN_LOCKED' && pinSet === null,
      'and a locked account cannot change its PIN, even with the right one', `locked change answered ${locked.res.statusCode}`);
    w.pinAttempts = 0; w.pinLockedUntil = null; auth.pinGuard.clearFailures('EBW-DDDD4444', w);
    const good = await run(auth.changePin, req({ method: 'pin', currentPin: 'old123', newPin: 'new4567', confirmPin: 'new4567' }));
    const tok = good.res.body && good.res.body.token;
    check(good.res.statusCode === 200 && pinSet === 'new4567' && !!(tok && jwt.decode(tok).jti),
      'the right current PIN changes it and hands back a new session', `a good change answered ${good.res.statusCode}, pin ${pinSet}`);
    Worker.findById = async () => liveWorker;
  }

  // 10. Change PIN by email code: fifty at once get five looks
  {
    const { hashToken } = require('../utils/workerCredentials');
    let attempts = 0;
    let pinSet = null;
    const w = {
      _id: WID, workerNumber: 'EBW-EEEE5555', fullName: 'Code Worker', email: 'w@example.com',
      pinOtpHash: hashToken('424242'), pinOtpExpires: new Date(Date.now() + 600000), pinOtpAttempts: 0,
      setPin: async (p) => { pinSet = p; }, save: async () => {}, correctPin: async () => false,
    };
    Worker.findById = () => ({ select: async () => w });
    Worker.updateOne = async (q) => {
      if (q.$or) { if (attempts < 5) { attempts += 1; return { modifiedCount: 1 }; } return { modifiedCount: 0 }; }
      return { modifiedCount: 0 };
    };
    const out = await Promise.all(Array.from({ length: 50 }, (_, i) => run(auth.changePin, {
      body: { method: 'email', code: String(100000 + i), newPin: 'abc1234' }, worker: { _id: WID }, headers: {},
    })));
    const looked = out.filter((r) => errStatus(r) === 400).length;
    check(looked <= 5 && pinSet === null, `fifty email codes at once: ${looked} looked at, none changed the PIN`,
      `fifty simultaneous codes got ${looked} looks`);
    Worker.findById = async () => liveWorker;
  }

  // 11. Forgotten PIN goes to a person, once
  {
    const SupportConversation = require('../models/SupportConversation');
    const svc = require('../utils/supportService');
    const made = [];
    let handed = null;
    SupportConversation.findOne = () => ({ lean: async () => (made.length ? { ...made[0], status: 'open' } : null) });
    SupportConversation.create = async (d) => { const c = { _id: 'c1', ...d }; made.push(c); return { toObject: () => c }; };
    svc.audit = () => {};
    svc.addCustomerMessage = async () => ({ message: {}, conversation: made[0] });
    svc.handToPerson = async (id, o) => { handed = o; return { ...made[0], handler: 'queue' }; };
    const req = () => ({ body: {}, worker: { _id: WID, fullName: 'F W', workerNumber: 'EBW-X' }, headers: {} });
    const a = await run(auth.forgotPin, req());
    const b = await run(auth.forgotPin, req());
    check(a.res.statusCode === 201 && handed && handed.reason === 'pin_reset' && a.res.body.data.conversation.with === 'waiting',
      'Forgot PIN hands the request to a person', `forgot answered ${a.res.statusCode}, handoff ${JSON.stringify(handed)}`);
    check(made.length === 1 && b.res.statusCode === 201, 'and asking twice opens the same request', `asking twice made ${made.length} requests`);
  }

  // 12. The earnings currency takes only a listed code, as text
  {
    const w = { displayCurrency: 'USD', save: async () => {}, _id: WID };
    const bad = await run(auth.updatePreferences, { body: { displayCurrency: { $ne: 'x' } }, worker: w });
    const odd = await run(auth.updatePreferences, { body: { displayCurrency: 'BTC' }, worker: w });
    const good = await run(auth.updatePreferences, { body: { displayCurrency: 'NGN' }, worker: w });
    check(errStatus(bad) === 400 && errStatus(odd) === 400 && w.displayCurrency === 'NGN' && good.res.statusCode === 200,
      'the earnings currency accepts only a listed code', `preferences answered ${errStatus(bad)}, ${errStatus(odd)}, ${good.res.statusCode}`);
  }

  console.log(failures ? `\n${failures} loophole(s) open.` : '\nEvery loophole the audit found stays closed.');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
