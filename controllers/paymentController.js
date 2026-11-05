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
const { trackUrl: trackUrlFor } = require('../utils/siteConfig');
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
const webhooks = require('../utils/payments/webhooks');
const { holdForReview } = require('../utils/payments/attempts');
const { paymentMode, manualView } = require('../utils/paymentMode');
const manualPayments = require('../utils/payments/manual');
/* Required lazily INSIDE the webhook would be tidier for the cycle, but there
   is no cycle: jobIssueController requires clientNotify and paystack, neither
   of which requires this file. */

/**
 * The Paystack half of a job's payment: a checkout under a fresh reference,
 * and (best effort) a dedicated account. Writes them onto `job.payment` and
 * saves. Sends NOTHING to anybody: used on its own when the main admin turns
 * Paystack back on and a bill raised while it was off needs a checkout.
 */
async function createJobCheckout(job, req) {
  const reference = `${job.trackingCode}-${Date.now().toString(36)}`.toUpperCase();
  const amount = (job.payment && job.payment.amount) || job.quotedAmount;
  const init = await paystack.initializeTransaction({
    email: job.email,
    amountKobo: Math.round(Number(amount) * 100),
    reference,
    metadata: { jobId: String(job._id), trackingCode: job.trackingCode },
    callbackUrl: trackUrlFor(job.trackingCode, req),
  });
  const payment = {
    status: 'pending',
    amount,
    provider: 'paystack',
    reference,
    checkoutUrl: init && init.authorization_url,
    requestedAt: (job.payment && job.payment.requestedAt) || new Date(),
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
  /* ONLY THE PAYMENT IS VALIDATED. A booking made before a field became
     required (an address, a property type) would otherwise fail the whole
     save, and the Paystack-back-on backfill would skip it silently, leaving
     its client with no way to pay. The payment itself is still checked. */
  await job.save({ validateModifiedOnly: true });
  return payment;
}

/**
 * Create a payment request for a completed job. Used by the worker "Job done"
 * action and the admin "request payment" button. Returns the job's payment
 * info, or null when there is no way to collect at all.
 *
 * TWO WAYS, decided by the main admin's switch (utils/paymentMode.js):
 *   paystack  a checkout and a dedicated account, as before
 *   manual    Paystack is off: the client pays EBUTECH's verified company
 *             account by bank transfer, quoting the booking code, and staff
 *             confirm it (POST /api/admin/payments/manual/confirm)
 */
async function initiatePaymentForJob(job, req) {
  const { mode, account } = await paymentMode();
  if (mode === 'none') return null;
  if (!job.quotedAmount || job.quotedAmount <= 0) {
    throw new AppError('This job has no agreed amount to charge.', 400);
  }
  const trackUrl = trackUrlFor(job.trackingCode, req);

  let payment;
  if (mode === 'paystack') {
    payment = await createJobCheckout(job, req);
  } else {
    payment = {
      status: 'pending',
      amount: job.quotedAmount,
      provider: 'manual',
      requestedAt: new Date(),
    };
    job.payment = payment;
  }
  job.stage = 'awaiting_payment';
  await job.save();

  /* THE ACCOUNT THE CLIENT IS TOLD: the booking's own Paystack account, or,
     with Paystack off, EBUTECH's company account and the booking code to
     quote so staff can match the money. */
  const shown = mode === 'manual'
    ? { bank: account.bankName, accountNumber: account.accountNumber, accountName: account.accountName }
    : payment.virtualAccount;
  /* And, with Paystack off, the name the transfer must come from: staff
     confirm it only from that name (utils/payments/manual.js). */
  const payerName = mode === 'manual' ? await manualPayments.payerNameFor({ job }) : null;

  if (emailEnabled()) {
    // No checkoutUrl here on purpose: the email links to our own tracker, never
    // to the payment provider. See utils/email.js for why.
    notifyClientEventInBackground('payment_requested', { booking: job, mail: {
      name: job.name,
      email: job.email,
      amount: job.quotedAmount,
      account: shown,
      narration: mode === 'manual' ? job.trackingCode : null,
      payerName,
      code: job.trackingCode,
      trackUrl,
    } });
  }

  // SMS the client the account number + amount (per spec). Fire-and-forget.
  const nairaTxt = '₦' + Number(job.quotedAmount).toLocaleString('en-NG');
  const smsBody = shown && shown.accountNumber
    ? `EBUTECH: Pay ${nairaTxt} for your completed job to ${shown.bank || ''} ${shown.accountNumber} (${shown.accountName || 'EBUTECH'})`
      + `${mode === 'manual' ? `. Write ${job.trackingCode} as the transfer description and send it from an account in your own name` : ''}. Pay ONLY to this account. Never pay a worker directly.`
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

  logger.info(`Payment requested for job ${job.trackingCode}: ₦${job.quotedAmount} (${mode}${payment.reference ? `, ref ${payment.reference}` : ''})`);
  return job.payment;
}

/**
 * GET /api/payments/:code/status  (public)
 * Payment info for the client's tracker pay screen. With Paystack off, the
 * Paystack details (made before it went off) are not shown: the company
 * account and the booking code to quote are.
 */
exports.getPaymentStatus = async (req, res, next) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!/^EBU-[A-Z0-9]{6}$/.test(code)) return next(new AppError('Invalid booking code.', 400));

    const job = await ContactInquiry.findOne({ trackingCode: code });
    if (!job) return next(new AppError('No booking found with that code.', 404));

    const p = job.payment || {};
    const { mode, account } = await paymentMode();
    const owes = !!p.status && p.status !== 'paid' && p.status !== 'none';
    res.status(200).json({
      status: 'success',
      data: {
        stage: job.stage,
        payment: {
          status: p.status || 'none',
          amount: p.amount || job.quotedAmount || null,
          method: mode,
          checkoutUrl: mode === 'paystack' ? (p.checkoutUrl || null) : null,
          virtualAccount: mode === 'paystack' ? (p.virtualAccount || null) : null,
          manual: owes && mode === 'manual' ? manualView(account, job.trackingCode, await manualPayments.payerNameFor({ job })) : null,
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
      return next(new AppError('No receipt yet. This job has not been paid.', 409));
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
 *
 * KEPT BEFORE IT IS ACKNOWLEDGED (utils/payments/webhooks.js). The signature
 * is checked over the raw bytes first; then the event is written to the
 * database, and only then does Paystack get its 200. If the write fails,
 * Paystack gets a 500 and delivers it again. Processing runs from the stored
 * row, now and on retry, so a restart between "200" and "done" (a Render
 * redeploy, a free instance going to sleep) no longer loses a payment.
 */
exports.handleWebhook = async (req, res) => {
  const raw = req.body; // Buffer (express.raw)
  const signature = req.headers['x-paystack-signature'];
  if (!Buffer.isBuffer(raw) || !paystack.verifySignature(raw, signature)) {
    logger.warn('Paystack webhook: invalid signature');
    return res.sendStatus(401);
  }

  let event;
  try { event = JSON.parse(raw.toString('utf8')); } catch (e) { return res.sendStatus(400); }
  if (!webhooks.wellFormed(event)) {
    /* Signed, so it is Paystack's, but not an event we can act on. Answering
       an error would only have Paystack send it again for three days. */
    logger.error('Paystack webhook: signed but malformed event; acknowledged and ignored');
    return res.sendStatus(200);
  }

  if (webhooks.durable()) {
    let stored;
    try {
      stored = await webhooks.ingest(event);
    } catch (e) {
      logger.error(`Paystack webhook: could not be stored (${e.message}); answering 500 so Paystack retries`);
      return res.sendStatus(500);
    }
    res.sendStatus(200);
    const { doc } = stored;
    if (doc && ['received', 'failed'].includes(doc.status)) {
      webhooks.processOne(doc._id, { req })
        .catch((e) => logger.error(`Paystack webhook: processing ${event.event} failed: ${e.message}`));
    }
    return undefined;
  }

  /* No database to keep it in (the stub-driven checks, or a lost
     connection): do the work FIRST and only then say yes, so a failure is
     a 500 and Paystack tries again. */
  try {
    await webhooks.dispatch(event.event, webhooks.sanitize(event.data), { req });
    return res.sendStatus(200);
  } catch (e) {
    logger.error(`Webhook processing error: ${e.message}`);
    return res.sendStatus(500);
  }
};

/**
 * A signed, stored charge.success: which payment is this, and what does it
 * pay? Specific matches first, always. THROWS on anything transient, so the
 * stored event is retried; every branch is idempotent, so a retry is safe.
 * Returns a short outcome for the event row.
 *
 * MONEY THAT CANNOT BE APPLIED IS RECORDED, NEVER DROPPED. A second payment
 * for a booking already paid, a short payment, a payment in another
 * currency, a payment nobody can match: each becomes a PaymentAttempt in
 * `review_required` (utils/payments/attempts.recordForReview) and an alert,
 * where it used to be a log line somebody had to happen to read.
 */
async function routeChargeSuccess(data, { req = null } = {}) {
  const reference = String((data && data.reference) || '');
  const currency = String((data && data.currency) || 'NGN').toUpperCase();
  const amountKobo = Math.round(Number(data && data.amount) || 0);

  /* ── AN IN-APP TRANSFER (EBUT-), first of all ─────────────────────────
   * Our own reference names it exactly. It is verified with Paystack and
   * applied by utils/payments/settle.js, never guessed into a job. */
  if (/^EBUT-/i.test(reference)) {
    return require('../utils/payments/transfers').onChargeSuccess(data, { req });
  }

  /* ── A SHOP ORDER ─────────────────────────────────────────────────────
   * The shop's checkouts carry our own `EBUS-…` reference and the order id
   * in their metadata. They go before the wallet and the job matching below
   * because the job fallback matches on customer code plus amount, which
   * could otherwise claim a ₦X order payment for a ₦X bill. */
  if (/^EBUS-/i.test(reference)) {
    return require('./shopController').handleShopCharge(data);
  }

  /* ── EBUPAY TOP-UP ────────────────────────────────────────────────────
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
   * populations of account numbers cannot overlap.
   *
   * NOT BEHIND THE PILOT GATE. utils/ebupayAccess decides who may START
   * things; money that already arrived for a wallet is always credited. */
  const isTopUpRef = /^EBUW-/i.test(reference);
  const receiver = (data.authorization && data.authorization.receiver_bank_account_number)
    || (data.metadata && data.metadata.receiver_account_number)
    || null;

  if (isTopUpRef || receiver) {
    const w = isTopUpRef
      ? await Wallet.findById((data.metadata && data.metadata.walletId) || null).catch(() => null)
      : await Wallet.findOne({ 'funding.accountNumber': String(receiver) });
    if (w) {
      if (currency !== 'NGN') {
        await holdForReview(data, { client: w.client, purpose: 'wallet', target: String(w._id), code: 'WRONG_CURRENCY',
          reason: `EBUPAY top-up ${reference} arrived in ${currency}` });
        return 'review:wrong_currency';
      }
      await walletEngine.credit({
        walletId: w._id,
        clientId: w.client,
        amountKobo,
        // Paystack's reference is globally unique, so this is the
        // idempotency key: three deliveries of one transfer credit once.
        reference: `PSK:${data.reference || data.id}`,
        kind: 'topup',
        channel: data.channel || 'bank_transfer',
        source: isTopUpRef ? 'paystack_card' : 'paystack_dva',
        note: 'Money added to EBUPAY',
        gatewayReference: String(data.reference || data.id || ''),
      });

      /* TELL THEM. Rule 5: this renders on a locked screen in a bus, so no
         amount, no name, no account number — just that something arrived.
         The figure is on the wallet screen after they tap in. */
      notifyClient(w.client, {
        title: 'EBUTECH',
        body: 'Money has been added to your EBUPAY balance.',
        data: { type: 'ebupay_topup' },
      }).catch(() => {});
      return 'wallet:credited';
    }

    /* AN `EBUW-` REFERENCE NEVER BECOMES A JOB PAYMENT, even when the wallet
       cannot be found. Falling through from here reaches the job matching
       below, and step 2 of that matches on CUSTOMER CODE PLUS AMOUNT — loose
       enough for a ₦25,000 top-up to settle a ₦25,000 bill that the client
       never asked it to. So: stop, and record it for a person. `PSK:<ref>`
       stays the idempotency key if it is credited by hand later.

       The `receiver` branch deliberately does NOT do this: a per-job virtual
       account also has a receiver number, and falling through IS how a
       direct transfer to a job gets matched. */
    if (isTopUpRef) {
      logger.error(
        `EBUPAY: top-up ${reference} has no resolvable wallet `
        + `(metadata.walletId=${(data.metadata && data.metadata.walletId) || 'absent'}). `
        + 'NOT applied to any job. Held for review.',
      );
      await holdForReview(data, { purpose: 'wallet', code: 'UNMATCHED', reason: `Top-up ${reference} has no resolvable wallet` });
      return 'review:topup_unmatched';
    }
  }

  /* 0. AN ADDITIONAL CHARGE, which is NOT the job's own payment.
        A worker who did work the booking never listed raises a request, an
        admin approves it, and that approval mints its own reference —
        `EBU-XXXXXX-X<base36>`. It has to be matched FIRST and settled
        separately, because `settleJobAsPaid` would rewrite the job's stage
        and re-issue its receipt number. See controllers/jobIssueController.js.

        AN ERROR HERE IS RETRIED, NOT FALLEN THROUGH. It used to be logged
        and the event carried on to the job matching below, whose customer
        code plus amount fallback could then settle the whole booking with
        the price of the extra work. (The mid-job payment requests themselves
        are unchanged: see docs/PAYMENTS-RUNBOOK.md.) */
  if (reference) {
    const extra = await jobIssueController.settleAdditionalCharge(reference, {
      channel: data.channel,
      gatewayReference: data.reference,
    });
    if (extra) return 'additional_charge:settled';

    /* 0b. A PAYMENT REQUEST RAISED WHILE THE JOB WAS UNDER WAY — materials,
           workmanship, extra work agreed on site, or a balance the worker
           did not collect. Its own `EBU-XXXXXX-P<base36>` reference, matched
           here for exactly the same reason as 0. See
           controllers/paymentRequestController.js. */
    const workPayment = await paymentRequestController.settleRequest(reference, {
      channel: data.channel,
      gatewayReference: data.reference,
    });
    if (workPayment) return 'payment_request:settled';
  }

  // 1. Match by our per-job reference (payments made via the checkout link).
  let job = reference ? await ContactInquiry.findOne({ 'payment.reference': reference }) : null;

  // 2. Fallback for a DIRECT bank transfer to the dedicated virtual account:
  //    that payment carries Paystack's own reference (not ours), so match the
  //    oldest pending job for this customer with the same amount.
  if (!job && data.customer && data.customer.customer_code) {
    const amountNaira = Math.round(amountKobo / 100);
    job = await ContactInquiry.findOne({
      'payment.customerCode': data.customer.customer_code,
      'payment.status': 'pending',
      'payment.amount': amountNaira,
    }).sort({ 'payment.requestedAt': 1 });
  }

  if (!job) {
    // Path 2 matches on the exact amount, so a short transfer to a virtual
    // account lands here rather than under-paying a job. Recorded for a
    // person, with what arrived.
    logger.warn(
      `Webhook: no matching job for reference ${reference}`
      + ` (₦${Math.round(amountKobo / 100)},`
      + ` customer ${data.customer && data.customer.customer_code})`,
    );
    await holdForReview(data, { code: 'UNMATCHED', reason: `No booking, order or wallet matches ${reference || 'this payment'}` });
    return 'review:unmatched';
  }

  const due = walletEngine.nairaToKobo(Number(job.payment && job.payment.amount) || 0);
  const gatewayReference = String(data.reference || data.id || '');
  const forJob = { client: job.client || null, purpose: 'job', target: job.trackingCode, expectedKobo: due };

  if (job.payment && job.payment.status === 'paid') {
    // The same payment again (a replay): nothing to do.
    if (String(job.payment.gatewayReference || '') === gatewayReference) return 'job:already_paid_by_this';
    /* A SECOND PAYMENT for a booking already paid (by EBUPAY, a transfer, or
       another card checkout). It used to be dropped here without a trace. */
    logger.error(`Webhook: job ${job.trackingCode} is already paid; a second payment ${gatewayReference} arrived. Held for review.`);
    await holdForReview(data, { ...forJob, code: 'PAID_ELSEWHERE', reason: `Booking ${job.trackingCode} was already paid` });
    return 'review:paid_elsewhere';
  }

  if (currency !== 'NGN') {
    await holdForReview(data, { ...forJob, code: 'WRONG_CURRENCY', reason: `Payment for ${job.trackingCode} arrived in ${currency}` });
    return 'review:wrong_currency';
  }

  if (job.stage === 'cancelled' || job.status === 'cancelled') {
    /* Paid after it was cancelled: nobody did the work, so the booking is not
       marked paid and the money is held for a person. */
    await holdForReview(data, { ...forJob, code: 'TARGET_NOT_PAYABLE', reason: `Booking ${job.trackingCode} was cancelled` });
    return 'review:cancelled';
  }

  // Defence in depth on the amount. Paystack fixes the total on a checkout
  // link, so path 1 should never see less than was invoiced — but "should
  // never" is not a control, and this is the one place in the product where
  // being wrong costs EBUTECH real money. Only a shortfall is refused.
  if (due > 0 && amountKobo < due) {
    logger.error(
      `Webhook: UNDERPAYMENT on ${job.trackingCode}, invoiced ₦${due / 100}, `
      + `received ₦${Math.round(amountKobo / 100)} (ref ${reference}). Left unpaid; held for review.`,
    );
    await holdForReview(data, { ...forJob, code: 'UNDERPAID', reason: `Short payment for ${job.trackingCode}` });
    return 'review:underpaid';
  }

  const settled = await settleJobAsPaid(job, { channel: data.channel, gatewayReference, req });
  if (settled && settled.settledNow === false
    && String((settled.payment && settled.payment.gatewayReference) || '') !== gatewayReference) {
    // Lost the race to another rail between the read and the claim.
    await holdForReview(data, { ...forJob, code: 'PAID_ELSEWHERE', reason: `Booking ${job.trackingCode} was paid another way at the same moment` });
    return 'review:paid_elsewhere_race';
  }
  /* An overpaid checkout still settles the booking (the client is not left
     stuck), and the EXCESS is held for a person instead of vanishing. */
  if (due > 0 && amountKobo > due) {
    await holdForReview(data, { ...forJob, appliedKobo: due, code: 'OVERPAID', reason: `Paid ₦${amountKobo / 100} for a ₦${due / 100} booking` });
    return 'job:settled_with_excess_held';
  }
  return 'job:settled';
}

exports.routeChargeSuccess = routeChargeSuccess;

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
  /* `settledNow` says whether THIS call settled the job. A caller that has
     already taken money another way (EBUPAY, a transfer) needs to know that
     the job was paid by somebody else in the meantime, so the second payment
     is not silently absorbed (walletController.payJob gives it back;
     utils/payments/settle.js holds it for review). */
  if (job.payment && job.payment.status === 'paid') {
    job.settledNow = false;
    return job; // idempotent
  }

  const paidAt = new Date();
  const ym = String(paidAt.getFullYear()).slice(2) + String(paidAt.getMonth() + 1).padStart(2, '0');
  const tail = String(job.trackingCode || '').replace(/^EBU-/, '') ||
    String(job._id).slice(-6).toUpperCase();
  // Issue the receipt number once, at the moment payment is confirmed, so it
  // is stable for the client's records and any later dispute.
  const receiptNumber = (job.payment && job.payment.receiptNumber) || `EBR-${ym}-${tail}`;

  /* THE CLAIM. One conditional update: whichever of the card webhook, EBUPAY
     and a transfer gets here first settles the job, and every other caller
     matches nothing. It replaced a read, a check and a save, which let two
     rails settling at the same moment BOTH win: two receipts, the worker's
     count moved twice, and the second payment absorbed without a trace. */
  const claim = await ContactInquiry.updateOne(
    { _id: job._id, 'payment.status': { $ne: 'paid' } },
    {
      $set: {
        'payment.status': 'paid',
        'payment.paidAt': paidAt,
        'payment.channel': channel,
        'payment.gatewayReference': String(gatewayReference || ''),
        'payment.receiptNumber': receiptNumber,
        stage: 'paid',
        'stageTimes.paidAt': paidAt,
      },
    },
  );
  if (!claim || !(claim.modifiedCount || claim.nModified)) {
    const now = await ContactInquiry.findById(job._id);
    const settledBy = now && now.payment ? now.payment.gatewayReference : null;
    logger.info(`Settle: job ${job.trackingCode} was already paid (by ${settledBy || 'unknown'}); not settling again`);
    const out = now || job;
    out.settledNow = false;
    return out;
  }

  // The same values on the document the caller holds.
  job.payment = job.payment || {};
  job.payment.status = 'paid';
  job.payment.paidAt = paidAt;
  job.payment.channel = channel;
  job.payment.gatewayReference = String(gatewayReference || '');
  job.payment.receiptNumber = receiptNumber;
  job.stage = 'paid';
  job.stageTimes = job.stageTimes || {};
  job.stageTimes.paidAt = paidAt;
  job.settledNow = true;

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
  const trackUrl = trackUrlFor(job.trackingCode, req);
  notifyClientEventInBackground('receipt', {
    booking: job,
    /* A RECEIPT SAYS WHAT WAS PAID FOR: the booking, the service, who did
       it, when. It was the amount alone, which is not a record anybody can
       file. */
    mail: {
      name: job.name, email: job.email, amount: job.payment.amount, trackUrl,
      code: job.trackingCode,
      serviceName: (job.specificService && job.specificService.name) || (job.serviceCategory && job.serviceCategory.name) || null,
      workerName: (job.assignedWorker && job.assignedWorker.name) || null,
      paidAt: job.payment.paidAt || new Date(),
    },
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
    body: 'Payment confirmed, thank you. Tap to rate your professional.',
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
    if ((await paymentMode()).mode === 'none') {
      return next(new AppError('There is no way to take payment yet: set the Paystack keys, or switch Paystack off and add the company account.', 400));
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
exports.createJobCheckout = createJobCheckout;
/* The ONE way a job becomes paid, whichever rail the money came down. EBUPAY
   calls it after debiting a balance; the webhook calls it after Paystack
   confirms a card or a transfer. Anything else that ever settles a job must
   call this and not reimplement it. */
exports.settleJobAsPaid = settleJobAsPaid;
