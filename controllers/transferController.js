// controllers/transferController.js
// PAY BY BANK TRANSFER, INSIDE THE APP.
//
// The owner's ask, and the reason for it: sending people to a Paystack
// checkout link takes them off EBUTECH, and a link is exactly what a scammer
// can copy into an email. So for a top-up, a shop order or a booking, the
// server asks Paystack for a one-off account number (utils/paystack
// chargeBankTransfer) and the app and the website draw it on a page of their
// own. The client copies the number into their bank app and sends the money.
// The page watches Paystack and says what happened, in the same words on both
// clients, because the words are written here once (wordsFor).
//
// EVERY OUTCOME HAS A HOME FOR THE MONEY. Money that reaches EBUTECH is never
// left nowhere:
//
//   right amount     the order or booking is paid, or the top-up credited
//   more than asked  the purpose is paid; the difference goes to EBUPAY
//   less than asked  nothing is paid; every naira that arrived goes to EBUPAY,
//                    where it can pay the rest
//   paid twice       (the order or booking was paid by another rail in the
//                    meantime) the whole transfer goes to EBUPAY
//   refused / late   Paystack returns it to the sender's bank (its own rule
//                    for wrong amounts, repeat transfers and expired
//                    accounts); the page says so and that nothing was paid
//
// ONE SETTLEMENT PER TRANSFER. The webhook and the page's own check can both
// learn of the same payment; a conditional update (`settling`) lets exactly
// one of them act. Every wallet credit carries the Paystack reference as its
// idempotency key, and the order and booking settle functions are idempotent
// themselves, so even a retry after a crash cannot pay anything twice.

'use strict';

const crypto = require('crypto');
const TransferSession = require('../models/TransferSession');
const ContactInquiry = require('../models/ContactInquiry');
const ShopOrder = require('../models/ShopOrder');
const paystack = require('../utils/paystack');
const walletEngine = require('../utils/wallet');
const logger = require('../utils/logger');
const { notifyClient } = require('../utils/push');

/** How long a transfer account lives. Paystack's own default is 30 minutes. */
const TTL_MIN = Number(process.env.TRANSFER_TTL_MIN) || 30;
/** How often the page may make the server ask Paystack. */
const CHECK_EVERY_MS = 6000;
/** A late success can still be found by the page for this long after expiry. */
const LATE_WINDOW_MS = 24 * 60 * 60 * 1000;

const FINAL = ['confirmed', 'overpaid', 'underpaid', 'failed', 'reversed'];
const OPEN = ['awaiting', 'confirming', 'expired'];

const naira = (kobo) => `₦${Math.round((Number(kobo) || 0) / 100).toLocaleString('en-NG')}`;

/** `EBUT-` and twelve characters a person cannot misread. */
function newReference() {
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const b = crypto.randomBytes(12);
  let s = '';
  for (let i = 0; i < 12; i += 1) s += A[b[i] % A.length];
  return `EBUT-${s}`;
}

/** Right amount, more, or less. PURE. */
function outcomeOf(expectedKobo, receivedKobo) {
  if (receivedKobo === expectedKobo) return 'confirmed';
  return receivedKobo > expectedKobo ? 'overpaid' : 'underpaid';
}

/**
 * Paystack's word for a transaction, as this page's. PURE. `success` is not
 * mapped here: it is settled, not translated. Unknown words keep the page
 * where it is rather than guessing.
 */
function statusFromPaystack(word) {
  const w = String(word || '').toLowerCase();
  if (w === 'failed') return 'failed';
  if (w === 'reversed') return 'reversed';
  if (w === 'processing' || w === 'queued') return 'confirming';
  return null;
}

/**
 * The words both clients show, written once. PURE.
 * `headline` is the large line; `detail` the sentence under it.
 */
function wordsFor(s) {
  const e = naira(s.expectedKobo);
  const status = s.status === 'settling' ? 'confirming' : s.status;
  const done = { wallet: `${naira(s.walletKobo || s.receivedKobo)} added to EBUPAY`,
    order: 'Your order is paid', job: 'Your booking is paid' }[s.purpose];
  switch (status) {
    case 'awaiting':
      return { headline: 'Waiting for your transfer',
        detail: `Send exactly ${e} in one transfer to the account below. This page changes on its own when it arrives.` };
    case 'confirming':
      return { headline: 'Confirming your transfer',
        detail: 'Paystack has your transfer and is confirming it. This usually takes a minute.' };
    case 'confirmed':
      return { headline: done, detail: s.note || 'Your transfer is confirmed.' };
    case 'overpaid':
      return { headline: s.purpose === 'wallet' ? done : 'Paid, with money left over', detail: s.note };
    case 'underpaid':
      return { headline: s.purpose === 'wallet' ? done : 'Not the full amount', detail: s.note };
    case 'failed':
      return { headline: 'Transfer not accepted',
        detail: 'Paystack could not accept this transfer and is returning it to your bank, usually within 24 hours. Nothing was paid.' };
    case 'reversed':
      return { headline: 'Refunded', detail: 'This payment was returned to your bank.' };
    case 'expired':
    default:
      return { headline: 'This account has expired',
        detail: 'Do not send money to it. If you already did, it will be confirmed here within a few minutes, or Paystack will return it to your bank within 24 hours.' };
  }
}

