// models/WebhookEvent.js — every signed Paystack event, kept until it is done.
//
// WHY THIS EXISTS. The webhook used to answer Paystack 200 and then do the
// work in memory. If the process died in between (a Render redeploy, a free
// instance being put to sleep, a crash), Paystack believed it had told us and
// never retried, and the payment was lost from our side. Now an event is
// WRITTEN HERE FIRST and only then acknowledged. If the write fails we answer
// 500 and Paystack retries. Processing then happens from this row, with
// retries and backoff, by the request that stored it and by the
// reconciliation sweep (utils/payments/webhooks.js).
//
// `dedupeKey` is unique: Paystack delivering the same event twice, or two
// deliveries racing, stores ONE row and processes it once.
//
// WHAT IS NOT KEPT. Only the fields processing needs: event name, reference,
// Paystack's transaction id, amount, currency, channel, status, the
// customer's code, metadata and the receiving account number. Never the
// signature, never card details, never the raw body.

'use strict';

const mongoose = require('mongoose');

const webhookEventSchema = new mongoose.Schema(
  {
    provider: { type: String, default: 'paystack' },
    dedupeKey: { type: String, required: true, unique: true },
    event: { type: String, required: true, index: true },
    reference: { type: String, default: '', index: true },
    data: { type: mongoose.Schema.Types.Mixed, default: {} },

    status: {
      type: String,
      enum: ['received', 'processing', 'processed', 'ignored', 'failed', 'dead'],
      default: 'received',
      index: true,
    },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: Date.now, index: true },
    lockUntil: { type: Date, default: null },
    lastError: { type: String, maxlength: 500 },
    outcome: { type: String, maxlength: 300 },
    processedAt: Date,
  },
  { timestamps: true },
);

webhookEventSchema.index({ status: 1, nextAttemptAt: 1 });

module.exports = mongoose.models.WebhookEvent || mongoose.model('WebhookEvent', webhookEventSchema);
