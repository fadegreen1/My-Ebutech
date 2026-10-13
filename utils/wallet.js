// utils/wallet.js — the EBUPAY money engine.
//
// EVERY MOVEMENT OF EBUPAY MONEY GOES THROUGH credit() OR debit(). Nothing
// else in this codebase may touch `Wallet.balanceKobo`. If you find yourself
// writing `$inc: { balanceKobo: ... }` anywhere else, that is the bug.
//
// ══ THE FOUR FAILSAFES ═════════════════════════════════════════════════════
//
// 1. THE BALANCE MOVES ONLY UNDER A CONDITION, AND ONLY ATOMICALLY.
//    A debit is one findOneAndUpdate with `balanceKobo: { $gte: amount }` in
//    the FILTER. MongoDB applies filter and update as a single atomic document
//    operation, so two payments racing on one balance cannot both pass. The
//    naive version —
//        const w = await Wallet.findById(id);
//        if (w.balanceKobo >= amount) { w.balanceKobo -= amount; await w.save(); }
//    — is the bug in the brief: two requests read 2,000, both see "enough" for
//    a 1,500 job, both write, and EBUTECH has paid 3,000 out of 2,000. There is
//    no read-then-write anywhere in this file.
//
// 2. EVERY MOVEMENT CLAIMS A REFERENCE FIRST.
//    The ledger entry is written BEFORE the balance moves, and `reference` is
//    uniquely indexed. A replayed Paystack webhook, a double-tapped Pay button
//    and two phones paying one job all lose that race and return the movement
//    that already happened. Idempotency is enforced by the database, not by the
//    caller remembering to be careful.
//
// 3. THE AMOUNT IS NEVER THE CLIENT'S TO DECIDE.
//    payJobFromWallet() recomputes the total from the job. A request body may
//    say what it likes; it is not read.
//
// 4. A DEBIT THAT DOES NOT RESULT IN A SETTLED JOB IS GIVEN BACK.
//    There is no transaction spanning the wallet and the job (Atlas has replica
//    sets, a local single node does not, and correctness must not depend on
//    which). So the debit is compensated instead: if settling the job throws
//    after the money moved, reverse() credits it straight back under
//    `REV:<code>` and the client is whole. The reverse is itself idempotent.
//
// ══ AND THE THING THAT CATCHES WHAT THE FOUR MISS ══════════════════════════
//
// `balanceKobo` is a CACHE. The ledger is the truth. deriveBalanceKobo() sums
// the posted entries, and scripts/check-wallet.js fails on any drift between
// the two — which is how you find out about a bug that got past all of the
// above, rather than finding out from a client.

'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const Wallet = require('../models/Wallet');
const WalletEntry = require('../models/WalletEntry');
const logger = require('./logger');
const { withTxn } = require('./payments/txn');

/* ── Amounts ──────────────────────────────────────────────────────────────
 *
 * A CEILING, and it is not paranoia. Every guard below is about a number
 * arriving wrong: a naira figure passed where kobo was expected is 100× too
 * small and merely annoying, but kobo passed where naira was expected is 100×
 * too large and, on a credit, invents money. ₦10,000,000 is far above any
 * plausible EBUTECH job and far below anything that could be a units mistake.
 */
const MAX_KOBO = 10_000_000 * 100;
const MIN_TOPUP_KOBO = 100 * 100;      // ₦100 — below this the fees dominate

/** Throw unless `n` is a whole, positive, plausible number of kobo. */
function assertAmount(n, what = 'amount') {
  if (!Number.isSafeInteger(n)) {
    throw Object.assign(new Error(`${what} must be a whole number of kobo`), { code: 'BAD_AMOUNT' });
  }
  if (n <= 0) {
    throw Object.assign(new Error(`${what} must be greater than zero`), { code: 'BAD_AMOUNT' });
  }
  if (n > MAX_KOBO) {
    throw Object.assign(new Error(`${what} is implausibly large`), { code: 'BAD_AMOUNT' });
  }
  return n;
}

const nairaToKobo = (naira) => Math.round(Number(naira) * 100);
const koboToNaira = (kobo) => Math.round(Number(kobo)) / 100;

/* ── The wallet ───────────────────────────────────────────────────────────── */

/**
 * The client's wallet, created on first sight.
 *
 * `upsert` with `$setOnInsert`, not find-then-create: two requests arriving
 * together (the app opening EBUPAY while the website polls) would otherwise
 * both find nothing and both insert, and the unique index on `client` would
 * turn one of them into a 500 on a screen that should just work.
 */
