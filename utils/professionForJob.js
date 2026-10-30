// utils/professionForJob.js
// Which profession a client is shown for the worker on their job.
//
// THE PROBLEM
// -----------
// EBUTECH is short-staffed, and one person often covers more than one trade.
// An electrician who also does solar takes a solar job — and the client, on
// the screen that says who is coming, reads "Electrical Engineer". That is not
// wrong exactly, but it is not the answer to the question they asked, which
// was "who is doing my solar install".
//
// THE RULE
// --------
// Show the profession the worker holds that covers this job's service
// category. If they hold none that covers it, show their primary profession.
//
// That second clause is the important one, and it is a deliberate limit. It
// would be easy to derive the label from the category alone — book solar, see
// "Solar Engineer", regardless of who turns up. That would read better and be
// a lie: it would present anyone as qualified in whatever was booked, on a
// platform whose entire promise is that its workers are verified, doing
// electrical and gas work in people's homes. So the answer is always drawn
// from what the worker actually holds. If EBUTECH sends an electrician to a
// solar job, the client is told they are getting an electrician.
//
// The upgrade path is therefore in the data, not the code: give the worker the
// Solar Engineer profession when they earn it, and the label follows.
//
// WHERE IT RUNS
// -------------
// Once, at assignment, and the answer is stamped onto the booking's
// `assignedWorker.profession`. Everything downstream — the app, the tracker,
// the emails, the worker portal, the admin — already reads that field, so one
// write makes all of them correct. Stamping also keeps the historical record
// honest: it preserves how the worker was presented on THAT job, even if their
// professions change later.

'use strict';

const Profession = require('../models/Profession');
const logger = require('./logger');
const { ALIASES } = require('./ensureProfessions');

const norm = (s) => String(s || '').trim().toLowerCase();

/**
 * THE MAJOR / SUB VOCABULARY, MAPPED IN ONE PLACE.
 *
 * `docs/BACKEND-REQUESTS.md` and `ProfessionalApplication` call these
 * `majorProfession` and `subProfessions`. A Worker record has carried the same
 * two ideas since before they were named: `profession` (one, required — what
 * they are) and `professions` (an array — what they can also do).
 *
 * They are NOT renamed on the Worker, because `profession` is stamped onto
 * every booking's `assignedWorker`, indexed, filtered on in the admin picker,
 * and read by the payout engine. These two functions are the translation, so
 * the matcher can speak the spec's vocabulary without a migration and there is
 * exactly one line to change if the fields are ever unified.
 */
function majorProfession(worker) {
  return String((worker && worker.profession) || '').trim();
}

function subProfessions(worker) {
  const major = majorProfession(worker).toLowerCase();
  return ((worker && worker.professions) || [])
    .map((p) => String(p || '').trim())
    .filter((p) => p && p.toLowerCase() !== major);
}

/** Every profession label this worker holds, primary first, de-duplicated. */
function workerProfessions(worker) {
  if (!worker) return [];
  const out = [];
  const seen = new Set();
  const push = (v) => {
    const t = String(v || '').trim();
    if (!t || seen.has(norm(t))) return;
    seen.add(norm(t));
    out.push(t);
  };
  push(worker.profession);
  (worker.professions || []).forEach(push);
  return out;
}

/**
 * Resolve a stored label to its canonical name.
 * Worker records created before the Profession collection existed carry plural
 * labels ("Plumbers"); without this every one of them would fail to match.
 */
function canonical(label) {
  const key = norm(label);
  return ALIASES[key] || String(label || '').trim();
}

/**
 * The profession to show for this worker on this job.
 *
 * @param {object} worker    Worker document or plain object
 * @param {object} category  The booking's serviceCategory ({ id, name })
 * @returns {Promise<string>} A profession label. Never empty if the worker has one.
 */
async function professionForJob(worker, category) {
  const held = workerProfessions(worker);
  const primary = held[0] || '';
  const categoryId = category && (category.id || category._id);
  if (!categoryId || held.length < 2) {
    // Nothing to choose between — one profession, or no category to match on.
    return primary;
  }

  try {
    // Only professions this worker actually holds, that cover this category.
    const names = held.map(canonical);
    const matches = await Profession.find({
      categories: categoryId,
      isActive: true,
    }).select('name').lean();

    if (!matches.length) return primary;

    const covering = new Set(matches.map((m) => norm(m.name)));
    // Held order is primary-first, so this prefers the worker's own ordering
    // among several that would fit.
    const hit = held.find((label) => covering.has(norm(canonical(label))));
    return hit || primary;
  } catch (err) {
    // A label is not worth failing an assignment over.
    logger.warn(`professionForJob fell back to primary: ${err.message}`);
    return primary;
  }
}

/**
 * Does this worker cover this category at all?
 * Used by the admin's assign picker to surface who can actually do the job —
 * the whole point of recording more than one profession per person.
 *
 * @returns {Promise<Set<string>>} ids of workers covering the category
 */
async function workersCovering(workers, categoryId) {
  const out = new Set();
  if (!categoryId || !workers || !workers.length) return out;
  try {
    const matches = await Profession.find({ categories: categoryId, isActive: true })
      .select('name').lean();
    if (!matches.length) return out;
    const covering = new Set(matches.map((m) => norm(m.name)));
    workers.forEach((w) => {
      const held = workerProfessions(w).map((l) => norm(canonical(l)));
      if (held.some((l) => covering.has(l))) out.add(String(w._id));
    });
  } catch (err) {
    logger.warn(`workersCovering failed: ${err.message}`);
  }
  return out;
}

module.exports = {
  professionForJob,
  workersCovering,
  workerProfessions,
  canonical,
  majorProfession,
  subProfessions,
};
