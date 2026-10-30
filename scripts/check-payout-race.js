// Can the same job be paid out twice?
//
// THE BUG THIS EXISTS TO KEEP CLOSED. runPayouts used to do this:
//
//     const payout = await Payout.create({ ... jobIds })       // 1. write money
//     await ContactInquiry.updateMany({ _id: { $in: ids } },   // 2. then claim
//                                     { $set: { settledPayoutId: payout._id } })
//
// which is a read-then-write race with real money on the other end of it:
//
//     run A   reads J1, J2 as unsettled
//     run B   reads J1, J2 as unsettled      (A has not written anything yet)
//     run A   creates payout P_A for both, marks them settled
//     run B   creates payout P_B for both, marks them settled again
//
// Two payouts, same two jobs, the worker queued for double the money, and
// nothing in the data to say which record is the duplicate. It needs no exotic
// trigger — an admin double-clicking "Run payouts", or a slow request retried
// by a browser or a proxy, is enough. `eligibleJobs()` is a `find`, and a find
// is a photograph of a moment that has already passed by the time you act on it.
//
// The fix makes the CLAIM the gate and does it before anything else exists:
// pre-generate the payout id, updateMany filtered on the job still being
// unsettled, read back what was actually won, recompute on exactly that, and
// only then create the Payout. Whichever run gets there first wins.
//
// ── WHY THIS CHECK EXECUTES THE CONTROLLER RATHER THAN READING IT ───────────
// The first cut of the fix called `counts.get(...)` inside runPayouts, where
// `counts` is a local of computeRuns and does not exist. `node --check` said
// "valid", because scope is not syntax. That is a ReferenceError on the first
// real payout run of the month, in the one code path that moves money. A check
// that greps for the right shape would have agreed with `node --check` and been
// just as wrong, so this one runs the thing.
//
// Two concurrent runs, deliberately interleaved: every fake database call
// yields to the event loop first, so A and B genuinely take turns at every
// await the controller contains, the way two requests on one Node process do.
//
// No server, no database, and the REAL utils/payoutEngine — the money maths
// under test is the money maths that ships.
//
// Run: node scripts/check-payout-race.js

'use strict';

const path = require('path');
const mongoose = require('mongoose');

const ROOT = path.join(__dirname, '..');
const errs = [];
const note = (m) => errs.push(m);
const ok = (cond, m) => { if (!cond) note(m); };

const oid = () => new mongoose.Types.ObjectId();
const tick = () => new Promise((r) => setImmediate(r));

/* ══ A very small stand-in for the parts of Mongo this code actually uses ══ */

const get = (doc, p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), doc);

/** Mongo treats `field: null` as "null OR missing" — the claim filter relies on it. */
function eq(a, b) {
  if (a === null || a === undefined) return b === null || b === undefined;
  if (b === null || b === undefined) return false;
  if (typeof a === 'object' || typeof b === 'object') return String(a) === String(b);
  return a === b;
}

function matchOp(val, op) {
  for (const [k, v] of Object.entries(op)) {
    if (k === '$ne') { if (eq(val, v)) return false; } else if (k === '$in') {
      if (!v.some((x) => eq(val, x))) return false;
    } else if (k === '$exists') {
      if ((val !== undefined) !== v) return false;
    } else if (k === '$gte') { if (!(val >= v)) return false; } else if (k === '$lt') {
      if (!(val < v)) return false;
    } else {
      // Unsupported operator. Fail loudly rather than silently matching
      // everything — a stand-in that quietly says yes proves nothing.
      throw new Error(`check-payout-race: unsupported query operator ${k}`);
    }
  }
  return true;
}

function matches(doc, query) {
  for (const [key, cond] of Object.entries(query)) {
    if (key === '$or') {
      if (!cond.some((q) => matches(doc, q))) return false;
      continue;
    }
    const val = get(doc, key);
    const isOp = cond && typeof cond === 'object' && !Array.isArray(cond)
      && Object.keys(cond).some((k) => k.startsWith('$'));
    if (isOp) { if (!matchOp(val, cond)) return false; } else if (!eq(val, cond)) return false;
  }
  return true;
}

function applySet(doc, set) {
  for (const [p, v] of Object.entries(set)) {
    const parts = p.split('.');
    let o = doc;
    for (let i = 0; i < parts.length - 1; i++) {
      if (o[parts[i]] == null || typeof o[parts[i]] !== 'object') o[parts[i]] = {};
      o = o[parts[i]];
    }
    o[parts[parts.length - 1]] = v;
  }
}

