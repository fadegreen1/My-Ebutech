// Can EBUTECH actually check a worker's bank account?
//
// This exists because of a specific, confusing failure: on the payout screen
// the bank dropdown fills in perfectly, and then every single "Check this
// account" fails. That combination looks like a bug in the form. It usually
// is not.
//
//   GET /bank          — the bank list. Works on ANY valid Paystack key,
//                        including a test key and an unactivated business.
//   GET /bank/resolve  — "whose account is this?". Needs a LIVE key on an
//                        ACTIVATED business.
//
// So the two calls the payout screen makes have completely different
// requirements, and the one that fails is the one that never appears in a
// smoke test. Until resolve works, NO WORKER CAN ADD A PAYOUT ACCOUNT, and
// the only clue on screen is a refusal that reads like the worker mistyped.
//
// This script calls both, prints Paystack's verbatim answer, and says what
// each one means and what to do about it.
//
// Run:
//   node scripts/check-payout-paystack.js                    # reads .env
//   PAYSTACK_SECRET_KEY=sk_live_... node scripts/check-payout-paystack.js
//
//   # check a real account end to end (nothing is saved, no money moves):
//   node scripts/check-payout-paystack.js 9119182515 999992
//
// Test it BEFORE telling a worker their account number is wrong.

'use strict';

require('dotenv').config();

const path = require('path');
const { paystackEnabled, listBanks, resolveAccount } = require(path.join(__dirname, '..', 'utils', 'paystack'));

function say(lines) {
  (Array.isArray(lines) ? lines : [lines]).forEach((l) => console.log(l));
}

/* What each failure means for EBUTECH, and the next move. Written out because
   "401 Unauthorized" on its own sends people to re-check the account number,
   which is the one thing that is definitely not wrong. */
const MEANING = {
  401: [
    'Paystack rejected the key, or this business may not resolve accounts.',
    'Two usual causes, and they need different fixes:',
    '  1. The key is a TEST key (sk_test_...). Account resolution only works',
    '     properly on a live key. Swap PAYSTACK_SECRET_KEY on Render.',
    '  2. The business is not ACTIVATED. Paystack dashboard → Settings →',
    '     Compliance: submit the business documents and wait for approval.',
    '     The bank list works before activation; resolution does not, which is',
    '     exactly why the dropdown fills in and the check then fails.',
  ],
  403: [
    'The key is valid but this business is not permitted to resolve accounts.',
    'Almost always an unactivated business — Paystack dashboard → Settings →',
    'Compliance. Until it is approved, no worker can add a payout account.',
  ],
  404: [
    'Endpoint not found. That points at utils/paystack.js rather than at the',
    'key or the account — worth reporting rather than working around.',
  ],
  422: [
    'The KEY AND THE BUSINESS ARE FINE — Paystack simply could not match that',
    'account number to that bank. This is the one case where it is correct to',
    'ask the worker to check what they typed.',
    'Note that OPay, PalmPay and Moniepoint account numbers are the phone',
    'number without its leading zero, and each has SEVERAL entries in the bank',
    'list — picking the wrong one fails exactly like a wrong number.',
  ],
  429: [
    'Paystack is rate-limiting us. Wait a minute and run this again. If it is',
    'constant, something is calling resolve in a loop.',
  ],
};

(async () => {
  console.log('\nEBUTECH payout / Paystack check\n' + '='.repeat(62));

  const key = (process.env.PAYSTACK_SECRET_KEY || '').trim();

  if (!key) {
    say([
      '',
      'PAYSTACK_SECRET_KEY is NOT SET.',
      '',
      'The payout screen degrades on purpose: the worker is told payout setup',
      'is not available yet (503) rather than being shown a broken form. But',
      'no worker can be paid until this is set.',
      '',
      'Set it in the Render dashboard → Environment.',
      '',
    ]);
    process.exit(1);
  }

  // Never print the key. Enough to tell two keys apart in a screenshot, not
  // enough to use — this output gets pasted into chats and issues.
  console.log(`\nKey present: ${key.slice(0, 8)}…${key.slice(-4)}  (${key.length} chars)`);
  console.log(`paystackEnabled(): ${paystackEnabled()}`);

  const isTest = /^sk_test_/.test(key);
  if (isTest) {
    say([
      '',
      'WARNING: this is a TEST key (sk_test_…).',
      'Account resolution does not work properly on test keys, so every',
      '"Check this account" will fail while the bank list keeps working.',
      'That is almost certainly the bug you are chasing.',
    ]);
  } else if (!/^sk_live_/.test(key)) {
    say([
      '',
      'WARNING: this does not look like a Paystack secret key — those begin',
      '"sk_live_" or "sk_test_". A PUBLIC key (pk_…) will not work here.',
    ]);
  }

  /* ── 1. The bank list ──────────────────────────────────────────────────── */
  console.log('\n1. Bank list (GET /bank) — the dropdown on the payout screen…');
  let banks;
  try {
    banks = await listBanks({ country: 'nigeria' });
    console.log(`   OK — ${banks.length} banks.`);
  } catch (err) {
    say([
      `   FAILED — ${err.status || ''} ${err.message}`,
      '',
      ...(MEANING[err.status] || ['   Paystack\'s message above is the best lead.']),
      '',
      'The bank dropdown will be empty and nobody can even start. Fix this first.',
      '',
    ]);
    process.exit(1);
  }

  /* ── 2. The account check ──────────────────────────────────────────────── */
  const account = process.argv[2];
  const bankCode = process.argv[3];

  if (!account || !bankCode) {
    say([
      '',
      'No account given, so the important half was NOT tested.',
      '',
      'The bank list passing proves the key is valid. It does NOT prove this',
      'business may resolve accounts — that is a separate permission, and it is',
      'the one that breaks the payout screen while leaving the dropdown working.',
      '',
      'Run it again with a real account number and its bank code:',
      '',
      '    node scripts/check-payout-paystack.js <account> <bankCode>',
      '',
      'Nothing is saved and no money moves. A few codes from the live list:',
      '',
      ...banks
        .filter((b) => /^(opay|palmpay|moniepoint|kuda|access bank|guaranty|zenith|first bank|united bank)/i.test(b.name))
        .slice(0, 10)
        .map((b) => `    ${String(b.code).padEnd(8)} ${b.name}`),
      '',
    ]);
    process.exit(1);
  }

  const bank = banks.find((b) => String(b.code) === String(bankCode));
  console.log(`\n2. Account check (GET /bank/resolve) — ${account} at ${bank ? bank.name : 'bank code ' + bankCode}…`);
  if (!bank) {
    console.log(`   NOTE: ${bankCode} is not in the live bank list. Resolution will almost certainly fail.`);
  }

  try {
    const res = await resolveAccount({ accountNumber: account, bankCode });
    say([
      `   OK — the account belongs to: ${res.account_name}`,
      '',
      '='.repeat(62),
      'ALL GOOD. Account checking works, and a worker adding this account would',
      `see "This account belongs to ${res.account_name}" before confirming.`,
      '',
    ]);
    process.exit(0);
  } catch (err) {
    say([
      `   FAILED — HTTP ${err.status || '?'}`,
      `   Paystack says: ${err.paystackMessage || err.message}`,
      '',
      ...(MEANING[err.status] || ['   Unrecognised status. Paystack\'s message above is the best lead.']),
      '',
      '='.repeat(62),
      err.status === 422
        ? 'The integration is FINE. This particular account/bank pair did not match.'
        : 'NO WORKER CAN ADD A PAYOUT ACCOUNT until this is resolved.',
      '',
    ]);
    process.exit(1);
  }
})();
