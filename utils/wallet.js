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
async function credit({
  walletId, clientId, amountKobo, reference, kind = 'topup',
  jobCode, channel, note, gatewayReference,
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
      status: 'pending',
    });
  } catch (e) {
    if (isDuplicate(e)) {
      const existing = await WalletEntry.findOne({ reference });
      logger.info(`Wallet: credit ${reference} already applied — ignoring replay`);
      return { entry: existing, wallet: await Wallet.findById(walletId), duplicate: true };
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
async function debit({
  walletId, clientId, amountKobo, reference, kind = 'payment',
  jobCode, channel = 'ebupay', note,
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
      status: 'pending',
    });
  } catch (e) {
    if (isDuplicate(e)) {
      const existing = await WalletEntry.findOne({ reference });
      logger.info(`Wallet: debit ${reference} already attempted — not repeating`);
      return {
        // A previous attempt that FAILED must not report success now. It is
        // reported exactly as it went: no money moved then, none moves now.
        ok: Boolean(existing && existing.status === 'posted'),
        entry: existing,
        wallet: await Wallet.findById(walletId),
        duplicate: true,
        /* A duplicate that is not posted is an attempt still IN FLIGHT — a
           double-tapped Pay button, or two phones on one account. It cannot be
           a failed one any more: those hand their reference back (see the
           failure branch below), so a failed attempt never blocks a retry. */
        reason: existing && existing.status !== 'posted' ? 'attempt_in_flight' : null,
      };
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
    jobCode: original.jobCode,
    channel: original.channel,
    note: note || 'Payment could not be completed — returned to your balance',
  });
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
  deriveBalanceKobo,
  setPin,
  verifyPin,
  assertPinShape,
  startPinReset,
  resetPinWithToken,
  PIN_RESET_TTL_MS,
};
