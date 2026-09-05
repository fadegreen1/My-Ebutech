// check-worker-setup.js — a worker gets a Worker Number and a PIN, first try.
//
// WHY THIS EXISTS. This is the very first thing that happens to an EBUTECH
// professional: they are approved, they ask for a setup link, they set a PIN,
// they are in. It was reported as "some errors multiple times before it finally
// worked", and the cause was not in the logic at all — it was that
// `requestSetup` AWAITED the email send, so the route was as slow as whatever
// the mail provider happened to be doing. On the SMTP path that means a
// connection timeout on port 587, then another on 465, before the route says
// anything. The browser gives up, the worker retries, and every retry mints a
// fresh token that kills the link the previous attempt may already have sent.
//
// So what is checked here is mostly about TIME and about BUDGETS, neither of
// which shows up in a screenshot:
//
//   1. The route answers without waiting for the mail provider.
//   2. Asking for a link, setting a PIN and signing in have SEPARATE limiters,
//      keyed by worker number rather than by address — on a Nigerian carrier
//      NAT one shared IP bucket locks out strangers, and one shared bucket
//      across the three means fumbling a PIN costs you the link that fixes it.
//   3. The happy path still works end to end: number → link → PIN → token.
//   4. Rule 7 holds: an unknown Worker Number answers exactly like a real one.
//
// Driven against the REAL controller and the REAL router with stubbed models
// and a deliberately SLOW mail provider — the condition that caused the bug.
//
// Run: node scripts/check-worker-setup.js        (no stubs needed)

'use strict';

const path = require('path');
const Module = require('module');
const express = require('express');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { console.log(`  FAIL  ${m}`); failures += 1; };
const check = (cond, good, ill) => (cond ? ok(good) : bad(ill));

/* ── The world ────────────────────────────────────────────────────────────
 *
 * One worker, approved and active, with no PIN yet. The mail provider takes
 * THREE SECONDS on purpose: that is the whole point of the check. If the route
 * awaits it, the response cannot arrive before then, and the assertion below
 * measures exactly that.
 */
const MAIL_DELAY_MS = 3000;
let mailsSent = 0;
let lastSetupUrl = null;

const worker = {
  _id: '507f1f77bcf86cd799439011',
  fullName: 'Chidi Okonkwo',
  email: 'chidi@example.com',
  isActive: true,
  workerNumber: null,
  pinHash: null,
  setupTokenHash: null,
  setupTokenExpires: null,
  emailVerifiedAt: null,
  lastLogin: null,
  pinAttempts: 0,
  pinLockedUntil: null,
  async save() { return this; },
  async setPin(pin) {
    this.pinHash = crypto.createHash('sha256').update(String(pin)).digest('hex');
    return this;
  },
};

/* MONGOOSE RETURNS A QUERY, NOT A PROMISE, and the controller chains
   `.select()` straight off `findOne`. A plain async function has no `.select`,
   so every call site that selects hidden fields threw
   "Worker.findOne(...).select is not a function" — a harness failure that
   reads exactly like a broken route. The stub is thenable AND chainable, which
   is what a Query is. */
function query(resolveTo) {
  const q = {
    select() { return q; },
    lean() { return q; },
    then(onOk, onErr) { return Promise.resolve(resolveTo).then(onOk, onErr); },
    catch(onErr) { return Promise.resolve(resolveTo).catch(onErr); },
  };
  return q;
}

const WorkerModel = {
  findOne(q) {
    if (q.workerNumber && q.workerNumber !== worker.workerNumber) return query(null);
    if (q.setupTokenHash) {
      if (!worker.setupTokenHash || q.setupTokenHash !== worker.setupTokenHash) return query(null);
      if (!worker.setupTokenExpires || worker.setupTokenExpires.getTime() <= Date.now()) {
        return query(null);
      }
    }
    if (q.email && q.email !== worker.email) return query(null);
    return query(worker);
  },
};

/* Patch `require` so the controller and the router get these instead of Mongo
   and a real mail provider. The files under test are loaded UNCHANGED — a copy
   of the route table in this script is a copy that drifts. */
const realResolve = Module._resolveFilename;
const realLoad = Module._load;
const AUTH_CTRL = require.resolve(path.join(ROOT, 'controllers/workerAuthController.js'));
const CREDS = require.resolve(path.join(ROOT, 'utils/workerCredentials.js'));
const ROUTES = require.resolve(path.join(ROOT, 'routes/workerRoutes.js'));

