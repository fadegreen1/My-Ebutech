/**
 * utils/platformFee.js — what EBUTECH charges for running the thing.
 *
 * ONE PLACE. The fee is shown to the client on the booking, shown to the worker
 * as they type the job's figures, charged through Paystack, and reconciled at
 * payout — four surfaces that must agree to the naira. They agree because they
 * all call this file and nothing anywhere else knows the percentages.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THIS IS NOT `utils/payoutEngine.js`, AND THE DIFFERENCE MATTERS.
 *
 * The payout formula is company-confidential: its weights, its signals and its
 * NGN internals never leave the server, and a worker sees a USD total only
 * (CLAUDE.md rule 3). This file is the opposite — it is PUBLIC by design. The
 * client is shown the fee as a line on what they are paying, and the worker is
 * shown it live as they type, because a fee somebody is charged and cannot see
 * is the thing that makes a marketplace feel like it is taking something.
 *
 * Do not move any part of the payout engine in here, and do not move this out.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * THE BANDS. The rate is a function of the SERVICE FEE alone — the worker's
 * labour — and never of materials. Materials are parts bought on the client's
 * behalf and passed through; charging a percentage on them would mean EBUTECH
 * earning more the more expensive a tap somebody needed, which is not a service
 * being provided.
 *
 *   under ₦100,000        1%      a small callout
 *   ₦100,000 – ₦499,999   2%      the ordinary job
 *   ₦500,000 and up       1.2%    a large contract
 *
 * THE TOP BAND IS A DISCOUNT, AND THE STEPS ARE CLIFFS. Both are deliberate and
 * both are worth stating plainly, because the arithmetic looks like a bug when
 * you meet it in a log:
 *
 *   ₦99,999  → ₦1,000      ₦100,000 → ₦2,000     the fee doubles for ₦1 more
 *   ₦499,999 → ₦10,000     ₦500,000 → ₦6,000     the fee falls by ₦4,000
 *
 * Nobody's total goes down as their job gets bigger — the service fee itself
 * rises far faster than the step — but EBUTECH's cut of a ₦500,000 job is
 * smaller than its cut of a ₦499,999 one. That is a volume discount on large
 * contracts, chosen rather than derived, and it is recorded here so a future
 * session reads it as the decision it is and not as an off-by-one to fix.
 *
 * If the bands ever need to be smooth instead of stepped, change RATES and the
 * whole product follows; nothing else has an opinion.
 */

/** The ceiling on any single money field, in naira. A fat finger on the keypad
 *  is otherwise a real Paystack charge. */
const MAX_NAIRA = 100000000; // ₦100,000,000

/** Ordered high to low, so the first band whose floor is met wins. */
const RATES = [
  { from: 500000, rate: 0.012 },
  { from: 100000, rate: 0.02 },
  { from: 0, rate: 0.01 },
];

/** The rate that applies to a service fee, as a fraction. */
function platformRate(serviceFeeNaira) {
  const n = Number(serviceFeeNaira);
  if (!Number.isFinite(n) || n < 0) return RATES[RATES.length - 1].rate;
  return (RATES.find((b) => n >= b.from) || RATES[RATES.length - 1]).rate;
}

/**
 * EBUTECH's fee on a service fee, in whole naira.
 *
 * ROUNDED, not floored or ceiled. Everything else in this system that renders
 * money rounds (`naira()` on both clients, `quotedAmount`), and a fee computed
 * one way and displayed another is how a client ends up looking at a total that
 * is one naira off its own parts.
 */
function platformFee(serviceFeeNaira) {
  const n = Number(serviceFeeNaira);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * platformRate(n));
}

/**
 * The whole price, from the two figures a worker actually types.
 *
 * THE ONLY WAY A `pricing` OBJECT SHOULD EVER BE BUILT. Neither the platform
 * fee nor the total is ever read from a request body: a worker who can set the
 * platform fee can set it to zero, and a total that arrives pre-added is a
 * total nobody has checked against its parts — and it is the figure a client is
 * charged.
 *
 * Returns `{ ok: false, message }` rather than throwing, so a controller can
 * hand the message straight back as a 400 in the worker's own words.
 */
function priceBreakdown({ serviceFee, materials, materialsNote } = {}) {
  const fee = Number(serviceFee);
  // Materials are optional — most callouts need none — so an absent value is
  // zero rather than an error. An absent SERVICE fee is not: it is the job.
  const mat = materials === '' || materials == null ? 0 : Number(materials);

  if (!Number.isFinite(fee) || fee <= 0) {
    return { ok: false, message: 'Enter your service fee for this job (in Naira).' };
  }
  if (!Number.isFinite(mat) || mat < 0) {
    return { ok: false, message: 'Enter the cost of materials, or leave it empty.' };
  }
  if (fee > MAX_NAIRA || mat > MAX_NAIRA) {
    return { ok: false, message: 'That amount looks wrong. Please check it.' };
  }

  const service = Math.round(fee);
  const parts = Math.round(mat);
  const platform = platformFee(service);

  return {
    ok: true,
    pricing: {
      serviceFee: service,
      materials: parts,
      materialsNote: typeof materialsNote === 'string' && materialsNote.trim()
        ? materialsNote.trim().slice(0, 200)
        : null,
      platformFee: platform,
      // Never from the body. The sum, computed here, is what is charged.
      total: service + parts + platform,
      currency: 'NGN',
    },
  };
}

/**
 * The breakdown as it goes on the wire, or `null`.
 *
 * ONE SERIALISER, called by every surface that carries a price — the worker's
 * job view, the public tracker, the client's bookings list, the account. Three
 * hand-rolled copies of this object is how one of them ends up with a total
 * that does not match its own parts.
 *
 * `null` rather than an object of nulls when a booking has no breakdown — one
 * completed before this existed, or one not completed at all. Both clients
 * check for the object's presence and fall back to the single total, so a
 * half-populated object would render three empty money rows.
 *
 * `platformRate` is deliberately NOT sent. The client is shown what they are
 * charged, in naira; the percentage that produced it is a pricing decision
 * EBUTECH can change, and publishing it invites the argument rather than
 * answering the question, which is "what am I paying for?".
 */
function pricingView(job) {
  const p = job && job.pricing;
  if (!p || p.total == null || p.serviceFee == null) return null;
  return {
    serviceFee: p.serviceFee,
    materials: p.materials || 0,
    materialsNote: p.materialsNote || null,
    platformFee: p.platformFee || 0,
    total: p.total,
    currency: p.currency || 'NGN',
  };
}

module.exports = { platformFee, platformRate, priceBreakdown, pricingView, RATES, MAX_NAIRA };
