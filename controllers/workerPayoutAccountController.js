// controllers/workerPayoutAccountController.js
// Where an approved worker's money lands.
//
// ── Why this is not on the application form ─────────────────────────────────
// Bank details are collected AFTER a worker is approved, has a worker number
// and can sign in — never from an applicant. Most applicants are not hired;
// holding the bank details of people we have no relationship with is a
// standing liability bought for nothing.
//
// ── The three things that make this safe ────────────────────────────────────
//
// 1. THE BANK CONFIRMS THE NAME, NOT THE WORKER. A ten-digit NUBAN with one
//    transposed digit is a valid account belonging to a stranger, and a
//    transfer to it is gone. So the account is resolved with Paystack first,
//    the worker is shown the real account holder's name, and only then does
//    anything get saved. What we store as `accountName` is the BANK's answer.
//
// 2. A CHANGE COSTS THE PIN. Changing where money goes is the single most
//    valuable thing an attacker in a worker's session can do. Re-entering the
//    PIN means a stolen session alone is not enough.
//
// 3. A CHANGE STARTS A 48-HOUR HOLD, and this is the one that actually saves
//    the money. Payout runs skip a worker whose details changed inside the
//    window, and the worker is told by email AND SMS the moment it happens —
//    channels an attacker holding a session does not control. Even a fully
//    compromised account gives the worker two days to notice and call.
//
// ── What is deliberately NOT here ───────────────────────────────────────────
// No BVN (Paystack does not need one to pay a NUBAN account, so collecting it
// would be liability for nothing), and no amounts of any kind — this screen is
// about WHERE money goes, never how much or how it is worked out. Standing
// rule 3: NGN internals never reach a worker.

'use strict';

const Worker = require('../models/Worker');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const fieldCrypto = require('../utils/fieldCrypto');
const {
  paystackEnabled, listBanks, resolveAccount, createTransferRecipient,
} = require('../utils/paystack');
const { sendPayoutAccountChangedEmail, emailEnabled } = require('../utils/email');
const { pinGuard } = require('./workerAuthController');
const { sendSms } = require('../utils/sms');

/* 48 hours. Long enough that a worker who is asleep, on a job, or out of
   signal still sees the warning before a payout could move; short enough that
   someone who genuinely changed banks is not left waiting a week for their
   money. */
const CHANGE_HOLD_MS = 48 * 60 * 60 * 1000;

const NUBAN_RE = /^\d{10}$/;

/**
 * Is the name on the bank account plausibly this worker?
 *
 * Deliberately loose. Nigerian bank records reorder names, drop or add middle
 * names, and spell them differently from the way someone writes their name on
 * a form — "OKONKWO CHIDI EMEKA" against "Chidi Okonkwo" is the same person.
 * Two shared name parts is enough to call it a match.
 *
 * A NON-match does not block anything: paying into a spouse's or a parent's
 * account is common and entirely legitimate here. It routes to a human.
 */
function namesLookAlike(bankName, workerName) {
  const parts = (s) => String(s || '')
    .toUpperCase().replace(/[^A-Z\s]/g, ' ').split(/\s+/).filter((w) => w.length > 2);
  const a = parts(bankName);
  const b = parts(workerName);
  if (!a.length || !b.length) return false;
  const shared = a.filter((w) => b.indexOf(w) !== -1);
  return shared.length >= Math.min(2, Math.min(a.length, b.length));
}

/**
 * Turn a Paystack resolve failure into the right thing to say.
 *
 * These used to collapse into one message — "we could not find that account,
 * check the number and the bank" — and that is actively harmful when the fault
 * is ours: a worker whose account number is perfectly correct re-types it ten
 * times, concludes the app is broken, and gives up on getting paid. Whose
 * problem it is determines what we say and, just as importantly, what gets
 * logged loudly enough for somebody to fix it.
 *
 * The distinction that matters most in practice: `GET /bank` (the bank list)
 * works on any valid Paystack key, including a test key and an unactivated
 * business. `GET /bank/resolve` does NOT — it needs the business activated.
 * So a payout screen where the bank dropdown fills in but every account check
 * fails is the signature of an unactivated or test Paystack account, and it
 * should read as our problem on screen, not the worker's.
 */
