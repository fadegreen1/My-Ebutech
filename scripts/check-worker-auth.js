// How many guesses does a worker's PIN survive?
//
// THE EXPOSURE THIS CLOSES. A worker signs in with a Worker Number and a PIN.
//
//   · The Worker Number is 8 characters from a 31-letter alphabet, drawn with
//     crypto.randomInt — about 8.5e11 of them. Not guessable, not enumerable.
//   · The PIN is `/^[A-Za-z0-9]{4,12}$/`. Four characters at its shortest, and
//     it is CALLED a PIN, so a worker picks four digits. Ten thousand.
//
// The route's per-IP limiter allowed 15 tries per 15 minutes — 1,440 a day from
// one address, so the whole PIN space fell in under a day from ten addresses.
// And tightening the IP limit is the wrong lever: Nigerian carriers put many
// real workers behind one NAT address, so a lower cap locks out workers before
// it inconveniences anybody with a list of proxies.
//
// It needs a Worker Number to start, which is a secret — but it is a secret a
// worker types every shift, receives by email, and may have on a phone somebody
// else has held. And what sits behind it is not a score: it is the worker's
// assigned jobs, each carrying a client's NAME, PHONE NUMBER and HOME ADDRESS,
// and the ability to mark oneself on the way to that address.
//
// So the lock belongs on the ACCOUNT, and this checks that it is:
//
//   1. five tries, then the door closes, and it stays closed even for the
//      RIGHT PIN;
//   2. the wait grows, so a patient attacker gains nothing by waiting;
//   3. a real Worker Number and a made-up one answer identically — same status,
//      same words, and in the same time, or the endpoint tells you which Worker
//      Numbers exist (Rule 7);
//   4. signing in successfully clears the count, so a worker who fumbles their
//      PIN twice a week is never locked out;
//   5. the emailed reset link clears it too — otherwise an attacker's failures
//      become the victim's lockout, and the way back in is shut.
//
// Runs the real controller against in-memory stand-ins, with the clock driven
// forward rather than slept through. No server, no database.
//
// Run: node scripts/check-worker-auth.js

'use strict';

const path = require('path');
const bcrypt = require('bcryptjs');

const ROOT = path.join(__dirname, '..');
const errs = [];
const note = (m) => errs.push(m);
const ok = (cond, m) => { if (!cond) note(m); };

const REAL = 'EBW-7K3M9QP2';
const FAKE = 'EBW-NOSUCH99';
const PIN = '4821';

/* ══ Stand-ins ════════════════════════════════════════════════════════════ */

