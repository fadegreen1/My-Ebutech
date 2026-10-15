// controllers/walletController.js — EBUPAY, the client's prepaid balance.
//
// The HTTP surface over utils/wallet.js. Every rule about money living in that
// file and not this one is deliberate: a controller is where request handling
// belongs, and mixing a balance condition into request handling is how the
// condition ends up in one branch and not another.
//
// WHAT THIS FILE IS RESPONSIBLE FOR, and the engine is not:
//
//   · WHOSE money it is. Every route is behind protectClient, and paying a job
//     re-checks that the job belongs to THIS account — the same bookingQuery
//     rule the bookings list uses, so a tracking code alone can never spend
//     somebody else's balance.
//   · WHAT the job costs. Recomputed from the job on every call. The request
//     body's opinion of the amount is never read (failsafe 3).
//   · GIVING IT BACK if the job then fails to settle (failsafe 4).
//
// Rule 3 is untouched: money in a wallet is money already in the EBUTECH
// Paystack account. Paying a job from it settles an EBUTECH invoice against
// EBUTECH-held funds and moves nothing outward; the payout engine still pays
// workers afterwards, exactly as before.

'use strict';

const ContactInquiry = require('../models/ContactInquiry');
const Wallet = require('../models/Wallet');
const WalletEntry = require('../models/WalletEntry');
const wallet = require('../utils/wallet');
const { paymentMode, cachedMode } = require('../utils/paymentMode');
const paystack = require('../utils/paystack');
const logger = require('../utils/logger');
const AppError = require('../utils/AppError');
const escapeRegex = require('../utils/escapeRegex');
/* Rule 1: the checkout's callback comes back to a path this file does not get
   to invent. Both of these resolve it. */
const baseUrl = require('../utils/baseUrl');
const siteConfig = require('../utils/siteConfig');
const { emailEnabled } = require('../utils/email');
const { notifyClientEventInBackground } = require('../utils/clientNotify');
const { settleJobAsPaid } = require('./paymentController');

/* ── Scoping ──────────────────────────────────────────────────────────────
 *
 * THE SAME RULE THE BOOKINGS LIST USES, and it must stay the same rule. A
 * second, looser copy of "which bookings are yours" is how one account pays
 * for — or reads — another's job. Email is the account identity; an unverified
 * profile phone is contact detail and is deliberately not enough. */
function bookingQuery(client) {
  const or = [];
  if (client.email) or.push({ email: String(client.email).toLowerCase() });
  if (client.phoneVerifiedAt) {
    const last10 = String(client.phone || '').replace(/\D/g, '').slice(-10);
    if (last10.length === 10) or.push({ phone10: last10 });
  }
  return or.length ? { $or: or } : { _id: null };  // never match everything
}

/** What the client is allowed to see about their own wallet. */
function walletView(w) {
  /* Adding money goes through Paystack. While the main admin has it
     switched off (utils/paymentMode.js) the wallet's own account is not
     shown and `topUpOpen` is false; the balance still pays for things. */
  const topUpOpen = cachedMode().mode === 'paystack';
  return {
    balance: wallet.koboToNaira(w.balanceKobo || 0),
    balanceKobo: w.balanceKobo || 0,
    currency: w.currency || 'NGN',
    status: w.status || 'active',
    hasPin: Boolean(w.pinSetAt),
    lifetimeFunded: wallet.koboToNaira(w.lifetimeFundedKobo || 0),
    lifetimeSpent: wallet.koboToNaira(w.lifetimeSpentKobo || 0),
    // Present only once a funding account exists; the client creates it by
    // tapping Fund, which is the moment we have a reason to ask Paystack.
    funding: topUpOpen && w.funding && w.funding.accountNumber
      ? {
        accountNumber: w.funding.accountNumber,
        bankName: w.funding.bankName,
        accountName: w.funding.accountName,
      }
      : null,
    minimumTopUp: wallet.koboToNaira(wallet.MIN_TOPUP_KOBO),
    topUpOpen,
  };
}

/** One ledger row, as the client's history reads it. */
function entryView(e) {
  return {
    id: String(e._id),
    kind: e.kind,
    // SIGNED, so the client sees -₦5,000 for a payment without the UI having
    // to know which kinds are outgoing.
    amount: wallet.koboToNaira(e.amountKobo),
    balanceAfter: e.balanceAfterKobo == null ? null : wallet.koboToNaira(e.balanceAfterKobo),
    status: e.status,
    jobCode: e.jobCode || null,
    channel: e.channel || null,
    note: e.note || null,
    at: e.postedAt || e.createdAt,
    /* THE ROW HAS TO BE ABLE TO OPEN. Without an id on the summary there is no
       way to reach the receipt, which is the whole of "tapping a transaction
       shows the detail" — and `id` was already here, so this only records why
       it must stay. */
    reference: e.reference || null,
  };
}

/**
 * One transaction, in the detail a receipt needs.
 *
 * `balanceBefore` IS DERIVED, not stored. It is exactly `balanceAfter - amount`
 * for a posted entry, and a second stored copy of a number already in the row
 * is a second copy that can disagree with the first — on a ledger, that is the
 * disagreement nobody can resolve three weeks later. Null for an entry that
 * never posted, because nothing moved and there is no "before" to state.
 */
