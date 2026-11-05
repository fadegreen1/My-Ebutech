// utils/estimator.js
// WHAT WILL THIS COST — answered before anybody travels.
//
// THE PROBLEM
// -----------
// Every booking used to go out with no figure on it. The client found out what
// the job cost when a worker was standing in their hallway, which meant the
// decision to book was made blind and the first conversation on arrival was
// about money. People abandon that booking, or take it and resent the number.
//
// THE ANSWER, AND ITS LIMITS
// --------------------------
// A band per service per property type (models/ServicePrice.js), summed across
// the booking. "Full building wiring in a shop: ₦150,000–₦300,000, typically
// ₦210,000."
//
// It is an EXPECTATION, not an invoice, and this file is careful to never let
// it read as one:
//
//   · where a cell is missing, the line says so and the total says `partial`.
//     A borrowed number presented as this building's number is worse than no
//     number, because nobody checks a figure that looks computed.
//   · where the band excludes hardware, the line carries that sentence. An
//     estimate a client reads as including the inverter is an argument on
//     somebody's doorstep.
//   · the real figure is agreed in person once somebody has seen the place.
//
// THE SECOND JOB THIS FILE DOES
// -----------------------------
// It is the only number on a job that nobody standing in the building has an
// interest in. The client wants it low, the worker wants it high, and EBUTECH
// published it last month in the cold light of day. That makes it the right
// thing to check an on-site payment request against: inside EBUTECH's own
// band, a worker needs nobody's permission, and far outside it, a human looks.
// See `withinBand` and controllers/paymentRequestController.js.

'use strict';

const mongoose = require('mongoose');

const ServicePrice = require('../models/ServicePrice');
const logger = require('./logger');

const isValidId = (id) => mongoose.Types.ObjectId.isValid(id);

/* ── HOW FAR OUTSIDE THE BAND IS STILL ORDINARY ──────────────────────────────
 *
 * A worker on site sees things the grid cannot: the wire run is twice as long,
 * the wall is concrete, there were six sockets and not three. The band's top
 * is EBUTECH's expectation for a normal instance of this job, so a real one
 * can exceed it without anybody lying.
 *
 * `BAND_TOLERANCE` is how much of that is ordinary. Beyond it, the request
 * still happens — it is not blocked — but an admin has to agree before the
 * client is asked, because at that distance the difference between "the
 * building was much bigger than it looked" and an invented figure cannot be
 * told apart from a desk, and the client agreed a number in person that this
 * no longer resembles.
 *
 * 1.5 rather than 2: doubling a published band is not a surprise about a
 * building, it is a different job.
 */
const BAND_TOLERANCE = 1.5;

/* Where there is no band at all, there is nothing to measure against — so a
 * single absolute ceiling stands in. Under it, the client's in-person
 * agreement is the control (which is the design: they pay it themselves, and
 * they agreed the figure with somebody standing in front of them). Over it,
 * a person looks, because an unpriced service is exactly where a figure has
 * nothing to contradict it.
 */
const UNPRICED_CEILING_NGN = 150000;

const naira = (n) => `₦${Math.round(Number(n) || 0).toLocaleString('en-NG')}`;

/**
 * The bands for a set of services in one kind of building.
 *
 * `propertyTypeId` is null for remote work, which is a REAL cell rather than a
 * missing one — see models/ServicePrice.js. Never falls back from one property
 * type to another.
 */
async function bandsFor(serviceIds, propertyTypeId) {
  const ids = (serviceIds || []).filter(isValidId);
  if (!ids.length) return new Map();
  const rows = await ServicePrice.find({
    service: { $in: ids },
    propertyType: propertyTypeId && isValidId(propertyTypeId) ? propertyTypeId : null,
    isActive: true,
  }).lean();
  return new Map(rows.map((r) => [String(r.service), r]));
}

/**
 * Estimate a whole booking.
 *
 * @param {Array}  services       `[{ id, name }]` — the booking's own shape.
 * @param {string} propertyTypeId null for remote work.
 * @param {string} propertyTypeName for the client-facing sentence.
 * @returns {object} always an object, never null. `basis` says how much to
 *   trust it: 'banded' (every line priced), 'partial' (some priced),
 *   'none' (nothing priced — show "we will confirm on site").
 */