/* ══ Loading the controller with the database replaced ════════════════════ */

function stub(rel, exports) {
  const file = require.resolve(path.join(ROOT, rel));
  require.cache[file] = {
    id: file, filename: file, loaded: true, exports, children: [], paths: [],
  };
}

function purge(rel) {
  try { delete require.cache[require.resolve(path.join(ROOT, rel))]; } catch (_) { /* not loaded */ }
}

/**
 * A fresh world: N paid, unsettled jobs for one worker, and a controller
 * wired to it. utils/payoutEngine stays REAL.
 */
function world({ jobs = 2, amount = 100000, beforeWrite = null } = {}) {
  const workerId = oid();
  const paidAt = new Date(Date.now() - 60 * 60 * 1000);
  const docs = Array.from({ length: jobs }, (_, i) => ({
    _id: oid(),
    quotedAmount: amount,
    createdAt: new Date(Date.now() - (i + 2) * 60 * 60 * 1000),
    assignedWorker: { id: workerId, name: 'Chidi O.' },
    payment: { status: 'paid', paidAt },
    stageTimes: {
      assignedAt: new Date(paidAt.getTime() - 90 * 60 * 1000),
      arrivedAt: new Date(paidAt.getTime() - 60 * 60 * 1000),
      startedAt: new Date(paidAt.getTime() - 55 * 60 * 1000),
      completedAt: new Date(paidAt.getTime() - 10 * 60 * 1000),
    },
    earnings: {},
  }));

  const worker = {
    _id: workerId,
    fullName: 'Chidi Okonkwo',
    workerNumber: 'EBU-W-0007',
    profession: 'Electrician',
    state: 'Lagos',
    email: 'chidi@example.com',
    isActive: true,
    rating: { avg: 4.6, count: 12 },
    flags: {},
    /* A WORKER WHO CAN ACTUALLY BE PAID.
     *
     * This fixture predates payout accounts, and when they arrived
     * `runPayouts` grew a `payoutBlockReason(worker)` gate in front of the
     * claim — a worker with no account is skipped, keeping their jobs
     * unsettled for the next run. This worker had no `payout` at all, so every
     * run produced nothing, `w.payouts[0]` was undefined, and the whole check
     * died on `p._id` before its first assertion.
     *
     * It has been failing that way ever since — a race check on real money,
     * green-lit by nobody, silently not running. The fixture has an account
     * now; `holdUntil` in the past because a change inside 48 hours is itself a
     * block, and that rule has its own coverage in check-payout-account.js. */
    payout: {
      status: 'verified',
      accountLast4: '4567',
      bankName: 'Wema Bank',
      accountName: 'Chidi Okonkwo',
      holdUntil: new Date(Date.now() - 72 * 60 * 60 * 1000),
    },
  };

  const payouts = [];
  const warns = [];
  const pushes = [];
  const hooks = { beforeWrite };

  const Inquiries = {
    docs,
    async find(q) { await tick(); return docs.filter((d) => matches(d, q)); },
    async updateMany(q, upd) {
      await tick();
      // A concurrent writer landing in the instant before our write — the
      // thing a `find` taken a moment ago cannot know about.
      if (hooks.beforeWrite) { const h = hooks.beforeWrite; hooks.beforeWrite = null; h(docs); }
      let n = 0;
      for (const d of docs) if (matches(d, q)) { applySet(d, upd.$set || {}); n += 1; }
      return { matchedCount: n, modifiedCount: n };
    },
  };

  ['models/ContactInquiry', 'models/Worker', 'models/Payout',
    'utils/email', 'utils/push', 'utils/logger', 'utils/baseUrl',
    'controllers/payoutController'].forEach(purge);

  stub('models/ContactInquiry', Inquiries);
  stub('models/Worker', {
    async findById(id) { await tick(); return String(id) === String(workerId) ? worker : null; },
    async aggregate() { await tick(); return [{ _id: 'Lagos', n: 7 }]; },
  });
  stub('models/Payout', {
    failNext: false,
    async create(doc) {
      await tick();
      if (module.exports.__failCreate) {
        module.exports.__failCreate = false;
        throw new Error('simulated write failure');
      }
      const p = { ...doc, createdAt: new Date() };
      // Mongoose mints an _id when the caller does not supply one. Without
      // this the fake reported the OLD code as broken in ways it was not
      // (payout ids printing as `undefined`, settled jobs looking unsettled),
      // and a check that exaggerates is a check nobody trusts the second time.
      if (!p._id) p._id = oid();
      p.save = async () => { await tick(); return p; };
      payouts.push(p);
      return p;
    },
    async findById(id) {
      await tick();
      return payouts.find((p) => String(p._id) === String(id)) || null;
    },
  });
  stub('utils/email', { emailEnabled: () => false, sendWorkerPayoutEmail: async () => {} });
  stub('utils/push', {
    notifyWorker: async (id, payload) => { pushes.push(payload); },
    isExpoPushToken: () => true,
  });
  stub('utils/logger', {
    info: () => {}, warn: (m) => warns.push(m), error: (m) => warns.push(m), debug: () => {},
  });
  stub('utils/baseUrl', () => 'https://example.test');

  // eslint-disable-next-line global-require, import/no-dynamic-require
  const ctrl = require(path.join(ROOT, 'controllers', 'payoutController'));
  return { ctrl, docs, worker, payouts, warns, pushes, Inquiries };
}