function entryDetailView(e) {
  const posted = e.status === 'posted' && e.balanceAfterKobo != null;
  return {
    ...entryView(e),
    balanceBefore: posted
      ? wallet.koboToNaira(e.balanceAfterKobo - e.amountKobo)
      : null,
    /* Paystack's own reference, so a client chasing a transfer with their bank
       can quote the same string EBUTECH and Paystack see. */
    gatewayReference: e.gatewayReference || null,
    /* Why a refused payment was refused, in the words the ledger recorded. */
    failureReason: e.failureReason || null,
    /* A refund is a DECISION by a member of staff, so it carries the reason
       they gave. `actorAdmin` itself is deliberately not exposed — a client
       does not need the name of the employee who approved it, and putting a
       staff member's identity on a customer-facing receipt is a way to get
       one of them contacted directly. */
    decisionNote: e.kind === 'refund' && e.reason ? e.reason : null,
    createdAt: e.createdAt,
    postedAt: e.postedAt || null,
  };
}

/* ── GET /api/client/wallet ──────────────────────────────────────────────── */
exports.getWallet = async (req, res, next) => {
  try {
    const w = await wallet.getOrCreateWallet(req.client._id);
    res.status(200).json({ status: 'success', data: walletView(w) });
  } catch (e) { next(e); }
};

/* ── GET /api/client/wallet/entries ─────────────────────────────────────── */
/* ── THE HISTORY, AND WHY IT IS MORE THAN A LIMIT ──────────────────────────
 *
 * This endpoint used to take one parameter — a limit, capped at 100 — and
 * return the newest rows. That is a "recent activity" strip, not a history:
 * "how much did I spend in August", "where did that ₦20,000 go", "show me the
 * one that failed" and "find reference PSK-…" were all unanswerable, and a
 * client with two years of EBUPAY use could not reach their own eleventh page.
 * A wallet whose history stops at 100 rows is a wallet you cannot audit, and a
 * balance nobody can audit is a balance people stop trusting.
 *
 * WHAT IS DELIBERATELY NOT HERE: an offset. `skip` on a growing collection
 * both slows down as you page and SKIPS ROWS when something is written while
 * somebody reads — on a ledger that means a transaction that quietly never
 * appears on any page. The cursor is the sort key itself, so a new entry
 * arriving mid-scroll cannot displace anything below it.
 */

/* Nigeria is UTC+1 all year — no daylight saving — so a fixed offset is exact
   rather than an approximation. It matters: computing month boundaries in UTC
   files an 11:30pm top-up on the 31st into the following month, and then the
   monthly total disagrees with the list the client is looking at. */
const LAGOS_OFFSET_MS = 60 * 60 * 1000;
const lagos = (d) => new Date(d.getTime() + LAGOS_OFFSET_MS);
const fromLagos = (d) => new Date(d.getTime() - LAGOS_OFFSET_MS);

/** Start of the Lagos day/month/year containing `at`, as a real UTC instant. */
function lagosStart(at, unit) {
  const l = lagos(at);
  const y = l.getUTCFullYear();
  const m = l.getUTCMonth();
  const d = l.getUTCDate();
  if (unit === 'year') return fromLagos(new Date(Date.UTC(y, 0, 1)));
  if (unit === 'month') return fromLagos(new Date(Date.UTC(y, m, 1)));
  return fromLagos(new Date(Date.UTC(y, m, d)));
}

/**
 * A named window, resolved to two instants. `null` means "no bound", which is
 * what "all" has to be — a history with a floor is not a history.
 */
function resolvePeriod(period, at = new Date()) {
  switch (period) {
    case 'today': return { from: lagosStart(at, 'day'), to: null };
    case 'week': {
      // Monday, the way a Nigerian working week is counted.
      const start = lagosStart(at, 'day');
      const dow = (lagos(at).getUTCDay() + 6) % 7;
      return { from: new Date(start.getTime() - dow * 86400000), to: null };
    }
    case 'month': return { from: lagosStart(at, 'month'), to: null };
    case 'last-month': {
      const thisMonth = lagosStart(at, 'month');
      const prev = lagos(new Date(thisMonth.getTime() - 1));
      const start = fromLagos(new Date(Date.UTC(prev.getUTCFullYear(), prev.getUTCMonth(), 1)));
      return { from: start, to: thisMonth };
    }
    case 'year': return { from: lagosStart(at, 'year'), to: null };
    default: return { from: null, to: null };
  }
}

/** A date the client sent, or null. Never throws on junk — an unparseable
 *  filter widens the window rather than erroring out a history screen. */
function parseDate(v) {
  if (!v) return null;
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}

/* The cursor is the sort key, not a page number: `<ISO createdAt>|<id>`. Both
   halves are needed because several entries can share a millisecond — a
   createdAt-only cursor either repeats or drops those. Base64 so it reads as
   opaque and nobody builds a URL out of it by hand. */
