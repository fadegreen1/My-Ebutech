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

'use strict';

const PaymentAttempt = require('../models/PaymentAttempt');
const { transferAllowedFor, TRANSFER_OFF } = require('../utils/ebupayAccess');
const transfers = require('../utils/payments/transfers');
const { viewFor } = require('../utils/payments/attempts');

/* POST /api/client/transfers  { purpose: 'wallet', amount } | { purpose: 'order', order } | { purpose: 'job', code } */
exports.startTransfer = async (req, res, next) => {
  try {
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
    let a = /^EBU[TX]-[A-Z0-9]{12}$/.test(ref)
      ? await PaymentAttempt.findOne({ reference: ref, client: req.client._id }) : null;
    // The same answer whether it does not exist or is somebody else's (rule 7).
    if (!a) return res.status(404).json({ status: 'fail', message: 'We could not find that payment.' });
    if (a.source === 'transfer') {
      a = await transfers.refresh(a, { by: 'client', req, force: req.query.check === '1' }) || a;
    }
    res.json({ status: 'success', data: viewFor(a) });
  } catch (e) { next(e); }
};
