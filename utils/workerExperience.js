// utils/workerExperience.js
// A worker's record in ONE kind of work, rather than in two numbers.
//
// WHY
// ---
// `Worker.jobsCompleted` and `Worker.rating` are a whole career summarised. For
// most of this roster that is the right summary, and it stops being the right
// summary the moment one person covers two trades — which is the normal case
// here, and the entire point of `subProfessions` and the Web Development
// profession graph.
//
// A client booking UI/UX design was being shown "214 jobs" that were all
// electrical. The number was true and the impression it gave was false.
//
// WHERE IT IS WRITTEN
// -------------------
// The same two moments the global figures are, and never anywhere else:
//
//   count   when PAYMENT IS CONFIRMED, not when a worker says they finished.
//           That rule already exists for `jobsCompleted` and the reasoning is
//           recorded in paymentController — "completed" is the worker's claim,
//           and the client has not agreed to it with money yet.
//   rating  when the client reviews the job.
//
// WHERE IT IS READ
// ----------------
// The matcher's ranking, so the best ELECTRICIAN is offered first rather than
// whoever has done the most jobs of any kind. And the admin's worker record,
// because "what is this person actually experienced at" is a question an admin
// asks before assigning somebody by hand.
//
// NOT the candidate payload the client reads. That still carries the global
// figures — no app release needed, and a worker's overall standing is real
// information. Narrowing what a CLIENT sees to one category is a decision about
// how EBUTECH presents people; this file just makes it possible.

'use strict';

const logger = require('./logger');

/** The booking's category as an { id, name } pair, or null. */
function categoryOf(job) {
  const c = job && job.serviceCategory;
  const id = c && (c.id || c._id);
  return id ? { id, name: c.name } : null;
}

/** This worker's row for a category, or null. Accepts a doc or a lean object. */
function entryFor(worker, categoryId) {
  if (!worker || !categoryId) return null;
  return ((worker.byCategory) || [])
    .find((e) => e && String(e.categoryId) === String(categoryId)) || null;
}

/**
 * What this worker has done IN THIS CATEGORY, with the global figures alongside.
 *
 * Both, deliberately. "New to this, 200 jobs overall" is a different and more
 * useful sentence than either half on its own, and it is the sentence an admin
 * deciding on a manual assignment actually wants.
 */
function experienceIn(worker, categoryId) {
  const e = entryFor(worker, categoryId);
  const g = (worker && worker.rating) || {};
  return {
    inCategory: {
      jobsCompleted: (e && e.jobsCompleted) || 0,
      rating: e && e.rating && e.rating.count > 0
        ? { avg: e.rating.avg, count: e.rating.count }
        : null,
    },
    overall: {
      jobsCompleted: (worker && worker.jobsCompleted) || 0,
      rating: g.count > 0 ? { avg: g.avg, count: g.count } : null,
    },
  };
}

/**
 * Count one completed job against a category.
 *
 * A single atomic update, and it has to cope with the row not existing yet —
 * which is every worker's first job in a category, so it is the common path
 * rather than an edge. `$` cannot create a missing array element, so this tries
 * the update that assumes a row and falls back to pushing one. Both are
 * conditional on the row's presence, so two confirmations landing together
 * cannot create two rows for the same category.
 *
 * Never throws (rule 6): a statistic must not roll back a payment.
 */
async function countCompletedJob(Worker, workerId, job) {
  try {
    const cat = categoryOf(job);
    if (!workerId || !cat) return;

    const bumped = await Worker.updateOne(
      { _id: workerId, 'byCategory.categoryId': cat.id },
      {
        $inc: { 'byCategory.$.jobsCompleted': 1 },
        // Refresh the snapshot while we are here, so a renamed category stops
        // being wrong on the next job rather than staying wrong forever.
        $set: { 'byCategory.$.name': cat.name },
      },
    );
    if (bumped && (bumped.modifiedCount || bumped.nModified)) return;

    await Worker.updateOne(
      { _id: workerId, 'byCategory.categoryId': { $ne: cat.id } },
      {
        $push: {
          byCategory: {
            categoryId: cat.id,
            name: cat.name,
            jobsCompleted: 1,
            rating: { avg: 0, count: 0 },
          },
        },
      },
    );
  } catch (err) {
    logger.warn(`Per-category job count failed: ${err.message}`);
  }
}

/**
 * Fold one review into a category's running average.
 *
 * Read-modify-write rather than an atomic `$inc`, because an average is not an
 * increment. The window for a lost update is the gap between the read and the
 * write, and two reviews for the same worker in the same category in that gap
 * is not a thing that happens at this volume — one review per job, submitted by
 * hand by a person. The GLOBAL average in contactController is computed the
 * same way for the same reason; a different answer here would be two rules.
 */
function applyReviewInPlace(worker, job, stars) {
  const cat = categoryOf(job);
  if (!worker || !cat || !(stars >= 1 && stars <= 5)) return;

  worker.byCategory = worker.byCategory || [];
  let e = entryFor(worker, cat.id);
  if (!e) {
    worker.byCategory.push({
      categoryId: cat.id, name: cat.name, jobsCompleted: 0, rating: { avg: 0, count: 0 },
    });
    e = worker.byCategory[worker.byCategory.length - 1];
  }
  e.name = cat.name;
  e.rating = e.rating || { avg: 0, count: 0 };
  const prevCount = e.rating.count || 0;
  const prevAvg = e.rating.avg || 0;
  const count = prevCount + 1;
  e.rating.avg = Math.round(((prevAvg * prevCount + stars) / count) * 100) / 100;
  e.rating.count = count;
}

module.exports = {
  categoryOf,
  entryFor,
  experienceIn,
  countCompletedJob,
  applyReviewInPlace,
};
