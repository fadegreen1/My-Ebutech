// models/PaymentSettings.js — how EBUTECH takes money right now. ONE document.
//
// THE SWITCH. `paystackOn` decides whether clients pay through Paystack (card,
// Pay with Transfer, the per-booking account, EBUPAY top-ups) or, while
// Paystack is off, by a plain bank transfer to EBUTECH's own company account,
// which staff then confirm by hand. Only the main admin flips it, and it can
// only be turned off once a company account has been verified, so clients are
// never left with no way to pay (utils/paymentMode.js, adminPaymentSettings).
//
// THE COMPANY ACCOUNT is the one place a stranger with an admin password could
// redirect EBUTECH's money, so it never changes on one click:
//
//   1. the main admin enters the bank (from a list), the 10-digit number and
//      the name; the name must be EBUTECH's (and, where Paystack can resolve
//      it, the bank's own record of the name must be too)
//   2. it is stored as `pending`, with a one-time code and a link emailed to
//      ADMIN_EMAIL (the company mailbox), hashed here, for 30 minutes
//   3. only a signed-in main admin holding that code or link makes it the
//      `account`; every change is emailed again afterwards and kept in
//      `history`
//
// Nothing secret is stored: the code and the link are kept only as hashes.

'use strict';

const mongoose = require('mongoose');

const accountSchema = new mongoose.Schema({
  bankName: { type: String, trim: true, maxlength: 120 },
  bankCode: { type: String, trim: true, maxlength: 20 },
  accountNumber: { type: String, trim: true, match: /^\d{10}$/ },
  accountName: { type: String, trim: true, maxlength: 120 },
  /* What the bank says the name is, when Paystack could ask (null when it
     could not; the admin then confirmed the name by email alone). */
  resolvedName: { type: String, trim: true, maxlength: 120, default: null },
  bankVerified: { type: Boolean, default: false },
  verifiedAt: Date,
  verifiedBy: { type: String, maxlength: 120 },
}, { _id: false });

const pendingSchema = new mongoose.Schema({
  bankName: String,
  bankCode: String,
  accountNumber: String,
  accountName: String,
  resolvedName: { type: String, default: null },
  bankVerified: { type: Boolean, default: false },
  codeHash: String,
  tokenHash: String,
  expiresAt: Date,
  attempts: { type: Number, default: 0 },
  requestedBy: String,
  requestedAt: Date,
}, { _id: false });

const historySchema = new mongoose.Schema({
  at: { type: Date, default: Date.now },
  by: { type: String, maxlength: 120 },
  action: { type: String, maxlength: 60 },
  detail: { type: String, maxlength: 300 },
}, { _id: false });

const paymentSettingsSchema = new mongoose.Schema(
  {
    _id: { type: String, default: 'payments' },
    /* ON by default, which is how EBUTECH has always run. */
    paystackOn: { type: Boolean, default: true },
    switchedAt: Date,
    switchedBy: { type: String, maxlength: 120 },
    account: { type: accountSchema, default: null },
    pending: { type: pendingSchema, default: null },
    history: { type: [historySchema], default: [] },
  },
  { timestamps: true },
);

module.exports = mongoose.models.PaymentSettings || mongoose.model('PaymentSettings', paymentSettingsSchema);
