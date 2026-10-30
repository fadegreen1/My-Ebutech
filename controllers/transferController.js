// controllers/transferController.js
// PAY BY BANK TRANSFER, INSIDE THE APP: the two routes.
//
// The owner's ask, and the reason for it: sending people to a Paystack
// checkout link takes them off EBUTECH, and a link is exactly what a scammer
// can copy into an email. So for a top-up, a shop order or a booking, the
// server asks Paystack for a one-off account number and the app and the
// website draw it on a page of their own.
//
// THE RULES LIVE IN utils/payments/, NOT HERE:
//   states.js     the life of a payment attempt and which moves are allowed
//   transfers.js  starting one, and asking Paystack what became of it
//   settle.js     verified money applied to the bill or EBUPAY exactly once
//   attempts.js   the words both clients show, written once
//
// WHO MAY USE IT (utils/ebupayAccess.js): Pay with Transfer is offered only
// when PAYSTACK_TRANSFER_ENABLED=true (after Paystack activates the channel)
// AND the client is on EBUPAY_ALLOWED_EMAILS. Everybody else is told to pay by
// card, which works exactly as before. Reading an attempt that already exists
// is never gated: somebody who started a payment must always be able to see
// what happened to their money.
//
// WITH PAYSTACK SWITCHED OFF (utils/paymentMode.js, the main admin's switch)
// the same door starts a MANUAL payment instead, for every signed-in client:
// a bank transfer to EBUTECH's verified company account, from an account in
// the client's own name, confirmed by staff (utils/payments/manual.js). The
// same page shows it, with Pending, Processing, Paid.

'use strict';

const PaymentAttempt = require('../models/PaymentAttempt');
const { transferAllowedFor, TRANSFER_OFF } = require('../utils/ebupayAccess');
const transfers = require('../utils/payments/transfers');
const manual = require('../utils/payments/manual');
const { viewFor } = require('../utils/payments/attempts');
const { paymentMode } = require('../utils/paymentMode');

const REF = /^EBU[TXM]-[A-Z0-9]{12}$/;

/* POST /api/client/transfers  { purpose: 'wallet', amount } | { purpose: 'order', order } | { purpose: 'job', code } */
exports.startTransfer = async (req, res, next) => {
  try {
    const pay = await paymentMode();
    if (pay.mode === 'manual') {
      const out = await manual.start(req.client, req.body || {}, { by: 'client' });
      if (out.error) return res.status(out.http).json({ status: 'fail', ...out.error });
      return res.status(out.http).json({ status: 'success', data: viewFor(out.attempt, { pay }) });
    }
    if (!transferAllowedFor(req.client)) return res.status(503).json(TRANSFER_OFF);
    /* A top-up is EBUPAY, so it needs EBUPAY too (it does: transferAllowedFor
       is the same list). Bills are paid by transfer on the same terms. */
    const out = await transfers.initiate(req.client, req.body || {}, { by: 'client' });
    if (out.error) return res.status(out.http).json({ status: 'fail', ...out.error });
    res.status(out.http).json({ status: 'success', data: viewFor(out.attempt) });
  } catch (e) { next(e); }
};

/* GET /api/client/transfers/:ref   (?check=1 asks Paystack now, at most every two seconds) */
exports.getTransfer = async (req, res, next) => {
  try {
    const ref = String(req.params.ref || '').trim().toUpperCase();
    let a = REF.test(ref)
      ? await PaymentAttempt.findOne({ reference: ref, client: req.client._id }) : null;
    // The same answer whether it does not exist or is somebody else's (rule 7).
    if (!a) return res.status(404).json({ status: 'fail', message: 'We could not find that payment.' });
    if (a.source === 'transfer') {
      a = await transfers.refresh(a, { by: 'client', req, force: req.query.check === '1' }) || a;
    } else if (a.source === 'manual') {
      /* Nothing to ask Paystack. Only whether there is still a bill to pay. */
      a = await manual.tidy(a) || a;
    }
    res.json({ status: 'success', data: viewFor(a, { pay: await paymentMode() }) });
  } catch (e) { next(e); }
};

/* POST /api/client/transfers/:ref/sent — "I have sent it", on a manual
   payment. Puts it in front of staff; proves nothing. */
exports.markSent = async (req, res, next) => {
  try {
    const ref = String(req.params.ref || '').trim().toUpperCase();
    if (!REF.test(ref)) return res.status(404).json({ status: 'fail', message: 'We could not find that payment.' });
    const out = await manual.markSent(req.client, ref, { by: 'client' });
    if (out.error) return res.status(out.http).json({ status: 'fail', ...out.error });
    res.json({ status: 'success', data: viewFor(out.attempt, { pay: await paymentMode() }) });
  } catch (e) { next(e); }
};

/* GET /api/client/transfers?before=<ISO date>  — the client's payment
   history: every payment attempt on their account, newest first, each with
   its Pending, Processing, Paid timeline. Account numbers are left out of the
   list; the payment's own page shows one while it can be paid. */
exports.listTransfers = async (req, res, next) => {
  try {
    const LIMIT = 30;
    const q = { client: req.client._id };
    const before = req.query.before ? new Date(String(req.query.before)) : null;
    if (before && !Number.isNaN(before.getTime())) q.createdAt = { $lt: before };
    const rows = await PaymentAttempt.find(q).sort({ createdAt: -1 }).limit(LIMIT + 1);
    const pay = await paymentMode();
    const page = rows.slice(0, LIMIT).map((a) => ({ ...viewFor(a, { pay }), account: null }));
    res.json({
      status: 'success',
      data: {
        payments: page,
        next: rows.length > LIMIT ? page[page.length - 1].createdAt : null,
      },
    });
  } catch (e) { next(e); }
};