/** Call an Express handler and report what it actually did. */
function invoke(handler, { days, params, body } = {}) {
  const out = { status: null, body: null, err: null };
  const req = {
    query: days ? { days: String(days) } : {},
    body: body || {},
    params: params || {},
    admin: { email: 'ops@ebutech.test' },
  };
  const res = {
    status(c) { out.status = c; return res; },
    json(b) { out.body = b; return res; },
  };
  return handler(req, res, (e) => { out.err = e; }).then(() => out);
}

/** PATCH /api/admin/payouts/:id */
const setStatus = (ctrl, id, status) =>
  invoke(ctrl.updatePayout, { params: { id: String(id) }, body: { status } });

/* ═══════════════════════════════════════════════════════════════════════════
   1. ONE RUN. Does the happy path even execute?
   This is the test the ReferenceError failed. It touches every line of the
   claim → recompute → create → notify path.
   ═══════════════════════════════════════════════════════════════════════════ */
async function singleRun() {
  const w = world({ jobs: 2, amount: 100000 });
  const out = await invoke(w.ctrl.runPayouts, { days: 30 });

  ok(!out.err, `a single payout run threw: ${out.err && out.err.message} — this is the `
    + 'whole feature, and it did not run at all');
  ok(out.status === 201, `a single payout run answered ${out.status}, expected 201`);
  ok(w.payouts.length === 1, `a single run created ${w.payouts.length} payouts, expected 1`);

  if (w.payouts.length === 1) {
    const p = w.payouts[0];
    ok(p.jobsCount === 2, `payout covers ${p.jobsCount} jobs, expected 2`);
    ok(p.grossNaira === 200000, `payout gross is ${p.grossNaira}, expected 200000`);
    ok(p.payoutUsd > 0, 'payout is $0 — the worker was paid nothing for two paid jobs');
    ok(p.status === 'pending', `a fresh payout has status ${p.status}, expected pending`);

    // Every job carries THIS payout's id, and the id the Payout was created
    // with is the id the jobs were claimed under. If those two ever diverge,
    // the jobs are settled against a payout that does not exist.
    for (const d of w.docs) {
      ok(String(d.earnings.settledPayoutId) === String(p._id),
        'a job was paid but is not settled against the payout that paid it');
      ok(d.earnings.settledAt instanceof Date, 'a settled job has no settledAt');
    }
    ok(p.jobIds.length === 2, `payout lists ${p.jobIds.length} jobIds, expected 2`);
  }

  // Rule 3 and Rule 5, at runtime rather than by inspection: the worker's
  // notification carries a USD figure and nothing else.
  for (const push of w.pushes) {
    const text = `${push.title} ${push.body}`;
    ok(!/₦|naira|NGN/i.test(text), `a payout push shows NGN to a worker: ${text}`);
    ok(!/multiplier|share|signal|scarcit/i.test(text), `a payout push leaks the formula: ${text}`);
    ok(!text.includes('Chidi'), `a payout push carries a person's name: ${text}`);
  }

  /* And a second run right after finds nothing left to pay. */
  const again = await invoke(w.ctrl.runPayouts, { days: 30 });
  ok(w.payouts.length === 1,
    `running payouts twice in a row created ${w.payouts.length} payouts — settled jobs `
    + 'are being picked up again');
  ok(again.err && /No unsettled/i.test(again.err.message),
    'a second run did not report that there was nothing to pay');
}

