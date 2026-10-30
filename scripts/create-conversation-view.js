#!/usr/bin/env node
/**
 * create-conversation-view.js — the `conversations` view, in the database.
 *
 * WHAT THIS IS
 * ------------
 * A read-only MongoDB VIEW called `conversations`: one document per EBUCHAT
 * conversation, denormalised, newest activity first, with the whole thread
 * inline in order. Open Compass or Atlas, click `conversations`, and you are
 * reading conversations rather than assembling them.
 *
 *   db.conversations.find({ code: 'EBU-AB12CD' })          one booking
 *   db.conversations.find({ 'worker.number': 'EBU-W-014' }) everything one
 *                                                           professional said
 *   db.conversations.find({ threadOpen: true })            live threads
 *   db.conversations.find().limit(50)                      the newest 50
 *
 * WHY A VIEW AND NOT A SCREEN IN THE ADMIN PORTAL
 * ----------------------------------------------
 * Because a list of everyone's private messages, sitting behind a tab in a
 * dashboard that stays logged in on somebody's laptop, becomes a thing people
 * read casually. Monitoring should be possible and should not be ambient.
 *
 * WHY A VIEW AND NOT A COLLECTION
 * -------------------------------
 * A view CANNOT BE WRITTEN TO. Mongo refuses inserts, updates and deletes on
 * one, by construction and not by permission — so nobody editing a conversation
 * while reading it is not a policy anybody has to remember. It also holds no
 * data of its own: it is computed on read, so it can never drift from the
 * messages it is showing, and it costs nothing to keep.
 *
 * WHAT THIS DOES NOT FIX, STATED PLAINLY
 * --------------------------------------
 * 1. DATABASE ACCESS IS ALL-OR-NOTHING. Whoever can open Atlas to read this
 *    can also edit a payout, change a rating, or drop a collection. Moving
 *    monitoring out of the admin portal narrows WHO can do it and widens WHAT
 *    that person can do. The fix is a database user granted `find` on this
 *    view and nothing else — see READ_ONLY_ROLE at the bottom of this file.
 * 2. NOBODY IS LOGGED. A Compass query leaves no record of who read whose
 *    messages, or when. Under the NDPA these are personal data; "we cannot say
 *    who looked" is the part that is hard to answer if it is ever asked.
 *
 * Run:  node scripts/create-conversation-view.js
 *       node scripts/create-conversation-view.js --drop     (remove it)
 *       node scripts/create-conversation-view.js --explain  (print, don't run)
 *
 * Re-running is safe: the view is dropped and recreated, and no message is
 * touched — the pipeline only reads.
 *
 * RE-RUN IT WHEN THE FOUR-HOUR WINDOW CHANGES. Mongo stores the pipeline as it
 * was at creation, so a view created today keeps saying four hours even after
 * the API has moved to six. `scripts/check-conversation-view.js` cannot catch
 * that — it reads this file, which is always current — and neither can
 * anything else without a database to look at. It is one command; the drift is
 * silent, and it is the one thing about this view worth remembering.
 */
'use strict';

require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../config/database');

/* The four hours after completion during which a thread still accepts
   messages. Imported rather than restated: this file would otherwise be a
   second copy of the rule, free to disagree with the one the product runs. */
const { OPEN_AFTER_COMPLETION_MS } = require('../controllers/jobMessageController');

const VIEW = 'conversations';
const BOOKINGS = 'contactinquiries';
const MESSAGES = 'jobmessages';
const WORKERS = 'workers';

/**
 * The pipeline.
 *
 * ORDER MATTERS FOR MORE THAN CORRECTNESS. A `$match` in a query against a
 * view is appended to this pipeline and then pushed as far forward as the
 * optimiser can move it — which for a field that comes off the booking
 * (`code`, `stage`, `worker.id`) means all the way to the front, onto an
 * index, before either `$lookup` runs. That is why the lookups come after the
 * cheap projection and why nothing renames a booking field before them.
 */
