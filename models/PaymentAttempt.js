// models/PaymentAttempt.js — one attempt to pay EBUTECH, and what became of it.
//
// Every Pay with Transfer payment is one of these from the moment it is asked
// for. A card payment becomes one only when it needs a person: a second
// payment for a bill already paid, a different amount, a payment nobody can
// match. Ordinary card payments keep their existing records on the booking
// and the order (see docs/PAYMENTS-RUNBOOK.md, "what is recorded where").
//
// The life of an attempt, and which moves are allowed, is in
// utils/payments/states.js. Every status change in the code is a conditional
// update whose filter names the states it may come from, so two writers can
// never both move one attempt, and nothing can move it somewhere the table
// does not allow.
//
// MONEY IS INTEGER KOBO, NGN, everywhere in this document.

'use strict';

const mongoose = require('mongoose');
const { STATES } = require('../utils/payments/states');

const historySchema = new mongoose.Schema({
  from: String,
  to: String,
  at: { type: Date, default: Date.now },
  by: String,          // 'system', 'webhook', 'reconcile', 'client', or an admin's email
  note: { type: String, maxlength: 300 },
}, { _id: false });

const attemptSchema = new mongoose.Schema(
  {
    /* OURS. Sent to Paystack as the charge reference for a transfer, so
       Paystack's webhook names it exactly. `EBUT-` and twelve characters for
       a transfer; `EBUX-` for a payment recorded from outside an attempt (a
       card payment that needs review). */
    reference: { type: String, required: true, unique: true, index: true },
    /* `manual`: a bank transfer to EBUTECH's own account, checked by staff
       (utils/payments/manual.js). Everything else went through Paystack. */
    provider: { type: String, default: 'paystack', enum: ['paystack', 'manual'] },
    channel: { type: String, enum: ['bank_transfer', 'card', 'other'], default: 'bank_transfer' },
    /* How this attempt came to exist. */
    source: {
      type: String,
      /* `manual`: a bank transfer to the company account, confirmed by an
         admin while Paystack was switched off. */
      enum: ['transfer', 'card_webhook', 'unmatched_webhook', 'manual'],
      default: 'transfer',
    },

    /* Whose, and for what. Null client only for money nobody can match, and
       for a manual transfer on a guest booking (no account to hang it on). */
    client: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', index: true, default: null },
    /* `request` (a mid-job payment request) and `charge` (an approved
       additional charge) occur ONLY on manual attempts: the record of a bank
       transfer staff confirmed against them. Their Paystack payments are
       settled on the booking itself, as before. */
    purpose: { type: String, enum: ['wallet', 'order', 'job', 'request', 'charge', 'unknown'], required: true },
    /* The wallet id, the order number (EBS-), the booking code (EBU-), or a
       request's or charge's own reference (EBU-XXXXXX-P..., EBU-XXXXXX-X...). */
    target: { type: String, default: '' },

    /* What was asked for, read from the bill (never from the request), except
       a top-up, where it is the client's own choice of how much to add. */
    expectedKobo: { type: Number, required: true, min: 0 },
    currency: { type: String, default: 'NGN', enum: ['NGN'] },

    /* What Paystack VERIFIED arrived. Set only from a verify call or a
       signed event whose figures matched it. */
    receivedKobo: { type: Number, default: 0 },
    receivedCurrency: { type: String, default: null },
    /* Paystack's own transaction id: unique, so the same money can only ever
       be recorded once however many ways we hear about it. */
    providerTransactionId: { type: String, default: undefined },
    /* Paystack's reference for the money, where it is not ours (a card
       checkout reference, a dedicated-account transfer). */
    providerReference: { type: String, default: null, index: true },
    providerStatus: { type: String, default: '' },
    feesKobo: { type: Number, default: null },

    status: { type: String, enum: STATES, default: 'initiating', index: true },

    /* WHERE THE MONEY WENT, separately from what happened to the attempt. */
    settlement: {
      state: {
        type: String,
        enum: ['none', 'applied', 'credited', 'held', 'refunded'],
        default: 'none',
      },
      appliedKobo: { type: Number, default: 0 },   // paid a bill
      walletKobo: { type: Number, default: 0 },    // put in EBUPAY
      heldKobo: { type: Number, default: 0 },      // waiting on a person
      refundedKobo: { type: Number, default: 0 },  // returned through Paystack
      appliedAt: Date,
    },

    /* The account Paystack issued, and when Paystack says it lapses. This is
       EBUTECH's collection account for this one payment, not the customer's. */
    account: {
      bank: { type: String, default: '' },
      bankSlug: { type: String, default: '' },
      accountName: { type: String, default: '' },
      accountNumber: { type: String, default: '' },
    },
    expiresAt: { type: Date, default: null },

    /* ONE LIVE ATTEMPT PER BILL. `client:purpose:target` while the attempt is
       initiating, pending or processing; unset otherwise. Unique, so two taps
       at once cannot both create a payable account for the same bill. A manual
       attempt's is `manual:purpose:target`, per bill whoever started it. */
    openKey: { type: String, default: undefined },

    /* Reconciliation: when this attempt should next be checked with Paystack. */
    reconcile: {
      nextCheckAt: { type: Date, default: null, index: true },
      attempts: { type: Number, default: 0 },
      lastCheckedAt: Date,
      lastError: { type: String, maxlength: 300 },
    },
    /* A short claim while one worker settles or checks it. The token is the
       claimant's own: its final write names it, so a settler whose lock ran
       out (a slow request, a paused instance) cannot overwrite the one that
       took over from it. */
    lockUntil: { type: Date, default: null },
    lockToken: { type: String, default: null },

    /* Why a person is needed, and what they decided. */
    review: {
      code: String,        // UNDERPAID, OVERPAID, PAID_ELSEWHERE, TARGET_GONE, ...
      reason: { type: String, maxlength: 500 },
      openedAt: Date,
      alertedAt: Date,
      resolvedAt: Date,
      resolvedBy: String,  // admin email
      resolution: { type: String, enum: ['wallet_credit', 'paystack_refund', 'manual_refund', 'applied', null], default: null },
      note: { type: String, maxlength: 500 },
    },

    refund: {
      providerRefundId: String,
      amountKobo: Number,
      status: String,      // Paystack's: pending, processing, needs-attention, processed, failed
      requestedBy: String,
      requestedAt: Date,
      processedAt: Date,
      externalReference: String, // a refund made outside the API, recorded by staff
    },

    /* PAYSTACK REFUSED A TRANSFER INTO THIS ACCOUNT (`bank.transfer.rejected`:
       the amount was not exact, or its fraud system flagged the payer).
       Paystack refunds that transfer itself, and the account stays open for
       the right amount, so the attempt does not change state: the page just
       says what happened and what to send. */
    providerNotice: {
      code: { type: String, default: null },
      at: Date,
      amountKobo: Number,
      count: { type: Number, default: 0 },
    },

    /* A BANK TRANSFER TO THE COMPANY ACCOUNT (source 'manual'), while the main
       admin has Paystack switched off. Verified by a person, so the attempt
       carries what that person checks against:
         payerName   the client's profile name WHEN THE PAYMENT STARTED; the
                     transfer must come from an account in this name
         narration   what the client writes as the transfer description
         sentAt      when the client said "I have sent it" (pending to
                     processing)
         senderName  the name on EBUTECH's bank statement, as the admin typed
                     it when confirming
         bankReference  the bank's reference for the transfer (also kept,
                     unique, as providerTransactionId 'manual:<ref>')  */
    manual: {
      payerName: { type: String, maxlength: 120 },
      narration: { type: String, maxlength: 60 },
      sentAt: Date,
      senderName: { type: String, maxlength: 120 },
      bankReference: { type: String, maxlength: 80 },
      confirmedBy: { type: String, maxlength: 120 },
      confirmedAt: Date,
    },

    /* A short, safe sentence for the client about the outcome. */
    note: { type: String, default: '', maxlength: 500 },
    /* A machine code when something went wrong starting it. Never a provider
       payload, never a secret. */
    error: {
      code: String,
      message: { type: String, maxlength: 300 },
    },

    history: { type: [historySchema], default: [] },
  },
  { timestamps: true },
);

attemptSchema.index({ openKey: 1 }, { unique: true, partialFilterExpression: { openKey: { $type: 'string' } } });
attemptSchema.index({ providerTransactionId: 1 }, {
  unique: true, partialFilterExpression: { providerTransactionId: { $type: 'string' } },
});
attemptSchema.index({ client: 1, createdAt: -1 });
attemptSchema.index({ purpose: 1, target: 1, createdAt: -1 });
attemptSchema.index({ status: 1, 'reconcile.nextCheckAt': 1 });

module.exports = mongoose.models.PaymentAttempt || mongoose.model('PaymentAttempt', attemptSchema);
