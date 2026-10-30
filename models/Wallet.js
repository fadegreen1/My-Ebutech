// models/Wallet.js — a client's EBUPAY balance.
//
// ONE WALLET PER CLIENT, holding money the client has already sent to EBUTECH
// and has not yet spent. Rule 3 is unchanged and this does not bend it: every
// naira in here arrived in the EBUTECH Paystack account, and paying a job from
// the balance moves nothing outward — it settles an EBUTECH invoice against
// EBUTECH-held funds. The payout engine still pays workers afterwards, from
// the same place it always did.
//
// KOBO, AS INTEGERS, ALWAYS. Naira floats and a 0.1 + 0.2 problem in a ledger
// is a support ticket nobody can answer. Every amount in this subsystem is an
// integer number of kobo; naira exists only in the presentation layer.
//
// `balanceKobo` IS A CACHE OF THE LEDGER, not the source of truth. The ledger
// (models/WalletEntry.js) is append-only and authoritative; this field exists
// because deriving a balance by summing every entry on every read does not
// survive a client with two years of history. `scripts/check-wallet.js`
// re-derives it and fails on any drift.
//
// IT IS ONLY EVER MOVED BY A CONDITIONAL ATOMIC UPDATE — see debit() in
// utils/wallet.js. Never read-then-write: two payments racing on one balance is
// exactly how a 2,000 balance pays for a 5,000 job.

'use strict';

const mongoose = require('mongoose');

const walletSchema = new mongoose.Schema(
  {
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      unique: true,
      index: true,
    },

    /* The cached balance. `min: 0` is a belt on top of the braces: the real
       guard is the `$gte` condition in debit(), because `$inc` does not run
       schema validators. If this ever goes negative the ledger and the cache
       have diverged and something is very wrong — check-wallet.js says so. */
    balanceKobo: { type: Number, default: 0, min: 0, required: true },

    /* NGN only, and stored rather than assumed. The day EBUPAY holds a second
       currency, a wallet with no currency on it is a wallet nobody can safely
       read. */
    currency: { type: String, default: 'NGN', enum: ['NGN'] },

    /* THE PAYMENT PIN. Four digits, bcrypt-hashed exactly like a worker's, and
       required for every payment out of the balance. It is the one control
       between somebody holding an unlocked phone and the money in it.

       `select: false` so a stray `.find()` cannot put the hash on the wire. */
    pinHash: { type: String, select: false },
    pinSetAt: Date,
    /* Throttling, so the four digits cannot be walked in ten thousand tries.
       Cleared on a correct PIN. */
    pinAttempts: { type: Number, default: 0 },
    pinLockedUntil: Date,

    /* FORGETTING IT. Four digits chosen once and asked for rarely is a thing
       people forget, and without a way back the money in the wallet is simply
       stuck — which is a support call at best and an abandoned balance at
       worst. The way back is a link emailed to the address on the account,
       exactly like the password reset next to it: hashed here so the database
       never holds anything that would open the wallet, and short-lived because
       a reset link is a bypass of the one control on the money.

       DELIBERATELY NOT A SECURITY QUESTION or a "confirm your card". Proving
       you can read the account's inbox is the same bar the account itself
       sits behind, and adding a second, weaker bar beside it only gives an
       attacker a choice of doors. */
    pinResetHash: { type: String, select: false },
    pinResetExpires: { type: Date, select: false },

    /* THE FUNDING ACCOUNT — a Paystack dedicated virtual account (NUBAN) that
       belongs to this wallet and nothing else. Money transferred to it is
       credited here.

       ITS OWN PAYSTACK CUSTOMER, deliberately. Paystack keys customers by
       email and gives a customer one dedicated account, so a wallet created
       against the client's plain address would be handed the SAME account
       number as their bookings' per-job virtual account — and an inbound
       transfer would be genuinely ambiguous between "pay this job" and "top up
       my wallet". The wallet's customer is created against a sub-addressed
       alias (`you+wal<id>@…`), which is a different customer to Paystack and
       the same inbox to the client. */
    funding: {
      customerCode: { type: String, index: true },
      accountNumber: { type: String, index: true },
      bankName: String,
      accountName: String,
      createdAt: Date,
    },

    /* `frozen` refuses debits while leaving credits alone, for a wallet under
       review. A frozen wallet must still be able to RECEIVE money that is
       already in flight — refusing a credit would mean a transfer the client
       has already made lands nowhere. */
    status: { type: String, enum: ['active', 'frozen'], default: 'active', index: true },

    /* Running totals, for the client's own screen. Derived, never trusted:
       check-wallet.js re-derives these from the ledger too. */
    lifetimeFundedKobo: { type: Number, default: 0 },
    lifetimeSpentKobo: { type: Number, default: 0 },
  },
  { timestamps: true },
);

module.exports = mongoose.models.Wallet || mongoose.model('Wallet', walletSchema);