async function getOrCreateWallet(clientId) {
  if (!clientId) throw Object.assign(new Error('No client'), { code: 'NO_CLIENT' });
  const id = new mongoose.Types.ObjectId(String(clientId));
  await Wallet.updateOne(
    { client: id },
    { $setOnInsert: { client: id, balanceKobo: 0, currency: 'NGN', status: 'active' } },
    { upsert: true },
  ).catch((e) => {
    // A racing upsert can still collide on the unique index; the wallet exists
    // either way, which is all the caller wanted.
    if (e && e.code !== 11000) throw e;
  });
  return Wallet.findOne({ client: id });
}

/* ── The two movements ────────────────────────────────────────────────────── */

/** True when a Mongo error is "that unique key already exists". */
const isDuplicate = (e) => Boolean(e && (e.code === 11000 || e.code === 11001));

/**
 * CREDIT — money into the wallet.
 *
 * Idempotent on `reference`. No balance condition: a credit cannot overdraw
 * anything, and a FROZEN wallet still accepts credits deliberately — refusing
 * one would mean money the client has already transferred lands nowhere.
 *
 * @returns {{ entry, wallet, duplicate: boolean }}
 */
async function creditLegacy({
  walletId, clientId, amountKobo, reference, kind = 'topup',
  jobCode, channel, note, gatewayReference, source, paymentAttempt, reversalOf,
}) {
  assertAmount(amountKobo, 'credit');
  if (!reference) throw Object.assign(new Error('A credit needs a reference'), { code: 'NO_REFERENCE' });

  // 1. CLAIM THE REFERENCE. A replay loses here and never reaches the balance.
  let entry;
  try {
    entry = await WalletEntry.create({
      wallet: walletId, client: clientId, kind,
      amountKobo: Math.abs(amountKobo),
      reference, jobCode, channel, note, gatewayReference,
      currency: 'NGN', source: source || null, paymentAttempt: paymentAttempt || null,
      reversalOf: reversalOf || null,
      status: 'pending',
    });
  } catch (e) {
    if (isDuplicate(e)) {
      return duplicateCredit({ walletId, clientId, amountKobo, reference, kind });
    }
    throw e;
  }

  // 2. MOVE THE MONEY.
  const wallet = await Wallet.findOneAndUpdate(
    { _id: walletId },
    {
      $inc: {
        balanceKobo: Math.abs(amountKobo),
        ...(kind === 'topup' ? { lifetimeFundedKobo: Math.abs(amountKobo) } : {}),
      },
    },
    { new: true },
  );

  if (!wallet) {
    // The wallet vanished between the two steps, which should be impossible.
    // The entry stays `pending` and check-wallet.js reports it rather than the
    // money silently becoming a posted credit against nothing.
    await WalletEntry.updateOne(
      { _id: entry._id },
      { $set: { status: 'failed', failureReason: 'wallet_missing' } },
    );
    throw Object.assign(new Error('Wallet not found'), { code: 'NO_WALLET' });
  }

  // 3. POST IT.
  await WalletEntry.updateOne(
    { _id: entry._id },
    { $set: { status: 'posted', balanceAfterKobo: wallet.balanceKobo, postedAt: new Date() } },
  );

  logger.info(
    `EBUPAY credit ₦${koboToNaira(amountKobo)} (${kind}) → wallet ${walletId} `
    + `[${reference}] balance ₦${koboToNaira(wallet.balanceKobo)}`,
  );
  return { entry, wallet, duplicate: false };
}

/**
 * DEBIT — money out of the wallet.
 *
 * THE ONE THAT MATTERS. Idempotent on `reference`, atomic on the balance, and
 * conditional: the `$gte` lives in the FILTER, so the update either finds a
 * wallet with enough in it and decrements in the same breath, or matches
 * nothing and no money moves. There is no window between the check and the
 * decrement because there is no check — the filter IS the check.
 *
 * @returns {{ ok, entry, wallet, duplicate, reason }}
 *   ok:false with reason 'insufficient_funds' | 'frozen' is a NORMAL outcome,
 *   not an exception: a client trying to spend more than they have is a thing
 *   that happens, and the caller renders it. Exceptions are for bugs.
 */
