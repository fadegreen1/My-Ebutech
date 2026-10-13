// scripts/reconcile-payments.js — run one payments reconciliation sweep now.
//
// The same pass the server runs every minute (utils/payments/reconcile.js):
// due webhook events, transfers nobody is watching, late successes after
// expiry, refunds Paystack has not confirmed, held payments nobody was told
// about, and EBUPAY balances against their ledgers. Bounded and idempotent:
// safe to run while the server is also running.
//
// It reads MONGO_URI and PAYSTACK_SECRET_KEY from the environment, like the
// server. Pointed at production it asks Paystack about real payments (read
// calls only) and applies what Paystack verified, exactly as the server would.
//
// Run: node scripts/reconcile-payments.js

'use strict';

require('dotenv').config();
const mongoose = require('mongoose');

(async () => {
  const uri = process.env.MONGO_URI;
  if (!uri) { console.log('MONGO_URI is not set.'); process.exit(2); }
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });
  const reconcile = require('../utils/payments/reconcile');
  const out = await reconcile.sweep();
  console.log(JSON.stringify(out, null, 2));
  await mongoose.disconnect();
  process.exit(out && out.error ? 1 : 0);
})().catch(async (e) => {
  console.log(`Reconcile failed: ${e.message}`);
  try { await mongoose.disconnect(); } catch (_) { /* nothing */ }
  process.exit(1);
});
