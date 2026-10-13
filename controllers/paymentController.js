// controllers/paymentController.js
// Job payment collection via Paystack. Funds settle to the EBUTECH company
// account — never to a worker. A per-job reference (and, where available, a
// dedicated virtual account) is created; the client pays by card or transfer;
// a signed webhook confirms and moves the job to 'paid'.

'use strict';

const ContactInquiry = require('../models/ContactInquiry');
/* The worker's public job count moves here from the completion handler — a job
   is "done" when it is PAID, not when the worker says so. See the note at the
   increment. */
const Worker = require('../models/Worker');
/* EBUPAY: a transfer into a wallet's dedicated virtual account is a top-up,
   and the webhook is where it is recognised. The engine owns every rule about
   moving the balance — see the header of utils/wallet.js. */
const Wallet = require('../models/Wallet');
const walletEngine = require('../utils/wallet');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const baseUrl = require('../utils/baseUrl');
const paystack = require('../utils/paystack');
const { sendSms } = require('../utils/sms');
const { notifyWorker, notifyBooking, notifyClient } = require('../utils/push');
const { emailEnabled } = require('../utils/email');
/* Client email goes through the gate, never through a helper (E-1). The policy
   table in utils/clientNotify.js decides email, push, both or neither, reads
   the client's preferences, keeps a `once` event once, and holds the ceiling. */
const { notifyClientEventInBackground } = require('../utils/clientNotify');
/* Required lazily INSIDE the webhook would be tidier for the cycle, but there
   is no cycle: jobIssueController requires clientNotify and paystack, neither
   of which requires this file. */
const jobIssueController = require('./jobIssueController');
const paymentRequestController = require('./paymentRequestController');
const { countCompletedJob } = require('../utils/workerExperience');
/* Required lazily INSIDE the webhook would be tidier for the cycle, but there
   is no cycle: jobIssueController requires clientNotify and paystack, neither
   of which requires this file. */

/**
 * Create a payment request for a completed job. Used by the worker "Job done"
 * action and the admin "request payment" button. Returns the job's payment info.
 * Safe no-op-ish when Paystack isn't configured (caller decides the fallback).
 */
async function initiatePaymentForJob(job, req) {
  if (!paystack.paystackEnabled()) return null;
  if (!job.quotedAmount || job.quotedAmount <= 0) {
    throw new AppError('This job has no agreed amount to charge.', 400);
  }

  const reference = `${job.trackingCode}-${Date.now().toString(36)}`.toUpperCase();
  const amountKobo = Math.round(job.quotedAmount * 100);
  const callbackUrl = `${baseUrl(req)}/track?code=${job.trackingCode}`;

  const init = await paystack.initializeTransaction({
    email: job.email,
    amountKobo,
    reference,
    metadata: { jobId: String(job._id), trackingCode: job.trackingCode },
    callbackUrl,
  });

  const payment = {
    status: 'pending',
    amount: job.quotedAmount,
    provider: 'paystack',
    reference,
    checkoutUrl: init && init.authorization_url,
    requestedAt: new Date(),
  };

  // Best-effort: provision a dedicated virtual account so the client can also
  // transfer directly to an account number. If the feature isn't enabled the
  // checkout link still works, so we never fail the flow on this.
  try {
    const nameParts = String(job.name || '').trim().split(/\s+/);
    const customer = await paystack.createCustomer({
      email: job.email,
      firstName: nameParts[0] || 'EBUTECH',
      lastName: nameParts.slice(1).join(' ') || 'Client',
      phone: job.phone,
    });
    payment.customerCode = customer && customer.customer_code;
    if (payment.customerCode) {
      const dva = await paystack.createDedicatedAccount({ customerCode: payment.customerCode });
      if (dva && dva.account_number) {
        payment.virtualAccount = {
          bank: dva.bank && dva.bank.name,
          accountNumber: dva.account_number,
          accountName: dva.account_name,
        };
      }
    }
  } catch (e) {
    logger.warn(`Dedicated account not provisioned for ${job.trackingCode}: ${e.message}`);
  }

  job.payment = payment;
  job.stage = 'awaiting_payment';
  await job.save();

  if (emailEnabled()) {
    // No checkoutUrl here on purpose: the email links to our own tracker, never
    // to the payment provider. See utils/email.js for why.
    notifyClientEventInBackground('payment_requested', { booking: job, mail: {
      name: job.name,
      email: job.email,
      amount: job.quotedAmount,
      account: payment.virtualAccount,
      code: job.trackingCode,
      trackUrl: callbackUrl,
    } });
  }

  // SMS the client the account number + amount (per spec). Fire-and-forget.
  const nairaTxt = '₦' + Number(job.quotedAmount).toLocaleString('en-NG');
  const smsBody = payment.virtualAccount && payment.virtualAccount.accountNumber
    ? `EBUTECH: Pay ${nairaTxt} for your completed job to ${payment.virtualAccount.bank || ''} ${payment.virtualAccount.accountNumber} (${payment.virtualAccount.accountName || 'EBUTECH'}). Pay ONLY to this account. Never pay a worker directly.`
    // Same rule as the email: never text a payment link. SMS is the easiest
    // channel to spoof, and a link in a text is the classic smishing hook — so
    // point at the app and the booking reference instead.
    : `EBUTECH: Your job is complete. Amount due: ${nairaTxt}. Open the EBUTECH app to pay (booking ${job.trackingCode}). We never send payment links by SMS. Never pay a worker directly.`;
  sendSms(job.phone, smsBody).catch(() => {});

  // Generic body — the amount and account details stay out of the lock screen.
  notifyBooking(job, {
    title: 'EBUTECH',
    body: 'Payment details for your job are ready.',
    data: { type: 'payment_requested', code: job.trackingCode },
  }).catch(() => {});

  logger.info(`Payment requested for job ${job.trackingCode}: ₦${job.quotedAmount} (ref ${reference})`);
  return job.payment;
}

