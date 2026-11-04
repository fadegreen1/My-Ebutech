// The arrival code is an anti-fraud mechanism. Is it still one?
//
// RULE 4, from CLAUDE.md, and the reasoning behind it:
//
//   The assigned worker is given the booking's `trackingCode`. So anything
//   gated only by the tracking code is also available to the worker. If the
//   worker can reach the client's ARRIVAL CODE, they can validate their own
//   arrival with no client present — which is exactly the fraud the mechanism
//   exists to prevent, and it is the gate in front of "work started", "job
//   done" and a payment request.
//
// So the code must be reachable by the client and by nobody else, and the
// lifecycle must not offer a way around it. Five things hold that, and this
// runs the real controllers to check each one:
//
//   1. What a worker RECEIVES never contains the code, in plaintext or hashed —
//      even though `loadOwnedJob` deliberately loads both onto the document it
//      builds that view from. One `...j` and it is on the wire.
//   2. The public tracker never returns it either. That endpoint needs only the
//      tracking code, which the worker already has.
//   3. A worker cannot reach `completed` without the client's code. The whole
//      chain — accept, on my way, arrived, validate, complete — refuses to skip.
//   4. Five wrong guesses and validation is closed. Six digits is a million,
//      but a million is only a wall if the guesses are counted.
//   5. That counter cannot be reset by re-walking the lifecycle.
//
// No server, no database.
//
// Run: node scripts/check-arrival-fraud.js

'use strict';

const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const errs = [];
const note = (m) => errs.push(m);
const ok = (cond, m) => { if (!cond) note(m); };

const hashToken = (raw) => crypto.createHash('sha256').update(String(raw)).digest('hex');

const CODE = '314159';                    // the client's arrival code
const TRACKING = 'EBU-K7M2QP';
const WORKER_ID = 'worker-1';

/* ══ Stand-ins ════════════════════════════════════════════════════════════ */