function stub(rel, exports) {
  const file = require.resolve(path.join(ROOT, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports, children: [], paths: [] };
}
function purge(rel) {
  try { delete require.cache[require.resolve(path.join(ROOT, rel))]; } catch (_) { /* not loaded */ }
}

// The dummy hash the real model uses to spend the same time on a Worker Number
// that does not exist. Built here the same way, so the timing test is measuring
// the property rather than a shortcut this file took.
const DUMMY = bcrypt.hashSync('  no such worker  ', 12);

function world() {
  const worker = {
    _id: 'w1',
    fullName: 'Chidi Okonkwo',
    workerNumber: REAL,
    profession: 'Electrician',
    state: 'Lagos',
    verificationCode: 'EBT-1234',
    rating: { avg: 4.6, count: 12 },
    jobsCompleted: 12,
    isActive: true,
    accessEnabled: true,
    pinAttempts: 0,
    pinLockedUntil: null,
    pinHash: bcrypt.hashSync(PIN, 12),
    correctPin(candidate) { return bcrypt.compare(String(candidate), this.pinHash); },
    async save() { return this; },
  };

  const Worker = {
    // NOT async. Mongoose returns a Query synchronously, and the controller
    // chains .select() on it before awaiting — an async findOne hands back a
    // Promise, which has no .select, and every test then fails for a reason
    // that has nothing to do with the code under test.
    findOne(q) {
      const match = q.workerNumber === REAL && q.isActive === true ? worker : null;
      const chain = {
        select: () => chain,
        then: (res) => res(match),
      };
      return chain;
    },
    async burnPinComparison(candidate) {
      await bcrypt.compare(String(candidate), DUMMY);
      return false;
    },
  };

  ['models/Worker', 'utils/logger', 'utils/email', 'utils/baseUrl',
    'utils/workerCredentials', 'controllers/workerAuthController'].forEach(purge);

  stub('models/Worker', Worker);
  stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
  stub('utils/email', {
    emailEnabled: () => false,
    sendWorkerLoginSetupEmail: async () => {},
    sendWorkerEmailVerification: async () => {},
  });
  stub('utils/baseUrl', () => 'https://example.test');

  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-the-check-script';

  // eslint-disable-next-line global-require, import/no-dynamic-require
  const ctrl = require(path.join(ROOT, 'controllers', 'workerAuthController'));
  ctrl.__auth.memAttempts.clear();
  return { ctrl, worker };
}

/** POST /api/worker/auth/login */
function login(ctrl, workerNumber, pin) {
  const out = { status: null, body: null, err: null, ms: 0 };
  const req = { body: { workerNumber, pin } };
  const res = {
    cookie() { return res; },
    status(c) { out.status = c; return res; },
    json(b) { out.body = b; return res; },
  };
  const t0 = process.hrtime.bigint();
  return ctrl.login(req, res, (e) => { out.err = e; }).then(() => {
    out.ms = Number(process.hrtime.bigint() - t0) / 1e6;
    return out;
  });
}

/** Wind every lock clock back by `ms`, instead of waiting. */
function rewind(ctrl, worker, ms) {
  for (const v of ctrl.__auth.memAttempts.values()) {
    v.until -= ms;
    v.seen -= ms;
  }
  if (worker && worker.pinLockedUntil) {
    worker.pinLockedUntil = new Date(worker.pinLockedUntil.getTime() - ms);
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   1. The door closes after five, and stays closed for the right PIN.
   ═══════════════════════════════════════════════════════════════════════════ */
async function locksOut() {
  const { ctrl, worker } = world();

  // Sanity first: the correct PIN works at all. Without this the rest of the
  // file could pass on an endpoint that rejects everybody.
  const good = await login(ctrl, REAL, PIN);
  ok(good.status === 200 && !good.err,
    `the correct PIN did not sign the worker in: ${good.err && good.err.message}`);
  ok(good.body && good.body.token, 'a successful sign-in returned no token');

  const LOCK_AFTER = ctrl.__auth.LOCK_AFTER;
  let lockedAt = null;
  for (let i = 1; i <= LOCK_AFTER + 2; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const r = await login(ctrl, REAL, '0000');
    if (r.err && r.err.statusCode === 429 && lockedAt === null) lockedAt = i;
    ok(r.err, `wrong PIN attempt ${i} was accepted`);
  }
  ok(lockedAt !== null,
    `${LOCK_AFTER + 2} wrong PINs in a row and the account never locked — the PIN `
    + 'space is 10,000 and this is the only thing standing in front of it');
  ok(lockedAt === LOCK_AFTER + 1,
    `the lock engaged on attempt ${lockedAt}, expected ${LOCK_AFTER + 1}`);

  // THE POINT: the right PIN is refused too. A lock that opens for the correct
  // guess is not a lock — it is the thing the attacker is looking for.
  const rightNow = await login(ctrl, REAL, PIN);
  ok(rightNow.err && rightNow.err.statusCode === 429,
    'a LOCKED account accepted the correct PIN — so the guesser simply keeps going '
    + 'and the lock stops nothing');

  // The message says how long, or a worker is left staring at a door with no
  // idea whether to wait a minute or a day.
  ok(rightNow.err && /minute/i.test(rightNow.err.message),
    `the lockout message does not say how long to wait: "${rightNow.err && rightNow.err.message}"`);

  // And when the wait is over, the right PIN works again.
  rewind(ctrl, worker, 61 * 1000);
  const after = await login(ctrl, REAL, PIN);
  ok(after.status === 200 && !after.err,
    `the correct PIN was still refused after the lock expired: ${after.err && after.err.message}`);

  // A successful sign-in wipes the slate — a worker who fumbles their PIN on
  // Monday and again on Thursday must never accumulate their way to a lockout.
  ok(worker.pinAttempts === 0, `signing in left pinAttempts at ${worker.pinAttempts}, expected 0`);
  ok(worker.pinLockedUntil == null, 'signing in left a lock in place');
}

/* ═══════════════════════════════════════════════════════════════════════════
   2. The wait grows. Otherwise the attacker just paces themselves.
   ═══════════════════════════════════════════════════════════════════════════ */
function backoffGrows() {
  const { ctrl } = world();
  const { LOCK_AFTER, lockMsFor } = ctrl.__auth;
  let prev = 0;
  for (let n = LOCK_AFTER; n <= LOCK_AFTER + 4; n += 1) {
    const ms = lockMsFor(n);
    ok(ms >= prev, `the lockout after ${n} failures (${ms}ms) is shorter than after ${n - 1}`);
    prev = ms;
  }
  ok(lockMsFor(LOCK_AFTER + 3) > lockMsFor(LOCK_AFTER),
    'the lockout never grows — a guesser waits out a fixed penalty and carries on, '
    + `which at ${lockMsFor(LOCK_AFTER)}ms a try is still thousands of guesses a day`);
}

/* ═══════════════════════════════════════════════════════════════════════════
   3. Rule 7: a real Worker Number and a made-up one answer the same.
   ═══════════════════════════════════════════════════════════════════════════ */
async function noExistenceOracle() {
  /* ── Same words, same status ─────────────────────────────────────────────── */
  {
    const { ctrl } = world();
    const real = await login(ctrl, REAL, '0000');
    const fake = await login(ctrl, FAKE, '0000');
    ok(real.err && fake.err, 'one of the two wrong sign-ins was accepted');
    ok(real.err.statusCode === fake.err.statusCode,
      `a real Worker Number answers ${real.err.statusCode} and an unknown one `
      + `${fake.err.statusCode} — that difference IS the answer to "does this worker exist?"`);
    ok(real.err.message === fake.err.message,
      `the messages differ:\n        real: "${real.err.message}"\n        fake: "${fake.err.message}"`);
  }

  /* ── Same words when LOCKED, too ─────────────────────────────────────────── */
  // The lockout message is the subtle half: if only real accounts can be locked
  // out, then "too many attempts" means "this one exists" and the oracle is
  // back, wearing a different hat.
  {
    const { ctrl } = world();
    const { LOCK_AFTER } = ctrl.__auth;
    for (let i = 0; i <= LOCK_AFTER; i += 1) await login(ctrl, REAL, '0000');
    for (let i = 0; i <= LOCK_AFTER; i += 1) await login(ctrl, FAKE, '0000');
    const real = await login(ctrl, REAL, '0000');
    const fake = await login(ctrl, FAKE, '0000');
    ok(real.err && real.err.statusCode === 429, 'the real account did not lock');
    ok(fake.err && fake.err.statusCode === 429,
      'an UNKNOWN Worker Number is never locked out, so "too many attempts" appears only '
      + 'for accounts that exist — the lockout itself became the existence oracle');
    ok(real.err.message === fake.err.message,
      `locked messages differ:\n        real: "${real.err.message}"\n        fake: "${fake.err.message}"`);
  }

  /* ── Same TIME ───────────────────────────────────────────────────────────── */
  // bcrypt at cost 12 is ~100ms. Returning early for an unknown Worker Number
  // answers "is this real?" to anyone with a stopwatch and no PIN at all.
  {
    const { ctrl } = world();
    const timeOf = async (num) => {
      const runs = [];
      for (let i = 0; i < 5; i += 1) {
        ctrl.__auth.memAttempts.clear();                 // never measure a lockout
        // eslint-disable-next-line no-await-in-loop
        const r = await login(ctrl, num, '0000');
        runs.push(r.ms);
      }
      runs.sort((a, b) => a - b);
      return runs[Math.floor(runs.length / 2)];          // median
    };
    const tReal = await timeOf(REAL);
    const tFake = await timeOf(FAKE);
    const ratio = Math.max(tReal, tFake) / Math.max(1, Math.min(tReal, tFake));
    ok(ratio < 2,
      `a real Worker Number takes ${tReal.toFixed(0)}ms and an unknown one `
      + `${tFake.toFixed(0)}ms (${ratio.toFixed(1)}x) — that gap identifies which Worker `
      + 'Numbers are real, with a stopwatch and no PIN');
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   4. The emailed reset link clears the lock.
   Otherwise an attacker guessing at somebody's PIN locks the real worker out
   of their own account AND out of the way back in.
   ═══════════════════════════════════════════════════════════════════════════ */
async function resetClearsTheLock() {
  const { ctrl, worker } = world();
  const { LOCK_AFTER } = ctrl.__auth;
  for (let i = 0; i <= LOCK_AFTER; i += 1) await login(ctrl, REAL, '0000');
  ok(worker.pinAttempts > 0, 'the failures were not recorded on the account');

  // What setupPin does on success, called through the exported seam.
  ctrl.__auth.clearFailures(REAL, worker);

  ok(worker.pinAttempts === 0 && worker.pinLockedUntil == null,
    'setting a new PIN through the emailed link left the account locked');
  ok(ctrl.__auth.lockedForMs(REAL, worker) === 0,
    'the in-memory counter still holds a lock after a legitimate PIN reset — the '
    + "attacker's failures are now the worker's problem");

  const after = await login(ctrl, REAL, PIN);
  ok(after.status === 200 && !after.err,
    `a worker who reset their PIN still could not sign in: ${after.err && after.err.message}`);
}

/* ═══════════════════════════════════════════════════════════════════════════
   5. The in-memory counter is attacker-fed, so it must be bounded.
   ═══════════════════════════════════════════════════════════════════════════ */
async function counterIsBounded() {
  const { ctrl } = world();
  const { memAttempts, noteFailure } = ctrl.__auth;
  for (let i = 0; i < 6000; i += 1) noteFailure(`EBW-JUNK${i}`, null);
  ok(memAttempts.size <= 5000,
    `the attempt counter grew to ${memAttempts.size} entries from made-up Worker Numbers `
    + '— an attacker picks the keys, so this is memory they control');
}

/* ═══════════════════════════════════════════════════════════════════════════
   6. The route still carries its per-IP limiter. Belt as well as braces.
   ═══════════════════════════════════════════════════════════════════════════ */
function routeStillLimited() {
  const src = require('fs').readFileSync(path.join(ROOT, 'routes', 'workerRoutes.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  ok(/router\.post\('\/auth\/login',\s*workerAuthLimiter/.test(src),
    'the worker login route lost its per-IP rate limiter — the account lock stops a '
    + 'guesser on one account, the IP limit stops a sweep across many');
  /* ANY limiter, named or not, rather than one specific variable.
     This asserted `workerAuthLimiter` by name and started failing the day
     setup-pin was given a limiter of its OWN (`workerSetupPinLimiter`, with a
     deliberately more generous ceiling, because somebody mistyping a new PIN
     twice must not be locked out for fifteen minutes). The route was better
     protected and the check said it was unprotected — a false alarm that
     teaches people to ignore this file, which is the worst thing a security
     check can do. What matters is that a limiter is there. */
  ok(/router\.post\('\/auth\/setup-pin',\s*\w*Limiter\s*,/.test(src),
    'the PIN setup route lost its per-IP rate limiter');
}

/* ═════════════════════════════════════════════════════════════════════════ */
(async () => {
  await locksOut();
  backoffGrows();
  await noExistenceOracle();
  await resetClearsTheLock();
  await counterIsBounded();
  routeStillLimited();

  console.log(errs.length
    ? `\nISSUES:\n - ${errs.join('\n - ')}\n`
    : '\nNO ISSUES — a PIN survives 5 guesses, the lock refuses even the right PIN and '
      + 'grows with each failure, a real and an unknown Worker Number answer identically '
      + 'in the same time, and an emailed reset opens the door again\n');
  process.exit(errs.length ? 1 : 0);
})().catch((e) => {
  console.error(`\nISSUES:\n - the check itself threw: ${e && e.stack}\n`);
  process.exit(1);
});