async function estimateFor({ services, propertyTypeId = null, propertyTypeName = null } = {}) {
  const list = (services || []).filter((s) => s && s.id);
  const empty = {
    basis: 'none',
    min: null,
    max: null,
    typical: null,
    currency: 'NGN',
    propertyTypeName: propertyTypeName || null,
    excludesMaterials: false,
    lines: [],
    pricedCount: 0,
    serviceCount: list.length,
  };
  if (!list.length) return empty;

  let bands;
  try {
    bands = await bandsFor(list.map((s) => s.id), propertyTypeId);
  } catch (err) {
    /* Rule 6. An estimate is an improvement to a booking, never a condition of
       one — a client must still be able to book when this lookup fails. */
    logger.warn(`Estimate lookup failed: ${err.message}`);
    return empty;
  }

  let min = 0;
  let max = 0;
  let typical = 0;
  let priced = 0;
  let excludesMaterials = false;

  const lines = list.map((s) => {
    const row = bands.get(String(s.id));
    if (!row) {
      return {
        serviceId: String(s.id),
        name: s.name || null,
        priced: false,
        min: null,
        max: null,
        typical: null,
        note: null,
        excludesMaterials: false,
      };
    }
    const b = ServicePrice.bandOf(row);
    min += b.min;
    max += b.max;
    typical += b.typical;
    priced += 1;
    if (row.excludesMaterials) excludesMaterials = true;
    return {
      serviceId: String(s.id),
      name: s.name || row.serviceName || null,
      priced: true,
      min: b.min,
      max: b.max,
      typical: b.typical,
      note: row.note || null,
      excludesMaterials: !!row.excludesMaterials,
    };
  });

  if (!priced) return { ...empty, lines };

  return {
    basis: priced === list.length ? 'banded' : 'partial',
    min,
    max,
    typical,
    currency: 'NGN',
    propertyTypeName: propertyTypeName || null,
    excludesMaterials,
    lines,
    pricedCount: priced,
    serviceCount: list.length,
  };
}

/**
 * The one sentence a client reads.
 *
 * Deliberately says what it is AND what it is not, in the same breath, because
 * those two facts arriving separately is how an estimate becomes a grievance.
 */
function estimateSentence(est, { remote = false } = {}) {
  /* AN ONLINE JOB is agreed in chat, and nobody "sees the place". */
  if (!est || est.basis === 'none' || !est.typical) {
    return remote
      ? 'EBUTECH will confirm the price with you before any work starts.'
      : 'EBUTECH will confirm the price with you on site, before any work starts.';
  }
  const range = est.min === est.max ? naira(est.typical) : `${naira(est.min)} – ${naira(est.max)}`;
  const head = `Expected: ${naira(est.typical)} (usually ${range})`;
  const where = est.propertyTypeName ? ` for a ${String(est.propertyTypeName).toLowerCase()}` : '';
  const partial = est.basis === 'partial'
    ? ' Some of what you selected is priced on site.'
    : '';
  const materials = !est.excludesMaterials ? ''
    : remote ? ' Services and licences, such as a domain, hosting or a theme, are not included.'
      : ' Materials and equipment are not included. The professional will confirm those once they have seen the place.';
  return `${head}${where}. This is EBUTECH's estimate, not a final bill: the exact figure is `
    + `agreed with you ${remote ? 'in chat' : 'in person'} before work starts.${partial}${materials}`;
}

/**
 * What goes ON the booking, so the figure the client was shown is the figure
 * that is still there in three weeks.
 *
 * Snapshotted for the same reason `isRemote` is (see utils/deliveryMode.js):
 * an admin repricing the catalogue next month must not silently rewrite what
 * somebody agreed to today.
 */
function snapshotOf(est) {
  if (!est || est.basis === 'none') {
    return { basis: 'none', min: null, max: null, typical: null, quotedAt: new Date() };
  }
  return {
    basis: est.basis,
    min: est.min,
    max: est.max,
    typical: est.typical,
    excludesMaterials: !!est.excludesMaterials,
    quotedAt: new Date(),
  };
}

/**
 * Is this amount inside what EBUTECH already said this job costs?
 *
 * Measured against the booking's SNAPSHOT, not today's grid — the client
 * agreed to a figure anchored on what they were shown, and repricing the
 * catalogue must not retroactively make their worker's request suspicious.
 *
 * `alreadyRequested` is the sum of everything already asked for on this job,
 * because the question is whether the TOTAL is still plausible. Three requests
 * of ₦40,000 each on a ₦50,000 job is the pattern worth catching, and checking
 * them one at a time never would.
 *
 * @returns {{ ok: boolean, ceiling: number, reason: string }}
 *   `ok: false` does not block the request — it routes it to an admin first.
 */
function withinBand({ estimate, amount, alreadyRequested = 0 } = {}) {
  const total = (Number(amount) || 0) + (Number(alreadyRequested) || 0);
  const top = estimate && estimate.max ? Number(estimate.max) : 0;

  if (!top) {
    return {
      ok: total <= UNPRICED_CEILING_NGN,
      ceiling: UNPRICED_CEILING_NGN,
      reason: 'no_band',
    };
  }
  const ceiling = Math.round(top * BAND_TOLERANCE);
  return { ok: total <= ceiling, ceiling, reason: 'band' };
}

module.exports = {
  bandsFor,
  estimateFor,
  estimateSentence,
  snapshotOf,
  withinBand,
  naira,
  BAND_TOLERANCE,
  UNPRICED_CEILING_NGN,
};