function encodeCursor(entry) {
  return Buffer.from(`${entry.createdAt.toISOString()}|${entry._id}`).toString('base64url');
}
function decodeCursor(raw) {
  try {
    const [at, id] = Buffer.from(String(raw), 'base64url').toString('utf8').split('|');
    const d = new Date(at);
    if (Number.isNaN(d.getTime()) || !/^[a-f0-9]{24}$/i.test(id || '')) return null;
    return { at: d, id };
  } catch (e) { return null; }
}

const KINDS = ['topup', 'payment', 'refund', 'reversal', 'adjustment'];
const STATUSES = ['pending', 'posted', 'failed'];

/**
 * Build the ledger query for one wallet from the request's filters.
 *
 * SHARED with the summary, on purpose: "August" on the list and "August" in
 * the total have to mean the same set of rows, and they only do if one
 * function decides what the set is.
 */
function historyQuery(walletId, q) {
  const filter = { wallet: walletId };

  const named = resolvePeriod(q.period);
  const from = parseDate(q.from) || named.from;
  const to = parseDate(q.to) || named.to;
  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = from;
    if (to) filter.createdAt.$lt = to;
  }

  if (KINDS.includes(q.kind)) filter.kind = q.kind;
  if (STATUSES.includes(q.status)) filter.status = q.status;

  /* SEARCH IS AN ANCHORED PREFIX, not a free regex. `reference` and `jobCode`
     are indexed, and an unanchored `.*` over a client's whole ledger is a
     collection scan somebody can ask for from a phone. Escaped, because the
     string came off a search box. */
  const term = String(q.q || '').trim().slice(0, 60);
  if (term) {
    const rx = new RegExp(`^${escapeRegex(term)}`, 'i');
    filter.$or = [{ reference: rx }, { jobCode: rx }, { gatewayReference: rx }];
  }

  return filter;
}

exports.getEntries = async (req, res, next) => {
  try {
    const w = await wallet.getOrCreateWallet(req.client._id);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 25));
    const filter = historyQuery(w._id, req.query);

    /* The cursor narrows the SAME query rather than replacing it, and it is
       merged with $and because the search may already have put an $or in —
       two `$or` keys on one object and the second silently wins, which would
       page through the unsearched ledger. */
    const cursor = decodeCursor(req.query.cursor);
    const query = cursor
      ? {
        $and: [filter, {
          $or: [
            { createdAt: { $lt: cursor.at } },
            { createdAt: cursor.at, _id: { $lt: cursor.id } },
          ],
        }],
      }
      : filter;

    // One extra row is the "is there more" answer, without a second count query.
    const rows = await WalletEntry.find(query)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1);

    const more = rows.length > limit;
    const page = more ? rows.slice(0, limit) : rows;

    res.status(200).json({
      status: 'success',
      results: page.length,
      nextCursor: more ? encodeCursor(page[page.length - 1]) : null,
      data: page.map(entryView),
    });
  } catch (e) { next(e); }
};

/* ── ONE TRANSACTION, IN FULL ─────────────────────────────────────────────
 *
 * The receipt. A row in a list says a number changed; this says what happened,
 * and it is what somebody screenshots and sends to support. `balanceBefore` is
 * DERIVED rather than stored — it is exactly `balanceAfter - amount`, and a
 * second stored copy of a number you already have is a second copy that can
 * disagree with the first.
 */
exports.getEntry = async (req, res, next) => {
  try {
    const w = await wallet.getOrCreateWallet(req.client._id);
    const id = String(req.params.id || '');
    if (!/^[a-f0-9]{24}$/i.test(id)) {
      return next(new AppError('That transaction reference is not one of ours.', 400));
    }
    /* SCOPED TO THIS WALLET IN THE QUERY, not checked afterwards. A findById
       followed by an ownership `if` is the shape that grows a path where the
       `if` is missing; there is no such path if the wallet is in the filter. */
    const entry = await WalletEntry.findOne({ _id: id, wallet: w._id });
    if (!entry) {
      return next(new AppError('We could not find that transaction on your wallet.', 404));
    }
    res.status(200).json({ status: 'success', data: entryDetailView(entry) });
  } catch (e) { next(e); }
};

/* ── WHAT A MONTH OR A YEAR CAME TO ───────────────────────────────────────
 *
 * Totals the client can check the list against. Computed in the DATABASE, over
 * the same window the list uses, because a total the phone works out from the
 * page it happens to be holding is a total that changes as you scroll.
 *
 * FAILED ROWS ARE COUNTED BUT NOT SUMMED. A refused payment moved no money —
 * putting it in "spent" would make the totals disagree with the balance — but
 * hiding it entirely loses the answer to "I tried to pay three times and it
 * would not go through", which is the exact thing somebody contacts support
 * about.
 */
