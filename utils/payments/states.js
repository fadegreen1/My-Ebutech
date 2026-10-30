// utils/payments/states.js — the life of one payment attempt. PURE: no
// database, no network, so every rule here is checked by executing it
// (scripts/check-payments-core.js).
//
// AN ATTEMPT IS NOT ITS BILL. A booking or an order has its own settlement
// state (`payment.status`), and a bill can have several attempts: a card
// checkout, then a transfer, then another transfer after the first account
// expired. Each attempt says what happened to IT; the bill says whether it is
// paid. That separation is what lets a second payment for a paid bill be
// recorded and dealt with instead of being swallowed.
//
//   initiating      the reference is reserved; Paystack is being asked for
//                   an account number. If that call times out we do NOT ask
//                   again: we check the same reference (GET /charge/:ref).
//   pending         an account number is live; nothing seen yet
//   processing      Paystack has the money and is confirming it
//   paid            verified with Paystack and fully accounted for (the bill
//                   settled, the wallet credited, or both)
//   review_required verified money that could not be applied automatically:
//                   a different amount, a bill already paid another way, a
//                   bill that no longer exists, a different currency. Held
//                   for a person. Never silently kept, never silently refunded.
//   rejected        Paystack refused the charge or the transfer. No money is
//                   ours.
//   expired         the account lapsed with nothing verified. NOT proof that
//                   no money arrived: a late success still moves it on, for a
//                   day after expiry (reconciliation keeps asking).
//   refund_pending  a refund has been asked of Paystack and is not confirmed
//   refunded        Paystack confirmed the refund (or staff recorded one made
//                   outside the API, with a reference)
//
// TERMINAL: rejected, refunded. `paid` can only move to refund_pending, and
// only by an admin. Everything else either waits or is decided by a person.

'use strict';

const STATES = [
  'initiating', 'pending', 'processing', 'paid', 'review_required',
  'rejected', 'expired', 'refund_pending', 'refunded',
];

/** from -> the states it may move to. Anything not here is refused. */
const TRANSITIONS = {
  initiating: ['pending', 'rejected', 'processing', 'paid', 'review_required'],
  pending: ['processing', 'paid', 'review_required', 'rejected', 'expired'],
  processing: ['paid', 'review_required', 'rejected', 'expired'],
  expired: ['processing', 'paid', 'review_required', 'rejected'],
  paid: ['refund_pending'],
  review_required: ['paid', 'refund_pending', 'refunded'],
  refund_pending: ['refunded', 'review_required'],
  rejected: [],
  refunded: [],
};

/** States from which verified money can still be settled automatically. */
const SETTLEABLE = ['initiating', 'pending', 'processing', 'expired'];
/** States in which an account number may be shown and paid into. */
const PAYABLE = ['pending', 'processing'];
/** States that hold the "one live attempt per bill" key. */
const OPEN = ['initiating', 'pending', 'processing'];
/** Nothing more will ever happen on its own. */
const TERMINAL = ['rejected', 'refunded'];
/** A person must act. */
const ATTENTION = ['review_required', 'refund_pending'];

function canTransition(from, to) {
  return !!(TRANSITIONS[from] && TRANSITIONS[from].includes(to));
}

/** The states that may move to `to`, for a conditional update's filter. */
function fromStatesFor(to) {
  return Object.keys(TRANSITIONS).filter((f) => TRANSITIONS[f].includes(to));
}

/**
 * Paystack's word for a transaction, as an attempt state. `success` is not
 * translated here: it is settled (verified, then applied), never just copied.
 * `ongoing` is Paystack waiting for the customer to make the transfer, so it
 * changes nothing. Unknown words change nothing either.
 */
function stateForProviderStatus(word) {
  const w = String(word || '').toLowerCase();
  if (w === 'failed') return 'rejected';
  if (w === 'reversed') return 'rejected';
  if (w === 'processing' || w === 'queued') return 'processing';
  return null;
}

/** Right amount, more, or less. Integer kobo only. */
function amountOutcome(expectedKobo, receivedKobo) {
  if (!Number.isSafeInteger(expectedKobo) || !Number.isSafeInteger(receivedKobo)) return 'invalid';
  if (receivedKobo === expectedKobo) return 'exact';
  return receivedKobo > expectedKobo ? 'over' : 'under';
}

module.exports = {
  STATES, TRANSITIONS, SETTLEABLE, PAYABLE, OPEN, TERMINAL, ATTENTION,
  canTransition, fromStatesFor, stateForProviderStatus, amountOutcome,
};
