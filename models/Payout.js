// models/Payout.js
// A worker payout for a period. Created by an admin payout run from the paid,
// unsettled jobs a worker generated. The NGN figures and the `signals` breakdown
// are INTERNAL (never sent to workers) — the worker only ever sees payoutUsd,
// status and dates. See utils/payoutEngine.js for the (confidential) formula.

'use strict';

const mongoose = require('mongoose');

const payoutSchema = new mongoose.Schema(
  {
    worker: {
      id: { type: mongoose.Schema.Types.ObjectId, ref: 'Worker', required: true, index: true },
      name: String,
      workerNumber: String,
      profession: String,
      state: String,
    },
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },

    jobsCount: { type: Number, default: 0 },
    grossNaira: { type: Number, default: 0 },      // revenue the worker generated (internal)
    payoutNaira: { type: Number, default: 0 },     // computed payout in NGN (internal)
    payoutUsd: { type: Number, default: 0 },       // shown to the worker
    usdRate: { type: Number },                     // NGN per USD used at run time

    status: { type: String, enum: ['pending', 'processing', 'paid', 'cancelled'], default: 'pending', index: true },
    jobIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'ContactInquiry' }],

    // Confidential signal snapshot (multiplier, speeds, flags…). Hidden by
    // default so it can never leak to a worker-facing response.
    signals: { type: mongoose.Schema.Types.Mixed, select: false },

    paidAt: { type: Date },
    runBy: { type: String }, // admin email who ran it
  },
  { timestamps: true }
);

payoutSchema.index({ 'worker.id': 1, createdAt: -1 });
payoutSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('Payout', payoutSchema);
