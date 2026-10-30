#!/usr/bin/env node
/**
 * recount-jobs-completed.js — make every worker's job count mean "paid for".
 *
 * WHY THIS EXISTS
 * ---------------
 * `Worker.jobsCompleted` used to be incremented the moment a WORKER marked a
 * job complete. That is the worker's own claim that they finished; the client
 * had not yet agreed to it with money. So a professional's public profile
 * advertised jobs nobody had paid for — and that number is what a client reads
 * when they are deciding whether to let somebody into their house.
 *
 * The rule changed (the increment now happens when payment is confirmed, in
 * `paymentController`), but every count recorded before that is still wrong,
 * and wrong in the flattering direction. This recomputes them from the record.
 *
 * WHAT COUNTS
 * -----------
 * A job is counted for the worker it was assigned to when the CLIENT HAS PAID:
 *
 *   payment.status === 'paid'   OR   stage is 'paid' or 'closed'
 *
 * Both, not just the first, because a job can be closed as settled by an admin
 * without a Paystack record behind it — cash reconciled off-platform, a job
 * from before payments were wired. Counting only `payment.status` would erase
 * work those professionals really did and really were paid for, which is the
 * same unfairness as the bug, pointing the other way.
 *
 * `cancelled` never counts, whatever else is on the booking.
 *
 * Run:  node scripts/recount-jobs-completed.js            (report only)
 *       node scripts/recount-jobs-completed.js --apply    (write the fix)
 *
 * The default is a DRY RUN. This rewrites a number on every professional's
 * public profile; it should be read before it is run.
 */
'use strict';

require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../config/database');
const ContactInquiry = require('../models/ContactInquiry');
const Worker = require('../models/Worker');

/** The one definition of a job that counts. Exported so a check can assert it. */
const PAID_MATCH = {
  'assignedWorker.id': { $ne: null },
  stage: { $nin: ['cancelled'] },
  $or: [
    { 'payment.status': 'paid' },
    { stage: { $in: ['paid', 'closed'] } },
  ],
};

async function main() {
  const apply = process.argv.includes('--apply');

  await connectDB();
  const db = mongoose.connection.db;
  console.log(`\nDatabase: ${db.databaseName}`);
  console.log(apply ? 'Mode: APPLY — counts will be written\n' : 'Mode: dry run — nothing will be written\n');

  // One aggregate, not a query per worker.
  const rows = await ContactInquiry.aggregate([
    { $match: PAID_MATCH },
    { $group: { _id: '$assignedWorker.id', paid: { $sum: 1 } } },
  ]);
  const paidBy = new Map(rows.map((r) => [String(r._id), r.paid]));

  const workers = await Worker.find({}).select('fullName workerNumber jobsCompleted').lean();
  if (!workers.length) { console.log('No workers on this database.\n'); return; }

  const changes = [];
  workers.forEach((w) => {
    const was = w.jobsCompleted || 0;
    const now = paidBy.get(String(w._id)) || 0;
    if (was !== now) changes.push({ w, was, now });
  });

  if (!changes.length) {
    console.log(`✓ all ${workers.length} workers already count only paid jobs.\n`);
    return;
  }

  console.log(`${changes.length} of ${workers.length} workers have a count that does not `
    + 'match the jobs actually paid for:\n');
  changes
    .sort((a, z) => (z.was - z.now) - (a.was - a.now))
    .forEach(({ w, was, now }) => {
      const delta = now - was;
      console.log(`  ${String(w.workerNumber || '—').padEnd(10)} `
        + `${String(w.fullName || '').slice(0, 28).padEnd(30)} `
        + `${String(was).padStart(4)} → ${String(now).padStart(4)}  `
        + `(${delta > 0 ? '+' : ''}${delta})`);
    });

  const over = changes.filter((c) => c.now < c.was).length;
  const under = changes.filter((c) => c.now > c.was).length;
  console.log(`\n  ${over} counted too HIGH (jobs finished but never paid for)`);
  console.log(`  ${under} counted too LOW`);

  if (!apply) {
    console.log('\nDry run. Re-run with --apply to write these.\n');
    return;
  }

  /* One bulk write, and `$set` rather than `$inc`: this is a recount, so the
     stored value is replaced by the computed one. An `$inc` of the difference
     would race with a payment confirmed while this script is running. */
  const ops = changes.map(({ w, now }) => ({
    updateOne: { filter: { _id: w._id }, update: { $set: { jobsCompleted: now } } },
  }));
  const res = await Worker.bulkWrite(ops, { ordered: false });
  console.log(`\n✓ ${res.modifiedCount} worker record${res.modifiedCount === 1 ? '' : 's'} corrected.\n`);

  // Read it back rather than trusting the write count.
  const after = await Worker.find({ _id: { $in: changes.map((c) => c.w._id) } })
    .select('jobsCompleted').lean();
  const stillWrong = after.filter((w) => {
    const want = paidBy.get(String(w._id)) || 0;
    return (w.jobsCompleted || 0) !== want;
  });
  if (stillWrong.length) throw new Error(`${stillWrong.length} record(s) did not take the new count`);
  console.log('  verified: every corrected record reads back at its computed value.\n');
}

module.exports = { PAID_MATCH };

if (require.main === module) {
  main()
    .catch((err) => { console.error(`\n✗ ${err.message}\n`); process.exitCode = 1; })
    .finally(() => mongoose.connection.close().catch(() => {}));
}