/* ═══════════════════════════════════════════════════════════════════════════
   2. TWO RUNS AT ONCE. The double-click.
   ═══════════════════════════════════════════════════════════════════════════ */
async function concurrentRuns() {
  const w = world({ jobs: 2, amount: 100000 });

  // Both handlers in flight together. Every fake db call awaits a tick first,
  // so they interleave at each await the controller contains.
  const [a, b] = await Promise.all([
    invoke(w.ctrl.runPayouts, { days: 30 }),
    invoke(w.ctrl.runPayouts, { days: 30 }),
  ]);

  ok(w.payouts.length === 1,
    `TWO CONCURRENT RUNS CREATED ${w.payouts.length} PAYOUTS FOR THE SAME JOBS. `
    + 'This is the double-pay race: an admin double-clicking "Run payouts", or one '
    + 'slow request retried by a proxy, queues the worker for the money twice.');

  // No job may appear in two payouts.
  const seen = new Map();
  for (const p of w.payouts) {
    for (const id of p.jobIds || []) {
      const k = String(id);
      if (seen.has(k)) {
        note(`job ${k} is listed in two different payouts (${seen.get(k)} and ${p._id}) — `
          + 'it would be paid twice');
      }
      seen.set(k, String(p._id));
    }
  }

  // The money statement: two runs must not move more money than one.
  const total = w.payouts.reduce((s, p) => s + p.payoutUsd, 0);
  const solo = world({ jobs: 2, amount: 100000 });
  await invoke(solo.ctrl.runPayouts, { days: 30 });
  const expected = solo.payouts.reduce((s, p) => s + p.payoutUsd, 0);
  ok(Math.abs(total - expected) < 0.005,
    `two concurrent runs queued $${total.toFixed(2)} where one run queues `
    + `$${expected.toFixed(2)} — the difference is money paid twice`);

  // And the loser has to say so rather than failing silently.
  const answered = [a, b].filter((r) => r.status === 201 || r.err).length;
  ok(answered === 2, 'a concurrent payout run neither answered nor errored');
  ok(w.warns.some((m) => /already claimed|concurrent/i.test(m)),
    'the run that lost the race logged nothing — a silent skip is indistinguishable '
    + 'from a run that was never made');
}

/* ═══════════════════════════════════════════════════════════════════════════
   3. A PARTIAL CLAIM. Pay for what you won, not for what you saw.
   Recomputing matters as much as claiming: if the payout keeps the figure
   worked out for three jobs but only wins two, it overpays by the third.
   ═══════════════════════════════════════════════════════════════════════════ */
async function partialClaim() {
  const foreign = oid();
  const w = world({
    jobs: 3,
    amount: 100000,
    // Another run takes the last job in the instant before our claim lands.
    beforeWrite: (docs) => {
      docs[2].earnings.settledPayoutId = foreign;
      docs[2].earnings.settledAt = new Date();
    },
  });

  const out = await invoke(w.ctrl.runPayouts, { days: 30 });
  ok(!out.err, `a partially-claimed run threw: ${out.err && out.err.message}`);
  ok(w.payouts.length === 1, `expected 1 payout, got ${w.payouts.length}`);

  if (w.payouts.length === 1) {
    const p = w.payouts[0];
    ok(p.jobsCount === 2,
      `the payout claims ${p.jobsCount} jobs but only won 2 — it is paying for a job `
      + 'another run already took');
    ok(p.grossNaira === 200000,
      `the payout was computed on ₦${p.grossNaira} of work but only won ₦200000 of it — `
      + 'the figure comes from the jobs it READ, not the jobs it WON. That overpays.');
    ok(!(p.jobIds || []).some((id) => String(id) === String(w.docs[2]._id)),
      'the payout lists a job that belongs to another payout');
  }

  // The job that got away still belongs to whoever took it.
  ok(String(w.docs[2].earnings.settledPayoutId) === String(foreign),
    "the losing run overwrote another payout's claim");
}

/* ═══════════════════════════════════════════════════════════════════════════
   4. THE WRITE FAILS AFTER THE CLAIM. Jobs must not be stranded.
   Claimed-but-unpaid is the worst outcome of all: never eligible again,
   never paid, and invisible — nobody reports a payout that silently is not
   there.
   ═══════════════════════════════════════════════════════════════════════════ */
