// controllers/adminWalletController.js — the EBUPAY desk.
//
// WHY THIS EXISTS. EBUPAY held real client money with no admin surface at all:
// a client saying "I paid ₦40,000 and it never arrived" could not be looked
// up, a failed top-up could not be traced to a Paystack reference, and a
// refund could not be issued by any means short of a database shell. Money a
// company cannot see is money it cannot answer questions about.
//
// TWO RULES SHAPE EVERY LINE HERE.
//
// 1. A REFUND IS NEVER AUTOMATIC. A member of EBUTECH staff reads the case and
//    decides. There is deliberately no stage change, cancellation or rating
//    anywhere in the system that issues one — if there were, "the client says
//    the work was bad" would become a way to have a job done and keep the
//    money. This controller is the only path, it needs a signed-in admin, and
//    it records who they were.
//
// 2. AN ADMIN CANNOT MOVE A BALANCE SILENTLY. There is no endpoint here that
//    writes `balanceKobo`. The only way in is utils/wallet.js refund(), which
//    appends to the append-only ledger first and stamps the row with the
//    admin's id and their stated reason. So every naira that moves by a human
//    decision has a row saying who and why, and scripts/check-wallet.js
//    re-derives the balance from those rows either way.
//
// Reading is a sub-admin's job; issuing money is not (see routes/adminRoutes).

'use strict';

const mongoose = require('mongoose');
const Client = require('../models/Client');
const Wallet = require('../models/Wallet');
const WalletEntry = require('../models/WalletEntry');
const wallet = require('../utils/wallet');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const escapeRegex = require('../utils/escapeRegex');

const isValidId = (id) => mongoose.Types.ObjectId.isValid(id);

/** A wallet as the desk lists it: enough to recognise the person and the money. */
const rowView = (client, w) => ({
  clientId: String(client._id),
  name: client.fullName || client.name || '—',
  email: client.email || null,
  phone: client.phone || null,
  balance: wallet.koboToNaira((w && w.balanceKobo) || 0),
  lifetimeFunded: wallet.koboToNaira((w && w.lifetimeFundedKobo) || 0),
  lifetimeSpent: wallet.koboToNaira((w && w.lifetimeSpentKobo) || 0),
  status: (w && w.status) || 'none',
  hasWallet: Boolean(w),
});

/** One ledger row, as the desk reads it. Carries what the client's view does
 *  NOT: the Paystack reference, and the name of whoever authorised it. */
const entryView = (e) => ({
  id: String(e._id),
  kind: e.kind,
  amount: wallet.koboToNaira(e.amountKobo),
  balanceAfter: e.balanceAfterKobo == null ? null : wallet.koboToNaira(e.balanceAfterKobo),
  status: e.status,
  reference: e.reference,
  gatewayReference: e.gatewayReference || null,
  jobCode: e.jobCode || null,
  channel: e.channel || null,
  note: e.note || null,
  failureReason: e.failureReason || null,
  reason: e.reason || null,
  // Populated when the desk asks for it; an id otherwise. Never sent to a client.
  actorAdmin: e.actorAdmin
    ? (e.actorAdmin.name || e.actorAdmin.email || String(e.actorAdmin))
    : null,
  at: e.postedAt || e.createdAt,
  createdAt: e.createdAt,
});

/* ════════════════════════════════════════════════════════════════════════
   GET /api/admin/wallets?q=…
   Find the person. Email, name or phone — whichever the client quoted.
   ════════════════════════════════════════════════════════════════════════ */
exports.search = async (req, res, next) => {
  try {
    const term = String(req.query.q || '').trim().slice(0, 80);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 25));

    let clients;
    if (term) {
      /* ANCHORED, and escaped. An unanchored regex over the whole client
         collection is a scan anyone with the admin panel open can trigger by
         typing one letter, and the string came from a search box. */
      const rx = new RegExp(`^${escapeRegex(term)}`, 'i');
      const digits = term.replace(/\D/g, '');
      const or = [{ email: rx }, { fullName: rx }];
      if (digits.length >= 4) or.push({ phone: new RegExp(escapeRegex(digits)) });
      clients = await Client.find({ $or: or }).select('fullName email phone').limit(limit).lean();
    } else {
      /* NO TERM MEANS THE WALLETS THAT HOLD MONEY, biggest first — the useful
         default for a desk, and a shorter answer than "every client". */
      const funded = await Wallet.find({ balanceKobo: { $gt: 0 } })
        .sort({ balanceKobo: -1 }).limit(limit).select('client').lean();
      clients = await Client.find({ _id: { $in: funded.map((w) => w.client) } })
        .select('fullName email phone').lean();
    }

    const wallets = await Wallet.find({ client: { $in: clients.map((c) => c._id) } }).lean();
    const byClient = new Map(wallets.map((w) => [String(w.client), w]));

    const rows = clients.map((c) => rowView(c, byClient.get(String(c._id))));
    // Money first when no term was given; alphabetical when it was.
    if (!term) rows.sort((a, b) => b.balance - a.balance);

    res.status(200).json({ status: 'success', results: rows.length, data: rows });
  } catch (e) { next(e); }
};

/* ════════════════════════════════════════════════════════════════════════
   GET /api/admin/wallets/:clientId
   One wallet, its ledger, and whether the cache agrees with it.
   ════════════════════════════════════════════════════════════════════════ */