async function debitLegacy({
  walletId, clientId, amountKobo, reference, kind = 'payment',
  jobCode, channel = 'ebupay', note, source, paymentAttempt,
}) {
  assertAmount(amountKobo, 'debit');
  if (!reference) throw Object.assign(new Error('A debit needs a reference'), { code: 'NO_REFERENCE' });

  // 1. CLAIM THE REFERENCE. `JOB:<code>` means one job can be debited ONCE, for
  //    all time — a double-tapped Pay button, or two phones on one account,
  //    both arrive here and the second is told what the first did.
  let entry;
  try {
    entry = await WalletEntry.create({
      wallet: walletId, client: clientId, kind,
      amountKobo: -Math.abs(amountKobo),
      reference, jobCode, channel, note,
      currency: 'NGN', source: source || 'ebupay', paymentAttempt: paymentAttempt || null,
      status: 'pending',
    });
  } catch (e) {
    if (isDuplicate(e)) {
      return duplicateDebit({ walletId, clientId, amountKobo, reference, kind });
    }
    throw e;
  }

  // 2. MOVE THE MONEY — conditionally, atomically, once.
  const wallet = await Wallet.findOneAndUpdate(
    {
      _id: walletId,
      status: 'active',
      balanceKobo: { $gte: Math.abs(amountKobo) },
    },
    {
      $inc: {
        balanceKobo: -Math.abs(amountKobo),
        ...(kind === 'payment' ? { lifetimeSpentKobo: Math.abs(amountKobo) } : {}),
      },
    },
    { new: true },
  );

  if (!wallet) {
    /* NOTHING MOVED. Work out which of the two reasons it was, for the
       client's sake — "you do not have enough" and "this wallet is on hold"
       are different sentences and only one of them is fixable by topping up. */
    const current = await Wallet.findById(walletId);
    const reason = !current ? 'wallet_missing'
      : current.status !== 'active' ? 'frozen'
        : 'insufficient_funds';

    /* AND IT GIVES THE REFERENCE BACK.
     *
     * This is the difference between a refusal and a life sentence. `JOB:<code>`
     * is the idempotency key, and a failed attempt used to keep it — so a
     * client whose balance was ₦500 short, or whose other phone spent the money
     * a second earlier, could top up, tap Pay, and be refused for ever. The
     * second attempt found the reference taken, returned `ok: false`, and the
     * controller answered "you need ₦0 more in EBUPAY". That job was then
     * unpayable from the balance by any means, permanently, and nothing on any
     * screen could explain why.
     *
     * The claim only has to survive for the movement it guards. Nothing moved
     * here, so the row is stamped with a reference of its own — unique because
     * it carries the entry id — and `JOB:<code>` is free for a real attempt.
     * The failed row STAYS in the ledger, because a client who tried to pay and
     * could not is something support has to be able to see; the wallet screen
     * already renders it struck through as "Payment refused".
     *
     * WHAT THIS DOES NOT RELEASE: a `pending` entry. A double-tapped Pay button
     * leaves the first attempt pending while it is in flight, and the second
     * must lose that race — releasing on failure only is what keeps both true. */
    const failedReference = `${reference}:F:${entry._id}`;
    await WalletEntry.updateOne(
      { _id: entry._id },
      { $set: { status: 'failed', failureReason: reason, reference: failedReference } },
    );

    logger.info(
      `EBUPAY debit REFUSED (${reason}) ₦${koboToNaira(amountKobo)} `
      + `wallet ${walletId} [${reference}] — reference released for a retry`,
    );
    return { ok: false, entry, wallet: current, duplicate: false, reason };
  }

  // 3. POST IT.
  await WalletEntry.updateOne(
    { _id: entry._id },
    { $set: { status: 'posted', balanceAfterKobo: wallet.balanceKobo, postedAt: new Date() } },
  );

  /* THE IMPOSSIBLE CASE, CHECKED ANYWAY. The filter cannot produce this, so if
     it ever appears the guard has been bypassed by something and the loudest
     possible log is the cheapest way to find out. */
  if (wallet.balanceKobo < 0) {
    logger.error(
      `EBUPAY: NEGATIVE BALANCE on wallet ${walletId} after ${reference} `
      + `(₦${koboToNaira(wallet.balanceKobo)}). The conditional debit was bypassed.`,
    );
  }

  logger.info(
    `EBUPAY debit ₦${koboToNaira(amountKobo)} (${kind}) ← wallet ${walletId} `
    + `[${reference}] balance ₦${koboToNaira(wallet.balanceKobo)}`,
  );
  return { ok: true, entry, wallet, duplicate: false, reason: null };
}