exports.getSummary = async (req, res, next) => {
  try {
    const w = await wallet.getOrCreateWallet(req.client._id);
    const period = ['month', 'year'].includes(req.query.period) ? req.query.period : 'month';
    const at = parseDate(req.query.at) || new Date();
    const from = lagosStart(at, period);
    const to = period === 'year'
      ? fromLagos(new Date(Date.UTC(lagos(from).getUTCFullYear() + 1, 0, 1)))
      : fromLagos(new Date(Date.UTC(lagos(from).getUTCFullYear(), lagos(from).getUTCMonth() + 1, 1)));

    const rows = await WalletEntry.aggregate([
      { $match: { wallet: w._id, createdAt: { $gte: from, $lt: to } } },
      {
        $group: {
          _id: { kind: '$kind', status: '$status' },
          total: { $sum: '$amountKobo' },
          count: { $sum: 1 },
        },
      },
    ]);

    const totals = {
      fundedKobo: 0, spentKobo: 0, refundedKobo: 0, reversedKobo: 0,
      count: 0, failedCount: 0, pendingCount: 0,
    };
    for (const r of rows) {
      totals.count += r.count;
      if (r._id.status === 'failed') { totals.failedCount += r.count; continue; }
      if (r._id.status === 'pending') { totals.pendingCount += r.count; continue; }
      if (r._id.kind === 'topup') totals.fundedKobo += r.total;
      else if (r._id.kind === 'payment') totals.spentKobo += Math.abs(r.total);
      else if (r._id.kind === 'refund') totals.refundedKobo += r.total;
      else if (r._id.kind === 'reversal') totals.reversedKobo += r.total;
    }

    /* A YEAR ALSO COMES BACK BROKEN INTO ITS MONTHS, so the year view can draw
       a shape rather than print one number twelve times bigger than the
       monthly one. Twelve buckets, always — a month with no activity is a real
       answer and a gap in a chart is not. */
    let months = null;
    if (period === 'year') {
      const perMonth = await WalletEntry.aggregate([
        { $match: { wallet: w._id, createdAt: { $gte: from, $lt: to }, status: 'posted' } },
        {
          $group: {
            // Bucketed in Lagos time, like every other boundary here.
            _id: {
              month: { $month: { date: '$createdAt', timezone: 'Africa/Lagos' } },
              kind: '$kind',
            },
            total: { $sum: '$amountKobo' },
          },
        },
      ]);
      months = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, funded: 0, spent: 0 }));
      for (const r of perMonth) {
        const bucket = months[r._id.month - 1];
        if (!bucket) continue;
        if (r._id.kind === 'topup') bucket.funded = wallet.koboToNaira(r.total);
        else if (r._id.kind === 'payment') bucket.spent = wallet.koboToNaira(Math.abs(r.total));
      }
    }

    res.status(200).json({
      status: 'success',
      data: {
        period,
        from: from.toISOString(),
        to: to.toISOString(),
        funded: wallet.koboToNaira(totals.fundedKobo),
        spent: wallet.koboToNaira(totals.spentKobo),
        refunded: wallet.koboToNaira(totals.refundedKobo),
        reversed: wallet.koboToNaira(totals.reversedKobo),
        transactions: totals.count,
        failed: totals.failedCount,
        pending: totals.pendingCount,
        // The balance is a NOW figure, not a window one. Labelled as such on
        // both surfaces so it never reads as "the balance in August".
        balance: wallet.koboToNaira(w.balanceKobo || 0),
        months,
      },
    });
  } catch (e) { next(e); }
};

/* ── POST /api/client/wallet/funding-account ─────────────────────────────
 *
 * Creates (once) the Paystack dedicated virtual account this wallet is funded
 * through, and returns it. Idempotent: called again it returns what exists.
 *
 * ITS OWN PAYSTACK CUSTOMER, on a sub-addressed alias. Paystack keys customers
 * by email and gives each one dedicated account, so creating this against the
 * client's plain address would hand back the SAME account number their
 * per-job virtual account uses — and an inbound transfer would be genuinely
 * ambiguous between "pay this job" and "top up my wallet". Guessing on that
 * question is exactly how money goes to the wrong place. `you+wal@…` is a
 * different customer to Paystack and the same inbox to the client.
 */
