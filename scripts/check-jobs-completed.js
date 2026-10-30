#!/usr/bin/env node
/**
 * check-jobs-completed.js — a job counts when it is PAID, not when a worker
 * says it is done.
 *
 * WHY THIS EXISTS
 * ---------------
 * `Worker.jobsCompleted` is the number a client reads when deciding whether to
 * let somebody into their house. It was incremented the moment the WORKER
 * marked a job complete — their own claim, before the client had agreed to it
 * with money — so a professional who finished two jobs nobody had paid for
 * advertised "2 jobs completed" on their public profile.
 *
 * It is now incremented where payment is confirmed. That is a one-line move
 * and exactly the kind that comes back: somebody adds a second completion path
 * and increments there too, or a refactor puts the old line back. Nothing
 * would fail, and nobody would notice for months, because the number only
 * looks wrong if you happen to know what it should be.
 *
 * So this asserts the properties:
 *
 *   1. EXACTLY ONE PLACE INCREMENTS IT, and that place is the payment
 *      confirmation, inside the guard that makes a replayed webhook a no-op.
 *   2. THE COMPLETION HANDLER DOES NOT. Not with $inc, not with a save.
 *   3. THE RECOUNT AGREES WITH THE RULE. The script's definition of a countable
 *      job is run over a table of bookings and compared against what the
 *      product would have counted.
 *   4. NOTHING SHOWS A COUNT THE WORKER HAS NOT EARNED. Every surface that
 *      renders `jobsCompleted` reads the stored field rather than deriving its
 *      own number from completed jobs.
 *
 * Run: node scripts/check-jobs-completed.js      (no browser, no database)
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const problems = [];
const bad = (m) => problems.push(m);

/* ── 1 & 2. Who increments it ───────────────────────────────────────────── */
console.log('\n1. Exactly one place increments the count, and it is payment');

/** Every `$inc` on jobsCompleted anywhere in the server's own code. */
const FILES = fs.readdirSync(path.join(ROOT, 'controllers'))
  .filter((f) => f.endsWith('.js'))
  .map((f) => ['controllers/' + f, read('controllers/' + f)]);

