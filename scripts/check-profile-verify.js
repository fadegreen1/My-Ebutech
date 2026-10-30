/**
 * check-profile-verify.js — the verified tick on a profile means what it says.
 *
 * THE ASK. "Check the health of the verification to verify a user email to
 * give them a verified status or tick on their profile." The tick is drawn
 * from `emailVerified` (clientView), so it is only as honest as every path
 * that sets `emailVerifiedAt`. Four did not hold, and each is proved shut
 * here against the REAL controllers, with only the database calls replaced:
 *
 *   1. CHANGING THE EMAIL KEPT THE TICK. PATCH /api/client/me took a new
 *      address and left `emailVerifiedAt` as it was, so a verified account
 *      could type any address in and keep the tick, and with it everything
 *      that trusts the mark (the EBUPAY pilot gate reads it beside the
 *      address). Now a change clears it and mails a code to the new address;
 *      the same address in another case is not a change; the one-a-minute
 *      rule still holds; and a save refused because another account holds
 *      the address mails nobody.
 *   2. THE MAGIC LINK WAS NOT TIED TO AN ADDRESS. A link mailed to the old
 *      address verified whatever address the account had when it was clicked.
 *      It carries the address now and must match.
 *   3. GOOGLE VERIFIED AN ADDRESS IT NEVER SAW. Signing in with Google marked
 *      the account's email verified even when the account held a different
 *      one. Only the address Google proved is verified now.
 *   4. AN ADMIN CHANGING A WORKER'S EMAIL KEPT THE OLD PROOF. The app's worker
 *      section is unlocked by that mark. A real change clears it; the edit
 *      form sending the same address back does not.
 *
 * And the photo sizes the profile draws (utils/cloudinary photoUrls, NEW-49).
 *
 * Run: node scripts/check-profile-verify.js        (no database, no stubs)
 */
'use strict';

const path = require('path');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-profile-verify-secret';
const ROOT = path.join(__dirname, '..');
const logger = require(path.join(ROOT, 'utils/logger'));
['info', 'warn', 'error', 'debug'].forEach((k) => { if (typeof logger[k] === 'function') logger[k] = () => {}; });

const Client = require(path.join(ROOT, 'models/Client'));
const Worker = require(path.join(ROOT, 'models/Worker'));
const auth = require(path.join(ROOT, 'controllers/clientAuthController'));
const workers = require(path.join(ROOT, 'controllers/workerController'));
const { photoUrls } = require(path.join(ROOT, 'utils/cloudinary'));

let problems = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { problems += 1; console.log(`  FAIL  ${m}`); };
const check = (cond, yes, no) => (cond ? ok(yes) : bad(no || yes));

/* A query that is both awaitable (the document) and chainable (.select,
   .lean, .setOptions), which is every shape the controllers use. */
function query(doc, plain) {
  const q = {
    select() { return q; },
    setOptions() { return q; },
    lean() { return Promise.resolve(plain !== undefined ? plain : doc); },
    then(res, rej) { return Promise.resolve(doc).then(res, rej); },
    catch(fn) { return Promise.resolve(doc).catch(fn); },
  };
  return q;
}

function res() {
  const r = { statusCode: 200, body: null, sent: null };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.send = (b) => { r.sent = b; return r; };
  r.cookie = () => r;
  return r;
}

function newClient(fields) {
  const c = new Client(Object.assign({ fullName: 'Ada Okafor' }, fields));
  c.saves = 0;
  c.save = async function () {
    if (this.failSave) { const e = new Error('dup'); e.code = 11000; e.keyValue = { email: this.email }; throw e; }
    this.saves += 1;
    return this;
  };
  return c;
}