/** Where "Done" goes, per purpose. */
const RETURN_TO = { wallet: 'ebupay', order: 'order', job: 'booking' };

function sessionView(s) {
  const status = s.status === 'settling' ? 'confirming' : s.status;
  const live = status === 'awaiting' || status === 'confirming';
  const words = wordsFor(s);
  return {
    reference: s.reference,
    purpose: s.purpose,
    target: s.purpose === 'wallet' ? null : s.target,
    status,
    final: FINAL.includes(status),
    amountNaira: Math.round(s.expectedKobo / 100),
    receivedNaira: Math.round((s.receivedKobo || 0) / 100),
    walletNaira: Math.round((s.walletKobo || 0) / 100),
    /* THE ACCOUNT ONLY WHILE IT CAN BE PAID. An expired or settled account
       number left on screen is one somebody sends money to next week. */
    account: live ? {
      bank: s.account.bank, accountName: s.account.accountName, accountNumber: s.account.accountNumber,
    } : null,
    expiresAt: s.expiresAt,
    headline: words.headline,
    detail: words.detail,
    returnTo: { view: RETURN_TO[s.purpose], param: s.purpose === 'wallet' ? null : s.target },
    createdAt: s.createdAt,
  };
}

/* ══ Starting one ════════════════════════════════════════════════════════ */

function bookingQuery(client) {
  return require('./walletController').bookingQuery(client);
}

/** What is being paid, how much, and whether it can be. */
async function resolvePurpose(req) {
  const purpose = String(req.body.purpose || '');
  if (purpose === 'wallet') {
    const w = await walletEngine.getOrCreateWallet(req.client._id);
    if (w.status === 'frozen') return { error: [403, 'Your EBUPAY wallet is paused. Contact EBUTECH to have it opened again.'] };
    const kobo = Math.round(Number(req.body.amount) * 100);
    try { walletEngine.assertAmount(kobo, 'amount'); } catch (e) { return { error: [400, 'Enter an amount to add.'] }; }
    if (kobo < walletEngine.MIN_TOPUP_KOBO) {
      return { error: [400, `The smallest top-up is ${naira(walletEngine.MIN_TOPUP_KOBO)}.`] };
    }
    return { purpose, target: String(w._id), kobo };
  }
  if (purpose === 'order') {
    const number = String(req.body.order || '').trim().toUpperCase();
    const o = /^EBS-[A-Z0-9]{6}$/.test(number)
      ? await ShopOrder.findOne({ number, client: req.client._id }).lean() : null;
    if (!o) return { error: [404, 'We could not find that order.'] };
    if (o.payment && o.payment.status === 'paid') return { error: [409, 'This order is already paid.', 'ALREADY_PAID'] };
    if (o.status !== 'pending_payment') return { error: [409, 'This order cannot be paid now.'] };
    return { purpose, target: o.number, kobo: Math.round(o.totalNaira * 100) };
  }
  if (purpose === 'job') {
    const code = String(req.body.code || '').trim().toUpperCase();
    const job = /^EBU-[A-Z0-9]{6}$/.test(code)
      ? await ContactInquiry.findOne({ trackingCode: code, ...bookingQuery(req.client) }).lean() : null;
    if (!job) return { error: [404, 'We could not find that booking.'] };
    if (job.payment && job.payment.status === 'paid') return { error: [409, 'This booking is already paid.', 'ALREADY_PAID'] };
    if (!job.payment || !job.payment.amount) {
      return { error: [409, 'This booking has no bill yet. Your professional submits it when the work is done.'] };
    }
    return { purpose, target: code, kobo: walletEngine.nairaToKobo(job.payment.amount) };
  }
  return { error: [400, 'Say what the transfer is for.'] };
}