function stub(rel, exports) {
  const file = require.resolve(path.join(ROOT, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports, children: [], paths: [] };
}
function purge(rel) {
  try { delete require.cache[require.resolve(path.join(ROOT, rel))]; } catch (_) { /* not loaded */ }
}

function makeJob(over = {}) {
  return {
    _id: 'job-1',
    trackingCode: TRACKING,
    stage: 'assigned',
    status: 'pending',
    isRemote: false,
    name: 'Ada Okafor',
    email: 'ada@example.com',
    phone: '2348012345678',
    address: '23 Mbaise Road, New Owerri',
    state: 'Imo',
    serviceCategory: { name: 'Electrical Services' },
    specificService: { name: 'Fan repairs' },
    assignedWorker: { id: WORKER_ID, name: 'Chidi Obi', profession: 'Electrician', phone: '2348019999999' },
    stageTimes: {},
    arrival: {},
    quotedAmount: null,
    createdAt: new Date(),
    async save() { return this; },
    ...over,
  };
}

/** A thenable that also answers .select()/.lean(), the way a Query does. */
const query = (doc) => {
  const chain = { select: () => chain, lean: () => chain, then: (res) => res(doc) };
  return chain;
};

function world(job) {
  const sent = { sms: [], push: [], email: [] };

  ['models/ContactInquiry', 'models/Worker', 'models/Client', 'utils/logger',
    'utils/email', 'utils/sms', 'utils/push', 'utils/baseUrl', 'utils/arrivalQr',
    'utils/clientNotify', 'controllers/workerJobController',
    'controllers/contactController'].forEach(purge);

  stub('models/ContactInquiry', {
    findById: () => query(job),
    findOne: () => query(job),
    /* THE ARRIVAL EMAIL NOW GOES THROUGH utils/clientNotify (round three), and
       the gate's one conditional write lands here: the `once` mark and the
       per-booking ceiling. Stubbed rather than stubbing the gate out, because
       the property this file exists for — the code reaches the client and
       nobody else — is now a property of the gate as much as of the controller,
       and a check that bypassed it would stop guarding the real path. */
    /* The controller's conditional writes (the arrival-try counter, the stage
       claims) are answered the way Mongo would: the filter is checked against
       the job and the update applied to it. Answering "modified" to everything
       would let fifty guesses through and call it a cap. */
    updateOne: async (q = {}, u = {}) => {
      const a = job.arrival || {};
      if (q.$or && q.$or.some((c) => 'arrival.attempts' in c)) {
        if ((a.attempts || 0) >= 5) return { modifiedCount: 0 };
        job.arrival = { ...a, attempts: (a.attempts || 0) + 1 };
        return { modifiedCount: 1 };
      }
      if (q.stage !== undefined) {
        const want = q.stage && q.stage.$in ? q.stage.$in : [q.stage];
        if (!want.includes(job.stage)) return { modifiedCount: 0 };
        if (u.$set) Object.assign(job, u.$set);
        return { modifiedCount: 1 };
      }
      return { modifiedCount: 1 };
    },
  });
  /* The gate reads the client's notification preferences before sending. No
     account here, which correctly means "send": most EBUTECH clients have none. */
  stub('models/Client', {
    findOne: () => ({ select: () => ({ lean: async () => null }) }),
  });
  stub('models/Worker', {
    findById: () => query({ _id: WORKER_ID, rating: { avg: 4.6, count: 12 }, photoUrl: null }),
    updateOne: async () => ({ modifiedCount: 1 }),
  });
  stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
  // A Proxy rather than a list, so this stub is complete BY CONSTRUCTION.
  // Listing them meant three rounds of whack-a-mole, and each miss was worse
  // than an error: the controller wraps every send in its own .catch(), so a
  // missing function was swallowed, the stage never advanced, and the run read
  // as "the guard correctly refused" rather than "your stub is incomplete". A
  // stub with a hole does not fail — it lies. (The name that broke the pattern
  // was `sendClientRatingRequest`, which has no `Email` suffix to grep for.)
  const emailSends = {
    emailEnabled: () => true,
    // The client's own email is the ONE place the code legitimately goes.
    sendClientArrivalCodeEmail: async (p) => { sent.email.push(p); },
  };
  stub('utils/email', new Proxy(emailSends, {
    get: (target, name) => target[name]
      || (typeof name === 'string' && name.startsWith('send')
        ? async (p) => { sent.email.push({ fn: name, ...p }); }
        : undefined),
  }));
  stub('utils/sms', { sendSms: async (to, body) => { sent.sms.push({ to, body }); } });
  stub('utils/push', {
    notifyBooking: async (j, p) => { sent.push.push(p); },
    notifyWorker: async (id, p) => { sent.push.push(p); },
    isExpoPushToken: () => true,
  });
  stub('utils/baseUrl', () => 'https://example.test');
  stub('utils/arrivalQr', { url: () => 'https://example.test/qr/job-1?s=sig', verify: () => true });

  /* eslint-disable global-require, import/no-dynamic-require */
  const wj = require(path.join(ROOT, 'controllers', 'workerJobController'));
  /* eslint-enable global-require, import/no-dynamic-require */
  return { wj, sent };
}

/**
 * Wait for work that was deliberately never awaited.
 *
 * Several sends are fire-and-forget by design, and `utils/clientNotify` adds
 * two database round trips in front of the mail call. A couple of macrotask
 * turns is enough to drain them, and is much less brittle than a sleep.
 */
const settle = () => new Promise((r) => setTimeout(r, 25));

/** Call a worker-job handler as the assigned worker. */
function asWorker(handler, body = {}) {
  const out = { status: null, body: null, err: null };
  const req = {
    params: { id: 'job-1' },
    body,
    worker: {
      _id: WORKER_ID, fullName: 'Chidi Obi', workerNumber: 'EBW-7K3M9QP2',
      profession: 'Electrician', verificationCode: 'EBT-1234',
    },
    headers: {}, get: () => undefined, protocol: 'https',
  };
  const res = {
    status(c) { out.status = c; return res; },
    json(b) { out.body = b; return res; },
  };
  return handler(req, res, (e) => { out.err = e; }).then(() => out);
}

/* ═══════════════════════════════════════════════════════════════════════════
   1. What the worker RECEIVES never carries the code.
   `loadOwnedJob` selects `+arrival.codeHash +arrival.code` on purpose — the
   plaintext is on the very document jobView is built from. It survives only
   because jobView lists its fields rather than spreading them.
   ═══════════════════════════════════════════════════════════════════════════ */
function workerNeverSeesTheCode() {
  const { wj } = world(makeJob());
  if (!wj.__jobView) {
    note('workerJobController does not expose jobView for testing — add '
       + '`exports.__jobView = jobView`');
    return;
  }

  const job = makeJob({
    stage: 'arrived',
    arrival: { code: CODE, codeHash: hashToken(CODE), sentAt: new Date(), attempts: 2 },
  });
  const seen = JSON.stringify(wj.__jobView(job));

  ok(seen.indexOf(CODE) === -1,
    `THE ARRIVAL CODE ${CODE} IS IN WHAT THE WORKER RECEIVES. They can now validate their `
    + 'own arrival with no client present, start the clock and raise a payment request — '
    + `the exact fraud the code exists to stop.\n        ${seen.slice(0, 300)}`);
  ok(seen.indexOf(hashToken(CODE)) === -1,
    'the arrival code HASH is in the worker view — six digits is a million guesses '
    + 'against a hash they can compute offline, which is seconds');

  // But they must still be told the state of it, or the flow is unusable.
  ok(/startCodeSent/.test(seen), 'the worker cannot tell whether the client has a code yet');
  ok(/arrivalValidated/.test(seen), 'the worker cannot tell whether validation has happened');

  // And the client's email is where the code is supposed to go.
  ok(/23 Mbaise Road/.test(seen), 'the worker lost the address they navigate by');
}

/* ═══════════════════════════════════════════════════════════════════════════
   2. The public tracker does not carry it either.
   Rule 4 names this endpoint specifically: it is gated on the tracking code,
   and the worker has the tracking code.
   ═══════════════════════════════════════════════════════════════════════════ */
async function trackerNeverSeesTheCode() {
  const job = makeJob({
    stage: 'arrived',
    arrival: { code: CODE, codeHash: hashToken(CODE), sentAt: new Date(), attempts: 0 },
  });
  world(job);
  /* eslint-disable global-require, import/no-dynamic-require */
  const cc = require(path.join(ROOT, 'controllers', 'contactController'));
  /* eslint-enable global-require, import/no-dynamic-require */

  const out = { body: null, err: null };
  const res = { status: () => res, json: (b) => { out.body = b; return res; } };
  await cc.trackInquiry({ params: { code: TRACKING } }, res, (e) => { out.err = e; });

  ok(!out.err, `the tracker failed outright: ${out.err && out.err.message}`);
  const seen = JSON.stringify(out.body || {});
  ok(seen.indexOf(CODE) === -1,
    `GET /api/contact/track/${TRACKING} RETURNS THE ARRIVAL CODE. The assigned worker holds `
    + 'the tracking code, so this hands them the client\'s half of the check — Rule 4 names '
    + 'this endpoint for exactly this reason.');
  ok(seen.indexOf(hashToken(CODE)) === -1, 'the tracker returns the arrival code hash');
}

/* ═══════════════════════════════════════════════════════════════════════════
   3. The lifecycle cannot be short-circuited.
   Walk it properly, and try to jump every fence on the way.
   ═══════════════════════════════════════════════════════════════════════════ */
async function cannotSkipTheClient() {
  const job = makeJob();
  const { wj, sent } = world(job);

  /* Straight to "job done" from `assigned`. */
  let r = await asWorker(wj.complete, { amount: 50000 });
  ok(r.err && r.err.statusCode === 409,
    'a worker marked a job COMPLETE straight from `assigned` — no arrival, no client code, '
    + 'and the client is about to be asked to pay');

  /* Validate before arriving. */
  r = await asWorker(wj.validateArrival, { code: CODE });
  ok(r.err && r.err.statusCode === 409,
    'a worker validated arrival while the job was still `assigned` — on an on-site job the '
    + 'code has not even been issued yet');

  /* The proper route: on my way → arrived. */
  r = await asWorker(wj.onMyWay, {});
  ok(!r.err, `on-my-way was refused from 'assigned': ${r.err && r.err.message}`);
  ok(job.stage === 'en_route', `stage is ${job.stage}, expected en_route`);

  r = await asWorker(wj.arrived, {});
  ok(!r.err, `arrived was refused from 'en_route': ${r.err && r.err.message}`);
  ok(job.stage === 'arrived', `stage is ${job.stage}, expected arrived`);

  /* LET THE FIRE-AND-FORGET SENDS LAND.
     The arrival email goes through utils/clientNotify now, and the gate is
     deliberately not awaited (rule 6: a mail provider having a bad minute must
     not roll back an arrival that really happened). It reads the client's
     preferences and claims the once-mark before sending, so the send is
     several microtasks behind the handler returning — and asserting on the
     same tick read an empty list and called it "the code was never emailed". */
  await settle();

  /* The code went to the CLIENT — email and SMS — and to nobody else. */
  const issued = job.arrival && job.arrival.code;
  ok(issued && /^\d{6}$/.test(String(issued)), 'no 6-digit arrival code was issued');
  ok(sent.email.some((e) => e.email === 'ada@example.com' && String(e.code) === String(issued)),
    "the arrival code was not emailed to the client — they have no way to give it to the worker");
  ok(sent.sms.some((s) => String(s.body).includes(String(issued))),
    'the arrival code was not sent to the client by SMS');
  for (const p of sent.push) {
    const text = `${p.title} ${p.body}`;
    ok(!text.includes(String(issued)),
      `THE ARRIVAL CODE IS IN A PUSH BODY: "${text}". That renders on a locked screen, in `
      + 'public, next to the worker who is standing there (Rule 5 and Rule 4 at once).');
  }

  /* Still cannot complete: work has not started. */
  r = await asWorker(wj.complete, { amount: 50000 });
  ok(r.err && r.err.statusCode === 409,
    'a worker completed a job that was only `arrived` — the client never confirmed they '
    + 'were at the door');

  /* A wrong code does not start the clock. */
  r = await asWorker(wj.validateArrival, { code: '000000' });
  ok(r.err, 'a WRONG arrival code was accepted');
  ok(job.stage === 'arrived', `a wrong code moved the stage to ${job.stage}`);

  /* The right one does. */
  r = await asWorker(wj.validateArrival, { code: String(issued) });
  ok(!r.err, `the correct arrival code was refused: ${r.err && r.err.message}`);
  ok(job.stage === 'in_progress', `stage after validation is ${job.stage}, expected in_progress`);
  ok(!job.arrival.code,
    'the plaintext arrival code is still on the booking after validation — it is spent, and '
    + 'anything still holding it is a copy nobody needs');
  ok(job.arrival.validatedAt instanceof Date, 'validation left no timestamp');

  /* And NOW completing works. */
  r = await asWorker(wj.complete, { amount: 50000 });
  ok(!r.err, `a validated, in-progress job could not be completed: ${r.err && r.err.message}`);
}

/* ═══════════════════════════════════════════════════════════════════════════
   4 & 5. Five guesses, and no way to buy more.
   ═══════════════════════════════════════════════════════════════════════════ */
async function guessesAreCounted() {
  const job = makeJob({
    stage: 'arrived',
    arrival: { code: CODE, codeHash: hashToken(CODE), sentAt: new Date(), attempts: 0 },
  });
  const { wj } = world(job);

  let closedAt = null;
  for (let i = 1; i <= 7; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const r = await asWorker(wj.validateArrival, { code: '000000' });
    if (r.err && r.err.statusCode === 429 && closedAt === null) closedAt = i;
  }
  ok(closedAt !== null,
    'seven wrong arrival codes and validation never closed. Six digits is a million, but '
    + 'a million only matters if somebody is counting.');

  // The right code is refused too, once it is closed — otherwise the guesser
  // simply keeps going until they hit it.
  const right = await asWorker(wj.validateArrival, { code: CODE });
  ok(right.err && right.err.statusCode === 429,
    'after the attempt limit, the CORRECT code still worked — so the limit is not a limit');
  ok(job.stage === 'arrived', 'a locked-out job was validated anyway');

  /* Can the counter be reset by re-walking the lifecycle? */
  const before = job.arrival.attempts;
  const again = await asWorker(wj.arrived, {});
  ok(again.err,
    're-running "I have arrived" from the `arrived` stage was allowed. That mints a FRESH '
    + 'code and resets `attempts` to 0, which is unlimited guesses five at a time.');
  ok(job.arrival.attempts === before,
    `the attempt counter went from ${before} to ${job.arrival.attempts} without a successful `
    + 'validation');

  const back = await asWorker(wj.onMyWay, {});
  ok(back.err, 'a worker walked BACK to `en_route` from `arrived` — from there they can mark '
    + 'arrival again, mint a new code, and reset the counter');

  const bail = await asWorker(wj.decline, { reason: 'changed my mind' });
  ok(bail.err, 'a worker DECLINED a job they had already arrived at — if that returns it to '
    + 'the pool, a reassignment restarts the whole code cycle');
}

/* ═════════════════════════════════════════════════════════════════════════ */
(async () => {
  workerNeverSeesTheCode();
  await trackerNeverSeesTheCode();
  await cannotSkipTheClient();
  await guessesAreCounted();

  console.log(errs.length
    ? `\nISSUES:\n - ${errs.join('\n - ')}\n`
    : '\nNO ISSUES — the arrival code reaches the client and nobody else, the worker cannot '
      + 'reach `completed` without it, and five wrong guesses close validation with no way '
      + 'to reset the count\n');
  process.exit(errs.length ? 1 : 0);
})().catch((e) => {
  console.error(`\nISSUES:\n - the check itself threw: ${e && e.stack}\n`);
  process.exit(1);
});