/**
 * GET /api/payments/:code/status  (public)
 * Payment info for the client's tracker pay screen.
 */
exports.getPaymentStatus = async (req, res, next) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!/^EBU-[A-Z0-9]{6}$/.test(code)) return next(new AppError('Invalid booking code.', 400));

    const job = await ContactInquiry.findOne({ trackingCode: code });
    if (!job) return next(new AppError('No booking found with that code.', 404));

    const p = job.payment || {};
    res.status(200).json({
      status: 'success',
      data: {
        stage: job.stage,
        payment: {
          status: p.status || 'none',
          amount: p.amount || job.quotedAmount || null,
          checkoutUrl: p.checkoutUrl || null,
          virtualAccount: p.virtualAccount || null,
        },
      },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/payments/:code/receipt  (public, tracking-code gated)
 * The receipt for a paid job. Carries only what belongs on a receipt — no
 * address, no worker phone, no internal references — because the tracking code
 * is a weak secret and the worker knows it too.
 */
exports.getReceipt = async (req, res, next) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!/^EBU-[A-Z0-9]{6}$/.test(code)) return next(new AppError('Invalid booking code.', 400));

    const job = await ContactInquiry.findOne({ trackingCode: code });
    if (!job) return next(new AppError('No booking found with that code.', 404));

    const p = job.payment || {};
    if (p.status !== 'paid') {
      return next(new AppError('No receipt yet — this job has not been paid.', 409));
    }

    res.status(200).json({
      status: 'success',
      data: {
        receiptNumber: p.receiptNumber || null,
        bookingCode: job.trackingCode,
        paidAt: p.paidAt,
        amount: p.amount,
        currency: 'NGN',
        method: p.channel || null,
        billedTo: job.name || null,
        service: (job.specificService && job.specificService.name) ||
          (job.serviceCategory && job.serviceCategory.name) || 'Service',
        serviceCategory: job.serviceCategory && job.serviceCategory.name,
        state: job.state || null,
        professional: job.assignedWorker && job.assignedWorker.name ? {
          name: job.assignedWorker.name,
          profession: job.assignedWorker.profession,
        } : null,
        completedAt: (job.stageTimes && job.stageTimes.completedAt) || job.completedAt || null,
        issuer: {
          name: 'EBUTECH Global Hub Innovation',
          address: 'Port Harcourt, Rivers State, Nigeria',
          email: 'ebutechglobalhubinnovation@gmail.com',
          phone: '+2348160125533',
        },
      },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/payments/webhook  (public, signature-verified)
 * Paystack calls this on payment events. We confirm charge.success against our
 * stored reference and move the job to 'paid'.
 */
exports.handleWebhook = async (req, res) => {
  try {
    const raw = req.body; // Buffer (express.raw)
    const signature = req.headers['x-paystack-signature'];
    if (!paystack.verifySignature(raw, signature)) {
      logger.warn('Paystack webhook: invalid signature');
      return res.sendStatus(401);
    }

    let event;
    try { event = JSON.parse(raw.toString('utf8')); } catch (e) { return res.sendStatus(400); }

    // Acknowledge fast; do the work after.
    res.sendStatus(200);

    if (!event || event.event !== 'charge.success' || !event.data) return;
    const reference = event.data.reference;

    /* ── A SHOP ORDER, CHECKED FIRST ──────────────────────────────────────
     * The shop's checkouts carry our own `EBUS-…` reference and the order id
     * in their metadata, so they are recognised by that and nothing looser.
     * They go before the wallet and the job matching below because the job
     * fallback matches on customer code plus amount, which could otherwise
     * claim a ₦X order payment for a ₦X bill. An EBUS- reference never falls
     * through, even when no order matches: it is logged loudly instead
     * (shopController.handleShopCharge), the way an orphan top-up is. */
    /* ── AN IN-APP TRANSFER (EBUT-), checked first of all ─────────────────
     * A one-off account Paystack issued for a top-up, an order or a booking
     * (controllers/transferController.js). Our own reference names it
     * exactly, and it never falls through: a transfer whose session cannot be
     * found is logged loudly for a person, never guessed into a job. */
    if (/^EBUT-/i.test(String(reference || ''))) {
      await require('./transferController').handleCharge(event.data, req)
        .catch((e) => logger.error(`Transfer webhook failed for ${reference}: ${e.message}`));
      return;
    }

    if (/^EBUS-/i.test(String(reference || ''))) {
      await require('./shopController').handleShopCharge(event.data)
        .catch((e) => logger.error(`Shop webhook failed for ${reference}: ${e.message}`));
      return;
    }

    /* ── EBUPAY TOP-UP, CHECKED BEFORE ANYTHING ELSE ──────────────────────
     *
     * Money can reach a wallet down two rails, and each is recognised by the
     * most specific thing about it:
     *
     *   CARD / CHECKOUT — a transaction WE initialised, so it carries our own
     *     `EBUW-…` reference and the wallet id in its metadata. No job
     *     reference can ever look like that.
     *   BANK TRANSFER — into the wallet's dedicated virtual account, which
     *     carries Paystack's reference rather than ours, so the ACCOUNT NUMBER
     *     it landed in is the only unambiguous thing about it.
     *
     * Both go before the job matching below, because the job fallback matches
     * on customer code plus amount — loose enough to claim a top-up that
     * happens to equal an outstanding bill. Specific matches first, always.
     *
     * A wallet's Paystack customer is deliberately a different customer from
     * any job's (see walletController.createFundingAccount), so the two
     * populations of account numbers cannot overlap. */
    const isTopUpRef = /^EBUW-/i.test(String(reference || ''));

    const receiver = (event.data.authorization
        && event.data.authorization.receiver_bank_account_number)
      || (event.data.metadata && event.data.metadata.receiver_account_number)
      || null;

    if (isTopUpRef || receiver) {
      const w = isTopUpRef
        ? await Wallet.findById(
          (event.data.metadata && event.data.metadata.walletId) || null,
        ).catch(() => null)
        : await Wallet.findOne({ 'funding.accountNumber': String(receiver) });
      if (w) {
        await walletEngine.credit({
          walletId: w._id,
          clientId: w.client,
          amountKobo: Number(event.data.amount) || 0,
          // Paystack's reference is globally unique, so this is the
          // idempotency key: three deliveries of one transfer credit once.
          reference: `PSK:${event.data.reference || event.data.id}`,
          kind: 'topup',
          channel: event.data.channel || 'bank_transfer',
          note: 'Money added to EBUPAY',
          gatewayReference: String(event.data.reference || event.data.id || ''),
        }).catch((e) => logger.error(`EBUPAY top-up credit failed: ${e.message}`));

        /* TELL THEM. Rule 5: this renders on a locked screen in a bus, so no
           amount, no name, no account number — just that something arrived.
           The figure is on the wallet screen after they tap in.

           `notifyClient` is new: every other client notification in this
           product belongs to a booking, and a top-up belongs to none. */
        notifyClient(w.client, {
          title: 'EBUTECH',
          body: 'Money has been added to your EBUPAY balance.',
          data: { type: 'ebupay_topup' },
        }).catch(() => {});
        return;
      }

      /* AN `EBUW-` REFERENCE NEVER BECOMES A JOB PAYMENT, even when the wallet
         cannot be found. Falling through from here reaches the job matching
         below, and step 2 of that matches on CUSTOMER CODE PLUS AMOUNT — loose
         enough for a ₦25,000 top-up to settle a ₦25,000 bill that the client
         never asked it to. The money would be gone from the wallet's point of
         view and the job would be paid with it.

         So: stop, and shout. A top-up whose `metadata.walletId` did not
         resolve is money that arrived and has not been credited, which is a
         person-must-look situation rather than one to guess at. The reference
         is in the log and the credit is replayable — `PSK:<ref>` is the
         idempotency key, so applying it later cannot double-credit.

         The `receiver` branch deliberately does NOT do this: a per-job virtual
         account also has a receiver number, and falling through IS how a
         direct transfer to a job gets matched. */
      if (isTopUpRef) {
        logger.error(
          `EBUPAY: top-up ${reference} has no resolvable wallet `
          + `(metadata.walletId=${(event.data.metadata && event.data.metadata.walletId) || 'absent'}). `
          + 'NOT applied to any job. Credit it by hand — the reference is the idempotency key.',
        );
        return;
      }
    }

    /* 0. AN ADDITIONAL CHARGE, which is NOT the job's own payment.
          A worker who did work the booking never listed raises a request, an
          admin approves it, and that approval mints its own reference —
          `EBU-XXXXXX-X<base36>`. It has to be matched FIRST and settled
          separately, because `settleJobAsPaid` would rewrite the job's stage
          and re-issue its receipt number: the client would end up with a
          receipt for the extra socket and none for the job they actually paid
          for. See controllers/jobIssueController.js. */
    if (reference) {
      const extra = await jobIssueController.settleAdditionalCharge(reference, {
        channel: event.data.channel,
        gatewayReference: event.data.reference,
      }).catch((e) => {
        logger.error(`Additional-charge settle failed for ${reference}: ${e.message}`);
        return null;
      });
      /* A bare `return`, NOT `res.sendStatus(200)`: this handler acknowledged
         Paystack before any of this work started, so answering again throws
         ERR_HTTP_HEADERS_SENT into the outer catch and logs a webhook failure
         for a delivery that actually succeeded. Every other early exit below
         returns bare for the same reason. */
      if (extra) return;

      /* 0b. A PAYMENT REQUEST RAISED WHILE THE JOB WAS UNDER WAY — materials,
             workmanship, extra work agreed on site, or a balance the worker
             did not collect. Its own `EBU-XXXXXX-P<base36>` reference, matched
             here for exactly the same reason as 0: a materials payment is not
             the job being paid for, and letting it reach settleJobAsPaid would
             mark the whole booking paid and issue its receipt for the price of
             a battery. See controllers/paymentRequestController.js. */
      const workPayment = await paymentRequestController.settleRequest(reference, {
        channel: event.data.channel,
        gatewayReference: event.data.reference,
      }).catch((e) => {
        logger.error(`Work payment settle failed for ${reference}: ${e.message}`);
        return null;
      });
      if (workPayment) return;
    }

    // 1. Match by our per-job reference (payments made via the checkout link).
    let job = reference ? await ContactInquiry.findOne({ 'payment.reference': reference }) : null;

    // 2. Fallback for a DIRECT bank transfer to the dedicated virtual account:
    //    that payment carries Paystack's own reference (not ours), so match the
    //    oldest pending job for this customer with the same amount.
    if (!job && event.data.customer && event.data.customer.customer_code) {
      const amountNaira = Math.round((event.data.amount || 0) / 100);
      job = await ContactInquiry.findOne({
        'payment.customerCode': event.data.customer.customer_code,
        'payment.status': 'pending',
        'payment.amount': amountNaira,
      }).sort({ 'payment.requestedAt': 1 });
    }

    if (!job) {
      // Path 2 matches on the exact amount, so a short transfer to a virtual
      // account lands here rather than under-paying a job. Log what arrived so
      // an admin can reconcile it instead of it vanishing into a warning.
      logger.warn(
        `Webhook: no matching job for reference ${reference}`
        + ` (₦${Math.round((event.data.amount || 0) / 100)},`
        + ` customer ${event.data.customer && event.data.customer.customer_code})`,
      );
      return;
    }
    if (job.payment && job.payment.status === 'paid') return; // idempotent

    // Defence in depth on the amount. Paystack fixes the total on a checkout
    // link, so path 1 should never see less than was invoiced — but "should
    // never" is not a control, and this is the one place in the product where
    // being wrong costs EBUTECH real money. An overpayment still settles the
    // job; only a shortfall is refused.
    const paidNaira = Math.round((event.data.amount || 0) / 100);
    const expectedNaira = Math.round(Number(job.payment && job.payment.amount) || 0);
    if (expectedNaira > 0 && paidNaira < expectedNaira) {
      logger.error(
        `Webhook: UNDERPAYMENT on ${job.trackingCode} — invoiced ₦${expectedNaira}, `
        + `received ₦${paidNaira} (ref ${reference}). Left unpaid for an admin to resolve.`,
      );
      return;
    }

    await settleJobAsPaid(job, {
      channel: event.data.channel,
      gatewayReference: String(event.data.reference || event.data.id || ''),
      req,
    });
  } catch (err) {
    logger.error(`Webhook processing error: ${err.message}`);
    // 200 was already sent; nothing else to do.
  }
};

/**
 * SETTLE A JOB AS PAID — the single path, whatever rail the money came down.
 *
 * Card, bank transfer to the per-job virtual account, and EBUPAY all end here.
 * That is the point of it: this function issues the receipt number, moves the
 * stage, increments the worker's job count, emails the receipt and the rating
 * request, and fires both push notifications. Two settle paths would be two
 * chances to forget one of those, and the one that gets forgotten is always
 * the receipt or the worker's count — the two a client and a worker notice.
 *
 * IT IS IDEMPOTENT. A job already `paid` returns immediately, so a replayed
 * webhook, or a webhook that arrives after an EBUPAY payment already settled
 * the same job, changes nothing and cannot double-count the worker.
 *
 * It THROWS on failure rather than swallowing, because the EBUPAY caller has
 * already taken the client's money by the time it calls this and needs to know
 * to give it back. The webhook caller has its own try/catch, since there is
 * nobody left to tell.
 */
async function settleJobAsPaid(job, { channel, gatewayReference, req } = {}) {
  if (job.payment && job.payment.status === 'paid') return job; // idempotent

  job.payment = job.payment || {};
  job.payment.status = 'paid';
  job.payment.paidAt = new Date();
  job.payment.channel = channel;
  job.payment.gatewayReference = String(gatewayReference || '');
  job.stage = 'paid';
  job.stageTimes = job.stageTimes || {};
  job.stageTimes.paidAt = job.payment.paidAt;
  // Issue the receipt number once, at the moment payment is confirmed, so it
  // is stable for the client's records and any later dispute.
  if (!job.payment.receiptNumber) {
    const d = job.payment.paidAt;
    const ym = String(d.getFullYear()).slice(2) + String(d.getMonth() + 1).padStart(2, '0');
    const tail = String(job.trackingCode || '').replace(/^EBU-/, '') ||
      String(job._id).slice(-6).toUpperCase();
    job.payment.receiptNumber = `EBR-${ym}-${tail}`;
  }
  await job.save();

  /* THE WORKER'S JOB COUNT, HERE AND NOWHERE ELSE.
   *
   * It used to be incremented when the WORKER marked the job complete, which
   * is their own claim that they finished — the client had not yet agreed to
   * it with money. So a professional's public profile advertised jobs nobody
   * had paid for, and that number is what a client reads when they are
   * deciding whether to let somebody into their house.
   *
   * Safe against a replayed webhook because this whole block is: a job
   * already `paid` returns long before here, so the counter cannot be moved
   * twice by one payment. Fire-and-forget, like the notifications below — a
   * failed statistic must never roll back a payment that really did arrive.
   *
   * Counts that predate this rule are wrong in the same direction. Fix them
   * with `node scripts/recount-jobs-completed.js`, which recomputes each
   * worker's total from the jobs actually paid for. */
  const settledWorker = job.assignedWorker && job.assignedWorker.id;
  if (settledWorker) {
    Worker.updateOne({ _id: settledWorker }, { $inc: { jobsCompleted: 1 } })
      .catch((e) => logger.warn(`jobsCompleted increment failed for ${job.trackingCode}: ${e.message}`));
    /* AND AGAINST THIS KIND OF WORK. The global figure is a whole career
       summarised, which stops being the right summary the moment one person
       covers two trades — a worker with 214 electrical jobs was reading as
       experienced at UI/UX. The number was true and the impression was false.

       Same moment and the same rule as the line above: counted when payment is
       CONFIRMED, never when a worker says they finished. Never throws, so a
       statistic cannot roll back a payment. See utils/workerExperience.js. */
    countCompletedJob(Worker, settledWorker, job);
  }

  logger.info(`Payment CONFIRMED for job ${job.trackingCode} (₦${job.payment.amount}, ${job.payment.channel})`);

  /* THE RECEIPT, through the one gate (E-1). `once`, which matters here
     specifically: Paystack redelivers webhooks, and a redelivery used to mean a
     second receipt for one payment.

     THE RATING REQUEST IS GONE FROM HERE. It also fired from
     workerJobController.complete, so a client who completed and then paid was
     asked twice — and the fix is not "ask once by email". The app asks at the
     end of the job, in the ring, and the tracker shows the rating form as soon
     as the booking is rateable. An email a day later is a second ask for
     something already asked. The event is still in the policy table, sending
     nothing, so the decision is visible rather than looking like an omission. */
  const trackUrl = `${baseUrl(req)}/track?code=${job.trackingCode}`;
  notifyClientEventInBackground('receipt', {
    booking: job,
    mail: { name: job.name, email: job.email, amount: job.payment.amount, trackUrl },
  });

  // Tell the worker the money landed, and nudge the client to rate.
  if (job.assignedWorker && job.assignedWorker.id) {
    notifyWorker(job.assignedWorker.id, {
      title: 'Payment received',
      // NO TRACKING CODE IN THE BODY. It was `Client paid for ${trackingCode}`,
      // which put a bearer credential on a lock screen: anyone who glances at
      // a worker's phone in a bus can read the code and open
      // GET /api/contact/track/:code, which hands back the client's service
      // and state AND the worker's own name, phone and verification code.
      //
      // The identifier already travels in `data`, where the app reads it and
      // nobody else sees it. Rule 5.
      body: 'A client has paid for one of your jobs.',
      data: { type: 'payment_confirmed', jobId: String(job._id) },
    }).catch(() => {});
  }
  notifyBooking(job, {
    title: 'EBUTECH',
    body: 'Payment confirmed — thank you. Tap to rate your professional.',
    data: { type: 'payment_confirmed', code: job.trackingCode },
  }).catch(() => {});

  return job;
}

/**
 * POST /api/admin/inquiries/:id/request-payment  (admin)
 * Manually (re)create the payment request for a job — e.g. if the automatic
 * one failed, or to resend the details.
 */
exports.requestPayment = async (req, res, next) => {
  try {
    if (!paystack.paystackEnabled()) {
      return next(new AppError('Paystack is not configured on the server.', 400));
    }
    const job = await ContactInquiry.findById(req.params.id);
    if (!job) return next(new AppError('Service request not found.', 404));
    if (job.payment && job.payment.status === 'paid') {
      return next(new AppError('This job has already been paid.', 409));
    }
    const payment = await initiatePaymentForJob(job, req);
    res.status(200).json({ status: 'success', message: 'Payment request created and sent to the client.', data: payment });
  } catch (err) {
    next(err);
  }
};

exports.initiatePaymentForJob = initiatePaymentForJob;
/* The ONE way a job becomes paid, whichever rail the money came down. EBUPAY
   calls it after debiting a balance; the webhook calls it after Paystack
   confirms a card or a transfer. Anything else that ever settles a job must
   call this and not reimplement it. */
exports.settleJobAsPaid = settleJobAsPaid;