const STUBS = {
  [AUTH_CTRL]: {
    '../models/Worker': WorkerModel,
    '../utils/email': {
      emailEnabled: () => true,
      // THE SLOW PROVIDER. Resolves after MAIL_DELAY_MS, exactly like a mail
      // server that is not answering promptly.
      sendWorkerLoginSetupEmail: ({ setupUrl }) => new Promise((resolve) => {
        setTimeout(() => { mailsSent += 1; lastSetupUrl = setupUrl; resolve({}); }, MAIL_DELAY_MS);
      }),
      sendWorkerEmailVerification: () => Promise.resolve({}),
    },
  },
  [CREDS]: { '../models/Worker': WorkerModel },
};

Module._resolveFilename = function patched(request, parent, ...rest) {
  const p = parent && parent.filename;
  if (p && STUBS[p] && STUBS[p][request]) return `worker-stub:${p}::${request}`;
  return realResolve.call(this, request, parent, ...rest);
};
Module._load = function patchedLoad(request, parent, ...rest) {
  if (typeof request === 'string' && request.startsWith('worker-stub:')) {
    const [p, r] = request.slice('worker-stub:'.length).split('::');
    return STUBS[p][r];
  }
  const p = parent && parent.filename;
  if (p && STUBS[p] && STUBS[p][request]) return STUBS[p][request];
  return realLoad.call(this, request, parent, ...rest);
};

process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-worker-setup-secret';

const router = require(path.join(ROOT, 'routes/workerRoutes.js'));
const app = express();
app.use(express.json());
app.use('/api/worker', router);
// The controllers call next(AppError); without a handler express prints a
// stack and answers 500, and every assertion below would read as a failure of
// the route rather than of this harness.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  res.status(err.statusCode || 500).json({ status: 'fail', message: err.message });
});

let server;
const post = async (p, body) => {
  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}/api/worker${p}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { /* not json */ }
  return { status: res.status, body: json };
};

