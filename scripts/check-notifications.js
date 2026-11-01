// The notification feed and worker availability, against the REAL controllers.
//
// Two properties carry most of the value here and neither is obvious from
// reading the code:
//
//   1. A notification is RECORDED even when the push is not sent. Push
//      disabled, no device registered, the category switched off — the record
//      still exists, because a preference is about whether to interrupt someone,
//      not about whether they may know. If this ever regresses the feed goes
//      quietly half-empty and nobody notices until someone asks why they were
//      not told.
//
//   2. The client feed is addressed by the SAME rule as their bookings: email,
//      or a phone that has actually been verified. Loosen it and you hand
//      someone else's notifications to whoever claimed the number.
//
// No database: the models are stubbed and the controllers are the real ones.

process.env.NODE_ENV = 'test';
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');

const logger = require(ROOT + '/utils/logger');
['info', 'warn', 'debug', 'error'].forEach((k) => { logger[k] = () => {}; });

/* ── Stub the models ──────────────────────────────────────────────────────── */
const Notification = require(ROOT + '/models/Notification');
const Worker = require(ROOT + '/models/Worker');

let ROWS = [];      // what the feed holds
let nextId = 1;

const matches = (row, filter) => Object.entries(filter).every(([k, v]) => {
  if (k === '$or') return v.some((sub) => matches(row, sub));
  if (v === null) return row[k] == null;
  if (v && typeof v === 'object' && '$in' in v) return v.$in.includes(row[k]);
  return String(row[k]) === String(v);
});

Notification.create = async (doc) => {
  const row = Object.assign({ _id: 'n' + (nextId++), readAt: null, createdAt: new Date() }, doc);
  ROWS.push(row);
  return row;
};
Notification.find = (filter) => ({
  sort: () => ({ limit: () => ({ lean: async () => ROWS.filter((r) => matches(r, filter)) }) }),
});
Notification.countDocuments = async (filter) => ROWS.filter((r) => matches(r, filter)).length;
Notification.updateMany = async (filter, update) => {
  ROWS.filter((r) => matches(r, filter)).forEach((r) => Object.assign(r, update.$set));
  return { modifiedCount: 0 };
};
Notification.findOneAndDelete = async (filter) => {
  const i = ROWS.findIndex((r) => matches(r, filter));
  if (i === -1) return null;
  return ROWS.splice(i, 1)[0];
};

let WORKER_DOC = null;
Worker.findById = (id) => ({
  select: () => ({ lean: async () => WORKER_DOC }),
});
Worker.updateOne = () => ({ catch: () => {} });
Worker.updateMany = async () => ({ modifiedCount: 0 });

const push = require(ROOT + '/utils/push');
const notifications = require(ROOT + '/controllers/notificationController');
const workerAuth = require(ROOT + '/controllers/workerAuthController');

/* ── Helpers ──────────────────────────────────────────────────────────────── */
function call(handler, req) {
  return new Promise((resolve) => {
    let out = null, code = 200, err = null;
    const res = {
      status: (c) => { code = c; return res; },
      json: (b) => { out = b; resolve({ out, code, err }); return res; },
    };
    Promise.resolve(handler(req, res, (e) => { err = e; resolve({ out, code, err }); }));
  });
}

// The feed write is fire-and-forget, so give the microtask a turn to land.
const settle = () => new Promise((r) => setTimeout(r, 20));

let pass = 0; const fails = [];
async function ok(name, fn) {
  try { await fn(); pass++; console.log('  ok    ' + name); }
  catch (e) { fails.push(name); console.log('  FAIL  ' + name + '\n        ' + e.message); }
}

const MSG = (type) => ({
  title: 'New message',
  body: 'Your professional sent you a message.',
  data: { type, code: 'EBU-AAA111' },
});

