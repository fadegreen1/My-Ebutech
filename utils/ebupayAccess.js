// utils/ebupayAccess.js — who may use EBUPAY and Pay with Transfer, decided
// on the server and set in Render.
//
// THE PILOT. EBUPAY (the wallet) and Pay with Transfer (an account number for
// one payment, drawn inside the app) are being tested with real money before
// anybody else sees them. Both are OFF for everyone except the addresses in
// one environment variable:
//
//   EBUPAY_ALLOWED_EMAILS=owner@example.com            the pilot (comma list)
//   EBUPAY_ALLOWED_EMAILS=*                            everyone (go-live)
//   EBUPAY_ALLOWED_EMAILS unset or empty               nobody (fails CLOSED)
//
// Pay with Transfer needs one more switch, because Paystack has to activate
// the channel on the business before a single account number can be issued:
//
//   PAYSTACK_TRANSFER_ENABLED=true   only after Paystack confirms activation
//
// WHAT THE GATE DOES NOT DO. It never refuses money that is already on its
// way. A transfer into a wallet's account, a webhook for a payment that was
// started while somebody was on the list, a credit an admin approves: all of
// those still land. The gate decides who can START something, never whether
// money that arrived is recorded. A wallet's balance is kept whether or not
// its owner is on the list today.
//
// Card payments are not behind this gate at all. They work for everybody,
// exactly as before.

'use strict';

/** The addresses on the list, lower-cased, or '*' for everyone. */
function allowList() {
  const raw = String(process.env.EBUPAY_ALLOWED_EMAILS || '').trim();
  if (raw === '*') return '*';
  return raw.split(/[,\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
}

/** May this client use EBUPAY at all? */
function ebupayAllowedFor(client) {
  const list = allowList();
  if (list === '*') return true;
  const email = String((client && client.email) || '').trim().toLowerCase();
  /* AN UNVERIFIED ADDRESS IS NOT ENOUGH. Anybody can type an address into a
     sign-up form; only somebody who proved they read that inbox is that
     person. Without this, the pilot is open to whoever registers with the
     owner's address first. */
  const verified = Boolean(client && client.emailVerifiedAt);
  return !!email && verified && list.includes(email);
}

/** Has Paystack switched the transfer channel on for this business, and is
    Paystack how EBUTECH collects right now (the main admin's switch,
    utils/paymentMode.js)? */
function transferChannelOn() {
  return Boolean(process.env.PAYSTACK_SECRET_KEY)
    && String(process.env.PAYSTACK_TRANSFER_ENABLED || '').toLowerCase() === 'true'
    && require('./paymentMode').cachedMode().mode === 'paystack';
}

/** May this client be offered Pay with Transfer? */
function transferAllowedFor(client) {
  return transferChannelOn() && ebupayAllowedFor(client);
}

/** What the clients are told, on every client view. */
function featuresFor(client) {
  const mode = require('./paymentMode').cachedMode().mode;
  return {
    ebupay: ebupayAllowedFor(client),
    payByTransfer: transferAllowedFor(client),
    /* Adding money to EBUPAY goes through Paystack; paused while the main
       admin has Paystack switched off. Spending a balance is not. */
    ebupayTopUp: ebupayAllowedFor(client) && mode === 'paystack',
    /* How bills are paid right now: 'paystack', 'manual' (bank transfer to
       EBUTECH's company account) or 'none'. */
    payments: mode,
  };
}

/** The refusal both gates answer with, so the clients can fall back to card. */
const EBUPAY_OFF = {
  status: 'fail',
  code: 'EBUPAY_UNAVAILABLE',
  message: 'EBUPAY is not open on your account yet. You can still pay by card.',
};
const TRANSFER_OFF = {
  status: 'fail',
  code: 'TRANSFER_UNAVAILABLE',
  message: 'Paying by transfer is not available right now. You can pay by card instead.',
};

/** Express middleware for the wallet's routes. Needs protectClient first. */
function requireEbupay(req, res, next) {
  if (ebupayAllowedFor(req.client)) return next();
  return res.status(403).json(EBUPAY_OFF);
}

module.exports = {
  allowList,
  ebupayAllowedFor,
  transferChannelOn,
  transferAllowedFor,
  featuresFor,
  requireEbupay,
  EBUPAY_OFF,
  TRANSFER_OFF,
};
