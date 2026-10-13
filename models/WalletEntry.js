// models/WalletEntry.js — the EBUPAY ledger. Append-only, and authoritative.
//
// WHY A LEDGER AND NOT A BALANCE FIELD.
// A single `balance` number on the client is the version that goes wrong: two
// concurrent writes and it is silently incorrect with no way to find out what
// happened, and no way to answer "where did my ₦5,000 go" three weeks later.
// Entries are written once and never edited (except `status`, which is the
// one-way pending → posted / failed transition below), so the balance can
// always be re-derived and any drift is provable.
//
// `reference` IS THE IDEMPOTENCY KEY, and its unique index is the single most
// important line in this subsystem. Every money movement claims a reference
// before it touches a balance:
//
//   JOB:EBU-K7M2QP    paying for a job — one job can be debited ONCE, ever
//   REV:EBU-K7M2QP    the compensating credit if that job then fails to settle
//   PSK:<paystack ref> a top-up — a replayed webhook loses the race here
//
// So a double-tapped Pay button, a Paystack webhook delivered three times, and
// two phones paying the same job at once all collapse to one movement. Not
// because the caller was careful — because the database refuses the second.
//
// STATUS IS NOT A WORKFLOW. `pending` means "reference claimed, balance not yet
// moved", which is a window of milliseconds. It exists because there is no
// transaction spanning the entry and the wallet: the entry is written first so
// the reference is claimed, then the balance moves, then the entry is posted.
// A `pending` entry older than a few minutes is a crash between those steps and
// `scripts/check-wallet.js` reports it — the balance either moved or it did
// not, and the entry says which once it is reconciled against the wallet.

'use strict';

const mongoose = require('mongoose');

const entrySchema = new mongoose.Schema(
  {
    wallet: {
      type: mongoose.Schema.Types.ObjectId, ref: 'Wallet', required: true, index: true,
    },
    client: {
      type: mongoose.Schema.Types.ObjectId, ref: 'Client', required: true, index: true,
    },

    kind: {
      type: String,
      required: true,
      enum: [
        'topup',      // money in, from a transfer to the wallet's virtual account
        'payment',    // money out, settling a job
        'refund',     // money in, a job payment given back
        'reversal',   // money in, undoing a debit whose job failed to settle
        'adjustment', // money either way, by a human, with a reason
      ],
      index: true,
    },

    /* SIGNED, and in kobo. Positive credits the wallet, negative debits it, so
       the ledger sums to the balance with no per-kind special-casing — which is
       exactly the kind of special-casing that gets one sign wrong. */
    amountKobo: { type: Number, required: true },

    /* The balance AFTER this entry posted. Written when the entry posts, so a
       client's history reads as a running balance and any drift between two
       consecutive entries is visible without recomputing the whole ledger. */
    balanceAfterKobo: { type: Number },

    /* THE IDEMPOTENCY KEY. Unique across the whole collection, not per wallet:
       a Paystack reference is globally unique already, and a job code names one
       job in the whole system. */
    reference: { type: String, required: true, unique: true, index: true },

    status: {
      type: String, enum: ['pending', 'posted', 'failed'], default: 'pending', index: true,
    },
    /* Why a `failed` entry failed — almost always `insufficient_funds`. Kept
       rather than deleted: a client who tried to pay and could not is a thing
       support needs to be able to see. */
    failureReason: String,

    jobCode: { type: String, index: true },
    /* NGN, stored on every row rather than assumed, so a duplicate can be
       checked against what was asked (utils/wallet.js credit/debit). Rows
       written before this field read as NGN, which is all EBUPAY has held. */
    currency: { type: String, default: 'NGN', enum: ['NGN'] },
    /* Where the money came from or went, for the audit: 'paystack_transfer',
       'paystack_card', 'paystack_dva', 'ebupay', 'admin_review', … */
    source: { type: String, default: null },
    /* The payment attempt this movement settles, when there is one. */
    paymentAttempt: { type: mongoose.Schema.Types.ObjectId, ref: 'PaymentAttempt', default: null },
    /* For a reversal or a refund: the reference of the entry it compensates. */
    reversalOf: { type: String, default: null },
    channel: String,          // 'bank_transfer', 'ebupay', …
    note: String,             // human-readable, shown to the client
    gatewayReference: String, // Paystack's own reference, for reconciliation
    postedAt: Date,

    /* ── WHO DID THIS, WHEN A PERSON DID ─────────────────────────────────
     *
     * A refund is not automatic and must never become automatic: a member of
     * EBUTECH staff verifies the case and initiates it. That makes the entry a
     * DECISION rather than a consequence, and a decision with no name on it is
     * the one an auditor cannot follow up.
     *
     * The rule this enforces: an admin cannot move a balance without leaving a
     * ledger row, and the row carries who and why. There is no admin path that
     * writes `balanceKobo` directly — the only way in is credit/debit/refund,
     * which all append here first.
     *
     * Absent on everything the system does by itself (top-ups, job payments,
     * automatic reversals), which is how you tell the two apart at a glance.
     */
    actorAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', index: true },
    /* Why the staff member did it, in their words. Shown to the client on the
       refund's own row, so it has to read as an explanation rather than as an
       internal note. */
    reason: { type: String, trim: true, maxlength: 300 },
  },
  { timestamps: true },
);

/* The reads this collection actually serves: one client's history newest first
   (the wallet screen and every filter on it), the reconciliation sweep over one
   wallet, and — since the admin desk arrived — the same history narrowed to one
   kind or one status, which is the same index with a prefix. */
entrySchema.index({ wallet: 1, createdAt: -1 });
entrySchema.index({ wallet: 1, kind: 1, createdAt: -1 });
entrySchema.index({ wallet: 1, status: 1, createdAt: -1 });

module.exports = mongoose.models.WalletEntry || mongoose.model('WalletEntry', entrySchema);
