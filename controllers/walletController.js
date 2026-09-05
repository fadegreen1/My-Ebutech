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
const paystack = require('../utils/paystack');
const logger = require('../utils/logger');
/* Rule 1: the checkout's callback comes back to a path this file does not get
   to invent. Both of these resolve it. */
const baseUrl = require('../utils/baseUrl');
const siteConfig = require('../utils/siteConfig');
const { emailEnabled, sendClientWalletPinResetEmail } = require('../utils/email');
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
    funding: w.funding && w.funding.accountNumber
      ? {
        accountNumber: w.funding.accountNumber,
        bankName: w.funding.bankName,
        accountName: w.funding.accountName,
      }
      : null,
    minimumTopUp: wallet.koboToNaira(wallet.MIN_TOPUP_KOBO),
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
exports.getEntries = async (req, res, next) => {
  try {
    const w = await wallet.getOrCreateWallet(req.client._id);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const entries = await WalletEntry.find({ wallet: w._id })
      .sort({ createdAt: -1 })
      .limit(limit);
    res.status(200).json({
      status: 'success',
      data: entries.map(entryView),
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
      sendClientWalletPinResetEmail({
        name: req.client.fullName, email, resetUrl, minutes: expiresInMinutes,
      }).catch((e) => logger.error(`EBUPAY PIN reset email failed: ${e.message}`));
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
    try {
      await settleJobAsPaid(job, {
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
