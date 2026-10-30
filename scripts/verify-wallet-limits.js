// verify-wallet-limits.js — does check-wallet-limits.js catch anything?
//
// A limiter check is the easiest kind to write wrong: assert that SOMEBODY got
// a 429 and you have proved nothing about who, or about which bucket it came
// out of. This puts the router back into each of the shapes it has actually
// been in — IP-keyed, one shared budget, limiter before the guard — and
// requires the check to fail on every one.
//
// Run: node scripts/verify-wallet-limits.js

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const TARGET = path.join(ROOT, 'routes/clientRoutes.js');

/* [name, find, replace] — `find` must appear exactly once. */
const FAULTS = [
  /* THE SHAPE IT SHIPPED IN. Keyed by IP, which on a Nigerian carrier NAT is
     thousands of strangers sharing one bucket — the twentieth person to open
     Add money that hour is refused because nineteen others went first. */
  ['the PIN limiter keyed by address again',
    `const byClient = (req) => (req.client && req.client._id
  ? \`c:\${req.client._id}\`
  : 'anon');`,
    "const byClient = () => 'one-bucket-for-everybody';"],

  /* The card rail back on the setup budget, so a client retrying a declining
     card loses the ability to add money at all for an hour. */
  ['the card rail sharing the setup budget again',
    "router.post('/wallet/topup', protectClient, requireEbupay, walletTopUpLimiter, wallet.startTopUp);",
    "router.post('/wallet/topup', protectClient, requireEbupay, walletSetupLimiter, wallet.startTopUp);"],

  /* Twenty guesses becomes forty by alternating endpoints. */
  ['a separate budget for each PIN endpoint',
    "router.post('/wallet/pin', protectClient, requireEbupay, walletPinLimiter, wallet.setPin);",
    `const walletPinLimiter2 = rateLimit({
  windowMs: 15 * 60 * 1000, max: 20, keyGenerator: byClient,
  standardHeaders: true, legacyHeaders: false,
});
router.post('/wallet/pin', protectClient, requireEbupay, walletPinLimiter2, wallet.setPin);`],

  /* THE LIMITER BEFORE THE GUARD. `req.client` does not exist yet, so
     `byClient` returns 'anon' for everybody and every account on earth shares
     one bucket — the IP bug, wearing the fix's clothes. */
  ['the limiter running before protectClient',
    "router.post('/wallet/pay', protectClient, requireEbupay, walletPinLimiter, wallet.payJob);",
    "router.post('/wallet/pay', walletPinLimiter, protectClient, requireEbupay, wallet.payJob);"],

  /* And the guard gone from a money route entirely. */
  ['a wallet route reachable with no session',
    "router.post('/wallet/topup', protectClient, requireEbupay, walletTopUpLimiter, wallet.startTopUp);",
    "router.post('/wallet/topup', requireEbupay, walletTopUpLimiter, wallet.startTopUp);"],
];

const original = fs.readFileSync(TARGET, 'utf8');
const restore = () => fs.writeFileSync(TARGET, original);

function checkPasses() {
  try {
    execFileSync('node', [path.join(__dirname, 'check-wallet-limits.js')], { stdio: 'pipe' });
    return true;
  } catch { return false; }
}

let missed = 0;
try {
  if (!checkPasses()) {
    console.log('  FAIL  check-wallet-limits.js does not pass on the real routes — fix that first\n');
    process.exit(1);
  }
  console.log('  ok    check-wallet-limits.js passes on the real routes\n');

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
    ? `\nAll ${FAULTS.length} limiter faults caught. The check is doing its job.\n`
    : `\n${missed} fault(s) went unnoticed — the check is weaker than it reads.\n`,
);
process.exit(missed === 0 ? 0 : 1);