function pipeline() {
  return [
    /* The thread, in order. `let`/`pipeline` rather than localField so the
       messages arrive sorted and trimmed to the fields that are actually a
       conversation — `readAt` is bookkeeping for an unread badge and `__v` is
       noise in a transcript. */
    {
      $lookup: {
        from: MESSAGES,
        let: { bid: '$_id' },
        pipeline: [
          { $match: { $expr: { $eq: ['$booking', '$$bid'] } } },
          { $sort: { createdAt: 1 } },
          {
            $project: {
              _id: 0,
              at: '$createdAt',
              from: 1,
              author: { $ifNull: ['$authorName', null] },
              body: 1,
              readByOtherSide: { $ne: ['$readAt', null] },
            },
          },
        ],
        as: 'messages',
      },
    },

    /* Only bookings that ARE a conversation: somebody was assigned, or
       somebody wrote. A form submission nobody was assigned to and nobody
       wrote on is not a conversation, and the view would otherwise be mostly
       those.

       The second arm is not redundant. A message can only be written while a
       worker is assigned, but the assignment can be cleared afterwards — and a
       conversation that has already happened must not disappear from the
       record because of an admin edit made later. That is precisely the case
       somebody monitoring would want to see.

       AFTER the lookup, because there is no message count on a booking to
       filter on before it. A user's own `find({ code })` still reaches the
       index: the optimiser moves a `$match` on a booking field ahead of a
       `$lookup` it does not reference. */
    { $match: { $or: [{ 'assignedWorker.id': { $ne: null } }, { 'messages.0': { $exists: true } }] } },

    /* The worker's NUMBER, which is how EBUTECH refers to a professional and
       is the one identifier not stamped onto the booking. Everything else
       about the worker is read off the booking's own snapshot on purpose: a
       professional who later changes their name must not silently rewrite who
       was talking in a conversation that already happened. */
    {
      $lookup: {
        from: WORKERS,
        let: { wid: '$assignedWorker.id' },
        pipeline: [
          { $match: { $expr: { $eq: ['$_id', '$$wid'] } } },
          { $project: { _id: 0, workerNumber: 1 } },
        ],
        as: '_w',
      },
    },

    {
      $addFields: {
        _last: { $last: '$messages' },
        _first: { $first: '$messages' },
        _completedAt: '$stageTimes.completedAt',
      },
    },

    {
      $project: {
        _id: 1,

        // ── What job this is ──
        code: '$trackingCode',
        service: {
          $ifNull: ['$specificService.name', { $ifNull: ['$serviceCategory.name', 'Service request'] }],
        },
        category: '$serviceCategory.name',
        stage: { $ifNull: ['$stage', 'requested'] },
        isRemote: { $ifNull: ['$isRemote', false] },

        // ── Who is talking ──
        client: { name: '$name', phone: '$phone', email: '$email' },
        worker: {
          id: '$assignedWorker.id',
          number: { $ifNull: [{ $first: '$_w.workerNumber' }, null] },
          name: '$assignedWorker.name',
          profession: '$assignedWorker.profession',
          phone: '$assignedWorker.phone',
        },

        // ── The shape of the conversation, before you read a word of it ──
        messageCount: { $size: '$messages' },
        fromClient: {
          $size: { $filter: { input: '$messages', cond: { $eq: ['$$this.from', 'client'] } } },
        },
        fromWorker: {
          $size: { $filter: { input: '$messages', cond: { $eq: ['$$this.from', 'worker'] } } },
        },
        /* Unread BY THE OTHER SIDE — a conversation where one party has said
           six things nobody has opened reads very differently from one where
           they are talking. */
        unread: {
          $size: { $filter: { input: '$messages', cond: { $eq: ['$$this.readByOtherSide', false] } } },
        },

        startedAt: { $ifNull: ['$_first.at', '$createdAt'] },
        lastMessageAt: { $ifNull: ['$_last.at', null] },
        lastMessageFrom: { $ifNull: ['$_last.from', null] },
        /* The sort key, and the only ordering an inbox can sensibly have. A
           thread with no messages yet still belongs in the list, ordered by
           when the job was booked. */
        lastActivityAt: { $ifNull: ['$_last.at', { $ifNull: ['$updatedAt', '$createdAt'] }] },

        // ── Whether it is still a channel, by the same rule the product uses ──
        completedAt: '$_completedAt',
        closesAt: {
          $cond: [
            { $ifNull: ['$_completedAt', false] },
            { $add: ['$_completedAt', OPEN_AFTER_COMPLETION_MS] },
            null,
          ],
        },
        threadOpen: {
          $cond: [
            { $in: [{ $ifNull: ['$stage', 'requested'] }, ['closed', 'cancelled']] },
            false,
            {
              $cond: [
                { $ifNull: ['$_completedAt', false] },
                { $lt: [{ $subtract: ['$$NOW', '$_completedAt'] }, OPEN_AFTER_COMPLETION_MS] },
                true,
              ],
            },
          ],
        },

        // ── The conversation itself ──
        messages: 1,
      },
    },

    /* "Arranged accordingly": newest conversation first, which is the only
       ordering an inbox can sensibly have.

       This is a blocking sort with no index behind it — `lastActivityAt` is
       computed above and cannot have one. That is fine here and worth knowing
       why: a targeted read (`find({ code })`, `find({ 'worker.number': … })`)
       has its `$match` pushed ahead of both lookups and the sort, so it never
       reaches this stage with more than a handful of documents; and a full
       listing spills to disk rather than failing, because MongoDB 6+ has
       `allowDiskUseByDefault` on. Page a full sweep with `.limit()` anyway. */
    { $sort: { lastActivityAt: -1 } },
  ];
}