/* ══ THE TRANSACTIONAL PATH ═════════════════════════════════════════════════
 *
 * Where MongoDB transactions are available (Atlas, and the local check
 * database, which is a one-node replica set), a movement is ONE transaction:
 * the ledger row is written already posted, the balance moves in the same
 * breath, and either both happen or neither does. There is no `pending` row to
 * be stranded by a crash. The legacy functions above remain the path for a
 * deployment without transactions (utils/payments/txn.js says which, loudly).
 *
 * A DUPLICATE IS CHECKED, NOT TRUSTED. A replayed reference returns the
 * movement that already happened, but only if it is the SAME movement: same
 * wallet, same client, same amount, same kind, same direction, NGN. Anything
 * else is a bug or an attack wearing a used reference, and it throws
 * LEDGER_CONFLICT rather than reporting success.
 */

const sameId = (a, b) => String(a && a._id ? a._id : a) === String(b && b._id ? b._id : b);

function assertSameMovement(existing, { walletId, clientId, amountKobo, kind, sign, reference }) {
  if (!existing) return;
  const ok = sameId(existing.wallet, walletId)
    && sameId(existing.client, clientId)
    && Math.abs(Number(existing.amountKobo)) === Math.abs(Number(amountKobo))
    && existing.kind === kind
    && Math.sign(Number(existing.amountKobo)) === sign
    && (existing.currency || 'NGN') === 'NGN';
  if (!ok) {
    logger.error(`EBUPAY: LEDGER CONFLICT on ${reference}: an existing entry carries this reference `
      + 'with a different wallet, amount, kind or direction. Nothing moved.');
    throw Object.assign(new Error('Ledger conflict on a reused reference'), { code: 'LEDGER_CONFLICT', reference });
  }
}

/**
 * A reference already used for a credit: return the movement that happened,
 * after checking it is the same movement. One function for both paths, so the
 * rule exists once.
 */
async function duplicateCredit({ walletId, clientId, amountKobo, reference, kind }) {
  const existing = await WalletEntry.findOne({ reference });
  assertSameMovement(existing, { walletId, clientId, amountKobo, kind, sign: 1, reference });
  logger.info(`Wallet: credit ${reference} already applied — ignoring replay`);
  return { entry: existing, wallet: await Wallet.findById(walletId), duplicate: true };
}

/**
 * A reference already used for a debit. A previous attempt that FAILED must
 * not report success now: it is reported exactly as it went.
 */
async function duplicateDebit({ walletId, clientId, amountKobo, reference, kind }) {
  const existing = await WalletEntry.findOne({ reference });
  assertSameMovement(existing, { walletId, clientId, amountKobo, kind, sign: -1, reference });
  logger.info(`Wallet: debit ${reference} already attempted — not repeating`);
  return {
    ok: Boolean(existing && existing.status === 'posted'),
    entry: existing,
    wallet: await Wallet.findById(walletId),
    duplicate: true,
    /* A duplicate that is not posted is an attempt still IN FLIGHT — a
       double-tapped Pay button, or two phones on one account. Failed
       attempts hand their reference back, so they never block a retry. */
    reason: existing && existing.status !== 'posted' ? 'attempt_in_flight' : null,
  };
}

/** Inside a session: write the posted row and move the balance. */
async function creditInSession(args, session) {
  const {
    walletId, clientId, amountKobo, reference, kind = 'topup',
    jobCode, channel, note, gatewayReference, source, paymentAttempt, reversalOf,
  } = args;
  const now = new Date();
  const [entry] = await WalletEntry.create([{
    wallet: walletId, client: clientId, kind,
    amountKobo: Math.abs(amountKobo),
    reference, jobCode, channel, note, gatewayReference,
    currency: 'NGN', source: source || null, paymentAttempt: paymentAttempt || null,
    reversalOf: reversalOf || null,
    status: 'posted', postedAt: now,
  }], { session });
  const wallet = await Wallet.findOneAndUpdate(
    { _id: walletId },
    {
      $inc: {
        balanceKobo: Math.abs(amountKobo),
        ...(kind === 'topup' ? { lifetimeFundedKobo: Math.abs(amountKobo) } : {}),
      },
    },
    { new: true, session },
  );
  if (!wallet) throw Object.assign(new Error('Wallet not found'), { code: 'NO_WALLET' });
  await WalletEntry.updateOne({ _id: entry._id }, { $set: { balanceAfterKobo: wallet.balanceKobo } }, { session });
  entry.balanceAfterKobo = wallet.balanceKobo;
  return { entry, wallet, duplicate: false, viaTxn: true };
}

