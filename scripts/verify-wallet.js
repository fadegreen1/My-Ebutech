// verify-wallet.js — does check-wallet.js actually catch a money bug?
//
// A green check on a payment system is worth nothing unless you have watched
// it go red. This rewrites the money path eight ways — each one a mistake
// somebody would plausibly make, starting with the exact one from the brief —
// and requires check-wallet.js to fail on every one. Every file is restored
// afterwards, including if this throws.
//
// TWO FILES, because there are two places money goes wrong: the ENGINE, where a
// balance moves, and the WEBHOOK, where money arriving is decided to be a
// top-up or a job payment. Getting the second wrong spends somebody's top-up on
// a bill they never pointed it at, with the engine behaving perfectly
// throughout.
//
// Run: node scripts/verify-wallet.js

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

/* TWO FILES NOW, not one. The engine is where a balance moves, but the WEBHOOK
   is where money is decided to be a top-up or a job payment — and getting that
   wrong spends somebody's top-up on a bill they never pointed it at, which is
   as much a money bug as an overdraft. */
const F = {
  engine: 'utils/wallet.js',
  webhook: 'controllers/paymentController.js',
};

/* [name, file, find, replace] — `find` must appear exactly once. */
const FAULTS = [
  /* THE ONE FROM THE BRIEF. Read the balance, decide, then write it — which
     is what everybody writes first, and which lets twenty concurrent payments
     all see the same 3,000 and all decide they can afford 1,000. */
  ['debit() rewritten as read-then-write',
    'engine',
    `  const wallet = await Wallet.findOneAndUpdate(
    {
      _id: walletId,
      status: 'active',
      balanceKobo: { $gte: Math.abs(amountKobo) },
    },
    {
      $inc: {
        balanceKobo: -Math.abs(amountKobo),
        ...(kind === 'payment' ? { lifetimeSpentKobo: Math.abs(amountKobo) } : {}),
      },
    },
    { new: true },
  );`,
    `  const found = await Wallet.findById(walletId);
  let wallet = null;
  if (found && found.status === 'active' && found.balanceKobo >= Math.abs(amountKobo)) {
    wallet = await Wallet.findOneAndUpdate(
      { _id: walletId },
      { $inc: { balanceKobo: -Math.abs(amountKobo) } },
      { new: true },
    );
  }`],

  /* The condition dropped from the filter — the balance still moves
     atomically, it just no longer checks whether there is anything there. */
  ['the $gte condition dropped from the debit filter',
    'engine',
    `      balanceKobo: { $gte: Math.abs(amountKobo) },\n`, ''],

  /* The frozen check dropped. */
  ['a frozen wallet allowed to pay out',
    'engine',
    `      status: 'active',\n      balanceKobo: { $gte`, `      balanceKobo: { $gte`],

  /* Idempotency thrown away: a duplicate reference just re-runs the movement,
     so a retried webhook credits twice and a double tap charges twice. */
  ['a duplicate reference re-running the movement',
    'engine',
    `    if (isDuplicate(e)) {
      return duplicateCredit({ walletId, clientId, amountKobo, reference, kind });
    }
    throw e;`,
    `    if (!isDuplicate(e)) throw e;
    entry = await WalletEntry.create({
      wallet: walletId, client: clientId, kind,
      amountKobo: Math.abs(amountKobo),
      reference: reference + ':' + Date.now() + Math.random(),
      jobCode, channel, note, gatewayReference, status: 'pending',
    });`],

  /* A previously FAILED attempt reported as success on retry — the job would
     settle without the money having moved. */
  ['a failed attempt reported as paid when retried',
    'engine',
    `    ok: Boolean(existing && existing.status === 'posted'),`,
    `    ok: true,`],

  /* Reversing something that never posted, which mints money. */
  ['a never-posted debit allowed to be reversed',
    'engine',
    `  if (original.status !== 'posted') {
    // Never moved, so there is nothing to give back.`, `  if (false) {
    // Never moved, so there is nothing to give back.`],

  /* The amount guards removed, so kobo-for-naira mistakes and NaN sail past. */
  ['the amount guards removed',
    'engine',
    `  if (!Number.isSafeInteger(n)) {`, `  if (false) {`],

  /* A REFUSAL KEEPING THE JOB'S REFERENCE, which is a life sentence rather
     than a refusal: the client tops up, taps Pay, and is told for ever that a
     payment already exists. The job becomes unpayable from the balance by any
     means, and nothing on any screen can explain why. */
  ['a refused payment keeping the job\'s reference for ever',
    'engine',
    `      { $set: { status: 'failed', failureReason: reason, reference: failedReference } },`,
    `      { $set: { status: 'failed', failureReason: reason } },`],

  /* ── AND ONE IN THE WEBHOOK ────────────────────────────────────────────
     A top-up whose wallet cannot be resolved falls through into job matching,
     and step 2 of that matches on CUSTOMER CODE PLUS AMOUNT — loose enough for
     a ₦25,000 top-up to settle a ₦25,000 bill nobody pointed it at. The money
     is gone from the wallet's point of view and the job is paid with it. The
     engine is untouched by this bug, which is exactly why the verifier had to
     stop being about one file. */
  ['an unresolved top-up falling through into job matching',
    'webhook',
    `    if (isTopUpRef) {`, `    if (false) {`],

  /* AN AWAIT AFTER THE JOB IS SAVED AS PAID, which inverts failsafe 4: a slow
     SMTP timeout on a job that really settled hands the client their money
     back and leaves the job paid. EBUTECH absorbs it and nothing reports a
     problem, because the reversal looks like it worked. */
  /* Anchored on the receipt-number block above it, because a bare
     `await job.save();` appears twice in this controller and the fault has to
     land in settleJobAsPaid specifically. */
  ['something awaited after the job is settled',
    'webhook',
    `  job.settledNow = true;

  /* THE WORKER'S JOB COUNT, HERE AND NOWHERE ELSE.`,
    `  job.settledNow = true;
  await Promise.resolve();

  /* THE WORKER'S JOB COUNT, HERE AND NOWHERE ELSE.`],

  /* THE CLAIM UNDONE: read, check, save again. Two rails settling one job at
     the same moment both win, and the second payment is absorbed. */
  ['the atomic job claim replaced by a plain update',
    'webhook',
    `    { _id: job._id, 'payment.status': { $ne: 'paid' } },`,
    `    { _id: job._id },`],
];