(async () => {
  console.log('\n1. A notification is recorded even when no push goes out');

  await ok('push disabled — the record is still written', async () => {
    ROWS = []; process.env.PUSH_ENABLED = 'false';
    await push.notifyWorker('w1', MSG('job_message'));
    await settle();
    assert.strictEqual(ROWS.length, 1, 'nothing was recorded');
    assert.strictEqual(ROWS[0].audience, 'worker');
    assert.strictEqual(ROWS[0].title, 'New message');
    delete process.env.PUSH_ENABLED;
  });

  await ok('the worker has that category switched OFF — still recorded', async () => {
    ROWS = [];
    WORKER_DOC = { _id: 'w1', pushTokens: [], notificationPrefs: { messages: false } };
    await push.notifyWorker('w1', MSG('job_message'));
    await settle();
    assert.strictEqual(ROWS.length, 1,
      'switching off the interruption also lost the record — a preference is '
      + 'about the buzz, not about being allowed to know');
  });

  await ok('no device registered — still recorded', async () => {
    ROWS = [];
    WORKER_DOC = { _id: 'w1', pushTokens: [], notificationPrefs: {} };
    await push.notifyWorker('w1', MSG('job_assigned'));
    await settle();
    assert.strictEqual(ROWS.length, 1);
    assert.strictEqual(ROWS[0].type, 'job_assigned');
  });

  await ok('a client booking is recorded against its email AND phone', async () => {
    ROWS = []; process.env.PUSH_ENABLED = 'false';
    await push.notifyBooking(
      { _id: 'b1', email: 'Ada@Example.com', phone: '+234 801 234 5678', pushTokens: [] },
      MSG('job_message'),
    );
    await settle();
    assert.strictEqual(ROWS.length, 1, 'nothing recorded for the client');
    assert.strictEqual(ROWS[0].audience, 'client');
    assert.strictEqual(ROWS[0].email, 'ada@example.com', 'the email was not normalised');
    assert.strictEqual(ROWS[0].phone10, '8012345678', 'the phone was not normalised to 10 digits');
    assert.strictEqual(String(ROWS[0].booking), 'b1');
    delete process.env.PUSH_ENABLED;
  });

  console.log('\n2. The client feed is addressed like their bookings');

  const seed = () => {
    ROWS = [
      { _id: 'n1', audience: 'client', email: 'ada@example.com', phone10: '8012345678',
        title: 'Hers', body: '', data: {}, readAt: null, createdAt: new Date() },
      { _id: 'n2', audience: 'client', email: 'someone@else.com', phone10: '9990000000',
        title: 'NOT hers', body: '', data: {}, readAt: null, createdAt: new Date() },
      { _id: 'n3', audience: 'worker', worker: 'w1',
        title: 'A worker one', body: '', data: {}, readAt: null, createdAt: new Date() },
    ];
  };

  await ok('matches on a VERIFIED email', async () => {
    seed();
    const { out } = await call(notifications.clientList,
      { client: { email: 'ada@example.com', emailVerifiedAt: new Date(), phone: '08012345678' } });
    const titles = out.data.map((d) => d.title);
    assert.deepStrictEqual(titles, ['Hers'], 'got: ' + JSON.stringify(titles));
  });

  // NEW-64: signing up with somebody else's address must not hand over their feed.
  // NEW-68: a client who has not verified yet still sees what was sent to THEIR
  // account (a paid order, an appointment), by session, and nothing else.
  await ok('the account itself matches its own notifications', async () => {
    seed();
    ROWS.push({ _id: 'n4', audience: 'client', client: 'acc-ada', email: 'ada@example.com', phone10: null,
      title: 'Order paid', body: '', data: {}, readAt: null, createdAt: new Date() });
    const { out } = await call(notifications.clientList,
      { client: { _id: 'acc-ada', email: 'ada@example.com', phone: '08012345678' } });   // nothing verified
    const titles = out.data.map((d) => d.title);
    assert.deepStrictEqual(titles, ['Order paid'], 'got: ' + JSON.stringify(titles));
  });

  await ok('an UNVERIFIED email matches nothing on its own', async () => {
    seed();
    const { out } = await call(notifications.clientList,
      { client: { email: 'ada@example.com', phone: '08012345678' } });   // neither verified
    assert.strictEqual(out.data.length, 0,
      "an unverified email was matched: anyone who signed up with this address "
      + "would receive this client's notifications");
  });

  await ok('an UNVERIFIED phone matches nothing on its own', async () => {
    seed();
    const { out } = await call(notifications.clientList,
      { client: { email: null, phone: '08012345678' } });   // no phoneVerifiedAt
    assert.strictEqual(out.data.length, 0,
      "an unverified phone was matched — anyone who typed that number into a "
      + "booking form would receive this client's notifications");
  });

  await ok('a VERIFIED phone does match', async () => {
    seed();
    const { out } = await call(notifications.clientList,
      { client: { email: null, phone: '08012345678', phoneVerifiedAt: new Date() } });
    assert.deepStrictEqual(out.data.map((d) => d.title), ['Hers']);
  });

  await ok('an account with neither matches NOTHING, not everything', async () => {
    seed();
    const { out } = await call(notifications.clientList, { client: {} });
    assert.strictEqual(out.data.length, 0, 'an empty filter returned the whole collection');
  });

  await ok("a client never sees a worker's notifications", async () => {
    seed();
    const { out } = await call(notifications.clientList,
      { client: { email: 'ada@example.com' } });
    assert(!out.data.some((d) => d.title === 'A worker one'));
  });

  await ok("a worker never sees a client's", async () => {
    seed();
    const { out } = await call(notifications.workerList, { worker: { _id: 'w1' } });
    assert.deepStrictEqual(out.data.map((d) => d.title), ['A worker one']);
  });

  console.log('\n3. Reading, and the badge');

  await ok('listing reports the unread count it is about to clear', async () => {
    seed();
    const { out } = await call(notifications.workerList, { worker: { _id: 'w1' } });
    assert.strictEqual(out.unread, 1, 'the screen could not say "1 new" on the load that cleared it');
    await settle();
    assert(ROWS.find((r) => r._id === 'n3').readAt, 'listing did not mark it read');
  });

  await ok('a second listing reports zero', async () => {
    const { out } = await call(notifications.workerList, { worker: { _id: 'w1' } });
    assert.strictEqual(out.unread, 0);
  });

  await ok('the badge route does NOT mark anything read', async () => {
    seed();
    const { out } = await call(notifications.workerUnread, { worker: { _id: 'w1' } });
    assert.strictEqual(out.data.unread, 1);
    await settle();
    assert.strictEqual(ROWS.find((r) => r._id === 'n3').readAt, null,
      'checking the badge cleared the badge');
  });

  await ok('deleting is scoped to your own feed', async () => {
    seed();
    const mine = await call(notifications.workerRemove,
      { worker: { _id: 'w1' }, params: { id: '507f1f77bcf86cd799439011' } });
    assert(mine.err, 'an id that is not on this feed was accepted');
    assert.strictEqual(mine.err.statusCode || mine.err.status, 404);
  });

  console.log('\n4. Worker availability');

  const workerReq = (isAvailable, current) => ({
    body: { isAvailable },
    worker: {
      _id: 'w1', workerNumber: 'EBW-001', isAvailable: current,
      availabilityChangedAt: null,
      save: async function () { return this; },
    },
  });

  await ok('a worker can go off duty, and the time is stamped', async () => {
    const req = workerReq(false, true);
    const { out, err } = await call(workerAuth.updateAvailability, req);
    assert(!err, err && err.message);
    assert.strictEqual(req.worker.isAvailable, false);
    assert(req.worker.availabilityChangedAt, 'no timestamp — the admin cannot see how long');
    assert.strictEqual(out.data.worker.isAvailable, false, 'the response did not reflect it');
  });

  await ok('setting it to what it already is does NOT move the timestamp', async () => {
    const req = workerReq(false, false);
    req.worker.availabilityChangedAt = new Date('2026-08-01T09:00:00Z');
    await call(workerAuth.updateAvailability, req);
    assert.strictEqual(req.worker.availabilityChangedAt.toISOString(), '2026-08-01T09:00:00.000Z',
      '"off duty · 3h" would measure when they last opened the app, not how long they have been off');
  });

  await ok('anything that is not a boolean is refused', async () => {
    for (const bad of ['yes', 1, null, undefined, {}]) {
      const { err } = await call(workerAuth.updateAvailability, workerReq(bad, true));
      assert(err, JSON.stringify(bad) + ' was accepted');
      assert.strictEqual(err.statusCode || err.status, 400);
    }
  });

  await ok('a worker with no value stored reads as AVAILABLE, not off duty', async () => {
    const req = workerReq(true, undefined);
    const { out } = await call(workerAuth.updateAvailability, req);
    assert.strictEqual(out.data.worker.isAvailable, true,
      'a worker created before the field existed would show as off duty');
  });

  console.log(`\n${pass} passed, ${fails.length} failed\n`);
  process.exit(fails.length ? 1 : 0);
})();