async function strandedClaim() {
  const w = world({ jobs: 2, amount: 100000 });
  module.exports.__failCreate = true;                 // Payout.create throws once

  const out = await invoke(w.ctrl.runPayouts, { days: 30 });
  module.exports.__failCreate = false;

  ok(out.err, 'the payout write failed but the run reported success');
  ok(w.payouts.length === 0, 'a payout was recorded despite the write failing');

  for (const d of w.docs) {
    ok(d.earnings.settledPayoutId == null,
      'a job is still claimed by a payout that was never created — it is STRANDED: '
      + 'it will never be eligible for a payout again and the worker will never be '
      + 'paid for it');
  }

  // And having been released, it can be paid on the next run.
  const retry = await invoke(w.ctrl.runPayouts, { days: 30 });
  ok(!retry.err, `the retry after a failed write threw: ${retry.err && retry.err.message}`);
  ok(w.payouts.length === 1,
    'the jobs released by a failed write were not picked up by the next run');
}

/* ═══════════════════════════════════════════════════════════════════════════
   5. The order itself, stated once in the source.
   The runtime tests above are the proof; this is the tripwire that says WHY
   when someone reorders these two writes in a hurry.
   ═══════════════════════════════════════════════════════════════════════════ */
function sourceOrder() {
  const src = require('fs')
    .readFileSync(path.join(ROOT, 'controllers', 'payoutController.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const fn = (src.match(/exports\.runPayouts[\s\S]*?\n\};/) || [''])[0];

  const claimAt = fn.indexOf('settledPayoutId');
  const createAt = fn.indexOf('Payout.create');
  ok(claimAt !== -1 && createAt !== -1 && claimAt < createAt,
    'runPayouts creates the Payout before claiming the jobs — that is the race. '
    + 'Claim first, read back what you won, then write.');
  ok(/_id:\s*payoutId/.test(fn),
    'the Payout is no longer created with the id the jobs were claimed under — the '
    + 'jobs would point at a payout that does not exist');
}

/* ═══════════════════════════════════════════════════════════════════════════
   6. THE STATUS TABLE. The other way to pay a job twice — through the UI.
   Cancelling releases the jobs back into the pool. Do that to a payout that
   has ALREADY BEEN PAID and the next run pays them again: one PATCH, real
   money, no race required.
   ═══════════════════════════════════════════════════════════════════════════ */
async function statusTransitions() {
  /* paid is terminal ─────────────────────────────────────────────────────── */
  {
    const w = world({ jobs: 2 });
    await invoke(w.ctrl.runPayouts, { days: 30 });
    const p = w.payouts[0];

    const toProcessing = await setStatus(w.ctrl, p._id, 'processing');
    ok(toProcessing.status === 200 && !toProcessing.err,
      'pending → processing was refused; that is a legitimate step');

    const toPaid = await setStatus(w.ctrl, p._id, 'paid');
    ok(toPaid.status === 200 && !toPaid.err, 'processing → paid was refused');
    ok(p.paidAt instanceof Date, 'a paid payout has no paidAt');

    const pushesAfterPaid = w.pushes.filter((x) => x.data && x.data.type === 'payout_paid').length;
    ok(pushesAfterPaid === 1, `marking a payout paid sent ${pushesAfterPaid} "you have been paid" `
      + 'notifications, expected 1');

    // The one that matters.
    const cancel = await setStatus(w.ctrl, p._id, 'cancelled');
    ok(cancel.err && cancel.err.statusCode === 409,
      'A PAID PAYOUT WAS CANCELLED. That releases its jobs back into the pool, so the '
      + 'next run queues the worker for money that has already been sent to them.');
    for (const d of w.docs) {
      ok(d.earnings.settledPayoutId != null,
        'cancelling a PAID payout released its jobs — they will be paid a second time');
    }

    // And a retried PATCH is a no-op, not a repeat notification.
    const again = await setStatus(w.ctrl, p._id, 'paid');
    ok(again.status === 200 && !again.err, 'a repeated PATCH of the same status errored');
    const pushesNow = w.pushes.filter((x) => x.data && x.data.type === 'payout_paid').length;
    ok(pushesNow === 1,
      `a retried "mark paid" sent ${pushesNow} notifications — the worker will count `
      + 'the alerts, not the transfers, and think they were paid twice');
  }

  /* cancelled is terminal, and it does release ───────────────────────────── */
  {
    const w = world({ jobs: 2 });
    await invoke(w.ctrl.runPayouts, { days: 30 });
    const p = w.payouts[0];

    const cancel = await setStatus(w.ctrl, p._id, 'cancelled');
    ok(cancel.status === 200 && !cancel.err, 'a pending payout could not be cancelled');
    for (const d of w.docs) {
      ok(d.earnings.settledPayoutId == null,
        'cancelling a pending payout did not release its jobs — they are stranded');
    }

    const revive = await setStatus(w.ctrl, p._id, 'paid');
    ok(revive.err && revive.err.statusCode === 409,
      'a CANCELLED payout was marked paid. Its jobs went back into the pool when it was '
      + 'cancelled and may already sit in a newer payout — this pays for them twice and '
      + 'emails the worker about it.');

    // Released jobs really are re-runnable.
    const rerun = await invoke(w.ctrl.runPayouts, { days: 30 });
    ok(!rerun.err, `re-running after a cancel threw: ${rerun.err && rerun.err.message}`);
    ok(w.payouts.length === 2, 'the jobs released by a cancel were not picked up by a new run');
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   7. CLEANING UP AFTER THE OLD BUG MUST NOT MAKE IT WORSE.
   If the race ever fired in production, the database holds two payouts listing
   the same jobs. The obvious cleanup is to cancel one of them. Cancelling used
   to release every job in `jobIds` unconditionally — including the ones the
   OTHER payout still lists and will be paid for. That frees them for a third
   payment.
   ═══════════════════════════════════════════════════════════════════════════ */
async function staleDuplicateCleanup() {
  const w = world({ jobs: 2 });
  await invoke(w.ctrl.runPayouts, { days: 30 });
  const real = w.payouts[0];

  // The duplicate the old code would have left behind: same jobs, but the
  // claim on those jobs points at `real`.
  const dup = {
    _id: oid(),
    worker: real.worker,
    jobIds: real.jobIds.slice(),
    payoutUsd: real.payoutUsd,
    status: 'pending',
    save: async () => {},
  };
  w.payouts.push(dup);

  const out = await setStatus(w.ctrl, dup._id, 'cancelled');
  ok(out.status === 200 && !out.err, `cancelling the duplicate errored: ${out.err && out.err.message}`);

  for (const d of w.docs) {
    ok(String(d.earnings.settledPayoutId) === String(real._id),
      'cancelling a DUPLICATE payout released jobs that another payout still lists and '
      + 'will pay for — cleaning up the old race would have caused a third payment');
  }
}

/* ═════════════════════════════════════════════════════════════════════════ */
(async () => {
  sourceOrder();

  /* ── THE FIXTURE STILL PRODUCES A PAYOUT ────────────────────────────────
   *
   * Asserted FIRST, and on its own, because this check died silently for
   * months without it. `runPayouts` grew a gate — a worker with no payout
   * account is skipped — and this file's worker had none, so every run
   * produced nothing and the first scenario threw on `payouts[0]._id` before
   * reaching a single assertion. From the outside that reads as a broken
   * script, not as "the money checks are not running", and it is the second
   * one that matters.
   *
   * A fixture that can no longer reach the code under test is the most
   * expensive kind of check failure, because everything downstream of it stops
   * meaning anything while still looking like it is there. */
  {
    const w = world({ jobs: 2 });
    await invoke(w.ctrl.runPayouts, { days: 30 });
    ok(w.payouts.length === 1,
      `the fixture produced ${w.payouts.length} payout(s), expected 1 — every scenario `
      + 'below runs against nothing, and this check has been proving nothing at all. '
      + 'Most likely runPayouts gained a precondition the fixture worker does not meet.');
    if (!w.payouts.length) {
      console.log(`\nISSUES:\n - ${errs.join('\n - ')}\n`);
      process.exit(1);
    }
  }

  await singleRun();
  await concurrentRuns();
  await partialClaim();
  await strandedClaim();
  await statusTransitions();
  await staleDuplicateCleanup();

  console.log(errs.length
    ? `\nISSUES:\n - ${errs.join('\n - ')}\n`
    : '\nNO ISSUES — a payout run executes, two concurrent runs pay each job exactly '
      + 'once, a partial claim is paid on what it won, a failed write releases its jobs '
      + 'instead of stranding them, and paid/cancelled are terminal so no PATCH can put '
      + 'settled money back in the pool\n');
  process.exit(errs.length ? 1 : 0);
})().catch((e) => {
  console.error(`\nISSUES:\n - the check itself threw: ${e && e.stack}\n`);
  process.exit(1);
});
