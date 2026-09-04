// verify-wallet.js — does check-wallet.js actually catch a money bug?
//
// A green check on a payment system is worth nothing unless you have watched
// it go red. This rewrites utils/wallet.js seven ways — each one a mistake
// somebody would plausibly make, starting with the exact one from the brief —
// and requires check-wallet.js to fail on every one. The file is restored
// afterwards, including if this throws.
//
// Run: node scripts/verify-wallet.js

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const TARGET = path.join(ROOT, 'utils/wallet.js');

/* [name, find, replace] — `find` must appear exactly once. */
const FAULTS = [
  /* THE ONE FROM THE BRIEF. Read the balance, decide, then write it — which
     is what everybody writes first, and which lets twenty concurrent payments
     all see the same 3,000 and all decide they can afford 1,000. */
  ['debit() rewritten as read-then-write',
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
    `      balanceKobo: { $gte: Math.abs(amountKobo) },\n`, ''],

  /* The frozen check dropped. */
  ['a frozen wallet allowed to pay out',
    `      status: 'active',\n      balanceKobo: { $gte`, `      balanceKobo: { $gte`],

  /* Idempotency thrown away: a duplicate reference just re-runs the movement,
     so a retried webhook credits twice and a double tap charges twice. */
  ['a duplicate reference re-running the movement',
    `      const existing = await WalletEntry.findOne({ reference });
      logger.info(\`Wallet: credit \${reference} already applied — ignoring replay\`);
      return { entry: existing, wallet: await Wallet.findById(walletId), duplicate: true };`,
    `      entry = await WalletEntry.create({
        wallet: walletId, client: clientId, kind,
        amountKobo: Math.abs(amountKobo),
        reference: reference + ':' + Date.now() + Math.random(),
        jobCode, channel, note, gatewayReference, status: 'pending',
      });`],

  /* A previously FAILED attempt reported as success on retry — the job would
     settle without the money having moved. */
  ['a failed attempt reported as paid when retried',
    `        ok: Boolean(existing && existing.status === 'posted'),`,
    `        ok: true,`],

  /* Reversing something that never posted, which mints money. */
  ['a never-posted debit allowed to be reversed',
    `  if (original.status !== 'posted') {`, `  if (false) {`],

  /* The amount guards removed, so kobo-for-naira mistakes and NaN sail past. */
  ['the amount guards removed',
    `  if (!Number.isSafeInteger(n)) {`, `  if (false) {`],
];

const original = fs.readFileSync(TARGET, 'utf8');
const restore = () => fs.writeFileSync(TARGET, original);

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

  for (const [name, find, replace] of FAULTS) {
    const hits = original.split(find).length - 1;
    if (hits !== 1) {
      console.log(`  FAIL  "${name}": the anchor appears ${hits} times, expected 1`);
      missed += 1;
      continue;
    }
    fs.writeFileSync(TARGET, original.replace(find, replace));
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
