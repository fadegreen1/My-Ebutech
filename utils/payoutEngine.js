// utils/payoutEngine.js
// CONFIDENTIAL — company payout logic. This module is server-side only and its
// weights must never be exposed in any client bundle or API response. Workers
// only ever see the final USD figure and the "basics" (respond/arrival speed,
// transparency). Everything below is internal.
//
// A worker's payout is NOT simply the revenue they generated. It is a base
// share of that revenue, adjusted by a bounded performance multiplier built
// from: rating, arrival speed, completion diligence, regional worker scarcity,
// and transparency / anti-fraud flags. Tunable via env without a code change:
//   PAYOUT_BASE_SHARE   base fraction of gross a worker earns (default 0.55)
//   PAYOUT_USD_RATE     NGN per USD for the display figure (default 1600)

'use strict';

function baseShare() {
  const v = Number(process.env.PAYOUT_BASE_SHARE);
  return v > 0 && v < 1 ? v : 0.55;
}
function usdRate() {
  const v = Number(process.env.PAYOUT_USD_RATE);
  return v > 0 ? v : 1600;
}

function minutesBetween(a, b) {
  if (!a || !b) return null;
  const ms = new Date(b) - new Date(a);
  return ms >= 0 ? ms / 60000 : null;
}
function avg(arr) {
  const v = arr.filter((x) => x != null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

/**
 * Regional scarcity bonus: states with fewer active workers pay a little more,
 * to incentivise coverage. Returns 0–0.10.
 */
function scarcityFactor(activeWorkersInState) {
  if (activeWorkersInState == null) return 0;
  if (activeWorkersInState <= 2) return 0.10;
  if (activeWorkersInState <= 5) return 0.06;
  if (activeWorkersInState <= 10) return 0.03;
  return 0;
}

/**
 * Compute a worker's payout for a set of paid jobs.
 * @param {object} worker  Worker doc (uses rating, flags)
 * @param {object[]} jobs  paid ContactInquiry docs (quotedAmount + stageTimes)
 * @param {object} ctx     { activeWorkersInState }
 * @returns {{jobsCount, grossNaira, payoutNaira, payoutUsd, usdRate, signals}}
 *          `signals` is INTERNAL — do not send to workers.
 */
function computePayout(worker, jobs, ctx = {}) {
  const grossNaira = jobs.reduce((s, j) => s + (j.quotedAmount || 0), 0);
  const jobsCount = jobs.length;

  const avgArrival = avg(jobs.map((j) => j.stageTimes && minutesBetween(j.stageTimes.assignedAt, j.stageTimes.arrivedAt)));
  const avgCompletion = avg(jobs.map((j) => j.stageTimes && minutesBetween(j.stageTimes.startedAt, j.stageTimes.completedAt)));

  // ── Confidential performance multiplier ──────────────────────────────────
  let m = 1.0;

  // Rating: centred at 4.0 (≈ neutral). 5.0 → +0.06, 3.0 → −0.06.
  if (worker.rating && worker.rating.count > 0) m += (worker.rating.avg - 4) * 0.06;

  // Arrival speed (assigned → arrived).
  if (avgArrival != null) {
    if (avgArrival <= 30) m += 0.05;
    else if (avgArrival <= 60) m += 0.02;
    else if (avgArrival > 120) m -= 0.04;
  }

  // Regional scarcity.
  m += scarcityFactor(ctx.activeWorkersInState);

  // Transparency / anti-fraud — heavy penalty (the company protects clients).
  const pd = (worker.flags && worker.flags.paymentDiversion) || 0;
  if (pd > 0) m -= Math.min(0.4, pd * 0.2);
  const rude = (worker.flags && worker.flags.impolite) || 0;
  if (rude > 0) m -= Math.min(0.1, rude * 0.03);

  // Bound the multiplier so no single factor dominates.
  m = Math.max(0.5, Math.min(1.2, m));

  const share = baseShare();
  const payoutNaira = Math.round(grossNaira * share * m);
  const rate = usdRate();
  const payoutUsd = Math.round((payoutNaira / rate) * 100) / 100;

  return {
    jobsCount,
    grossNaira,
    payoutNaira,
    payoutUsd,
    usdRate: rate,
    signals: {
      multiplier: Math.round(m * 1000) / 1000,
      baseShare: share,
      avgArrivalMins: avgArrival != null ? Math.round(avgArrival) : null,
      avgCompletionMins: avgCompletion != null ? Math.round(avgCompletion) : null,
      ratingAvg: worker.rating ? worker.rating.avg : 0,
      paymentDiversionFlags: pd,
      scarcityFactor: scarcityFactor(ctx.activeWorkersInState),
    },
  };
}

module.exports = { computePayout, usdRate, scarcityFactor };
