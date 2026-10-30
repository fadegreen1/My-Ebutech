// utils/candidateSweep.js
// A phone cannot know that a new professional exists.
//
// THE CASE THIS EXISTS FOR
// ------------------------
// A client books at nine in the evening. Nobody covering their category is free,
// so the ring finds nothing and they lock their phone. At ten past, a worker
// finishes their PIN setup and comes onto the roster. The client's phone is
// asleep: nothing is polling, nothing will poll, and there is no event on the
// device that could tell it. From the client's side the booking simply sat
// there until a member of staff noticed it in the morning.
//
// So the search runs from the other end. When somebody enters the pool, every
// unassigned booking they could cover is re-searched, and any that now has a
// shortlist pushes `candidates_ready` (see utils/candidateMatcher.js, which
// owns the once-per-search rule).
//
// WHERE IT IS WIRED, AND WHERE IT IS DELIBERATELY NOT
// ---------------------------------------------------
//   · a worker sets their PIN — their worker number is activated
//   · an admin re-activates a worker who was off the roster
//   · a worker comes back on duty
//
// NOT on `validateArrival`, even though R-2 makes that worker eligible again
// the moment they start a job. They are standing in somebody's house about to
// begin work; interrupting other clients at that exact moment buys a few
// seconds over their own polling, and the sweep would then run on the single
// most frequent transition in the whole lifecycle.
//
// COST. With no matching unassigned bookings this is two small indexed queries
// and stops. It only does real work in proportion to the number of clients who
// would actually benefit, which is the right shape for something on a hot path
// like an availability toggle.
//
// Never throws, never awaited by anything that matters (rule 6): a worker's PIN
// setup must not fail because a notification did not go out.

'use strict';

const ContactInquiry = require('../models/ContactInquiry');
const Profession = require('../models/Profession');
const logger = require('./logger');
const { canonical } = require('./professionForJob');
const { findCandidates } = require('./candidateMatcher');

/** Newest first, and never the whole table. */
const SWEEP_LIMIT = 100;

/**
 * How far back to look. A booking still sitting in `requested` a month later
 * has been dealt with by phone, cancelled in someone's head, or forgotten by
 * the client — pushing "your professionals are ready" at it would be a
 * notification about something nobody is waiting for any more.
 */
const SWEEP_MAX_AGE_DAYS = 30;

/**
 * Re-run the search for every open booking this worker could now cover.
 *
 * @param {object} worker  a Worker document or lean object
 * @param {string} [why]   what put them in the pool, for the log line
 * @returns {Promise<{scanned: number, notified: number}>}
 */
async function sweepForWorker(worker, why = 'became available') {
  const result = { scanned: 0, notified: 0 };
  try {
    if (!worker || !worker._id) return result;

    /* The same three conditions the candidate query itself applies. Sweeping
       for somebody the matcher would never return is pure work for nothing —
       and it would push "your professionals are ready" at clients who would
       then be shown an empty ring. */
    if (worker.isActive === false || !worker.accessEnabled || worker.isAvailable === false) {
      return result;
    }

    const held = [worker.profession]
      .concat(worker.professions || [])
      .filter(Boolean)
      .map(canonical);
    if (!held.length) return result;

    // Which categories this person covers, major and sub together — the sweep
    // is only deciding WHICH bookings to re-search, and the matcher applies the
    // major-then-sub order properly on each one.
    const professions = await Profession.find({
      name: { $in: held },
      isActive: true,
    }).select('categories').lean();

    const categoryIds = [...new Set(
      professions.flatMap((p) => (p.categories || []).map(String)),
    )];
    if (!categoryIds.length) return result;

    const since = new Date(Date.now() - SWEEP_MAX_AGE_DAYS * 24 * 60 * 60 * 1000);
    const open = await ContactInquiry.find({
      stage: 'requested',
      'assignedWorker.id': null,
      'serviceCategory.id': { $in: categoryIds },
      createdAt: { $gte: since },
    })
      .sort({ createdAt: -1 })
      .limit(SWEEP_LIMIT);

    result.scanned = open.length;
    if (!open.length) return result;

    /* Sequential, not Promise.all. This runs off the back of a PIN setup or an
       availability toggle; firing a hundred concurrent multi-query searches at
       a free-tier database to be a little quicker about a notification is the
       wrong trade. */
    for (const booking of open) {
      // eslint-disable-next-line no-await-in-loop
      const { candidates } = await findCandidates(booking);
      if (candidates.length) result.notified += 1;
    }

    if (result.notified) {
      logger.info(
        `Candidate sweep after ${worker.workerNumber || worker._id} ${why}: `
        + `${result.notified} of ${result.scanned} open booking(s) now have somebody.`,
      );
    }
    if (open.length === SWEEP_LIMIT) {
      logger.warn(
        `Candidate sweep hit its ${SWEEP_LIMIT}-booking limit — there are more open bookings `
        + 'than one sweep covers, and the oldest of them were not re-searched.',
      );
    }
    return result;
  } catch (err) {
    logger.warn(`Candidate sweep failed: ${err.message}`);
    return result;
  }
}

/** Fire and forget. The caller's own work must never wait on, or fail with, this. */
function sweepInBackground(worker, why) {
  sweepForWorker(worker, why).catch(() => {});
}

module.exports = { sweepForWorker, sweepInBackground, SWEEP_LIMIT, SWEEP_MAX_AGE_DAYS };