/**
 * CREDIT — money into the wallet. Idempotent on `reference`.
 *
 * Pass `session` to make the credit part of a larger transaction (a payment
 * attempt marked paid in the same breath). Then a duplicate reference ABORTS
 * that transaction with the duplicate-key error, and the caller decides
 * (utils/payments/settle.js treats a matching duplicate as already applied).
 */
async function credit(args) {
  assertAmount(args.amountKobo, 'credit');
  if (!args.reference) throw Object.assign(new Error('A credit needs a reference'), { code: 'NO_REFERENCE' });
  if (args.session) return creditInSession(args, args.session);
  try {
    const out = await withTxn((session) => (session ? creditInSession(args, session) : creditLegacy(args)));
    if (out && out.viaTxn) {
      logger.info(`EBUPAY credit ₦${koboToNaira(args.amountKobo)} (${args.kind || 'topup'}) → wallet `
        + `${args.walletId} [${args.reference}] balance ₦${koboToNaira(out.wallet.balanceKobo)}`);
    }
    return out;
  } catch (e) {
    if (!isDuplicate(e)) throw e;
    return duplicateCredit({ ...args, kind: args.kind || 'topup' });
  }
}

const REFUSED = 'DEBIT_REFUSED';

/** Inside a session: write the posted row and take the money, or refuse. */
async function debitInSession(args, session) {
  const {
    walletId, clientId, amountKobo, reference, kind = 'payment',
    jobCode, channel = 'ebupay', note, source, paymentAttempt,
  } = args;
  const now = new Date();
  const [entry] = await WalletEntry.create([{
    wallet: walletId, client: clientId, kind,
    amountKobo: -Math.abs(amountKobo),
    reference, jobCode, channel, note,
    currency: 'NGN', source: source || 'ebupay', paymentAttempt: paymentAttempt || null,
    status: 'posted', postedAt: now,
  }], { session });
  /* THE CONDITION IS THE CHECK, inside the transaction: enough money and an
     active wallet, or nothing matches and the whole transaction aborts. */
  const wallet = await Wallet.findOneAndUpdate(
    { _id: walletId, status: 'active', balanceKobo: { $gte: Math.abs(amountKobo) } },
    {
      $inc: {
        balanceKobo: -Math.abs(amountKobo),
        ...(kind === 'payment' ? { lifetimeSpentKobo: Math.abs(amountKobo) } : {}),
      },
    },
    { new: true, session },
  );
  if (!wallet) throw Object.assign(new Error('Debit refused'), { code: REFUSED });
  await WalletEntry.updateOne({ _id: entry._id }, { $set: { balanceAfterKobo: wallet.balanceKobo } }, { session });
  entry.balanceAfterKobo = wallet.balanceKobo;
  return { ok: true, entry, wallet, duplicate: false, reason: null, viaTxn: true };
}

/**
 * DEBIT — money out of the wallet. Idempotent on `reference`, and the balance
 * condition is evaluated inside the same atomic step that takes the money.
 * A refusal is a NORMAL outcome (`ok: false`), recorded as a failed row with
 * its own reference so the real reference stays free for a retry.
 */
async function debit(args) {
  assertAmount(args.amountKobo, 'debit');
  if (!args.reference) throw Object.assign(new Error('A debit needs a reference'), { code: 'NO_REFERENCE' });
  try {
    const out = await withTxn((session) => (session ? debitInSession(args, session) : debitLegacy(args)));
    if (out && out.viaTxn) {
      logger.info(`EBUPAY debit ₦${koboToNaira(args.amountKobo)} (${args.kind || 'payment'}) ← wallet `
        + `${args.walletId} [${args.reference}] balance ₦${koboToNaira(out.wallet.balanceKobo)}`);
    }
    return out;
  } catch (e) {
    if (isDuplicate(e)) {
      return duplicateDebit({ ...args, kind: args.kind || 'payment' });
    }
    if (e && e.code === REFUSED) {
      const current = await Wallet.findById(args.walletId);
      const reason = !current ? 'wallet_missing'
        : current.status !== 'active' ? 'frozen' : 'insufficient_funds';
      /* The refusal is kept in the ledger, under a reference of its own, so
         support can see the attempt and the real reference stays free. */
      const failed = await WalletEntry.create({
        wallet: args.walletId, client: args.clientId, kind: args.kind || 'payment',
        amountKobo: -Math.abs(args.amountKobo),
        reference: `${args.reference}:F:${new mongoose.Types.ObjectId()}`,
        jobCode: args.jobCode, channel: args.channel || 'ebupay', note: args.note,
        currency: 'NGN', source: args.source || 'ebupay',
        status: 'failed', failureReason: reason,
      }).catch(() => null);
      logger.info(`EBUPAY debit REFUSED (${reason}) ₦${koboToNaira(args.amountKobo)} wallet ${args.walletId} [${args.reference}]`);
      return { ok: false, entry: failed, wallet: current, duplicate: false, reason };
    }
    throw e;
  }
}

