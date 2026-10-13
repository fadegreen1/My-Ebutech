// verify-payments-core.js — does check-payments-core.js actually catch a
// money bug?
//
// A green check on a payment system is worth nothing until you have watched
// it go red. This plants ten mistakes somebody could plausibly make in the
// payments core, one at a time, and requires check-payments-core.js (against
// the real replica set) to FAIL on every one. Every file is restored
// afterwards, including if this throws or is interrupted.
//
// Run: MONGO_TEST_URI=... node scripts/verify-payments-core.js
// Exit 2 means the database was not reachable: nothing was proven.

'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

/* [name, file, find, replace]; `find` must appear exactly once. */
const FAULTS = [
  ['a short payment settles the bill (the underpayment guard removed)',
    'utils/payments/settle.js',
    '  if (receivedKobo < bill.dueKobo) {',
    '  if (false) {'],
  ['a payment in another currency is treated as naira',
    'utils/payments/settle.js',
    "  if (String(currency || '').toUpperCase() !== 'NGN') {",
    '  if (false) {'],
  ['webhook events are no longer deduplicated',
    'utils/payments/webhooks.js',
    '  const key = dedupeKey(event.event, data);',
    '  const key = dedupeKey(event.event, data) + Math.random();'],
  ['two taps make two accounts (no one-open-attempt key)',
    'utils/payments/transfers.js',
    '      openKey,\n      reconcile: { nextCheckAt:',
    '      reconcile: { nextCheckAt:'],
  ['a transfer webhook is applied from its own body, without verifying with Paystack',
    'utils/payments/transfers.js',
    '  const tx = await paystack.verifyTransaction(ref); // throws: the event is retried',
    "  const tx = { ...data, status: 'success' };"],
  ['a refund is sent to Paystack without claiming the decision first',
    'utils/payments/refunds.js',
    "  if (!claimed) return { ok: false, error: 'Somebody else has just acted on this payment. Reload it.' };\n\n  try {",
    '  try {'],
  ['a second card payment for a paid order is swallowed again',
    'controllers/shopController.js',
    "    await holdForReview(data, { ...forOrder, code: 'PAID_ELSEWHERE', reason: `Order ${o.number} was already paid` });",
    ''],
  ['expired attempts are no longer checked for a late success',
    'utils/payments/reconcile.js',
    '    for (const a of expired) { await revisit(a, EXPIRED_EVERY_MS); out.expired += 1; }',
    ''],
  ['held money is credited to somebody without EBUPAY',
    'utils/payments/review.js',
    '  if (!ebupayAllowedFor(client)) return',
    '  if (false) return'],
  ['the pilot gate is removed from starting a transfer',
    'controllers/transferController.js',
    '    if (!transferAllowedFor(req.client)) return res.status(503).json(TRANSFER_OFF);',
    ''],
];

const original = {};
const restore = () => {
  Object.entries(original).forEach(([rel, body]) => fs.writeFileSync(path.join(ROOT, rel), body));
};
process.on('SIGINT', () => { restore(); process.exit(130); });
process.on('uncaughtException', (e) => { restore(); console.error(e); process.exit(1); });

function runCheck() {
  const r = spawnSync('node', [path.join(__dirname, 'check-payments-core.js')], {
    encoding: 'utf8', env: process.env, timeout: 300000,
  });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}

// The check must be green before any fault is planted, or a red proves nothing.
const clean = runCheck();
if (clean.code === 2) { console.log('BLOCKED: no database for check-payments-core.js; nothing proven.'); process.exit(2); }
if (clean.code !== 0) { console.log('check-payments-core.js is not green on the clean tree; fix that first.'); console.log(clean.out.slice(-2000)); process.exit(1); }

let caught = 0;
const missed = [];
try {
  for (const [name, rel, find, replace] of FAULTS) {
    const file = path.join(ROOT, rel);
    if (!original[rel]) original[rel] = fs.readFileSync(file, 'utf8');
    const body = original[rel];
    const count = body.split(find).length - 1;
    if (count !== 1) {
      missed.push(`${name} (the code it breaks moved: found ${count} times in ${rel})`);
      continue;
    }
    fs.writeFileSync(file, body.replace(find, replace));
    const r = runCheck();
    fs.writeFileSync(file, body);
    if (r.code === 1) { caught += 1; console.log(`  caught  ${name}`); } else {
      missed.push(`${name} (check exited ${r.code})`);
      console.log(`  MISSED  ${name}`);
    }
  }
} finally {
  restore();
}

if (missed.length) {
  console.log(`\n${missed.length} fault(s) NOT caught:\n${missed.map((m) => ` - ${m}`).join('\n')}`);
  process.exit(1);
}
console.log(`\nAll ${caught} payment faults caught.`);
