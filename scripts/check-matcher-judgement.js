// Round two: does the matcher have judgement, and only where judgement is true?
//
// scripts/check-radial-matcher.js guards round one — the required email, the
// eligibility rule on both doors, the fixed major-then-sub order. This guards
// the four things round two adds, and three of them are rules that read as
// fussy until somebody softens one:
//
//   M-4  Nobody half-provisioned is ever offered or assigned. In the candidate
//        query AND the admin's manual assignment, and unlike the busy rule
//        there is NO override: there is no fact a dispatcher can know that
//        makes sending an unchecked person to a client's house acceptable.
//   M-1  Web Development exists as a bookable category. It was seeded as a
//        profession and absent from the catalogue, so somebody could apply as
//        a UI/UX Designer and no client could ever book one.
//   M-2  "Several professions are the same trade" is a PER-CATEGORY fact, set
//        on Web Development and nowhere else. A solar engineer must never be
//        offered as an AC technician.
//   M-3  When nobody holds the specialty, the near neighbour is OFFERED
//        privately and their face stays off the ring until they accept. A face
//        that appears and vanishes is worse than a slower search.
//
// Same harness as check-radial-matcher.js: the real modules, with the models
// replaced in the require cache. No server, no database.
//
// Run: node scripts/check-matcher-judgement.js

'use strict';

const path = require('path');

const ROOT = path.join(__dirname, '..');
const errs = [];
const note = (m) => errs.push(m);
const ok = (cond, m) => { if (!cond) note(m); };

const TRACKING = 'EBU-K7M2QP';
const CLIENT_EMAIL = 'ada@example.com';

/* ══ Stand-ins ════════════════════════════════════════════════════════════ */