/**
 * REVERSE a posted debit — the compensating credit for failsafe 4.
 *
 * Idempotent on `REV:<original reference>`, and it refuses to reverse anything
 * that did not actually post: reversing a debit that never moved money would
 * MINT money, which is the same class of bug as letting a 2,000 balance pay a
 * 5,000 job, pointed the other way.
 */
async function reverse({ walletId, clientId, originalReference, note }) {
  const original = await WalletEntry.findOne({ reference: originalReference });
  if (!original) {
    throw Object.assign(new Error('Nothing to reverse'), { code: 'NO_ENTRY' });
  }
  if (original.status !== 'posted') {
    // Never moved, so there is nothing to give back. Saying so is the whole
    // point — silently "reversing" it would create money out of a failure.
    logger.warn(`EBUPAY: refusing to reverse ${originalReference} — it never posted`);
    return { entry: original, wallet: await Wallet.findById(walletId), duplicate: false, skipped: true };
  }
  return credit({
    walletId,
    clientId,
    amountKobo: Math.abs(original.amountKobo),
    reference: `REV:${originalReference}`,
    kind: 'reversal',
    reversalOf: originalReference,
    source: 'reversal',
    jobCode: original.jobCode,
    channel: original.channel,
    note: note || 'Payment could not be completed — returned to your balance',
  });
}

/**
 * REFUND a posted payment — and a person decides, not the system.
 *
 * THE DIFFERENCE FROM reverse(), WHICH IS THE WHOLE POINT. `reverse` is
 * automatic and mechanical: a debit posted, the job it was paying for then
 * failed to settle, so the money goes back because it never bought anything.
 * Nobody judged that; it is failsafe 4 unwinding itself.
 *
 * A REFUND IS A JUDGEMENT. The job happened, the money was correctly taken,
 * and a member of EBUTECH staff has looked at a complaint and decided the
 * client should have some or all of it back. There is deliberately no path
 * that does this on its own — not a stage change, not a cancellation, not a
 * rating. If a refund could fire without a person, "the client says the work
 * was bad" becomes a way to be paid for a job and keep the money.
 *
 * Three guards, and each one is a way money gets minted if it is missing:
 *
 *   1. The original must have POSTED. Refunding a payment that never moved
 *      creates money out of a failure.
 *   2. The amount cannot exceed the original. Otherwise a typo pays a client
 *      more than they ever spent.
 *   3. `RFD:<original reference>` is the idempotency key, so a payment can be
 *      refunded ONCE, for all time. Two admins acting on the same complaint,
 *      or one double-clicking, collapse to a single credit — the database
 *      refuses the second, exactly as it does for a replayed webhook.
 *
 * Once-only is also why this does not do partial-then-partial: a second
 * partial would need a reference that varies, and a varying reference is a
 * refund that can be issued twice. A staff member refunding less than the
 * full amount is making a final decision, and the ledger says so.
 *
 * @returns {{ ok, entry, wallet, duplicate, reason }}
 */