const original = {};
for (const [k, rel] of Object.entries(F)) {
  original[k] = fs.readFileSync(path.join(ROOT, rel), 'utf8');
}
const restore = () => {
  for (const [k, rel] of Object.entries(F)) {
    fs.writeFileSync(path.join(ROOT, rel), original[k]);
  }
};

function checkPasses() {
  try {
    execFileSync('node', [path.join(__dirname, 'check-wallet.js')], { stdio: 'pipe' });
    return true;
  } catch { return false; }
}

let missed = 0;
try {
  if (!checkPasses()) {
    console.log('  FAIL  check-wallet.js does not pass on the real file — fix that first\n');
    process.exit(1);
  }
  console.log('  ok    check-wallet.js passes on the real engine\n');

  for (const [name, key, find, replace] of FAULTS) {
    const body = original[key];
    const hits = body.split(find).length - 1;
    if (hits !== 1) {
      console.log(`  FAIL  "${name}": the anchor appears ${hits} times, expected 1`);
      missed += 1;
      continue;
    }
    fs.writeFileSync(path.join(ROOT, F[key]), body.replace(find, replace));
    const caught = !checkPasses();
    restore();
    console.log(caught ? `  ok    caught: ${name}` : `  FAIL  MISSED: ${name}`);
    if (!caught) missed += 1;
  }
} finally {
  restore();
}

console.log(
  missed === 0
    ? `\nAll ${FAULTS.length} money bugs caught. The check earns its green.\n`
    : `\n${missed} money bug(s) went unnoticed — the check is weaker than it reads.\n`,
);
process.exit(missed === 0 ? 0 : 1);
