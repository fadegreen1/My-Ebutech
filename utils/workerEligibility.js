// utils/workerEligibility.js
// Is this worker free to be sent to somebody else's house right now?
//
// THE RULE, and it is one rule with one line in it
// -----------------------------------------------
// A worker holding a job they have not yet arrived at and started is NOT
// eligible for another one. Not discouraged, not sorted lower — not offered.
//
// The line sits exactly where the arrival code already draws it. Between
// `assigned` and `in_progress` a worker is travelling to somebody's house:
// they have been told to go, and the client is expecting them. They become
// eligible again the moment they validate that client's arrival code and the
// job moves to `in_progress`, because that is the first point at which
// EBUTECH knows they actually turned up.
//
// A REMOTE job has no journey, but it has the same gap: `assigned` until the
// client reads out their start code. The worker has accepted work they have
// not begun, and the same answer applies.
//
// WHY IT LIVES HERE AND NOT IN THE MATCHER
// ----------------------------------------
// Because it has to be true in two places. The candidate query filters on it,
// and the admin's manual assignment is guarded by it. A rule enforced only on
// the endpoint clients use is a rule that gets walked around by the screen
// EBUTECH staff actually dispatch from — and then the client whose worker
// never arrived is told the system said they were free.
//
// The two callers ask different questions, so there are two functions: the
// matcher wants "who is busy" once for a whole candidate list, and the admin
// wants "is THIS person busy, and on what" so the refusal can name the job.

'use strict';

const ContactInquiry = require('../models/ContactInquiry');
const logger = require('./logger');

/**
 * The stages that mean "already sent somewhere and not yet started".
 *
 * Deliberately a list of the busy stages rather than everything except a few:
 * a new stage added to the lifecycle should default to NOT blocking, because a
 * stage nobody thought about here is far more likely to be a late one
 * (`awaiting_payment`, `closed`) than another way of being en route.
 */
const BUSY_STAGES = Object.freeze(['assigned', 'en_route', 'arrived']);

/**
 * Every worker currently holding a job they have not started.
 *
 * One query for a whole candidate list. Filtered on `stage`, which is indexed
 * and matches only the handful of jobs in flight at any moment — so this is a
 * small read however large the bookings collection gets.
 *
 * @param {object}  [opts]
 * @param {*}       [opts.exceptBooking]  ignore this booking when deciding
 * @returns {Promise<Set<string>>} worker ids, as strings
 */
async function busyWorkerIds({ exceptBooking } = {}) {
  const filter = {
    stage: { $in: BUSY_STAGES },
    'assignedWorker.id': { $ne: null },
    // `distinct` is not matched by the model's `/^find/` hook, so the
    // soft-delete filter has to be written out. A deleted booking must not
    // hold a real worker off the roster forever.
    isDeleted: false,
  };
  if (exceptBooking) filter._id = { $ne: exceptBooking };

  const ids = await ContactInquiry.distinct('assignedWorker.id', filter);
  return new Set(ids.filter(Boolean).map((id) => String(id)));
}

/**
 * The job that makes this worker unavailable, or null if they are free.
 *
 * Returns the booking rather than a boolean because the admin's refusal has to
 * say WHICH job — "this worker is busy" sends a dispatcher hunting through a
 * list, and a dispatcher who cannot see the reason assumes the screen is wrong.
 *
 * @param {*} workerId
 * @param {object} [opts]
 * @param {*} [opts.exceptBooking]  the booking being assigned right now
 * @returns {Promise<object|null>} `{ _id, trackingCode, stage, state }` or null
 */
async function blockingJobFor(workerId, { exceptBooking } = {}) {
  if (!workerId) return null;
  const filter = {
    'assignedWorker.id': workerId,
    stage: { $in: BUSY_STAGES },
  };
  if (exceptBooking) filter._id = { $ne: exceptBooking };

  // Exactly the { 'assignedWorker.id': 1, stage: 1 } index.
  return ContactInquiry.findOne(filter)
    .select('trackingCode stage state stageTimes.assignedAt')
    .lean();
}

/** How to say it to a dispatcher, in one sentence they can act on. */
function blockedReason(worker, job) {
  const who = (worker && worker.fullName) || 'This worker';
  const code = (job && job.trackingCode) ? ` (${job.trackingCode})` : '';
  const where = (job && job.state) ? ` in ${job.state}` : '';
  const doing = job && job.stage === 'assigned'
    ? 'has just been given a job'
    : 'is already on the way to a job';
  return `${who} ${doing}${where}${code} and has not started it yet. `
    + 'Sending them to a second address now means somebody is waiting for a professional who is not coming. '
    + 'They become available again as soon as they validate that client\'s arrival code.';
}

/**
 * Best-effort variant for paths where a failed lookup must not stop the work.
 * Returns an empty set on error: the matcher then offers a slightly stale list,
 * which is a far better failure than a client seeing no professionals at all.
 */
async function busyWorkerIdsSafe(opts) {
  try {
    return await busyWorkerIds(opts);
  } catch (err) {
    logger.warn(`Eligibility lookup failed, offering an unfiltered list: ${err.message}`);
    return new Set();
  }
}

module.exports = {
  BUSY_STAGES,
  busyWorkerIds,
  busyWorkerIdsSafe,
  blockingJobFor,
  blockedReason,
};