/* The indexes the view leans on. A view has none of its own — every query
   against it runs on the BASE collections' indexes, so these are what stop
   `find({ code })` turning into a collection scan plus a lookup per booking.
   All three already exist in the models; created here too so that a database
   restored from a dump without them still answers quickly. */
const INDEXES = [
  [BOOKINGS, { trackingCode: 1 }, 'a conversation looked up by booking code'],
  [BOOKINGS, { 'assignedWorker.id': 1, stage: 1 }, "one professional's conversations"],
  [MESSAGES, { booking: 1, createdAt: 1 }, 'the $lookup that pulls a thread in order'],
];

/** The Atlas role that closes gap 1 above. Printed, not applied — granting
 *  database roles is not something a script in a repo should be doing. */
const READ_ONLY_ROLE = `
  // Atlas → Database Access → Add New Database User → Custom Role
  //   database:   ebutech
  //   collection: conversations
  //   action:     find
  // …and nothing else. That user can read every conversation and cannot
  // read a payout, edit a rating, or drop anything.
`;

async function main() {
  const args = process.argv.slice(2);
  const drop = args.includes('--drop');
  const explain = args.includes('--explain');

  if (explain) {
    console.log(JSON.stringify(pipeline(), null, 2));
    return;
  }

  await connectDB();
  const db = mongoose.connection.db;
  console.log(`\nDatabase: ${db.databaseName}`);

  /* NEVER DROP SOMETHING THAT IS NOT A VIEW.
     Dropping a view costs nothing — it holds no data — which is the only
     reason this script recreates rather than patches. If a real COLLECTION
     called `conversations` ever exists, dropping it would delete documents,
     and a script that quietly deletes documents is not a script anybody should
     run against production. Stop instead, and say what was found. */
  const existing = await db.listCollections({ name: VIEW }).toArray();
  if (existing.length) {
    const kind = existing[0].type || 'collection';
    if (kind !== 'view') {
      throw new Error(`"${VIEW}" already exists and is a ${kind}, not a view. `
        + 'Refusing to drop it — that would delete data. Rename or remove it by hand first.');
    }
    await db.dropCollection(VIEW);
    console.log(`  dropped the existing ${VIEW} view`);
  }
  if (drop) {
    console.log(`\n✓ ${VIEW} removed. No message was touched — a view holds no data.\n`);
    return;
  }

  await db.createCollection(VIEW, { viewOn: BOOKINGS, pipeline: pipeline() });
  console.log(`  created ${VIEW} on ${BOOKINGS}`);

  for (const [coll, spec, why] of INDEXES) {
    try {
      const name = await db.collection(coll).createIndex(spec);
      console.log(`  index ${coll}.${name} — ${why}`);
    } catch (err) {
      // An index that already exists under another name is fine; anything else
      // is worth saying out loud but is not a reason to leave the view uncreated.
      console.log(`  index on ${coll} skipped: ${err.message}`);
    }
  }

  /* ── Prove it works, rather than reporting that it was created ──────────
     A view with a broken pipeline is created happily and fails on the first
     read. So read it. */
  const total = await db.collection(VIEW).countDocuments();
  const sample = await db.collection(VIEW).find({}, {
    projection: { code: 1, stage: 1, messageCount: 1, threadOpen: 1, lastActivityAt: 1 },
  }).limit(5).toArray();

  console.log(`\n  ${total} conversation${total === 1 ? '' : 's'} in the view`);
  sample.forEach((c) => {
    const when = c.lastActivityAt ? new Date(c.lastActivityAt).toISOString().slice(0, 16).replace('T', ' ') : '—';
    console.log(`   ${String(c.code || '—').padEnd(14)} ${String(c.stage || '').padEnd(16)} `
      + `${String(c.messageCount).padStart(3)} msg  ${c.threadOpen ? 'open  ' : 'closed'}  ${when}`);
  });

  // Ordering is a property, not a hope: assert it rather than eyeballing it.
  const stamps = sample.map((c) => new Date(c.lastActivityAt || 0).getTime());
  const ordered = stamps.every((t, i) => i === 0 || stamps[i - 1] >= t);
  if (!ordered) throw new Error('the view came back out of order — the $sort is not holding');

  /* And it must refuse a write. This is the whole reason it is a view, and
     "we made it a view" is a claim, not a check. The insert is guarded twice —
     the type is confirmed first, and anything that somehow lands is deleted —
     because a verification step that leaves a fake booking in the database
     would be a worse bug than the one it is testing for. */
  const made = (await db.listCollections({ name: VIEW }).toArray())[0];
  if (!made || made.type !== 'view') {
    throw new Error(`${VIEW} was created as a ${made ? made.type : 'nothing'}, not a view`);
  }
  let refused = false;
  try {
    await db.collection(VIEW).insertOne({ code: 'EBU-NOPE00' });
  } catch (err) {
    // 166 is CommandNotSupportedOnView.
    refused = err.code === 166 || /view/i.test(err.message);
  }
  if (!refused) {
    await db.collection(VIEW).deleteOne({ code: 'EBU-NOPE00' }).catch(() => {});
    throw new Error(`${VIEW} accepted a write — it is not a read-only view`);
  }
  console.log('\n  verified: ordered newest-first, and writes are refused');

  console.log(`\n✓ ${VIEW} is ready.\n`);
  console.log('  Read it with:');
  console.log(`    db.${VIEW}.find({ code: 'EBU-XXXXXX' })`);
  console.log(`    db.${VIEW}.find({ 'worker.number': 'EBU-W-001' }).limit(20)`);
  console.log(`    db.${VIEW}.find({ threadOpen: true }).limit(20)`);
  console.log('\n  Nobody is logged reading this. To narrow who can:');
  console.log(READ_ONLY_ROLE);
}

/* The pipeline is exported so scripts/check-conversation-view.js can check it
   as a document — against the schemas, and against the API's own four-hour
   rule — in an environment with no Mongo to create it in. Which means this
   file must not connect to anything at require time: hence the guard. */
module.exports = { pipeline, META: { VIEW, BOOKINGS, MESSAGES, WORKERS }, READ_ONLY_ROLE };

if (require.main === module) {
  main()
    .catch((err) => { console.error(`\n✗ ${err.message}\n`); process.exitCode = 1; })
    .finally(() => mongoose.connection.close().catch(() => {}));
}