exports.createFundingAccount = async (req, res, next) => {
  try {
    const w = await wallet.getOrCreateWallet(req.client._id);
    /* PAYSTACK SWITCHED OFF by the main admin (utils/paymentMode.js): the
       wallet's own account is Paystack's, so it is not handed out. The
       balance itself still pays for bookings and orders. */
    if ((await paymentMode()).mode === 'manual') {
      return res.status(200).json({
        status: 'success',
        data: walletView(w),
        transfer: { available: false, reason: 'paused' },
      });
    }
    if (w.funding && w.funding.accountNumber) {
      return res.status(200).json({ status: 'success', data: walletView(w) });
    }

    if (!paystack.paystackEnabled()) {
      // Rule 6: integrations degrade, never crash. Without keys there is no
      // funding at all — and saying so plainly beats a spinner.
      return res.status(200).json({
        status: 'success',
        data: walletView(w),
        transfer: { available: false, reason: 'not_configured' },
      });
    }

    const email = String(req.client.email || '').trim().toLowerCase();
    if (!email) {
      return res.status(400).json({
        status: 'fail',
        message: 'Add an email to your account first — your funding account is created against it.',
      });
    }
    const [local, domain] = email.split('@');
    const alias = `${local}+ebupay@${domain}`;

    /* ── THE DEDICATED ACCOUNT IS BEST-EFFORT, NEVER REQUIRED ────────────
     *
     * THIS IS WHAT WAS BROKEN. A dedicated virtual account needs the DVA
     * feature enabled on the Paystack business, which is an approval rather
     * than a switch — and this route treated it as guaranteed, so on a
     * business without it `createDedicatedAccount` threw, `next(e)` handed it
     * to the generic handler, and the client read "Something went wrong.
     * Please try again later." for a feature that was never going to work
     * however many times they tried.
     *
     * `initiatePaymentForJob` had this right from the start: it wraps the same
     * two calls in a try/catch and carries on, because the checkout link works
     * regardless. EBUPAY now does the same — a wallet that cannot hand out an
     * account number can still be funded by card, and says which it has.
     */
    let transfer = { available: false, reason: 'unavailable' };
    try {
      const nameParts = String(req.client.fullName || '').trim().split(/\s+/);
      const customer = await paystack.createCustomer({
        // camelCase — the helper maps these to Paystack's snake_case itself.
        // Passing `first_name` here silently sent `undefined` for both names.
        email: alias,
        firstName: nameParts[0] || 'EBUTECH',
        lastName: nameParts.slice(1).join(' ') || 'EBUPAY',
        phone: req.client.phone || undefined,
      });
      const customerCode = customer && customer.customer_code;
      if (!customerCode) throw new Error('Paystack returned no customer code');

      const dva = await paystack.createDedicatedAccount({ customerCode });
      const accountNumber = dva && dva.account_number;
      if (!accountNumber) throw new Error('Paystack returned no account number');

      /* THE COLLISION GUARD. If this number is already a JOB's virtual
         account, an inbound transfer cannot be attributed and we would have to
         guess. Refuse to store it rather than create the ambiguity — and fall
         through to the card rail, which is never ambiguous. */
      const clash = await ContactInquiry.findOne({
        'payment.bankAccount.accountNumber': accountNumber,
      }).select('_id');
      if (clash) {
        throw new Error(`account ${accountNumber} already belongs to a job — transfers would be ambiguous`);
      }

      await Wallet.updateOne({ _id: w._id }, {
        $set: {
          'funding.customerCode': customerCode,
          'funding.accountNumber': accountNumber,
          'funding.bankName': (dva.bank && dva.bank.name) || null,
          'funding.accountName': dva.account_name || null,
          'funding.createdAt': new Date(),
        },
      });
      transfer = { available: true };
      logger.info(`EBUPAY funding account created for client ${req.client._id} (${accountNumber})`);
    } catch (e) {
      /* PAYSTACK'S OWN WORDING IN THE LOG. Without it every failure here looks
         identical, and the two that matter need opposite answers: "this
         business is not enabled for dedicated accounts" is EBUTECH's to fix
         with Paystack, and "customer not found" is a bug in this code. */
      logger.warn(
        `EBUPAY: no dedicated account for client ${req.client._id} — `
        + `${e.paystackMessage || e.message}${e.status ? ` (HTTP ${e.status})` : ''}. `
        + 'Card top-up still works.',
      );
      transfer = {
        available: false,
        reason: e.status === 400 || e.status === 403 ? 'not_enabled' : 'unavailable',
      };
    }

    const fresh = await Wallet.findById(w._id);
    res.status(200).json({ status: 'success', data: walletView(fresh), transfer });
  } catch (e) {
    logger.error(`EBUPAY funding account failed: ${e.message}`);
    next(e);
  }
};

/* ── POST /api/client/wallet/topup  { amount } ───────────────────────────
 *
 * THE RAIL THAT ALWAYS WORKS. A Paystack checkout for a stated amount — card,
 * bank, transfer or USSD — needing no feature beyond the keys themselves. It
 * exists because the dedicated virtual account above cannot be relied on, and
 * a wallet nobody can put money into is not a wallet.
 *
 * IT CARRIES OUR OWN REFERENCE, `EBUW-…`, which is what makes it unambiguous:
 * the webhook matches that prefix before it considers anything else, so a
 * top-up can never be mistaken for a job payment or the other way round. The
 * same reference is the idempotency key when the credit is finally applied.
 *
 * NOTHING IS CREDITED HERE. This hands back a checkout URL; the balance moves
 * only when Paystack's signed webhook confirms the money actually arrived.
 */