async function run() {
  /* ── 0. Photo sizes ─────────────────────────────────────────────────── */
  console.log('\n0. The profile photo at the size it is drawn');
  const cld = 'https://res.cloudinary.com/demo/image/upload/v1/ebutech/client-avatars/abc.jpg';
  const p = photoUrls(cld);
  check(/\/upload\/w_160,h_160,c_fill,g_face,f_auto,q_auto,dpr_2\.0\/v1\//.test(p.thumb || ''),
    'the circle gets a 160px face crop', `thumb: ${p.thumb}`);
  check(/\/upload\/w_1080,c_limit,f_auto,q_auto\/v1\//.test(p.full || ''),
    'the viewer gets 1080px, never cropped or upscaled', `full: ${p.full}`);
  const g = photoUrls('https://lh3.googleusercontent.com/a/ACg8ocK=s96-c');
  check(g.thumb === 'https://lh3.googleusercontent.com/a/ACg8ocK=s320-c' && g.full === 'https://lh3.googleusercontent.com/a/ACg8ocK=s1080-c',
    'a Google picture is asked for at both sizes, not blown up from 96px', JSON.stringify(g));
  const other = photoUrls('/uploads/avatars/x.jpg');
  check(other.thumb === '/uploads/avatars/x.jpg' && other.full === '/uploads/avatars/x.jpg',
    'anything else is left as it is');
  const none = photoUrls(null);
  check(none.thumb === null && none.full === null, 'no photo is two nulls');
  const view = auth.clientView(newClient({ email: 'a@x.com', avatarUrl: cld }));
  check(view.avatarThumbUrl === p.thumb && view.avatarFullUrl === p.full && view.avatarUrl === cld,
    'clientView sends both sizes and keeps avatarUrl for older apps');

  /* ── 1. Changing the email ──────────────────────────────────────────── */
  console.log('\n1. A new address is an unverified address');
  let lastSent = null;
  Client.findById = () => query(null, { emailVerifySentAt: lastSent });

  {
    const c = newClient({ email: 'ada@old.com', emailVerifiedAt: new Date() });
    const r = res();
    await auth.updateMe({ client: c, body: { email: 'Ada@New.com' } }, r, (e) => bad(`next(${e && e.message})`));
    check(c.emailVerifiedAt === null, 'changing it clears the verified mark',
      `emailVerifiedAt is still ${c.emailVerifiedAt}`);
    check(r.body && r.body.data && r.body.data.client.emailVerified === false,
      'and the answer says so (the tick goes)');
    check(c.email === 'ada@new.com' && !!c.emailVerifyHash && !!c.emailVerifySentAt,
      'a code goes to the new address');
  }
  {
    const c = newClient({ email: 'ada@same.com', emailVerifiedAt: new Date() });
    const r = res();
    await auth.updateMe({ client: c, body: { email: 'ADA@same.com', fullName: 'Ada O' } }, r, (e) => bad(`next(${e && e.message})`));
    check(!!c.emailVerifiedAt && !c.emailVerifyHash,
      'the same address in other capitals is not a change: the tick stays, no mail');
  }
  {
    lastSent = new Date(Date.now() - 20 * 1000);
    const c = newClient({ email: 'ada@a.com', emailVerifiedAt: new Date() });
    await auth.updateMe({ client: c, body: { email: 'ada@b.com' } }, res(), () => {});
    check(c.emailVerifiedAt === null && !c.emailVerifyHash,
      'inside the minute it is still unverified, but no second mail (no mailing strangers by toggling)');
    lastSent = null;
  }
  {
    const c = newClient({ email: 'ada@a.com', emailVerifiedAt: new Date() });
    c.failSave = true;
    let err = null;
    await auth.updateMe({ client: c, body: { email: 'taken@b.com' } }, res(), (e) => { err = e; });
    check(err && err.statusCode === 409 && !c.emailVerifySentAt,
      'an address another account holds is refused, and its owner is not mailed',
      `err=${err && err.statusCode} sentAt=${c.emailVerifySentAt}`);
  }

  /* ── 2. The magic link ──────────────────────────────────────────────── */
  console.log('\n2. A link proves the inbox it was sent to, and only that one');
  const sign = (o) => jwt.sign(Object.assign({ purpose: 'email_verify' }, o), process.env.JWT_SECRET, { expiresIn: '2d' });
  {
    const c = newClient({ email: 'new@x.com' });
    Client.findById = () => query(c);
    const r = res();
    await auth.verifyEmailLink({ query: { token: sign({ id: String(c._id), email: 'old@x.com' }) } }, r);
    check(r.statusCode === 400 && !c.emailVerifiedAt && /different email/i.test(r.sent || ''),
      'a link mailed to the old address does not verify the new one');
  }
  {
    const c = newClient({ email: 'legacy@x.com' });
    Client.findById = () => query(c);
    const r = res();
    await auth.verifyEmailLink({ query: { token: sign({ id: String(c._id) }) } }, r);
    check(r.statusCode === 400 && !c.emailVerifiedAt,
      'a link with no address in it (minted before this fix) verifies nothing');
  }
  {
    const c = newClient({ email: 'Me@X.com' });
    Client.findById = () => query(c);
    const r = res();
    await auth.verifyEmailLink({ query: { token: sign({ id: String(c._id), email: 'me@x.com' }) } }, r);
    check(r.statusCode === 200 && !!c.emailVerifiedAt, 'the right link verifies, and the tick appears');
  }
  {
    // The token the server mints now carries the address.
    const c = newClient({ email: 'mint@x.com' });
    let link = '';
    const siteConfig = require(path.join(ROOT, 'utils/siteConfig'));
    const realUrl = siteConfig.url;
    siteConfig.url = (p) => { link = p; return p; };
    Client.findById = () => query(null, { emailVerifySentAt: null });
    const was = c.email;
    await auth.updateMe({ client: c, body: { email: 'minted@x.com' } }, res(), () => {});
    siteConfig.url = realUrl;
    const tok = decodeURIComponent((link.split('token=')[1] || ''));
    let decoded = null;
    try { decoded = jwt.verify(tok, process.env.JWT_SECRET); } catch (e) { decoded = null; }
    check(decoded && decoded.email === 'minted@x.com' && was === 'mint@x.com',
      'the link the server mails carries the address it was mailed to', `decoded=${JSON.stringify(decoded)}`);
  }

  /* ── 3. Google ──────────────────────────────────────────────────────── */
  console.log('\n3. Google verifies the address Google proved');
  {
    const c = newClient({ email: 'typed@other.com', googleId: 'g-1' });
    Client.findOne = (q) => query(q.googleId === 'g-1' ? c : null);
    const out = await auth._resolveGoogleClient({ sub: 'g-1', email: 'real@gmail.com', email_verified: true });
    check(out.client === c && !out.client.emailVerifiedAt,
      'an account found by googleId but holding another address stays unverified');
  }
  {
    const c = newClient({ email: 'real@gmail.com', googleId: 'g-2' });
    Client.findOne = (q) => query(q.googleId === 'g-2' ? c : null);
    const out = await auth._resolveGoogleClient({ sub: 'g-2', email: 'Real@Gmail.com', email_verified: true });
    check(!!out.client.emailVerifiedAt, 'the same address is verified by signing in with Google');
  }
  {
    const c = newClient({ email: 'pw@gmail.com' });
    Client.findOne = (q) => query(q.email === 'pw@gmail.com' ? c : null);
    const out = await auth._resolveGoogleClient({ sub: 'g-3', email: 'pw@gmail.com', email_verified: true });
    check(out.client === c && !!c.emailVerifiedAt, 'an account found by its address is linked and verified');
  }

  /* ── 4. An admin changing a worker's email ──────────────────────────── */
  console.log('\n4. A worker\'s new address is an unverified address');
  const adminReq = (body) => ({ params: { id: 'w1' }, body, admin: { email: 'admin@x.com' } });
  let update = null;
  Worker.findById = () => query(null, { email: 'chidi@old.com', isActive: true });
  Worker.findByIdAndUpdate = async (id, fields) => { update = fields; return { _id: id, fullName: 'Chidi', isActive: true }; };
  await workers.updateWorker(adminReq({ email: 'chidi@new.com' }), res(), (e) => bad(`next(${e && e.message})`));
  check(update && update.emailVerifiedAt === null, 'a real change clears the worker\'s verified mark',
    `update: ${JSON.stringify(update)}`);
  update = null;
  await workers.updateWorker(adminReq({ email: 'Chidi@Old.com', fullName: 'Chidi Obi' }), res(), () => {});
  check(update && !('emailVerifiedAt' in update),
    'the edit form sending the same address back keeps it', `update: ${JSON.stringify(update)}`);

  console.log(problems ? `\n${problems} problem(s).` : '\nAll good.');
  process.exit(problems ? 1 : 0);
}

run().catch((e) => { console.error(e); process.exit(1); });
