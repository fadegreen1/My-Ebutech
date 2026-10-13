// utils/payments/policy.js — what EBUTECH does with money that does not match.
//
// A BUSINESS DECISION, NOT A CODING ONE, so it is a setting rather than a
// guess. WHAT PAYSTACK DOES (checked October 2026; see the "Provider facts"
// table in docs/PAYMENTS-RUNBOOK.md for the sources):
//
//   · a transfer of the WRONG AMOUNT is not accepted: Paystack sends
//     `bank.transfer.rejected` (also sent when its fraud system flags the
//     payer) and refunds the customer itself. The account stays open for the
//     right amount until it expires.
//   · a SECOND transfer into the same account: the excess is refunded.
//   · a transfer AFTER EXPIRY: refunded.
//
// So customers are never promised that a wrong or late transfer becomes
// EBUPAY money, and a VERIFIED success whose amount differs from the bill is
// not the documented path at all: it is an anomaly, and the safe default is to
// hold it for a person rather than to decide in code what the customer meant.
//
//   PAYMENT_SURPLUS_POLICY=review   (default) money that cannot be applied to
//                                   the bill exactly is held for staff, who
//                                   credit it to EBUPAY or refund it
//   PAYMENT_SURPLUS_POLICY=wallet   it is credited to the payer's EBUPAY at
//                                   once, but ONLY when the payer is a known
//                                   client who has EBUPAY (the pilot gate);
//                                   otherwise it is held for staff anyway
//
// Applies to: an overpayment's excess, an underpayment (the bill stays
// unpaid), a second payment for a bill already paid, a top-up of a different
// amount than was asked. A bill is NEVER settled with less than it costs.

'use strict';

const { ebupayAllowedFor } = require('../ebupayAccess');

function surplusPolicy() {
  return String(process.env.PAYMENT_SURPLUS_POLICY || 'review').toLowerCase() === 'wallet' ? 'wallet' : 'review';
}

/** May this unapplied money go to the client's EBUPAY now, without a person? */
function mayAutoCreditWallet(client) {
  return surplusPolicy() === 'wallet' && !!client && ebupayAllowedFor(client);
}

module.exports = { surplusPolicy, mayAutoCreditWallet };
