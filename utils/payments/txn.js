// utils/payments/txn.js — run a group of money writes as ONE MongoDB transaction.
//
// WHY. A wallet credit is three writes: the ledger row, the balance, and
// whatever the credit was for (a payment attempt marked paid). Without a
// transaction a crash between them leaves a row with no balance, or a balance
// with no row, and somebody has to notice. Inside one, they all happen or
// none does.
//
// WHERE IT RUNS. Atlas is a replica set, so transactions are available in
// production; the local check database is started as a one-node replica set
// for the same reason (see docs/PAYMENTS-RUNBOOK.md). On a standalone mongod
// a transaction is refused at its first command, before anything is written.
// That is detected once, logged as an ERROR (it is a deployment problem, not
// a quirk), reported on the admin payments health panel, and the callers then
// use their non-transactional path, which was built to be safe without one:
// every movement claims a unique reference first and the ledger can be
// re-derived (utils/wallet.js, failsafes 1 to 4).
//
// NEVER put a network call (Paystack, email) inside `fn`. A transaction holds
// locks for as long as it lives, and withTransaction may run `fn` again on a
// transient error, so `fn` must be database writes and nothing else.

'use strict';

const mongoose = require('mongoose');
const logger = require('../logger');

/** null: not yet known; true: transactions work; false: they do not. */
let supported = null;
let reason = null;

/** The server refusing transactions outright (standalone mongod). */
function isUnsupported(e) {
  const msg = String((e && e.message) || '');
  return (e && (e.code === 20 || e.codeName === 'IllegalOperation'))
    && /replica set|mongos|Transaction numbers/i.test(msg);
}

/**
 * Run `fn(session)` inside a transaction, or `fn(null)` where transactions
 * cannot run (no connection, as in the stub-driven checks; or a standalone
 * server). `fn` must be safe to run more than once.
 */
async function withTxn(fn) {
  if (supported === false || mongoose.connection.readyState !== 1) return fn(null);
  const session = await mongoose.startSession();
  try {
    let out;
    await session.withTransaction(async () => { out = await fn(session); });
    if (supported !== true) supported = true;
    return out;
  } catch (e) {
    if (isUnsupported(e)) {
      supported = false;
      reason = e.message;
      logger.error('PAYMENTS: MongoDB transactions are NOT available on this deployment '
        + `(${e.message}). Money writes fall back to the reference-claim path. `
        + 'Run MongoDB as a replica set (Atlas always is).');
      return fn(null);
    }
    throw e;
  } finally {
    await session.endSession().catch(() => {});
  }
}

/** For the health panel. */
function txnStatus() {
  return { supported, reason };
}

/** Tests only. */
function _resetTxn() { supported = null; reason = null; }

module.exports = { withTxn, txnStatus, _resetTxn, isUnsupported };
