/**
 * check-security-audit.js — the holes the NEW-64 audit closed stay closed.
 *
 * Drives the real controllers and middleware with the database calls stubbed
 * (no Mongo needed), and asserts each attack is refused while the honest path
 * still works:
 *
 *   1. The arrival code is never released on the PHONE (the assigned worker can
 *      see it). Email, or the booking's own signed-in account, only.
 *   2. Cancelling a booking: the same proof.
 *   3. Changing a profile phone clears its verified mark.
 *   4. A client session issued before a password change is refused.
 *   5. A worker session issued before a PIN change is refused.
 *   6. Admin forgot-password answers the same whether or not mail delivery
 *      failed (no account oracle).
 *   7. An unverified email owns no bookings (utils/bookingScope.js).
 *
 * Run: node scripts/check-security-audit.js
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-secret';
const path = require('path');
const jwt = require('jsonwebtoken');
const ROOT = path.join(__dirname, '..');
const r = (p) => require(path.join(ROOT, p));

let problems = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { problems += 1; console.log(`  FAIL  ${m}`); };
const check = (cond, good, why) => (cond ? ok(good) : bad(why));

// A response double that records what was sent.
function resDouble() {
  const res = { statusCode: 200, body: null, cookies: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.cookie = (k, v) => { res.cookies[k] = v; return res; };
  res.sendStatus = (c) => { res.statusCode = c; return res; };
  return res;
}
// Run a controller; resolves with { res, err }.
function run(fn, req) {
  return new Promise((resolve) => {
    const res = resDouble();
    let done = false;
    const next = (err) => { if (!done) { done = true; resolve({ res, err }); } };
    Promise.resolve(fn(req, res, next)).then(() => { if (!done) { done = true; resolve({ res, err: null }); } });
  });
}

(async () => {
  const ContactInquiry = r('models/ContactInquiry');
  const Client = r('models/Client');
  const Worker = r('models/Worker');
  const contact = r('controllers/contactController');

  const booking = (over) => Object.assign({
    _id: 'b1', trackingCode: 'EBU-AAAAAA', email: 'ada@example.com', phone: '08012345678',
    stage: 'arrived', isRemote: false, clientAccount: null,
    arrival: { code: '4417', clientLookups: 0, sentAt: new Date() },
    async save() { return this; },
  }, over || {});
  let current = booking();
  ContactInquiry.findOne = () => ({ select: () => Promise.resolve(current), then: (f, g) => Promise.resolve(current).then(f, g) });

  console.log('\n1. The arrival code is never released on the phone');
  {
    current = booking();
    const a = await run(contact.getArrivalCode, { params: { code: 'EBU-AAAAAA' }, body: { phone: '08012345678' } });
    check(a.err && a.err.statusCode >= 400 && !(a.res.body && a.res.body.data && a.res.body.data.code),
      `the phone alone is refused (${a.err && a.err.statusCode})`,
      'the arrival code was released on the client PHONE, which the assigned worker can see');

    current = booking();
    const b = await run(contact.getArrivalCode, { params: { code: 'EBU-AAAAAA' }, body: { email: 'Ada@Example.com' } });
    const got = b.res.body && b.res.body.data && (b.res.body.data.code || b.res.body.data.arrivalCode);
    check(!b.err && !!got, 'the booking email releases it', `the booking email was refused: ${b.err && b.err.message}`);

    current = booking({ clientAccount: 'c-ada' });
    const c = await run(contact.getArrivalCode, { params: { code: 'EBU-AAAAAA' }, body: {}, client: { _id: 'c-ada' } });
    check(!c.err, "the booking's own signed-in account needs nothing more", `the owner was refused: ${c.err && c.err.message}`);

    current = booking();
    const d = await run(contact.getArrivalCode, {
      params: { code: 'EBU-AAAAAA' }, body: { phone: '08012345678' },
      client: { _id: 'c-other', email: 'ada@example.com', emailVerifiedAt: null },
    });
    check(!!d.err, 'an account with the email UNVERIFIED and the phone is still refused',
      'an unverified account plus the phone got the arrival code');
  }

  console.log('\n2. Cancelling takes the same proof');
  {
    current = booking({ stage: 'assigned' });
    const a = await run(contact.cancelBooking, { params: { code: 'EBU-AAAAAA' }, body: { phone: '08012345678' } });
    check(a.err && a.err.statusCode === 403, 'the phone alone cannot cancel', 'a booking was cancelled on the phone the worker can see');
  }

  console.log('\n3. A changed profile phone loses its verified mark');
  {
    const auth = r('controllers/clientAuthController');
    const me = {
      _id: 'c1', email: 'ada@example.com', emailVerifiedAt: new Date(), phone: '+2348011111111', phoneVerifiedAt: new Date(),
      async save() { return this; },
    };
    Client.findById = () => ({ select: () => ({ lean: () => ({ catch: () => Promise.resolve(null) }) }) });
    await run(auth.updateMe, { client: me, body: { phone: '08022222222' } });
    check(me.phoneVerifiedAt === null, 'the new number is unverified', 'the verified mark survived a phone change: a stranger\'s number would read their bookings');
    const same = Object.assign({}, me, { phone: '2348022222222', phoneVerifiedAt: new Date(), async save() { return this; } });
    await run(auth.updateMe, { client: same, body: { phone: '+2348022222222' } });
    check(!!same.phoneVerifiedAt, 'saving the same number keeps it verified', 'saving an unchanged number cleared its verified mark');
  }

  console.log('\n4. A client session from before a password change is refused');
  {
    const { protectClient } = r('middleware/clientAuth');
    const iat = Math.floor(Date.now() / 1000) - 3600;
    const token = jwt.sign({ id: 'c1', kind: 'client', iat }, process.env.JWT_SECRET);
    Client.findById = () => ({ select: () => Promise.resolve({ _id: 'c1', isActive: true, passwordChangedAt: new Date() }) });
    const a = await run(protectClient, { headers: { authorization: `Bearer ${token}` }, cookies: {} });
    check(a.err && a.err.statusCode === 401, 'the old session is over', 'a session issued before the password reset still works');
    const fresh = jwt.sign({ id: 'c1', kind: 'client' }, process.env.JWT_SECRET);
    Client.findById = () => ({ select: () => Promise.resolve({ _id: 'c1', isActive: true, passwordChangedAt: new Date(Date.now() - 500) }) });
    const b = await run(protectClient, { headers: { authorization: `Bearer ${fresh}` }, cookies: {} });
    check(!b.err, 'the session issued with the change works', `the new session was refused: ${b.err && b.err.message}`);
  }

  console.log('\n5. A worker session from before a PIN change is refused');
  {
    const { protectWorker } = r('middleware/workerAuth');
    const iat = Math.floor(Date.now() / 1000) - 3600;
    const token = jwt.sign({ id: 'w1', kind: 'worker', iat }, process.env.JWT_SECRET);
    Worker.findById = () => Promise.resolve({ _id: 'w1', isActive: true, accessEnabled: true, pinChangedAt: new Date() });
    const a = await run(protectWorker, { headers: { authorization: `Bearer ${token}` }, cookies: {} });
    check(a.err && a.err.statusCode === 401, 'the old worker session is over', 'a worker session from before the PIN change still works');
  }

  console.log('\n6. Admin forgot-password says the same thing whatever happened');
  {
    const Admin = r('models/Admin');
    // The controller takes the mail functions at require time, so the failing
    // provider is put in place BEFORE it is loaded.
    const email = r('utils/email');
    email.emailEnabled = () => true;
    email.sendPasswordResetEmail = async () => { throw new Error('provider down'); };
    delete require.cache[require.resolve(path.join(ROOT, 'controllers/authController'))];
    const authc = r('controllers/authController');
    const req = (e) => ({ body: { email: e }, headers: {}, protocol: 'https', get: () => 'example.test' });

    Admin.findOne = () => Promise.resolve(null);
    const none = await run(authc.forgotPassword, req('nobody@example.com'));
    Admin.findOne = () => Promise.resolve({ name: 'A', email: 'a@example.com', async save() { return this; } });
    const real = await run(authc.forgotPassword, req('a@example.com'));
    check(!real.err && real.res.statusCode === none.res.statusCode
      && JSON.stringify(real.res.body) === JSON.stringify(none.res.body),
    'a real staff email with the mail provider down answers exactly like an unknown one',
    `a real staff email answered ${real.err ? real.err.statusCode : real.res.statusCode} while an unknown one answered ${none.res.statusCode}: which staff emails exist leaks whenever mail is down`);

    const odd = await run(authc.forgotPassword, req(['x']));
    check(!odd.err || odd.err.statusCode < 500, 'a non-text email is a 4xx, not a crash', `a non-text email crashed: ${odd.err && odd.err.message}`);
  }

  console.log('\n7. An unverified email owns no bookings');
  {
    const { ownsBooking, bookingQuery } = r('utils/bookingScope');
    const squat = { _id: 'c-s', email: 'ada@example.com', emailVerifiedAt: null };
    check(!ownsBooking(booking(), squat), 'not by the booking check', 'an unverified email owns the booking');
    check(!/ada@example/.test(JSON.stringify(bookingQuery(squat))), 'not by the list query', 'the list query matches an unverified email');
  }

  console.log(problems ? `\n${problems} problem(s).` : '\nNo issues: every closed hole is still closed.');
  process.exit(problems ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