/* POST /api/client/transfers  { purpose: 'wallet', amount } | { purpose: 'order', order } | { purpose: 'job', code } */
exports.startTransfer = async (req, res, next) => {
  try {
    if (!paystack.paystackEnabled()) {
      return res.status(503).json({ status: 'fail', code: 'TRANSFER_UNAVAILABLE',
        message: 'Paying by transfer is not available right now. You can pay by card instead.' });
    }
    const email = String(req.client.email || '').trim().toLowerCase();
    if (!email) {
      return res.status(400).json({ status: 'fail', code: 'EMAIL_REQUIRED',
        message: 'Add an email to your account first. Your receipt is sent to it.' });
    }
    const p = await resolvePurpose(req);
    if (p.error) {
      return res.status(p.error[0]).json({ status: 'fail', message: p.error[1], ...(p.error[2] ? { code: p.error[2] } : {}) });
    }

    /* THE SAME ACCOUNT AGAIN, not a new one, for somebody who left the page
       and came back: a second account for the same bill is a second place
       for the same money to go. Only while it has a few minutes left. */
    const reuse = await TransferSession.findOne({
      client: req.client._id, purpose: p.purpose, target: p.target, expectedKobo: p.kobo,
      status: 'awaiting', expiresAt: { $gt: new Date(Date.now() + 3 * 60 * 1000) },
    }).sort({ createdAt: -1 });
    if (reuse) return res.status(200).json({ status: 'success', data: sessionView(reuse) });

    const reference = newReference();
    const wantExpiry = new Date(Date.now() + TTL_MIN * 60 * 1000);
    let charge;
    try {
      charge = await paystack.chargeBankTransfer({
        email,
        amountKobo: p.kobo,
        reference,
        expiresAt: wantExpiry,
        metadata: { transfer: true, purpose: p.purpose, target: p.target, clientId: String(req.client._id) },
      });
    } catch (e) {
      /* Rule 6: an integration that fails degrades. The usual cause is Pay
         with Transfer not yet switched on for the business. */
      logger.error(`Transfer: Paystack would not issue an account (${p.purpose} ${p.target}): ${e.paystackMessage || e.message}`);
      return res.status(503).json({ status: 'fail', code: 'TRANSFER_UNAVAILABLE',
        message: 'Paying by transfer is not available right now. You can pay by card instead.' });
    }
    const acct = (charge && charge.account_number) ? charge : ((charge && charge.bank_transfer) || {});
    if (!acct.account_number) {
      logger.error(`Transfer: Paystack answered ${charge && charge.status} with no account number for ${reference}`);
      return res.status(503).json({ status: 'fail', code: 'TRANSFER_UNAVAILABLE',
        message: 'Paying by transfer is not available right now. You can pay by card instead.' });
    }
    const expiresAt = acct.account_expires_at ? new Date(acct.account_expires_at) : wantExpiry;
    const s = await TransferSession.create({
      reference,
      client: req.client._id,
      purpose: p.purpose,
      target: p.target,
      expectedKobo: p.kobo,
      account: {
        bank: (acct.bank && acct.bank.name) || '',
        accountName: acct.account_name || '',
        accountNumber: String(acct.account_number),
      },
      expiresAt: Number.isNaN(expiresAt.getTime()) ? wantExpiry : expiresAt,
      paystackStatus: String((charge && charge.status) || ''),
      history: [{ status: 'awaiting', note: 'Account issued' }],
    });
    logger.info(`Transfer: ${reference} issued for ${p.purpose} ${p.target} (${naira(p.kobo)})`);
    res.status(201).json({ status: 'success', data: sessionView(s) });
  } catch (e) { next(e); }
};

/* ══ Settling one ════════════════════════════════════════════════════════ */

async function toWallet(s, kobo, suffix) {
  if (!(kobo > 0)) return 0;
  const w = await walletEngine.getOrCreateWallet(s.client);
  await walletEngine.credit({
    walletId: w._id,
    clientId: s.client,
    amountKobo: kobo,
    reference: `PSK:${s.reference}${suffix ? `:${suffix}` : ''}`,
    kind: 'topup',
    channel: 'bank_transfer',
    note: suffix ? 'From a transfer to EBUTECH, kept for you in EBUPAY' : 'Money added to EBUPAY by transfer',
    gatewayReference: s.reference,
  });
  return kobo;
}

