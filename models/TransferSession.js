// models/TransferSession.js
// ONE BANK TRANSFER TO EBUTECH, PAID WITHOUT LEAVING THE APP.
//
// The client asks to pay (top up EBUPAY, pay a shop order, pay a booking).
// The server asks Paystack for a one-off account number for exactly that
// amount (the Charge API's Pay with Transfer), stores it here, and both
// clients draw it on a page of their own: bank, account number to copy,
// account name, amount, and how long the account lasts. The client sends the
// money from their own bank app. Nobody is sent to a link, so there is no
// link anybody can fake in an email.
//
// THE STATUS IS PAYSTACK'S, translated. Nothing here is decided by the client:
//
//   awaiting     the account is live and no money has been seen
//   confirming   Paystack has the transfer and is confirming it
//   confirmed    the right amount arrived and what it was for is settled
//   overpaid     more arrived than was asked: the purpose is settled and the
//                difference is in the client's EBUPAY
//   underpaid    less arrived than was asked: nothing is settled, and every
//                naira that arrived is in the client's EBUPAY
//   failed       Paystack refused the transfer (a wrong amount it could not
//                take, for one) and is returning it to the sender's bank
//   expired      the account lapsed with nothing received; a transfer that
//                lands late is returned by Paystack, or confirmed here if
//                Paystack takes it after all
//   reversed     the payment was refunded
//
// `settling` is internal: the one-instant claim that stops a webhook and a
// poll settling the same money twice.

'use strict';

const mongoose = require('mongoose');

const STATUSES = ['awaiting', 'confirming', 'settling', 'confirmed', 'overpaid', 'underpaid',
  'failed', 'expired', 'reversed'];

const transferSessionSchema = new mongoose.Schema(
  {
    /** Ours, sent to Paystack as the charge reference: `EBUT-` and 12 random
        characters, so the webhook recognises it before anything looser. */
    reference: { type: String, required: true, unique: true, index: true },
    client: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', required: true, index: true },

    /** What the money is for, and which one. */
    purpose: { type: String, enum: ['wallet', 'order', 'job'], required: true },
    /** The wallet id, the order number (EBS-), or the booking code (EBU-). */
    target: { type: String, required: true },

    /** What was asked for, in kobo. Read from the order or the booking, never
        from the request, except for a top-up, where the amount is the
        client's own choice of how much of their money to move in. */
    expectedKobo: { type: Number, required: true, min: 1 },
    /** What Paystack says arrived, in kobo. */
    receivedKobo: { type: Number, default: 0 },
    /** Of what arrived, how much went to the client's EBUPAY (the whole of a
        top-up, an overpayment's difference, all of an underpayment). */
    walletKobo: { type: Number, default: 0 },

    account: {
      bank: { type: String, default: '' },
      accountName: { type: String, default: '' },
      accountNumber: { type: String, default: '' },
    },
    expiresAt: { type: Date, required: true },

    status: { type: String, enum: STATUSES, default: 'awaiting', index: true },
    /** One sentence for the client about the outcome, written when it settles. */
    note: { type: String, default: '' },
    /** Paystack's own last word, for support. */
    paystackStatus: { type: String, default: '' },
    gatewayReference: { type: String, default: '' },
    checkedAt: { type: Date, default: null },
    settledAt: { type: Date, default: null },

    history: {
      type: [{ status: String, at: { type: Date, default: Date.now }, note: String }],
      default: [],
    },
  },
  { timestamps: true },
);

transferSessionSchema.index({ client: 1, purpose: 1, target: 1, status: 1, createdAt: -1 });

transferSessionSchema.statics.STATUSES = STATUSES;

module.exports = mongoose.models.TransferSession
  || mongoose.model('TransferSession', transferSessionSchema);