exports.startTopUp = async (req, res, next) => {
  try {
    const w = await wallet.getOrCreateWallet(req.client._id);
    if ((await paymentMode()).mode === 'manual') {
      return res.status(503).json({ status: 'fail', code: 'PAYSTACK_OFF',
        message: 'Adding money to EBUPAY is paused for now. Your balance can still pay for bookings and orders.' });
    }

    if (!paystack.paystackEnabled()) {
      return res.status(503).json({
        status: 'fail',
        message: 'Adding money is not available yet. You can still pay for a job by transfer or card.',
      });
    }
    const email = String(req.client.email || '').trim().toLowerCase();
    if (!email) {
      return res.status(400).json({
        status: 'fail',
        message: 'Add an email to your account first — your receipt is sent to it.',
      });
    }

    /* THE AMOUNT IS THE CLIENT'S HERE, and that is the one place in this
       subsystem where it is: they are choosing how much of their own money to
       move IN. It is still bounded, because a naira figure typed where kobo
       was expected is 100× too large. */
    const naira = Number(req.body.amount);
    const amountKobo = Math.round(naira * 100);
    try {
      wallet.assertAmount(amountKobo, 'amount');
    } catch (e) {
      return res.status(400).json({ status: 'fail', message: 'Enter an amount to add.' });
    }
    if (amountKobo < wallet.MIN_TOPUP_KOBO) {
      return res.status(400).json({
        status: 'fail',
        message: `The smallest top-up is ₦${wallet.koboToNaira(wallet.MIN_TOPUP_KOBO).toLocaleString('en-NG')}.`,
      });
    }

    const reference = `EBUW-${String(w._id).slice(-8)}-${Date.now().toString(36)}`.toUpperCase();
    const init = await paystack.initializeTransaction({
      email,
      amountKobo,
      reference,
      metadata: { ebupay: true, walletId: String(w._id), clientId: String(req.client._id) },
      // Rule 1: the path comes from siteConfig, never from a string here.
      callbackUrl: `${baseUrl(req)}${siteConfig.LINKS.account}#/ebupay`,
    });

    logger.info(`EBUPAY top-up started: ${reference} (₦${naira}) for client ${req.client._id}`);
    res.status(201).json({
      status: 'success',
      data: { checkoutUrl: init && init.authorization_url, reference },
    });
  } catch (e) {
    logger.error(`EBUPAY top-up failed: ${e.paystackMessage || e.message}`);
    next(e);
  }
};

/* ── POST /api/client/wallet/pin  { pin, currentPin? } ──────────────────── */
exports.setPin = async (req, res, next) => {
  try {
    const w = await wallet.getOrCreateWallet(req.client._id);

    /* CHANGING a PIN needs the old one. Without this, anyone holding an
       unlocked phone sets a new PIN and the PIN protects nothing — it would be
       a lock whose key is printed on the door. */
    if (w.pinSetAt) {
      const check = await wallet.verifyPin(w._id, req.body.currentPin);
      if (!check.ok) {
        /* 403, NOT 401 — see payJob below. A wrong PIN is a refused action by
           somebody who is signed in, and 401 means the session itself is gone.
           Both clients sign a 401 out. */
        return res.status(check.reason === 'locked' ? 429 : 403).json({
          status: 'fail',
          code: check.reason === 'locked' ? 'PIN_LOCKED' : 'PIN_WRONG',
          message: check.reason === 'locked'
            ? 'Too many wrong tries. Try again in 15 minutes.'
            : 'That is not your current PIN.',
        });
      }
    }

    await wallet.setPin(w._id, req.body.pin);
    const fresh = await Wallet.findById(w._id);
    res.status(200).json({ status: 'success', data: walletView(fresh) });
  } catch (e) {
    if (e.code === 'BAD_PIN' || e.code === 'WEAK_PIN') {
      return res.status(400).json({ status: 'fail', message: e.message });
    }
    next(e);
  }
};

/* ── POST /api/client/wallet/pin/forgot ──────────────────────────────────
 *
 * Emails a link that lets this client set a new PIN without knowing the old
 * one. Behind protectClient, so it is already two factors: the session, and
 * the inbox.
 *
 * The response NEVER says whether a PIN existed. A wallet with no PIN and a
 * wallet whose owner forgot theirs answer identically — the alternative tells
 * anyone holding an unlocked phone whether there is a PIN worth attacking.
 */
exports.forgotPin = async (req, res, next) => {
  const generic = {
    status: 'success',
    message: 'If your EBUPAY wallet has a PIN, we have emailed you a link to change it.',
  };
  try {
    const w = await wallet.getOrCreateWallet(req.client._id);
    const email = String(req.client.email || '').trim().toLowerCase();

    // No PIN, or no address to send to: same answer, no work.
    if (!w.pinSetAt || !email) return res.status(200).json(generic);

    const { token, expiresInMinutes } = await wallet.startPinReset(w._id);
    /* Rule 1: the path comes from siteConfig. The token rides in the FRAGMENT,
       which browsers never send to a server — so it stays out of access logs,
       proxies and Referer headers on the way to the screen that spends it. */
    const resetUrl = `${baseUrl(req)}${siteConfig.LINKS.account}#/payment-pin/${token}`;

    /* Rule 6: not awaited. A mail provider having a slow minute must not make
       this route time out — that is exactly what made the worker setup link
       look broken. */
    if (emailEnabled()) {
      /* EXEMPT in the policy table: this is how somebody gets back into the
         money half of their account, and gating account recovery on a
         notification preference would be a trap. Marked exempt THERE rather
         than by bypassing the gate, so the next reader can see it. */
      notifyClientEventInBackground('wallet_pin_reset', {
        clientEmail: email,
        mail: { name: req.client.fullName, email, resetUrl, minutes: expiresInMinutes },
      });
    } else {
      logger.warn('Email is not configured — no EBUPAY PIN reset link can be sent.');
    }

    logger.info(`EBUPAY PIN reset requested for client ${req.client._id}`);
    res.status(200).json(generic);
  } catch (e) {
    logger.error(`EBUPAY forgotPin failed: ${e.message}`);
    res.status(200).json(generic);
  }
};