/** Put the money where it belongs. Returns { status, walletKobo, note }. */
async function applyPurpose(s, received, req) {
  const r = naira(received);
  if (s.purpose === 'wallet') {
    const status = outcomeOf(s.expectedKobo, received);
    await toWallet(s, received);
    const note = status === 'confirmed' ? `${r} is in your EBUPAY.`
      : status === 'overpaid' ? `You sent ${r}, more than the ${naira(s.expectedKobo)} you chose. All ${r} is in your EBUPAY.`
        : `You sent ${r}, less than the ${naira(s.expectedKobo)} you chose. The ${r} you sent is in your EBUPAY.`;
    return { status, walletKobo: received, note };
  }

  const what = s.purpose === 'order' ? 'order' : 'booking';
  let current = null;
  let paidByThis = false;
  let paidElsewhere = false;
  let dueKobo = s.expectedKobo;
  if (s.purpose === 'order') {
    current = await ShopOrder.findOne({ number: s.target, client: s.client }).lean();
    if (current) {
      dueKobo = Math.round(current.totalNaira * 100);
      if (current.payment && current.payment.status === 'paid') {
        if (current.payment.gatewayReference === s.reference) paidByThis = true; else paidElsewhere = true;
      }
    }
  } else {
    current = await ContactInquiry.findOne({ trackingCode: s.target });
    if (current && current.payment) {
      if (current.payment.amount) dueKobo = walletEngine.nairaToKobo(current.payment.amount);
      if (current.payment.status === 'paid') {
        if (current.payment.gatewayReference === s.reference) paidByThis = true; else paidElsewhere = true;
      }
    }
  }

  /* Nothing to pay any more (it was paid another way, or it is gone): every
     naira of this transfer is the client's, in EBUPAY. */
  if (!current || paidElsewhere) {
    await toWallet(s, received);
    return { status: 'overpaid', walletKobo: received,
      note: current
        ? `This ${what} had already been paid, so the ${r} you sent is in your EBUPAY.`
        : `We could not match this ${what}, so the ${r} you sent is in your EBUPAY.` };
  }

  /* Short: nothing is settled with part of a bill. All of it to EBUPAY,
     where it can pay the rest. */
  if (!paidByThis && received < dueKobo) {
    await toWallet(s, received);
    return { status: 'underpaid', walletKobo: received,
      note: `You sent ${r}, ${naira(dueKobo - received)} less than this ${what} costs (${naira(dueKobo)}). `
        + `The ${r} is in your EBUPAY: add the difference there and pay the ${what} from EBUPAY.` };
  }

  if (!paidByThis) {
    if (s.purpose === 'order') {
      const out = await require('./shopController').markOrderPaid(current,
        { channel: 'bank_transfer', gatewayReference: s.reference, amountKobo: dueKobo });
      if (!out.ok) throw new Error(`order ${s.target} would not settle (${out.reason})`);
      if (out.already) {
        // Lost a race with another rail between the read and the claim.
        await toWallet(s, received);
        return { status: 'overpaid', walletKobo: received,
          note: `This ${what} had already been paid, so the ${r} you sent is in your EBUPAY.` };
      }
    } else {
      await require('./paymentController').settleJobAsPaid(current,
        { channel: 'bank_transfer', gatewayReference: s.reference, req });
    }
  }
  const extra = received - dueKobo;
  if (extra > 0) {
    await toWallet(s, extra, 'excess');
    return { status: 'overpaid', walletKobo: extra,
      note: `You sent ${r}, ${naira(extra)} more than this ${what} cost. The ${what} is paid and the ${naira(extra)} is in your EBUPAY.` };
  }
  return { status: 'confirmed', walletKobo: 0, note: `Your transfer of ${r} is confirmed.` };
}

/**
 * A successful charge, from the webhook or from the page's own check.
 * Exactly one caller settles; the others read what it did.
 */
async function settle(session, data, req) {
  const received = Math.round(Number(data && data.amount) || 0);
  const claimed = await TransferSession.findOneAndUpdate(
    { _id: session._id, status: { $in: OPEN } },
    { $set: { status: 'settling', receivedKobo: received, paystackStatus: 'success',
      gatewayReference: String((data && (data.reference || data.id)) || session.reference) } },
    { new: true },
  );
  if (!claimed) return TransferSession.findById(session._id);
  let out;
  try {
    out = await applyPurpose(claimed, received, req);
  } catch (e) {
    /* Back to `confirming`, so the next check tries again. Every step it
       already took is idempotent, so trying again cannot pay twice. */
    logger.error(`Transfer: ${claimed.reference} received ${naira(received)} and did not settle: ${e.message}`);
    await TransferSession.updateOne({ _id: claimed._id, status: 'settling' },
      { $set: { status: 'confirming' }, $push: { history: { status: 'confirming', note: 'Settling failed; will retry' } } });
    return TransferSession.findById(claimed._id);
  }
  const done = await TransferSession.findOneAndUpdate(
    { _id: claimed._id },
    { $set: { status: out.status, walletKobo: out.walletKobo, note: out.note, settledAt: new Date() },
      $push: { history: { status: out.status, note: out.note } } },
    { new: true },
  );
  logger.info(`Transfer: ${claimed.reference} ${out.status} (${naira(received)} of ${naira(claimed.expectedKobo)})`);

  /* Rule 5: no amount and no name on a locked screen. A booking or an order
     that settled sends its own notice already; a top-up and a mismatch are
     this page's to tell. */
  if (claimed.purpose === 'wallet' || out.status !== 'confirmed') {
    notifyClient(claimed.client, {
      title: 'EBUTECH',
      body: out.status === 'confirmed' ? 'Your transfer to EBUTECH is confirmed.'
        : 'Your transfer to EBUTECH has arrived. Open the app to see where it went.',
      data: { type: 'transfer', ref: claimed.reference },
    }).catch(() => {});
  }
  return done;
}

