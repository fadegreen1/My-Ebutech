// verify-wallet-pin-reset.js — do the PIN-reset checks catch anything?
//
// A reset link is a BYPASS of the one control between an unlocked phone and
// somebody's money, so the checks around it are exactly the checks worth being
// suspicious of: every property they assert is one whose absence is invisible
// on screen. The link still arrives, the PIN still changes, and it all looks
// right whether or not the token expires, whether or not it dies on use, and
// whether or not it is in the fragment.
//
// So each fault below is a plausible version of this feature that a reasonable
// person could write, and the run has to go red on every one of them.
//
// It drives BOTH checks: the engine's rules live in check-wallet.js section 10
// and the route's live in check-wallet-pin-reset.js, so a fault is caught if
// EITHER goes red.
//
// Run: node scripts/verify-wallet-pin-reset.js

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const F = {
  engine: 'utils/wallet.js',
  ctrl: 'controllers/walletController.js',
  routes: 'routes/clientRoutes.js',
};

/* [name, file, find, replace] — `find` must appear exactly once. */
const FAULTS = [
  /* ── The engine ──────────────────────────────────────────────────────── */

  /* THE PLAINTEXT STORED. The obvious way to write this, and it means a
     database dump — or a backup, or a support screen showing the document —
     opens every wallet with a live link. */
  ['the reset token stored in plaintext',
    'engine',
    `      pinResetHash: hashResetToken(token),
      pinResetExpires: new Date(Date.now() + PIN_RESET_TTL_MS),`,
    `      pinResetHash: token,
      pinResetExpires: new Date(Date.now() + PIN_RESET_TTL_MS),`],

  /* THE LINK SURVIVING ITS USE. Nothing on screen says otherwise: the PIN
     changed, so it worked. It also still works tomorrow, for anyone who can
     read that inbox. */
  ['the reset link staying live after it is spent',
    'engine',
    "      $unset: { pinLockedUntil: '', pinResetHash: '', pinResetExpires: '' },\n    },\n  );\n  if (!res.matchedCount) return { ok: false, reason: 'bad_token' };",
    "      $unset: { pinLockedUntil: '' },\n    },\n  );\n  if (!res.matchedCount) return { ok: false, reason: 'bad_token' };"],

  /* THE EXPIRY DROPPED OUT OF THE FILTER. A link that never goes stale is a
     link that opens a wallet a year later out of an old email. */
  ['the expiry not checked at all',
    'engine',
    '      pinResetExpires: { $gt: new Date() },',
    '      // pinResetExpires: not checked'],

  /* THE EXPIRY CHECKED SEPARATELY rather than inside the filter — read, then
     compare, then write. The window between them is small and real, and it is
     the same class of mistake as reading a balance before debiting it. */
  ['the link living a week instead of half an hour',
    'engine',
    'const PIN_RESET_TTL_MS = 30 * 60 * 1000;',
    'const PIN_RESET_TTL_MS = 7 * 24 * 60 * 60 * 1000;'],

  /* SCOPED BY THE TOKEN ALONE. Drop the wallet from the filter and a token
     minted for one client opens whichever wallet the caller names. */
  ['the reset not scoped to the wallet it was minted for',
    'engine',
    `      _id: walletId,
      pinResetHash: hashResetToken(token),`,
    `      pinResetHash: hashResetToken(token),`],

  /* THE LOCKOUT LEFT IN PLACE. The client resets the PIN, types the new one,
     and is told to come back in fifteen minutes — a fixed problem that still
     reads as broken. */
  ['the lockout surviving a reset',
    'engine',
    "      $set: { pinHash: hash, pinSetAt: new Date(), pinAttempts: 0 },\n      $unset: { pinLockedUntil: '', pinResetHash: '', pinResetExpires: '' },\n    },\n  );\n  if (!res.matchedCount)",
    "      $set: { pinHash: hash, pinSetAt: new Date(), pinAttempts: 0 },\n      $unset: { pinResetHash: '', pinResetExpires: '' },\n    },\n  );\n  if (!res.matchedCount)"],

  /* THE SHAPE RULES SKIPPED on the reset path, so "1234" is refused when you
     create a PIN and accepted when you reset one. */
  ['a weak PIN accepted through the reset link',
    'engine',
    `async function resetPinWithToken(walletId, token, pin) {
  const clean = assertPinShape(pin);`,
    `async function resetPinWithToken(walletId, token, pin) {
  const clean = String(pin);`],

  /* CHANGING THE PIN NORMALLY leaving a live link behind it — so the client
     who changed their PIN because they were worried still has a bypass in
     their inbox. */
  ['a live reset link surviving a normal PIN change',
    'engine',
    `         inbox behind them. */
      $unset: { pinLockedUntil: '', pinResetHash: '', pinResetExpires: '' },`,
    `         inbox behind them. */
      $unset: { pinLockedUntil: '' },`],

  /* ── The route ───────────────────────────────────────────────────────── */

  /* THE ORIGINAL WORKER-SETUP BUG, transplanted: await the mail send and the
     route is as slow as the provider's worst minute. */
  ['the route awaiting the mail send',
    'ctrl',
    /* The send goes through the notification policy table now; the fault is
       the same one, written against that call: wait for the provider. */
    "      notifyClientEventInBackground('wallet_pin_reset', {",
    "      await require('../utils/clientNotify').notifyClientEvent('wallet_pin_reset', {"],

  /* THE TOKEN IN THE PATH. It works perfectly. It also writes the one string
     that opens a wallet into every access log between the client and us. */
  ['the token moved out of the fragment into the path',
    'ctrl',
    "const resetUrl = `${baseUrl(req)}${siteConfig.LINKS.account}#/payment-pin/${token}`;",
    "const resetUrl = `${baseUrl(req)}${siteConfig.LINKS.account}/payment-pin/${token}`;"],

  /* THE ANSWER BRANCHING ON WHETHER A PIN EXISTS — helpful, and an oracle for
     which accounts have money behind a lock. */
  ['the answer saying when there is no PIN to reset',
    'ctrl',
    "    if (!w.pinSetAt || !email) return res.status(200).json(generic);",
    "    if (!w.pinSetAt) return res.status(400).json({ status: 'fail', message: 'You have no PIN yet.' });\n    if (!email) return res.status(200).json(generic);"],

  /* A DEAD LINK ANSWERING 401 — the same bug a wrong payment PIN had. Both
     clients read 401 as an expired session, so an old link signs the client
     out of the account they need in order to ask for a new one. */
  ['a dead link answering 401',
    'ctrl',
    `      return res.status(400).json({
        status: 'fail',
        code: 'RESET_LINK_DEAD',`,
    `      return res.status(401).json({
        status: 'fail',
        code: 'RESET_LINK_DEAD',`],

  /* THE CODE DROPPED, leaving only English. The UI takes somebody off the
     keypad on RESET_LINK_DEAD; matching the sentence instead means a reworded
     message silently changes what the screen does. */
  ['the dead-link code dropped, leaving only a sentence',
    'ctrl',
    "        code: 'RESET_LINK_DEAD',",
    "        // code omitted",],

  /* Rule 1: a literal path. It works today and dead-ends the day /account is
     renamed — fixable only by a release, which is the exact bug the rule
     exists for. */
  ['a hardcoded account path in the link',
    'ctrl',
    "const resetUrl = `${baseUrl(req)}${siteConfig.LINKS.account}#/payment-pin/${token}`;",
    "const resetUrl = `${baseUrl(req)}/my-account#/payment-pin/${token}`;"],

  /* ── The routes ──────────────────────────────────────────────────────── */

  /* NO SESSION NEEDED. Then anybody who knows an email address can post a
     reset link into that inbox as often as they like. */
  ['the forgot route open to anyone',
    'routes',
    "router.post('/wallet/pin/forgot', protectClient, requireEbupay, walletPinResetLimiter, wallet.forgotPin);",
    "router.post('/wallet/pin/forgot', requireEbupay, walletPinResetLimiter, wallet.forgotPin);"],

  /* NO THROTTLE ON THE MAIL. One loop in a client is a mailbox full of links,
     each retiring the last, so none of them work by the time anyone taps one. */
  ['the reset-link request unthrottled',
    'routes',
    "router.post('/wallet/pin/forgot', protectClient, requireEbupay, walletPinResetLimiter, wallet.forgotPin);",
    "router.post('/wallet/pin/forgot', protectClient, requireEbupay, wallet.forgotPin);"],

  /* SPENDING THE LINK ON ITS OWN BUDGET, so twenty PIN guesses become forty by
     switching endpoint. */
  ['pin/reset given a budget of its own',
    'routes',
    "router.post('/wallet/pin/reset', protectClient, requireEbupay, walletPinLimiter, wallet.resetPin);",
    "router.post('/wallet/pin/reset', protectClient, requireEbupay, wallet.resetPin);"],

  /* THE TWO SHARING ONE BUDGET, so asking for links too often blocks SPENDING
     the link already in the inbox. */
  ['asking and spending sharing one budget',
    'routes',
    "router.post('/wallet/pin/reset', protectClient, requireEbupay, walletPinLimiter, wallet.resetPin);",
    "router.post('/wallet/pin/reset', protectClient, requireEbupay, walletPinResetLimiter, wallet.resetPin);"],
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

const CHECKS = ['check-wallet.js', 'check-wallet-pin-reset.js', 'check-wallet-limits.js'];

/** Green only if EVERY check is green. */
function checksPass() {
  for (const c of CHECKS) {
    try {
      execFileSync('node', [path.join(__dirname, c)], { stdio: 'pipe' });
    } catch { return false; }
  }
  return true;
}

let missed = 0;
try {
  if (!checksPass()) {
    console.log('  FAIL  the checks do not pass on the real files — fix that first\n');
    process.exit(1);
  }
  console.log(`  ok    ${CHECKS.join(', ')} all pass on the real files\n`);

  for (const [name, key, find, replace] of FAULTS) {
    const body = original[key];
    const hits = body.split(find).length - 1;
    if (hits !== 1) {
      console.log(`  FAIL  "${name}": the anchor appears ${hits} times in ${F[key]}, expected 1`);
      missed += 1;
      continue;
    }
    fs.writeFileSync(path.join(ROOT, F[key]), body.replace(find, replace));
    const caught = !checksPass();
    restore();
    console.log(caught ? `  ok    caught: ${name}` : `  FAIL  MISSED: ${name}`);
    if (!caught) missed += 1;
  }
} finally {
  restore();
}

console.log(
  missed === 0
    ? `\nAll ${FAULTS.length} faults caught. The PIN-reset checks are doing their job.\n`
    : `\n${missed} fault(s) went unnoticed — the checks are weaker than they read.\n`,
);
process.exit(missed === 0 ? 0 : 1);