/* ── POST /api/client/wallet/pin/reset  { token, pin } ───────────────────
 *
 * Spend the emailed link. The token is matched together with its expiry inside
 * the update's FILTER (utils/wallet.js), so there is no window between
 * checking it and using it.
 */
exports.resetPin = async (req, res, next) => {
  try {
    const w = await wallet.getOrCreateWallet(req.client._id);
    const out = await wallet.resetPinWithToken(w._id, req.body.token, req.body.pin);
    if (!out.ok) {
      return res.status(400).json({
        status: 'fail',
        code: 'RESET_LINK_DEAD',
        message: 'That link has expired or has already been used. Ask for a new one from Payment settings.',
      });
    }
    const fresh = await Wallet.findById(w._id);
    logger.info(`EBUPAY PIN reset completed for client ${req.client._id}`);
    res.status(200).json({ status: 'success', data: walletView(fresh) });
  } catch (e) {
    if (e.code === 'BAD_PIN' || e.code === 'WEAK_PIN') {
      return res.status(400).json({ status: 'fail', message: e.message });
    }
    next(e);
  }
};

/* ── POST /api/client/wallet/pay  { code, pin } ──────────────────────────
 *
 * Pay for a job from the balance. The whole point of the subsystem, and the
 * one route where a mistake costs real money.
 */