async function markStatus(s, status, note) {
  return TransferSession.findOneAndUpdate(
    { _id: s._id, status: { $in: OPEN } },
    { $set: { status, ...(note ? { note } : {}) }, $push: { history: { status, note: note || '' } } },
    { new: true },
  ).then((x) => x || TransferSession.findById(s._id));
}

/** Ask Paystack, at most every few seconds, while it can still change. */
async function refresh(s, req, { force = false } = {}) {
  const now = Date.now();
  if (!OPEN.includes(s.status)) {
    /* A `settling` left behind by a crash is retried once it is old enough
       that nobody else is in the middle of it. */
    if (!(s.status === 'settling' && now - new Date(s.updatedAt).getTime() > 2 * 60 * 1000)) return s;
    s = await TransferSession.findOneAndUpdate({ _id: s._id, status: 'settling' },
      { $set: { status: 'confirming' } }, { new: true }) || s;
  }
  const lapsed = now > new Date(s.expiresAt).getTime();
  if (lapsed && now - new Date(s.expiresAt).getTime() > LATE_WINDOW_MS) return s;
  const due = force || !s.checkedAt || now - new Date(s.checkedAt).getTime() > CHECK_EVERY_MS;
  if (due && paystack.paystackEnabled()) {
    await TransferSession.updateOne({ _id: s._id }, { $set: { checkedAt: new Date() } });
    try {
      const tx = await paystack.verifyTransaction(s.reference);
      const word = String((tx && tx.status) || '');
      if (word === 'success') return settle(s, tx, req);
      const mapped = statusFromPaystack(word);
      if (mapped && mapped !== s.status) {
        s = await markStatus(s, mapped);
        if (FINAL.includes(s.status)) return s;
      }
    } catch (e) {
      // Rule 6: a check that fails is a check that did not happen.
      logger.warn(`Transfer: verify ${s.reference} failed: ${e.paystackMessage || e.message}`);
    }
  }
  if (lapsed && s.status === 'awaiting') s = await markStatus(s, 'expired');
  return s;
}

/* GET /api/client/transfers/:ref   (?check=1 asks Paystack now) */
exports.getTransfer = async (req, res, next) => {
  try {
    const ref = String(req.params.ref || '').trim().toUpperCase();
    let s = /^EBUT-[A-Z0-9]{12}$/.test(ref)
      ? await TransferSession.findOne({ reference: ref, client: req.client._id }) : null;
    // The same answer whether it does not exist or is somebody else's (rule 7).
    if (!s) return res.status(404).json({ status: 'fail', message: 'We could not find that payment.' });
    s = await refresh(s, req, { force: req.query.check === '1' });
    res.json({ status: 'success', data: sessionView(s) });
  } catch (e) { next(e); }
};

/** The webhook's door: a charge.success whose reference is ours (EBUT-). */
exports.handleCharge = async (data, req) => {
  const ref = String((data && data.reference) || '').toUpperCase();
  const s = await TransferSession.findOne({ reference: ref });
  if (!s) {
    logger.error(`Transfer: charge.success for ${ref} (${naira(data && data.amount)}) matches no session. `
      + 'NOT applied to anything. Credit it by hand; PSK:<ref> is the idempotency key.');
    return null;
  }
  return settle(s, data, req);
};

exports._outcomeOf = outcomeOf;
exports._statusFromPaystack = statusFromPaystack;
exports._wordsFor = wordsFor;
exports._sessionView = sessionView;
exports._newReference = newReference;
exports._applyPurpose = applyPurpose;
exports._settle = settle;
exports._refresh = refresh;