exports.detail = async (req, res, next) => {
  try {
    const { clientId } = req.params;
    if (!isValidId(clientId)) return next(new AppError('Invalid client id.', 400));

    const client = await Client.findById(clientId).select('fullName email phone createdAt').lean();
    if (!client) return next(new AppError('No such client.', 404));

    const w = await Wallet.findOne({ client: clientId }).lean();
    if (!w) {
      return res.status(200).json({
        status: 'success',
        data: { client: rowView(client, null), entries: [], reconciliation: null },
      });
    }

    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 100));
    const filter = { wallet: w._id };
    if (['topup', 'payment', 'refund', 'reversal', 'adjustment'].includes(req.query.kind)) {
      filter.kind = req.query.kind;
    }
    if (['pending', 'posted', 'failed'].includes(req.query.status)) filter.status = req.query.status;

    const entries = await WalletEntry.find(filter)
      .sort({ createdAt: -1 })
      .limit(limit)
      .populate('actorAdmin', 'name email')
      .lean();

    /* THE CACHE AGAINST THE LEDGER, on the screen a person is looking at.
       `balanceKobo` is a cache of the append-only ledger and check-wallet.js
       fails on any drift — but a nightly script is not where somebody handling
       a live complaint finds out. Any difference here means the two disagree
       and nothing about the money should be trusted until it is explained. */
    const derivedKobo = await wallet.deriveBalanceKobo(w._id);
    const driftKobo = (w.balanceKobo || 0) - derivedKobo;

    res.status(200).json({
      status: 'success',
      data: {
        client: rowView(client, w),
        entries: entries.map(entryView),
        reconciliation: {
          cached: wallet.koboToNaira(w.balanceKobo || 0),
          derived: wallet.koboToNaira(derivedKobo),
          drift: wallet.koboToNaira(driftKobo),
          agrees: driftKobo === 0,
        },
      },
    });
  } catch (e) { next(e); }
};

/* ════════════════════════════════════════════════════════════════════════
   POST /api/admin/wallets/:clientId/refund
   A member of staff has verified a case and is giving money back.
   ════════════════════════════════════════════════════════════════════════ */
exports.refund = async (req, res, next) => {
  try {
    const { clientId } = req.params;
    if (!isValidId(clientId)) return next(new AppError('Invalid client id.', 400));

    const reference = String(req.body.reference || '').trim();
    if (!reference) {
      return next(new AppError('Name the payment you are refunding, by its reference.', 422));
    }
    /* THE REASON IS NOT OPTIONAL. A refund with no stated reason is a ledger
       row that answers "how much" and not "why", which is the row an audit
       stops at — and the client sees this sentence on their own receipt. */
    const reason = String(req.body.reason || '').trim();
    if (reason.length < 4) {
      return next(new AppError('Say why this is being refunded. The client sees it.', 422));
    }

    const w = await Wallet.findOne({ client: clientId });
    if (!w) return next(new AppError('That client has no EBUPAY wallet.', 404));

    /* SCOPED TO THIS WALLET. The reference is globally unique, so without this
       an admin on one client's screen could refund a payment belonging to
       somebody else by pasting the wrong string — and the credit would land on
       the wallet whose page they were on. */
    const original = await WalletEntry.findOne({ reference, wallet: w._id });
    if (!original) {
      return next(new AppError('No payment with that reference on this wallet.', 404));
    }

    const amount = req.body.amount === undefined || req.body.amount === null || req.body.amount === ''
      ? null
      : Number(req.body.amount);
    if (amount !== null && (!Number.isFinite(amount) || amount <= 0)) {
      return next(new AppError('That refund amount is not a number.', 422));
    }

    const result = await wallet.refund({
      walletId: w._id,
      clientId,
      originalReference: reference,
      amountKobo: amount === null ? null : wallet.nairaToKobo(amount),
      reason,
      adminId: req.admin && req.admin._id,
    });

    if (!result.ok) {
      /* Each of these is a real thing a person can be about to do by mistake,
         so each gets its own sentence rather than one generic refusal. */
      const said = {
        no_such_payment: 'There is no payment with that reference.',
        not_a_payment: 'That reference is not a job payment, so there is nothing to refund.',
        never_posted: 'That payment was refused and never took any money, so there is '
          + 'nothing to give back. Refunding it would create money out of a failure.',
        exceeds_original: `That is more than the payment was for (₦${
          wallet.koboToNaira(result.mostKobo || 0).toLocaleString('en-NG')}).`,
      };
      return next(new AppError(said[result.reason] || 'That refund could not be made.', 422));
    }

    if (result.duplicate) {
      /* NOT AN ERROR, and not a second credit either. Two people acting on the
         same complaint is ordinary; the ledger refused the second movement and
         this says so plainly rather than reporting a success that did not
         happen or a failure that is not one. */
      return res.status(200).json({
        status: 'success',
        alreadyRefunded: true,
        message: 'This payment has already been refunded. No further money has moved.',
        data: { entry: entryView(result.entry) },
      });
    }

    logger.info(
      `EBUPAY desk: admin ${req.admin && req.admin._id} refunded ${reference} `
      + `on wallet ${w._id}`,
    );

    res.status(200).json({
      status: 'success',
      message: 'Refunded to the client\'s EBUPAY balance.',
      data: {
        entry: entryView(result.entry),
        balance: wallet.koboToNaira((result.wallet && result.wallet.balanceKobo) || 0),
      },
    });
  } catch (e) { next(e); }
};