exports.payJob = async (req, res, next) => {
  const code = String(req.body.code || '').trim().toUpperCase();
  try {
    const w = await wallet.getOrCreateWallet(req.client._id);

    /* 1. WHOSE JOB IS IT. Scoped to this account, not merely "a job with this
          code" — a tracking code is known to the assigned worker too. */
    const job = await ContactInquiry.findOne({
      trackingCode: code,
      ...bookingQuery(req.client),
    });
    if (!job) {
      return res.status(404).json({ status: 'fail', message: 'We could not find that booking.' });
    }

    /* 2. IS IT PAYABLE. Already paid is a SUCCESS, not an error: a client whose
          first tap succeeded and whose second arrived late should be told the
          job is paid, not shown a failure for something that worked. */
    if (job.payment && job.payment.status === 'paid') {
      return res.status(200).json({
        status: 'success',
        data: { alreadyPaid: true, wallet: walletView(await Wallet.findById(w._id)) },
      });
    }
    if (!job.payment || !job.payment.amount) {
      return res.status(409).json({
        status: 'fail',
        message: 'This booking has no bill yet. Your professional submits it when the work is done.',
      });
    }

    /* 3. THE AMOUNT IS THE JOB'S, NEVER THE REQUEST'S (failsafe 3). */
    const amountKobo = wallet.nairaToKobo(job.payment.amount);
    try {
      wallet.assertAmount(amountKobo, 'job total');
    } catch (err) {
      logger.error(`EBUPAY: job ${code} has an unusable total (${job.payment.amount})`);
      return res.status(409).json({ status: 'fail', message: 'This booking\'s total looks wrong. Please contact us.' });
    }

    /* 4. THE PIN. Checked before the money moves, and only after we know there
          is a real, payable, owned job — so a wrong-PIN lockout cannot be
          triggered by guessing at codes. */
    if (!w.pinSetAt) {
      return res.status(428).json({
        status: 'fail', code: 'PIN_REQUIRED',
        message: 'Create a payment PIN first — Account, then Settings, then Payment settings.',
      });
    }
    /* 403 FOR A WRONG PIN, NEVER 401, and this is not pedantry about status
       codes. Both clients treat a 401 on any endpoint as "your session has
       expired" and send the person to the login screen — because for every
       other route that is exactly what it means. So a client who fat-fingered
       their payment PIN was SIGNED OUT of their account, losing the booking
       they were paying for, with "Your session has expired" as the
       explanation. 401 is "we do not know who you are"; this is "we know
       exactly who you are and those four digits are wrong", which is 403. */
    const pin = await wallet.verifyPin(w._id, req.body.pin);
    if (!pin.ok) {
      return res.status(pin.reason === 'locked' ? 429 : 403).json({
        status: 'fail',
        code: pin.reason === 'locked' ? 'PIN_LOCKED' : 'PIN_WRONG',
        message: pin.reason === 'locked'
          ? 'Too many wrong tries. Try again in 15 minutes.'
          : `That PIN is not right. ${pin.remaining} ${pin.remaining === 1 ? 'try' : 'tries'} left.`,
      });
    }

    /* 5. MOVE THE MONEY. `JOB:<code>` is the idempotency key, so this job can
          be debited exactly once for all time however many times this route is
          called (failsafe 2), and the balance condition is atomic (failsafe 1). */
    const reference = `JOB:${code}`;
    const move = await wallet.debit({
      walletId: w._id,
      clientId: req.client._id,
      amountKobo,
      reference,
      kind: 'payment',
      jobCode: code,
      channel: 'ebupay',
      note: `Payment for ${job.specificService || job.serviceCategory || 'a booking'}`,
    });

    if (!move.ok) {
      const fresh = await Wallet.findById(w._id);

      /* A SECOND TAP ARRIVING MID-PAYMENT IS NOT A SHORTFALL. It lands in the
         same `!ok` branch, and the shortfall arithmetic below then computes
         ZERO — so a double tap answered "You need ₦0 more in EBUPAY", which
         is both wrong and impossible to act on. It is the one refusal that
         resolves itself: the first tap is still going through. */
      if (move.reason === 'attempt_in_flight') {
        return res.status(409).json({
          status: 'fail',
          code: 'PAYMENT_IN_FLIGHT',
          message: 'That payment is already going through. Give it a moment.',
          data: { wallet: walletView(fresh) },
        });
      }

      const shortKobo = Math.max(0, amountKobo - (fresh.balanceKobo || 0));
      return res.status(402).json({
        status: 'fail',
        code: move.reason === 'frozen' ? 'WALLET_FROZEN' : 'INSUFFICIENT_FUNDS',
        message: move.reason === 'frozen'
          ? 'This wallet is on hold. Please contact us.'
          : `You need ₦${wallet.koboToNaira(shortKobo).toLocaleString('en-NG')} more in EBUPAY.`,
        data: { wallet: walletView(fresh), shortfall: wallet.koboToNaira(shortKobo) },
      });
    }

    /* 6. SETTLE THE JOB — through the SAME path a card or transfer settles it,
          so the receipt number, the worker's job count, the emails and the
          push notifications are identical however the client paid. Two settle
          paths is two chances to forget one of them. */
    let settled;
    try {
      settled = await settleJobAsPaid(job, {
        channel: 'ebupay',
        gatewayReference: reference,
        req,
      });
    } catch (err) {
      /* 7. THE MONEY MOVED AND THE JOB DID NOT (failsafe 4). Give it straight
            back. The client is whole, the job stays unpaid and payable, and the
            error is loud because this should never happen. */
      logger.error(`EBUPAY: job ${code} failed to settle after debit — reversing. ${err.message}`);
      await wallet.reverse({
        walletId: w._id,
        clientId: req.client._id,
        originalReference: reference,
        note: 'Payment could not be completed — returned to your balance',
      }).catch((e2) => logger.error(`EBUPAY: REVERSAL FAILED for ${code}: ${e2.message}`));

      return res.status(500).json({
        status: 'fail',
        message: 'We could not complete that payment. Your balance has not been charged.',
      });
    }

    /* PAID ANOTHER WAY IN THE MEANTIME. Between step 2 and the claim a card or
       a transfer settled this job, so the balance must not pay it a second
       time: the debit is given straight back under REV:<reference>. A retry
       of THIS payment (same reference) is not that case, it is our own. */
    if (settled && settled.settledNow === false
        && !(settled.payment && settled.payment.gatewayReference === reference)) {
      logger.warn(`EBUPAY: job ${code} was paid another way while the balance was being debited — reversing`);
      await wallet.reverse({
        walletId: w._id,
        clientId: req.client._id,
        originalReference: reference,
        note: 'This booking was already paid. Returned to your balance',
      }).catch((e2) => logger.error(`EBUPAY: REVERSAL FAILED for ${code}: ${e2.message}`));
      return res.status(200).json({
        status: 'success',
        data: { alreadyPaid: true, wallet: walletView(await Wallet.findById(w._id)) },
      });
    }

    const fresh = await Wallet.findById(w._id);
    logger.info(`EBUPAY paid job ${code} (₦${job.payment.amount}) for client ${req.client._id}`);
    res.status(200).json({
      status: 'success',
      data: {
        paid: true,
        receiptNumber: job.payment.receiptNumber || null,
        wallet: walletView(fresh),
      },
    });
  } catch (e) {
    logger.error(`EBUPAY payJob(${code}) failed: ${e.message}`);
    next(e);
  }
};

/* Exported for the webhook, which credits a wallet when a transfer lands in
   its dedicated virtual account. */
exports.walletView = walletView;
/* The one rule for "which bookings are yours", shared with the in-app transfer
   (transferController) so there is never a second, looser copy of it. */
exports.bookingQuery = bookingQuery;

/* Exported for scripts/check-wallet-desk.js. These decide which rows a client
   sees and in what order, and getting either wrong is a transaction that
   appears on no page — so they are checked directly rather than inferred from
   a screen. */
exports._historyQuery = historyQuery;
exports._resolvePeriod = resolvePeriod;
exports._encodeCursor = encodeCursor;
exports._decodeCursor = decodeCursor;
exports._entryDetailView = entryDetailView;