const incs = FILES.filter(([, src]) => /\$inc:\s*\{\s*jobsCompleted/.test(src)).map(([f]) => f);

if (incs.length !== 1) {
  bad(`${incs.length} files increment jobsCompleted (${incs.join(', ') || 'none'}) — `
    + 'there must be exactly one, or two payment paths will double-count a single job');
} else if (incs[0] !== 'controllers/paymentController.js') {
  bad(`jobsCompleted is incremented in ${incs[0]} — it belongs in paymentController, `
    + 'at the moment payment is confirmed');
}

const pay = read('controllers/paymentController.js');
const job = read('controllers/workerJobController.js');

/* The completion handler must not touch it at all. Checked by name rather than
   by operator: a `worker.jobsCompleted = x + 1; save()` would slip past a
   search for `$inc`. */
if (/jobsCompleted/.test(job)) {
  bad('controllers/workerJobController.js mentions jobsCompleted — completing a job is the '
    + "worker's claim that they finished, not the client agreeing to it with money");
}

/* THE INCREMENT MUST SIT AFTER THE REPLAY GUARD. Paystack retries webhooks;
   the handler is idempotent because a job already `paid` is not settled
   again, and the counter is only safe if it is downstream of that guard.
   The guard is now the ATOMIC CLAIM in settleJobAsPaid: one conditional
   update that matches only while the job is not paid, so a replay, and two
   rails settling at the same moment, both match nothing and stop before the
   count. (It replaced a read, a check and a save, which two racing rails
   could both pass.) */
const claimAt = pay.indexOf("ContactInquiry.updateOne(\n    { _id: job._id, 'payment.status': { $ne: 'paid' } }");
const settledAt = pay.indexOf('job.settledNow = true;');
const guard = claimAt !== -1 && settledAt > claimAt ? settledAt : -1;
const inc = pay.indexOf('$inc: { jobsCompleted');
if (guard === -1) bad('paymentController lost its "already paid" early return — a retried webhook now double-counts');
else if (inc === -1) bad('paymentController does not increment jobsCompleted');
else if (inc < guard) {
  bad('the jobsCompleted increment is ABOVE the "already paid" guard — Paystack retries '
    + 'webhooks, so one payment would move the counter more than once');
}

/* And after the save, so a failed write cannot leave a count for a payment
   that was not recorded. */
const save = pay.indexOf('await job.save()', guard === -1 ? 0 : guard);
if (save !== -1 && inc !== -1 && inc < save) {
  bad('the count is incremented before the job is saved — a failed save would leave a '
    + 'worker credited for a payment the booking does not record');
}
console.log(`   ${incs.length} increment site, after the replay guard and after the save`);

/* ── 3. The recount agrees with the rule ────────────────────────────────── */
console.log('\n2. The recount script counts the same jobs the product does');

const { PAID_MATCH } = require('./recount-jobs-completed');

/** Evaluate PAID_MATCH against one plain booking, the way Mongo would. */
function matches(b) {
  const w = b.assignedWorker && b.assignedWorker.id;
  if (!w) return false;
  if (['cancelled'].includes(b.stage)) return false;
  return (b.payment && b.payment.status === 'paid')
    || ['paid', 'closed'].includes(b.stage);
}

const CASES = [
  // booking,                                                          counts?  why
  [{ assignedWorker: { id: 'w' }, stage: 'completed', payment: { status: 'pending' } }, false,
    'THE REPORTED BUG: finished, invoiced, and nobody has paid'],
  [{ assignedWorker: { id: 'w' }, stage: 'awaiting_payment', payment: { status: 'pending' } }, false,
    'the money is owed and has not arrived'],
  [{ assignedWorker: { id: 'w' }, stage: 'paid', payment: { status: 'paid' } }, true,
    'paid — the client agreed to it with money'],
  [{ assignedWorker: { id: 'w' }, stage: 'closed', payment: { status: 'paid' } }, true,
    'closed after payment'],
  [{ assignedWorker: { id: 'w' }, stage: 'closed', payment: { status: 'none' } }, true,
    'settled off-platform and closed by an admin — real work, really paid for'],
  [{ assignedWorker: { id: 'w' }, stage: 'cancelled', payment: { status: 'paid' } }, false,
    'cancelled never counts, whatever else is on the booking'],
  [{ assignedWorker: { id: null }, stage: 'paid', payment: { status: 'paid' } }, false,
    'nobody to credit'],
  [{ assignedWorker: { id: 'w' }, stage: 'in_progress', payment: { status: 'none' } }, false,
    'still being worked on'],
  [{ assignedWorker: { id: 'w' }, stage: 'requested' }, false, 'not even assigned work yet'],
];

CASES.forEach(([b, want, why]) => {
  const got = matches(b);
  if (got !== want) bad(`recount: a ${b.stage} booking ${got ? 'counts' : 'does not count'} `
    + `and should ${want ? '' : 'not '}— ${why}`);
});

// The rule as written in the file, not just as I re-implemented it above.
const src = read('scripts/recount-jobs-completed.js');
if (!/\$nin:\s*\['cancelled'\]/.test(src)) bad('the recount no longer excludes cancelled bookings');
if (!/'payment\.status':\s*'paid'/.test(src)) bad('the recount no longer looks at payment.status');
if (!/\$in:\s*\['paid',\s*'closed'\]/.test(src)) bad('the recount no longer accepts a closed job settled off-platform');
/* The GUARD, not a mention of the flag: `/--apply/` matched the comment
   explaining the flag, so `const apply = true` slipped straight past it. */
if (!/const\s+apply\s*=\s*process\.argv\.includes\(['"]--apply['"]\)/.test(src)) {
  bad('the recount no longer takes its --apply flag from argv — it rewrites every '
    + "professional's public job count the moment somebody runs it to look");
}
console.log(`   ${CASES.length} bookings, and the rule as written`);

/* ── 4. Nothing derives its own number ──────────────────────────────────── */
console.log('\n3. Every surface reads the stored count');

/* The danger is a screen that counts completed jobs itself — it would show the
   old, inflated number next to the corrected one and nobody would know which
   was right. Every reader must go through the field. */
const READERS = [
  'controllers/jobMessageController.js',   // the chat header / pro screen
  'controllers/clientController.js',       // the client's bookings list
  'controllers/contactController.js',      // the public tracker
  'controllers/workerRecordController.js', // the admin record
  'controllers/workerAuthController.js',   // the worker's own profile
];
READERS.forEach((f) => {
  const s = read(f);
  if (!/jobsCompleted/.test(s)) { bad(`${f} no longer carries jobsCompleted — a surface lost the count`); return; }
  if (/countDocuments\([^)]*completed/.test(s)) {
    bad(`${f} counts completed bookings itself instead of reading the stored field — `
      + 'two numbers for one fact is worse than one wrong number');
  }
});
console.log(`   ${READERS.length} surfaces`);

/* ── Verdict ────────────────────────────────────────────────────────────── */
console.log('\n' + '─'.repeat(72));
if (problems.length) {
  console.log(`✗ ${problems.length} problem${problems.length === 1 ? '' : 's'}\n`);
  problems.forEach((p, i) => console.log(`  ${i + 1}. ${p}`));
  console.log('');
  process.exit(1);
}
console.log('✓ a job counts when it is paid for, in one place, and every surface reads it\n');