async function refund({
  walletId, clientId, originalReference, amountKobo, reason, adminId,
}) {
  if (!adminId) {
    throw Object.assign(new Error('A refund must record who authorised it'), { code: 'NO_ACTOR' });
  }
  const original = await WalletEntry.findOne({ reference: originalReference });
  if (!original) {
    return { ok: false, reason: 'no_such_payment' };
  }
  if (original.kind !== 'payment') {
    return { ok: false, reason: 'not_a_payment' };
  }
  if (original.status !== 'posted') {
    /* It never moved money, so there is nothing to give back. Refusing out
       loud is the point: silently "refunding" a failed attempt would credit a
       client for a payment they never made. */
    return { ok: false, reason: 'never_posted' };
  }

  const most = Math.abs(original.amountKobo);
  const give = amountKobo == null ? most : Math.round(Number(amountKobo));
  assertAmount(give, 'refund');
  if (give > most) {
    return { ok: false, reason: 'exceeds_original', mostKobo: most };
  }

  const result = await credit({
    walletId,
    clientId,
    amountKobo: give,
    reference: `RFD:${originalReference}`,
    kind: 'refund',
    reversalOf: originalReference,
    source: 'admin_refund',
    jobCode: original.jobCode,
    channel: original.channel,
    note: give === most
      ? 'Refunded to your EBUPAY balance'
      : 'Partly refunded to your EBUPAY balance',
  });

  /* The name and the reason go on AFTER the credit rather than through it,
     because credit() is the shared path every automatic movement uses and it
     must not grow an admin-shaped parameter list. A duplicate leaves whatever
     the first refund wrote — overwriting it would let a second admin rewrite
     the first one's stated reason, which is the audit trail editing itself. */
  if (!result.duplicate && result.entry) {
    await WalletEntry.updateOne(
      { _id: result.entry._id },
      { $set: { actorAdmin: adminId, reason: String(reason || '').trim().slice(0, 300) } },
    );
  }

  logger.info(
    `EBUPAY refund ₦${koboToNaira(give)} against ${originalReference} `
    + `by admin ${adminId}${result.duplicate ? ' (already refunded — ignored)' : ''}`,
  );

  return {
    ok: true,
    entry: result.entry,
    wallet: result.wallet,
    duplicate: result.duplicate,
    reason: result.duplicate ? 'already_refunded' : null,
  };
}

/* ── Reconciliation ───────────────────────────────────────────────────────── */

/**
 * The balance implied by the ledger. The cached `balanceKobo` must equal this
 * at rest; `scripts/check-wallet.js` fails if it does not.
 */
async function deriveBalanceKobo(walletId) {
  const [row] = await WalletEntry.aggregate([
    { $match: { wallet: new mongoose.Types.ObjectId(String(walletId)), status: 'posted' } },
    { $group: { _id: null, total: { $sum: '$amountKobo' } } },
  ]);
  return row ? row.total : 0;
}

/* ── The PIN ──────────────────────────────────────────────────────────────── */

const PIN_MAX_ATTEMPTS = 5;
const PIN_LOCK_MS = 15 * 60 * 1000;

function assertPinShape(pin) {
  if (!/^\d{4}$/.test(String(pin || ''))) {
    throw Object.assign(new Error('Your PIN must be 4 digits.'), { code: 'BAD_PIN' });
  }
  /* FOUR DIGITS THAT ARE NOT A PATTERN. "1234" and "0000" are the two most
     guessed PINs on earth and refusing them costs a client three seconds. */
  const s = String(pin);
  if (/^(\d)\1{3}$/.test(s)) {
    throw Object.assign(new Error('Please choose a less obvious PIN.'), { code: 'WEAK_PIN' });
  }
  if ('0123456789'.includes(s) || '9876543210'.includes(s)) {
    throw Object.assign(new Error('Please choose a less obvious PIN.'), { code: 'WEAK_PIN' });
  }
  return s;
}

async function setPin(walletId, pin) {
  const clean = assertPinShape(pin);
  const hash = await bcrypt.hash(clean, 12);
  await Wallet.updateOne(
    { _id: walletId },
    {
      $set: { pinHash: hash, pinSetAt: new Date(), pinAttempts: 0 },
      /* ANY LIVE RESET LINK DIES HERE TOO. Somebody who remembers their PIN
         and changes it normally must not leave an emailed bypass sitting in an
         inbox behind them. */
      $unset: { pinLockedUntil: '', pinResetHash: '', pinResetExpires: '' },
    },
  );
}

/* ── Forgetting the PIN ───────────────────────────────────────────────────
 *
 * A one-time token, hashed here and mailed in plaintext, exactly like the
 * account's own password reset. Two properties matter and both are enforced by
 * the storage rather than by whoever calls this:
 *
 *   · ONLY THE HASH IS KEPT, so a database dump does not open anybody's
 *     wallet, and a reset link cannot be recovered or resent — asking again
 *     mints a new one and retires the last.
 *   · IT EXPIRES SHORT. This is a bypass of the one control between an
 *     unlocked phone and somebody's money; thirty minutes is long enough to
 *     walk to an inbox and short enough that a forwarded email goes stale.
 */