function resolveFailureError(e, workerNumber, ip) {
  const status = e && e.status;
  const psMsg = String((e && e.paystackMessage) || e.message || '');
  const tag = `worker ${workerNumber} [${ip}]`;

  // Ours: the key is rejected, or the business is not allowed to do this.
  if (status === 401 || status === 403) {
    logger.error(
      `PAYSTACK CANNOT RESOLVE ACCOUNTS, ${status}: "${psMsg}". `
      + 'The bank list works on any key but /bank/resolve needs an ACTIVATED live '
      + 'business. No worker can add a payout account until this is fixed. '
      + 'Run: node scripts/check-payout-paystack.js'
    );
    return new AppError(
      'We cannot check bank accounts at the moment. This is a problem on our side, '
      + 'not with your account number. Our team has been alerted. Please try again later.', 503
    );
  }

  // Ours: we are calling Paystack too fast, or they are rate-limiting us.
  if (status === 429) {
    logger.error(`Paystack rate-limited account resolution, ${tag}: "${psMsg}"`);
    return new AppError(
      'Too many account checks right now. Please wait a minute and try again.', 429
    );
  }

  // Theirs, or transient: Paystack is down, or the request timed out.
  if (!status || status >= 500 || /abort|timeout|fetch failed|network/i.test(psMsg)) {
    logger.error(`Paystack unreachable during account resolve, ${tag}: "${psMsg}"`);
    return new AppError(
      'We could not reach the bank checking service. Please try again in a moment.', 503
    );
  }

  // The worker's to fix: wrong number, wrong bank, or a genuinely unknown
  // account. This is the ONLY case where it is right to point at their input.
  logger.warn(`Account resolve rejected, ${tag}: ${status} "${psMsg}"`);
  return new AppError(
    'We could not find that account. Check the number and that you picked the right bank.', 422
  );
}

/** The worker-safe view. Never carries the account number or recipient code. */
function payoutView(worker) {
  const p = worker.payout || {};
  const holdUntil = p.holdUntil && p.holdUntil > new Date() ? p.holdUntil : null;
  return {
    status: p.status || 'not_started',
    country: p.country || 'NG',
    method: p.method || 'bank_transfer_ng',
    bankName: p.bankName || null,
    accountLast4: p.accountLast4 || null,
    accountName: p.accountName || null,
    // The worker is told a hold is on and when it lifts — being paid late
    // without knowing why is worse than the delay itself.
    holdUntil,
    verifiedAt: p.verifiedAt || null,
    updatedAt: p.updatedAtByWorker || null,
    // So the UI can render the right screen without inferring it.
    isSetUp: Boolean(p.accountLast4),
  };
}

/**
 * GET /api/worker/payout  (protectWorker)
 */