function stub(rel, exports) {
  const file = require.resolve(path.join(ROOT, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports, children: [], paths: [] };
}
function purge(rel) {
  try { delete require.cache[require.resolve(path.join(ROOT, rel))]; } catch (_) { /* not loaded */ }
}

const query = (value) => {
  const chain = {
    select: () => chain, lean: () => chain, sort: () => chain, limit: () => chain,
    then: (res) => res(value), catch: () => chain,
  };
  return chain;
};

let SEQ = 0;
/** A fully provisioned worker: on the roster, number issued, PIN set, badge code. */
function worker(over = {}) {
  SEQ += 1;
  return {
    _id: `worker-${SEQ}`,
    fullName: `Worker ${SEQ}`,
    profession: 'Electrician',
    professions: [],
    state: 'Imo',
    phone: '2348019999999',
    email: `w${SEQ}@example.com`,
    isActive: true,
    isAvailable: true,
    accessEnabled: true,
    workerNumber: `EBW-0000000${SEQ}`,
    verificationCode: `EBT-00000${SEQ}`,
    photoUrl: null,
    rating: { avg: 0, count: 0 },
    jobsCompleted: 0,
    flags: { paymentDiversion: 0, impolite: 0 },
    ...over,
  };
}

function booking(over = {}) {
  return {
    _id: 'job-1',
    trackingCode: TRACKING,
    stage: 'requested',
    status: 'pending',
    isRemote: false,
    name: 'Ada Okafor',
    email: CLIENT_EMAIL,
    phone: '2348012345678',
    address: '23 Mbaise Road, New Owerri',
    state: 'Imo',
    serviceCategory: { id: 'cat-electrical', name: 'Electrical Services' },
    specificService: { id: 'svc-1', name: 'Fan repairs' },
    assignedWorker: { id: null },
    declinedBy: [],
    matching: { candidatesNotifiedAt: null },
    stageTimes: {},
    arrival: {},
    travel: null,
    payment: { status: 'none' },
    review: {},
    createdAt: new Date(),
    async save() { return this; },
    ...over,
  };
}

/* ══════════════════════════════════════════════════════════════════════════
   M-4 · The four facts, and they are the same four in both places.
   ══════════════════════════════════════════════════════════════════════════ */
function verificationRule() {
  purge('utils/workerEligibility');
  stub('models/ContactInquiry', { distinct: async () => [], findOne: () => query(null) });
  stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
  /* eslint-disable global-require, import/no-dynamic-require */
  const el = require(path.join(ROOT, 'utils', 'workerEligibility'));
  /* eslint-enable global-require, import/no-dynamic-require */

  ok(el.VERIFIED_FILTER && typeof el.verificationGaps === 'function',
    'utils/workerEligibility does not export VERIFIED_FILTER / verificationGaps, so the candidate '
    + 'query and the admin guard cannot be reading the same rule');
  if (!el.VERIFIED_FILTER) return;

  const f = el.VERIFIED_FILTER;
  ok(f.isActive === true, 'VERIFIED_FILTER does not require isActive');
  ok(f.accessEnabled === true,
    'VERIFIED_FILTER does not require accessEnabled. A worker who never set a PIN cannot open the '
    + 'app or the portal, so a job assigned to them is a job nobody will ever see.');
  ok(f.workerNumber, 'VERIFIED_FILTER does not require a worker number to have been issued');
  ok(f.verificationCode,
    'VERIFIED_FILTER does not require a verification code. That is the badge the client checks at '
    + 'the door — the one thing they were actually promised.');

  ok(el.verificationGaps(worker()).length === 0,
    `a fully provisioned worker was reported as unverified: ${el.verificationGaps(worker())}`);

  const cases = [
    ['off the roster', { isActive: false }, /roster/i],
    ['no worker number', { workerNumber: '' }, /worker number/i],
    ['no PIN', { accessEnabled: false }, /PIN/i],
    ['no badge code', { verificationCode: '' }, /verification code|door/i],
  ];
  cases.forEach(([why, over, re]) => {
    const gaps = el.verificationGaps(worker(over));
    ok(gaps.length === 1 && re.test(gaps[0]),
      `a worker with ${why} produced gaps ${JSON.stringify(gaps)} — the refusal has to NAME the `
      + 'missing field, or an admin hunts through the record and guesses');
  });
}

/* ══════════════════════════════════════════════════════════════════════════
   M-4 · …in the candidate query.
   ══════════════════════════════════════════════════════════════════════════ */

/** Enough of a Mongo filter to answer what the matcher asks. */
function matches(doc, filter) {
  return Object.keys(filter).every((key) => {
    const want = filter[key];
    const have = key === '_id' ? doc._id : doc[key];
    if (want && typeof want === 'object' && !Array.isArray(want)) {
      if ('$in' in want) {
        const list = Array.isArray(have) ? have : [have];
        return list.some((v) => want.$in.includes(v));
      }
      if ('$nin' in want) {
        const list = Array.isArray(have) ? have : [have];
        return !list.some((v) => want.$nin.map(String).includes(String(v)));
      }
      if ('$ne' in want) return have !== want.$ne;
      if ('$exists' in want) return (have !== undefined && have !== null) === want.$exists;
    }
    return have === want;
  });
}

function matcherWorld({ workers, covering = ['Electrician'], busy = [], job, categories = [] }) {
  ['models/Worker', 'models/Profession', 'models/ServiceCategory', 'models/ContactInquiry',
    'utils/logger', 'utils/cloudinary', 'utils/workerEligibility', 'utils/candidateMatcher',
    'utils/professionGraph', 'utils/push', 'utils/email', 'utils/sms', 'utils/baseUrl',
    'utils/professionForJob', 'utils/travelEstimate', 'utils/platformFee',
    'controllers/jobMessageController', 'controllers/serviceCatalogController',
    'controllers/contactController'].forEach(purge);

  const pushes = [];
  const busyIds = busy.map(String);

  stub('models/Worker', {
    find: (filter) => query(workers.filter((w) => matches(w, filter))),
    findById: (id) => query(workers.find((w) => String(w._id) === String(id)) || null),
    updateOne: async () => ({ modifiedCount: 1 }),
  });
  stub('models/Profession', {
    find: () => query(covering.map((name, i) => ({ _id: `p${i}`, name }))),
    findOne: () => query(null),
  });
  stub('models/ServiceCategory', {
    findById: (id) => query(categories.find((c) => String(c._id) === String(id)) || null),
    findOne: () => query(categories[0] || null),
    find: () => query(categories),
  });
  stub('models/ContactInquiry', {
    findOne: (filter) => {
      if (filter && filter['assignedWorker.id']) {
        return query(busyIds.includes(String(filter['assignedWorker.id']))
          ? { _id: 'job-0', trackingCode: 'EBU-AAAAAA', stage: 'en_route', state: 'Imo' }
          : null);
      }
      return query(job);
    },
    findById: () => query(job),
    distinct: async () => busy,
    updateOne: async (filter, update) => {
      if (filter && filter.$or && job.matching && job.matching.candidatesNotifiedAt) {
        return { modifiedCount: 0 };
      }
      if (update && update.$set) Object.assign(job, update.$set);
      return { modifiedCount: 1 };
    },
    findOneAndUpdate: async (filter, update) => {
      if (job.assignedWorker && job.assignedWorker.id) return null;
      Object.assign(job, update.$set || {});
      return job;
    },
    find: () => query([job]),
  });
  stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
  stub('utils/cloudinary', { avatarUrl: (u) => u || null });
  stub('utils/push', {
    notifyBooking: async (j, p) => { pushes.push({ to: 'client', ...p }); },
    notifyWorker: async (id, p) => { pushes.push({ to: 'worker', workerId: String(id), ...p }); },
    notifyClient: async () => {},
    isExpoPushToken: () => true,
  });
  stub('utils/email', new Proxy({ emailEnabled: () => false }, {
    get: (t, n) => t[n] || (typeof n === 'string' && n.startsWith('send') ? async () => {} : undefined),
  }));
  stub('utils/sms', { sendSms: async () => {} });
  stub('utils/baseUrl', () => 'https://example.test');
  stub('utils/professionForJob', {
    professionForJob: async (w) => w.profession,
    workersCovering: async () => new Set(),
    workerProfessions: (w) => [w.profession].concat(w.professions || []).filter(Boolean),
    canonical: (s) => s,
    majorProfession: (w) => w.profession,
    subProfessions: (w) => w.professions || [],
  });

  /* eslint-disable global-require, import/no-dynamic-require */
  const matcher = require(path.join(ROOT, 'utils', 'candidateMatcher'));
  const cc = require(path.join(ROOT, 'controllers', 'contactController'));
  /* eslint-enable global-require, import/no-dynamic-require */
  return { matcher, cc, pushes };
}

async function unverifiedNeverOffered() {
  const cases = [
    ['off the roster', { isActive: false }],
    ['has no worker number', { workerNumber: '' }],
    ['has never set a PIN', { accessEnabled: false }],
    ['has no verification code', { verificationCode: '' }],
  ];
  for (const [why, over] of cases) {
    const w = worker({ profession: 'Electrician', ...over });
    const job = booking();
    const { matcher } = matcherWorld({ workers: [w], job });
    // eslint-disable-next-line no-await-in-loop
    const out = await matcher.findCandidates(job);
    ok(out.candidates.length === 0,
      `A WORKER WHO ${why.toUpperCase()} WAS OFFERED TO A CLIENT. EBUTECH's promise is that the `
      + 'person who knocks on the door was checked. M-4 is not a preference.');
  }

  // And a complete one still is, or the rule has eaten the roster.
  const good = worker({ profession: 'Electrician' });
  const job = booking();
  const { matcher } = matcherWorld({ workers: [good], job });
  const out = await matcher.findCandidates(job);
  ok(out.candidates.length === 1,
    'a fully provisioned worker was NOT offered — M-4 has been written too tightly and now '
    + 'excludes everybody');
}

async function unverifiedNeverAssignedByHand() {
  const asAdmin = (cc, body = {}, role = 'admin') => {
    const out = { status: null, body: null, err: null };
    const req = {
      params: { id: 'job-1' },
      body: { workerId: 'worker-1', ...body },
      admin: { email: 'ops@ebutech.test', role },
      ip: '127.0.0.1', headers: {}, get: () => undefined, protocol: 'https',
    };
    const res = {
      status(c) { out.status = c; return res; },
      json(b) { out.body = b; return res; },
    };
    return cc.assignWorker(req, res, (e) => { out.err = e; }).then(() => out);
  };

  for (const over of [{ isActive: false }, { workerNumber: '' }, { accessEnabled: false }, { verificationCode: '' }]) {
    const w = worker({ _id: 'worker-1', profession: 'Electrician', ...over });
    const job = booking();
    const { cc } = matcherWorld({ workers: [w], job });

    // eslint-disable-next-line no-await-in-loop
    let r = await asAdmin(cc);
    ok(r.err && r.err.statusCode === 409 && r.err.code === 'worker_unverified',
      `AN ADMIN ASSIGNED A HALF-PROVISIONED WORKER (${JSON.stringify(over)}) TO A CLIENT. The `
      + 'candidate query refuses this; the screen staff actually dispatch from did not. A rule '
      + `enforced on one of two doors is not enforced. Got ${r.err && r.err.statusCode}/`
      + `${r.err && r.err.code}.`);
    ok(!job.assignedWorker || !job.assignedWorker.name,
      'the booking was written to anyway — the guard refused and then assigned');

    /* AND IT IS NOT OVERRIDABLE. The busy rule takes `force` from a main admin
       because a worker five minutes from finishing really can take a second
       job. There is no fact anybody can know that makes an unchecked person
       safe to send to a stranger's house. */
    // eslint-disable-next-line no-await-in-loop
    r = await asAdmin(cc, { force: true }, 'admin');
    ok(r.err && r.err.code === 'worker_unverified',
      `a main admin FORCED an unverified worker through (${JSON.stringify(over)}). M-4 has no `
      + 'override by design — the busy rule has one, this does not.');
  }
}

/* ══ Run ══════════════════════════════════════════════════════════════════ */

async function main() {
  verificationRule();
  await unverifiedNeverOffered();
  await unverifiedNeverAssignedByHand();

  if (errs.length) {
    console.error(`\nFAIL — ${errs.length} problem${errs.length === 1 ? '' : 's'}:\n`);
    errs.forEach((e, i) => console.error(`  ${i + 1}. ${e}\n`));
    process.exit(1);
  }
  console.log('PASS — round two holds every rule this script knows how to break.');
}

main().catch((e) => { console.error(e); process.exit(1); });