const PIN_RESET_TTL_MS = 30 * 60 * 1000;

function hashResetToken(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

/** Mint a reset token. Returns the PLAINTEXT, which only the email ever sees. */
async function startPinReset(walletId) {
  const token = crypto.randomBytes(32).toString('hex');
  await Wallet.updateOne({ _id: walletId }, {
    $set: {
      pinResetHash: hashResetToken(token),
      pinResetExpires: new Date(Date.now() + PIN_RESET_TTL_MS),
    },
  });
  return { token, expiresInMinutes: PIN_RESET_TTL_MS / 60000 };
}

/**
 * Spend a reset token and set a new PIN.
 *
 * The token is matched IN THE FILTER together with its expiry, so an expired
 * or wrong token matches no document and nothing is written — the same shape
 * as the atomic debit, and for the same reason: a check followed by a separate
 * write is a check somebody can race.
 *
 * Clears the lockout as well. A client who forgot their PIN has almost
 * certainly just spent five wrong tries proving it, and leaving them locked
 * out of a PIN they have this second reset is the sort of detail that turns a
 * fixed problem back into a support call.
 */
async function resetPinWithToken(walletId, token, pin) {
  const clean = assertPinShape(pin);
  if (!token) return { ok: false, reason: 'no_token' };

  const hash = await bcrypt.hash(clean, 12);
  const res = await Wallet.updateOne(
    {
      _id: walletId,
      pinResetHash: hashResetToken(token),
      pinResetExpires: { $gt: new Date() },
    },
    {
      $set: { pinHash: hash, pinSetAt: new Date(), pinAttempts: 0 },
      $unset: { pinLockedUntil: '', pinResetHash: '', pinResetExpires: '' },
    },
  );
  if (!res.matchedCount) return { ok: false, reason: 'bad_token' };
  return { ok: true };
}

/**
 * Check a PIN, with a lockout.
 *
 * Four digits is ten thousand possibilities, which a script walks in under a
 * minute given an unlimited endpoint. Five wrong tries and the wallet stops
 * answering for fifteen minutes — long enough that the whole space takes years.
 */
async function verifyPin(walletId, pin) {
  const wallet = await Wallet.findById(walletId).select('+pinHash pinAttempts pinLockedUntil');
  if (!wallet) return { ok: false, reason: 'no_wallet' };
  if (!wallet.pinHash) return { ok: false, reason: 'no_pin' };

  if (wallet.pinLockedUntil && wallet.pinLockedUntil > new Date()) {
    return { ok: false, reason: 'locked', until: wallet.pinLockedUntil };
  }

  const ok = await bcrypt.compare(String(pin || ''), wallet.pinHash);
  if (ok) {
    await Wallet.updateOne(
      { _id: walletId },
      { $set: { pinAttempts: 0 }, $unset: { pinLockedUntil: '' } },
    );
    return { ok: true };
  }

  const attempts = (wallet.pinAttempts || 0) + 1;
  const update = { $set: { pinAttempts: attempts } };
  if (attempts >= PIN_MAX_ATTEMPTS) {
    update.$set.pinLockedUntil = new Date(Date.now() + PIN_LOCK_MS);
    update.$set.pinAttempts = 0;
  }
  await Wallet.updateOne({ _id: walletId }, update);

  return {
    ok: false,
    reason: attempts >= PIN_MAX_ATTEMPTS ? 'locked' : 'wrong',
    remaining: Math.max(0, PIN_MAX_ATTEMPTS - attempts),
  };
}

module.exports = {
  MAX_KOBO,
  MIN_TOPUP_KOBO,
  PIN_MAX_ATTEMPTS,
  assertAmount,
  nairaToKobo,
  koboToNaira,
  getOrCreateWallet,
  credit,
  debit,
  reverse,
  /* A REFUND IS NOT A REVERSAL. `reverse` is the system unwinding a debit whose
     job failed to settle; `refund` is a member of EBUTECH staff deciding, after
     looking at a complaint, that money correctly taken should go back. Only the
     admin desk may call it, and it will not run without an adminId. */
  refund,
  deriveBalanceKobo,
  setPin,
  verifyPin,
  assertPinShape,
  startPinReset,
  resetPinWithToken,
  PIN_RESET_TTL_MS,
};