exports.getPayoutAccount = async (req, res, next) => {
  try {
    res.status(200).json({
      status: 'success',
      data: { payout: payoutView(req.worker), paystackReady: paystackEnabled() },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/worker/payout/banks  (protectWorker)
 * The list the worker picks from. Nobody types a bank name — a typo there is
 * a failed transfer nobody can explain.
 */
exports.getBanks = async (req, res, next) => {
  try {
    if (!paystackEnabled()) {
      return next(new AppError('Payout setup is not available yet. Please try again later.', 503));
    }
    const banks = await listBanks({ country: 'nigeria' });
    res.status(200).json({ status: 'success', results: banks.length, data: banks });
  } catch (err) {
    logger.error(`Bank list failed: ${err.message}`);
    next(new AppError('We could not load the list of banks. Please try again in a moment.', 502));
  }
};

/**
 * POST /api/worker/payout/resolve  (protectWorker)
 * Body: { bankCode, accountNumber }
 *
 * Asks the bank who owns the account. Saves nothing — this is the step where
 * the worker gets to look at the name and say "yes, that is me" BEFORE any
 * money is ever pointed at it.
 */
exports.resolvePayoutAccount = async (req, res, next) => {
  try {
    if (!paystackEnabled()) {
      return next(new AppError('Payout setup is not available yet. Please try again later.', 503));
    }
    const accountNumber = String(req.body.accountNumber || '').replace(/\s/g, '');
    const bankCode = String(req.body.bankCode || '').trim();

    if (!NUBAN_RE.test(accountNumber)) {
      return next(new AppError('A Nigerian account number is 10 digits. Please check and try again.', 422));
    }
    if (!bankCode) return next(new AppError('Please choose your bank.', 422));

    let resolved;
    try {
      resolved = await resolveAccount({ accountNumber, bankCode });
    } catch (e) {
      return next(resolveFailureError(e, req.worker.workerNumber, req.ip));
    }

    const accountName = String(resolved.account_name || '').trim();
    res.status(200).json({
      status: 'success',
      data: {
        accountName,
        // Shown as a gentle heads-up, never as a refusal.
        matchesYou: namesLookAlike(accountName, req.worker.fullName),
      },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/worker/payout  (protectWorker)
 * Body: { bankCode, bankName, accountNumber, pin }
 *
 * Saves the account. Re-resolves rather than trusting the name the browser
 * sends back: the resolve step above proved the account to the WORKER, and
 * this one proves it to the server. A client that has been tampered with must
 * not be able to attach any name it likes to an account number.
 */
exports.setPayoutAccount = async (req, res, next) => {
  try {
    if (!paystackEnabled()) {
      return next(new AppError('Payout setup is not available yet. Please try again later.', 503));
    }

    const accountNumber = String(req.body.accountNumber || '').replace(/\s/g, '');
    const bankCode = String(req.body.bankCode || '').trim();
    const pin = typeof req.body.pin === 'string' ? req.body.pin : '';

    if (!NUBAN_RE.test(accountNumber)) {
      return next(new AppError('A Nigerian account number is 10 digits. Please check and try again.', 422));
    }
    if (!bankCode) return next(new AppError('Please choose your bank.', 422));
    if (!pin) return next(new AppError('Enter your PIN to confirm this change.', 422));

    /* The PIN. Changing where money goes is the most valuable thing an
       attacker in a stolen session can do, so a session alone is not enough
       to do it. Loaded explicitly because pinHash is select:false. */
    const worker = await Worker.findById(req.worker._id)
      .select('+pinHash +pinAttempts +pinLockedUntil +payout.accountNumberEncrypted +payout.history');
    if (!worker) return next(new AppError('Your account could not be found.', 404));
    /* THE SAME LOCKOUT AS SIGNING IN. A wrong PIN here used to cost nothing
       but the route's per-address limit, so somebody in a stolen session could
       guess the PIN on this form for as long as they liked. Locked, they are
       told so without the PIN being checked at all. */
    const wn = String(worker.workerNumber || '').toUpperCase();
    const lockedMs = pinGuard.lockedForMs(wn, worker);
    if (lockedMs > 0) {
      const mins = Math.max(1, Math.ceil(lockedMs / 60000));
      return res.status(429).json({
        status: 'fail',
        code: 'PIN_LOCKED',
        message: `Too many wrong PINs. Please try again in ${mins} minute${mins === 1 ? '' : 's'}.`,
      });
    }
    if (!(await worker.correctPin(pin))) {
      pinGuard.noteFailure(wn, worker);
      await worker.save({ validateBeforeSave: false });
      logger.warn(`Payout account change refused, wrong PIN for ${worker.workerNumber} [${req.ip}]`);
      /* 403 AND A CODE, NEVER A BARE 401. Both clients treat a 401 on an
         authenticated request as "your session is gone" and sign the worker
         out, so this line used to throw a worker out of the app for mistyping
         their own PIN while pointing their earnings at a bank account. It is
         the same bug the client wallet had (see setPin in walletController),
         fixed the same way: a wrong PIN is a REFUSED ACTION by somebody who is
         signed in, which is 403, and the code lets a client tell the two apart
         even if a proxy rewrites the status. */
      return res.status(403).json({
        status: 'fail',
        code: 'PIN_WRONG',
        message: 'That PIN is not correct.',
      });
    }

    pinGuard.clearFailures(wn, worker);

    // Resolve again, server-side. The browser's answer is not evidence.
    let resolved;
    try {
      resolved = await resolveAccount({ accountNumber, bankCode });
    } catch (e) {
      return next(resolveFailureError(e, worker.workerNumber, req.ip));
    }
    const accountName = String(resolved.account_name || '').trim();
    if (!accountName) {
      return next(new AppError('Your bank did not return a name for that account. Please try again.', 422));
    }

    const banks = await listBanks({ country: 'nigeria' }).catch(() => []);
    const bank = banks.find((b) => b.code === bankCode);
    const bankName = bank ? bank.name : String(req.body.bankName || '').trim().slice(0, 120);

    /* Register the details with Paystack and keep only the token. After this
       a transfer never needs the plaintext account number, which is why the
       plaintext can be encrypted and left alone. */
    let recipientCode = null;
    try {
      const recipient = await createTransferRecipient({ name: accountName, accountNumber, bankCode });
      recipientCode = recipient && recipient.recipient_code;
    } catch (e) {
      logger.error(`Transfer recipient failed for ${worker.workerNumber}: ${e.message}`);
      return next(new AppError('We could not save that account with our payment provider. Please try again.', 502));
    }

    const previous = worker.payout && worker.payout.accountLast4;
    const isChange = Boolean(previous);
    const matches = namesLookAlike(accountName, worker.fullName);
    const now = new Date();

    worker.payout = worker.payout || {};
    worker.payout.country = 'NG';
    worker.payout.method = 'bank_transfer_ng';
    worker.payout.bankName = bankName;
    worker.payout.bankCode = bankCode;
    worker.payout.accountLast4 = accountNumber.slice(-4);
    worker.payout.accountNumberEncrypted = fieldCrypto.encrypt(accountNumber);
    worker.payout.accountName = accountName;
    worker.payout.nameMatchesWorker = matches;
    worker.payout.recipientCode = recipientCode;
    worker.payout.updatedAtByWorker = now;

    /* A name that does not look like the worker goes to a human rather than
       straight to verified. It is often innocent — a spouse's account, a
       parent's — and it is also exactly what a diverted payout looks like, so
       it is not a judgement this code should be making on its own. */
    worker.payout.status = matches ? 'verified' : 'pending_review';
    worker.payout.verifiedAt = matches ? now : undefined;

    /* The hold. Every save starts one, including the first: a payout run must
       never be able to fire at an account that was set up minutes ago and not
       yet noticed by its owner. */
    worker.payout.holdUntil = new Date(now.getTime() + CHANGE_HOLD_MS);

    worker.payout.history = worker.payout.history || [];
    worker.payout.history.push({
      at: now,
      action: isChange ? 'changed' : 'set',
      by: 'worker',
      bankName,
      accountLast4: accountNumber.slice(-4),
      ip: req.ip,
      note: matches ? 'Bank name matched the worker' : 'Bank name did NOT match the worker, needs review',
    });

    await worker.save({ validateBeforeSave: false });

    logger.info(
      `Payout account ${isChange ? 'CHANGED' : 'set'} for ${worker.workerNumber}, `
      + `${bankName} ****${accountNumber.slice(-4)}, ${matches ? 'name matched' : 'NAME MISMATCH'} [${req.ip}]`
    );

    /* Tell the worker, out of band, on both channels. This is the point of the
       whole hold: someone sitting in a stolen session cannot stop this landing
       in the real worker's inbox and on their phone. Best-effort by rule 6 — a
       failed notice must never undo a change the worker really made. */
    const when = worker.payout.holdUntil;
    if (emailEnabled()) {
      sendPayoutAccountChangedEmail({
        name: worker.fullName, email: worker.email,
        bankName, last4: accountNumber.slice(-4), isChange, holdUntil: when,
      }).catch((e) => logger.error(`Payout-change email failed: ${e.message}`));
    }
    sendSms(
      worker.phone,
      `EBUTECH: the bank account for your payouts was ${isChange ? 'changed' : 'set'} to `
      + `${bankName} ****${accountNumber.slice(-4)}. If this was not you, contact EBUTECH now.`
    ).catch((e) => logger.error(`Payout-change SMS failed: ${e.message}`));

    res.status(200).json({
      status: 'success',
      message: isChange
        ? 'Your payout account has been updated.'
        : 'Your payout account is set up.',
      data: { payout: payoutView(worker) },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /api/admin/workers/:id/payout  (admin)
 * Body: { action: 'approve' | 'reject' | 'release', note }
 *
 * The other end of the two gates above. Without this, an account whose name
 * did not match sits in `pending_review` for ever and the worker is simply
 * never paid — a safety mechanism with no way out is an outage.
 *
 *   approve  the name was checked against something (a call, an ID) and it is
 *            genuinely their account, or a family one they are entitled to use
 *   reject   it is not, and no payout may go there
 *   release  lift the 48-hour hold early, once the change is confirmed with
 *            the worker directly. Main admin only: this is the one action that
 *            removes the window protecting a redirected account.
 */
exports.adminSetPayoutStatus = async (req, res, next) => {
  try {
    const action = String(req.body.action || '').trim();
    if (['approve', 'reject', 'release'].indexOf(action) === -1) {
      return next(new AppError('Unknown payout action.', 422));
    }
    if (action === 'release' && req.admin.role !== 'admin') {
      return next(new AppError('Only a main administrator can release a payout hold.', 403));
    }

    const worker = await Worker.findById(req.params.id).select('+payout.history');
    if (!worker) return next(new AppError('Worker not found.', 404));
    if (!worker.payout || !worker.payout.accountLast4) {
      return next(new AppError('This worker has not set up a payout account.', 422));
    }

    const now = new Date();
    if (action === 'approve') {
      worker.payout.status = 'verified';
      worker.payout.verifiedAt = now;
    } else if (action === 'reject') {
      worker.payout.status = 'rejected';
      worker.payout.verifiedAt = undefined;
    } else {
      worker.payout.holdUntil = undefined;
      if (worker.payout.status === 'on_hold') worker.payout.status = 'verified';
    }

    worker.payout.history = worker.payout.history || [];
    worker.payout.history.push({
      at: now,
      action: action === 'release' ? 'released' : (action === 'approve' ? 'verified' : 'rejected'),
      by: req.admin.email,
      bankName: worker.payout.bankName,
      accountLast4: worker.payout.accountLast4,
      ip: req.ip,
      note: String(req.body.note || '').slice(0, 500),
    });
    await worker.save({ validateBeforeSave: false });

    logger.info(`Payout account ${action} for ${worker.workerNumber} by ${req.admin.email} [${req.ip}]`);
    res.status(200).json({ status: 'success', data: { payout: payoutView(worker) } });
  } catch (err) {
    next(err);
  }
};

/**
 * Is this worker payable right now? Used by the payout run.
 *
 * Exported from here rather than written inline in the payout controller so
 * there is exactly ONE definition of "payable" — two copies drifting apart is
 * how money reaches an account that was supposed to be held.
 */
exports.payoutBlockReason = (worker) => {
  const p = (worker && worker.payout) || {};
  if (!p.accountLast4) return 'no payout account set up';
  if (p.status === 'rejected') return 'payout account rejected';
  if (p.status === 'on_hold') return 'payout account on hold';
  if (p.status === 'pending_review') return 'payout account awaiting review';
  if (p.holdUntil && new Date(p.holdUntil) > new Date()) {
    return 'payout account changed in the last 48 hours';
  }
  return null;
};

exports.CHANGE_HOLD_MS = CHANGE_HOLD_MS;
exports.namesLookAlike = namesLookAlike;
exports.payoutView = payoutView;