(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));

  console.log('\n1. Asking for a setup link does not wait for the mail server');
  {
    const t0 = Date.now();
    const res = await post('/auth/request-setup', { workerNumber: 'EBW-AAAA1111' });
    const took = Date.now() - t0;

    /* Rule 7, and BOTH branches of it. `EBW-AAAA1111` is well formed and does
       not exist, so it reaches the database and comes back null — a different
       code path from a malformed number, and the one an attacker would
       actually use. Asserting only on the malformed case left the real oracle
       untested: a fault that made "no such worker" answer 404 sailed through. */
    check(res.status === 200 && /if that worker number/i.test((res.body || {}).message || ''),
      'a well-formed Worker Number that does not exist answers like a registered one',
      `an unknown number answered ${res.status} ${JSON.stringify(res.body)} — that is an oracle `
      + 'for testing whether somebody works for EBUTECH');

    const malformed = await post('/auth/request-setup', { workerNumber: 'NOT-A-NUMBER' });
    check(malformed.status === 200
      && (malformed.body || {}).message === (res.body || {}).message,
      'and so does a malformed one, word for word',
      `a malformed number answered ${malformed.status} `
      + `${JSON.stringify((malformed.body || {}).message)}, which differs from the unknown-number `
      + 'answer — the difference alone tells an attacker their guess had the right shape');

    // Now the real one.
    worker.workerNumber = 'EBW-K3M9QP2R';
    const t1 = Date.now();
    const real = await post('/auth/request-setup', { workerNumber: 'EBW-K3M9QP2R' });
    const realTook = Date.now() - t1;

    check(real.status === 200, 'a registered number answers 200',
      `a registered number answered ${real.status}`);
    /* THE ASSERTION THIS FILE EXISTS FOR. The stub mail provider takes three
       seconds. If the route awaits it, this cannot come back inside one — and
       a worker on a slow connection is looking at a spinner that the platform
       may cut off before it ever resolves. */
    check(realTook < MAIL_DELAY_MS - 500,
      `it answered in ${realTook}ms while the mail provider took ${MAIL_DELAY_MS}ms`,
      `it took ${realTook}ms — the route is awaiting the mail send, so it is as slow as the `
      + 'mail provider, and a worker sees an error and retries. Every retry mints a new token '
      + 'and kills the link the last one sent.');
    check(took < MAIL_DELAY_MS, `and the unknown-number path is fast too (${took}ms)`,
      `the unknown-number path took ${took}ms — it should do no work at all`);

    // And the mail really does go out, behind the response.
    await new Promise((r) => setTimeout(r, MAIL_DELAY_MS + 300));
    check(mailsSent === 1, 'the email is sent behind the answer, not instead of it',
      `${mailsSent} email(s) sent — the send must still happen, just not in the request`);
    check(/\/worker\?setup=[a-f0-9]{64}/.test(lastSetupUrl || ''),
      'and the link carries a 32-byte setup token',
      `the setup link is ${JSON.stringify(lastSetupUrl)}`);
  }

  console.log('\n2. A Worker Number is generated, and it is the right shape');
  {
    /* THE GENERATOR ITSELF, not the fixture's own string. This asserted on
       `worker.workerNumber` — which this file assigns by hand a few lines
       above, because `requestSetup` looks a worker UP by their number and so
       can never be the thing that mints one. It was checking my own constant.
       Generation happens when an admin approves a worker; call it directly. */
    const { generateUniqueWorkerNumber } = require(path.join(ROOT, 'utils/workerCredentials.js'));
    const minted = [];
    for (let i = 0; i < 40; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      minted.push(await generateUniqueWorkerNumber());
    }

    const badShape = minted.filter((n) => !/^EBW-[A-Z0-9]{8}$/.test(n));
    check(badShape.length === 0,
      `40 numbers, all EBW- plus exactly eight (e.g. ${minted[0]})`,
      `${badShape.length} of 40 are the wrong shape (e.g. ${badShape[0]}) — the login route `
      + 'accepts EBW- plus exactly eight, so anything else can never sign in at all');

    /* NO LOOKALIKES. A worker reads this off a screen or a printed slip and
       types it into a phone; O against 0 and I against 1 is a support call
       every time. */
    const lookalike = minted.filter((n) => /[OIL01]/.test(n.slice(4)));
    check(lookalike.length === 0,
      'and none contains O, I, L, 0 or 1',
      `${lookalike.length} of 40 contain a character nobody can tell apart from another `
      + `when read off a screen (e.g. ${lookalike[0]})`);

    check(new Set(minted).size === minted.length,
      'and no two are the same',
      'the generator repeated itself inside 40 draws');
  }

  console.log('\n3. The link sets a PIN, first try');
  {
    const token = (lastSetupUrl || '').split('setup=')[1];
    const res = await post('/auth/setup-pin', { token, pin: '4821', confirmPin: '4821' });
    check(res.status === 200, 'the PIN is accepted', `setting a PIN answered ${res.status} `
      + JSON.stringify(res.body));
    check(Boolean(worker.pinHash), 'and it is stored', 'no PIN was stored');
    check(worker.setupTokenHash === undefined, 'the link is spent, so it cannot be used twice',
      'the setup token survived being used — the emailed link is still live');
    check(Boolean(worker.emailVerifiedAt),
      'and opening the emailed link counts as verifying the address',
      'the worker still has to verify an email they just proved they can read');
  }

  console.log('\n4. A spent or superseded link says which');
  {
    const stale = await post('/auth/setup-pin', { token: 'a'.repeat(64), pin: '4821' });
    check(stale.status === 400, 'a dead link is refused', `a dead link answered ${stale.status}`);
    check(/newest/i.test((stale.body || {}).message || ''),
      'and says the newest email is the one that works',
      `the message is ${JSON.stringify((stale.body || {}).message)} — only one link is ever `
      + 'live, and a worker who asked twice needs telling which of their two emails to open');
  }

  console.log('\n5. The three limiters are separate, and keyed by worker');
  {
    /* SIGNING IN badly must not spend the budget for asking for a link. That
       was one bucket, so a worker who mistyped their PIN a few times had
       fewer tries left at the one thing that would have got them out of it. */
    worker.pinLockedUntil = null;
    let loginRefused = 0;
    for (let i = 0; i < 20; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const r = await post('/auth/login', { workerNumber: 'EBW-K3M9QP2R', pin: 'wrong' });
      if (r.status === 429) loginRefused += 1;
    }
    check(loginRefused > 0, `signing in is limited on its own (${loginRefused} of 20 refused)`,
      'sign-in is unthrottled');

    const stillCanAsk = await post('/auth/request-setup', { workerNumber: 'EBW-K3M9QP2R' });
    check(stillCanAsk.status === 200,
      'and a worker who burnt their sign-in tries can still ask for a new link',
      'burning the sign-in budget also blocked the setup link — the one thing that fixes it');

    /* AND A DIFFERENT WORKER FROM THE SAME ADDRESS IS UNAFFECTED. Everything
       here comes from one address, so an IP-keyed limiter cannot tell two
       workers apart — and on a carrier NAT that is thousands of people. */
    const otherWorker = await post('/auth/login', { workerNumber: 'EBW-ZZZZ9999', pin: 'x' });
    check(otherWorker.status !== 429,
      'a second worker from the same address is not locked out by the first',
      'a second Worker Number was refused because the first used its tries — the limiter is '
      + 'keyed by IP, and on a Nigerian carrier NAT that is thousands of strangers sharing '
      + 'one bucket');
  }

  server.close();
  console.log(
    failures === 0
      ? '\nWorker setup OK — the link goes out without the route waiting for it,\n'
        + 'the number and PIN are set first try, a dead link says which email to\n'
        + 'open, and the three limiters are separate and keyed by worker.\n'
      : `\n${failures} problem(s).\n`,
  );
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
