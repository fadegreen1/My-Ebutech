// Is the radial actually a matcher?
//
// docs/BACKEND-REQUESTS.md, "ASK: the radial becomes the matcher", names three
// things that must not be traded away. Every one of them is a rule that reads
// as a nicety right up until it is broken:
//
//   · the email on POST /api/contact/track/:code/choose is REQUIRED. The
//     assigned worker holds `trackingCode` (rule 4), so a code-only caller is a
//     caller who might be the worker — and deciding who comes to a client's
//     house is not their decision.
//   · the eligibility rule is enforced in TWO places: the candidate query AND
//     the admin's manual assignment. A rule the admin can walk around is not
//     enforced.
//   · MAJOR profession first, SUB only when the major pass returns nobody. Not
//     reordered "for convenience" — a client booking an electrical fault must
//     not be handed the carpenter who once did some wiring while an electrician
//     is free.
//
// Plus the payload rules the app depends on: at most two candidates, no contact
// details on any of them, `rating: null` rather than 0 for somebody new, and
// nothing from the confidential payout engine on a client-facing body (rule 3).
//
// Same harness as check-arrival-fraud.js: the REAL controllers, with models and
// integrations replaced in the require cache. No server, no database.
//
// Run: node scripts/check-radial-matcher.js

'use strict';

const path = require('path');

const ROOT = path.join(__dirname, '..');
const errs = [];
const note = (m) => errs.push(m);
const ok = (cond, m) => { if (!cond) note(m); };

const TRACKING = 'EBU-K7M2QP';
const CLIENT_EMAIL = 'ada@example.com';
const CATEGORY_ID = 'cat-electrical';

/* ══ Stand-ins ════════════════════════════════════════════════════════════ */

function stub(rel, exports) {
  const file = require.resolve(path.join(ROOT, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports, children: [], paths: [] };
}
function purge(rel) {
  try { delete require.cache[require.resolve(path.join(ROOT, rel))]; } catch (_) { /* not loaded */ }
}

/** A thenable that also answers .select()/.lean()/.sort()/.limit(), like a Query. */
const query = (value) => {
  const chain = {
    select: () => chain,
    lean: () => chain,
    sort: () => chain,
    limit: () => chain,
    then: (res) => res(value),
    catch: () => chain,
  };
  return chain;
};

let WORKER_SEQ = 0;
function makeWorker(over = {}) {
  WORKER_SEQ += 1;
  return {
    _id: `worker-${WORKER_SEQ}`,
    fullName: 'Musa Bello',
    profession: 'Electrician',
    professions: [],
    state: 'Imo',
    phone: '2348019999999',
    email: `worker${WORKER_SEQ}@example.com`,
    isActive: true,
    isAvailable: true,
    /* FULLY PROVISIONED, because M-4 (round two) made that the bar for being a
       candidate at all: on the roster, worker number issued, PIN set, badge
       code present. A fixture missing `accessEnabled` used to pass every
       assertion here and now fails them all — which is the check doing its job
       on the fixture rather than on the code. `eligible()` further down says
       the same thing out loud at the call sites that care. */
    accessEnabled: true,
    verificationCode: `EBT-00000${WORKER_SEQ}`,
    workerNumber: `EBW-0000000${WORKER_SEQ}`,
    photoUrl: null,
    rating: { avg: 0, count: 0 },
    jobsCompleted: 0,
    flags: { paymentDiversion: 0, impolite: 0 },
    ...over,
  };
}

function makeJob(over = {}) {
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
    serviceCategory: { id: CATEGORY_ID, name: 'Electrical Services' },
    specificService: { id: 'svc-1', name: 'Fan repairs' },
    assignedWorker: { id: null },
    declinedBy: [],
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
   R-3 · The major/sub vocabulary maps to the Worker record in ONE place.
   ══════════════════════════════════════════════════════════════════════════ */
function professionVocabulary() {
  purge('utils/professionForJob');
  purge('models/Profession');
  purge('utils/ensureProfessions');
  stub('models/Profession', { find: () => query([]) });
  stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

  /* eslint-disable global-require, import/no-dynamic-require */
  const pfj = require(path.join(ROOT, 'utils', 'professionForJob'));
  /* eslint-enable global-require, import/no-dynamic-require */

  ok(typeof pfj.majorProfession === 'function' && typeof pfj.subProfessions === 'function',
    'utils/professionForJob does not export majorProfession()/subProfessions(). The matcher '
    + 'then has to know that a Worker calls them `profession` and `professions`, which puts '
    + 'the mapping in every caller instead of one.');
  if (typeof pfj.majorProfession !== 'function') return;

  const w = makeWorker({ profession: 'CCTV Technician', professions: ['Plumber', 'Electrician'] });
  ok(pfj.majorProfession(w) === 'CCTV Technician',
    `majorProfession() returned "${pfj.majorProfession(w)}" — a worker's major is their \`profession\``);
  ok(JSON.stringify(pfj.subProfessions(w)) === JSON.stringify(['Plumber', 'Electrician']),
    `subProfessions() returned ${JSON.stringify(pfj.subProfessions(w))}, expected the two subs`);

  // The major must never also appear as a sub, whatever the record holds.
  const dup = makeWorker({ profession: 'Plumber', professions: ['plumber', 'Welder'] });
  ok(JSON.stringify(pfj.subProfessions(dup)) === JSON.stringify(['Welder']),
    'subProfessions() returned the major again — a worker who is a plumber and can "also plumb" '
    + 'would be counted twice in the fallback pass');
}

/* ══════════════════════════════════════════════════════════════════════════
   R-3 · The application model splits major from sub, and mirrors the old field.
   ══════════════════════════════════════════════════════════════════════════ */
async function applicationSchemaSplit() {
  /* eslint-disable global-require, import/no-dynamic-require */
  const App = require(path.join(ROOT, 'models', 'ProfessionalApplication'));
  /* eslint-enable global-require, import/no-dynamic-require */

  const paths = App.schema.paths;
  ok(paths.majorProfession, 'ProfessionalApplication has no `majorProfession`');
  ok(paths.subProfessions, 'ProfessionalApplication has no `subProfessions`');
  if (!paths.majorProfession || !paths.subProfessions) return;

  ok(paths.majorProfession.isRequired,
    '`majorProfession` is optional. It is what the matcher searches first; a record without '
    + 'one matches nothing and nobody finds out until a client is staring at an empty ring.');

  /* `validate()`, NOT `validateSync()`. The synchronous one skips `pre` hooks
     entirely, so the mirror never runs and all four assertions below fail
     against code that is perfectly correct — a check that lies in the direction
     of "broken" is only marginally better than one that lies the other way.
     Every real write path (`save`, `create`) goes through the async one. */
  const validated = async (fields) => {
    const doc = new App(fields);
    // The document is deliberately incomplete — this is about the professions,
    // not about whether a guarantor was supplied — so the required-field errors
    // are expected and thrown away. The hook has already run by then.
    await doc.validate().catch(() => {});
    return doc;
  };

  // The mirror, both directions.
  const fromLegacy = await validated({ profession: 'Plumber' });
  ok(fromLegacy.majorProfession === 'Plumber',
    'writing only `profession` left `majorProfession` empty — every record written by a path '
    + 'that has not been updated would be invisible to the matcher');

  const fromMajor = await validated({ majorProfession: 'Welder' });
  ok(fromMajor.profession === 'Welder',
    'writing only `majorProfession` left `profession` empty — the admin list filter, the search '
    + 'and the printed record all still read `profession`');

  const both = await validated({ profession: 'Painter', majorProfession: 'Welder' });
  ok(both.profession === 'Welder',
    'when the two disagree, `majorProfession` must win — it is the field that means something now');

  const dupes = await validated({
    majorProfession: 'Plumber',
    subProfessions: ['plumber', 'Welder', 'Welder', '  ', 'Tiler'],
  });
  ok(JSON.stringify(dupes.subProfessions) === JSON.stringify(['Welder', 'Tiler']),
    `subProfessions came out as ${JSON.stringify(dupes.subProfessions)} — the major, the blanks `
    + 'and the duplicates all have to go');
}

/* ══════════════════════════════════════════════════════════════════════════
   R-3 · A sub-profession nobody offers is not a sub-profession.
   ══════════════════════════════════════════════════════════════════════════ */
function subProfessionsAreVetted() {
  purge('controllers/professionalApplicationController');
  stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
  /* eslint-disable global-require, import/no-dynamic-require */
  const ctrl = require(path.join(ROOT, 'controllers', 'professionalApplicationController'));
  /* eslint-enable global-require, import/no-dynamic-require */

  const clean = ctrl._cleanSubProfessions;
  ok(typeof clean === 'function',
    'professionalApplicationController does not expose _cleanSubProfessions for testing');
  if (typeof clean !== 'function') return;

  const known = ['Plumber', 'Electrician', 'Welder', 'CCTV Technician'];

  ok(JSON.stringify(clean('Plumber,Welder', 'Electrician', known)) === JSON.stringify(['Plumber', 'Welder']),
    'the comma-separated form the application posts was not parsed');
  ok(JSON.stringify(clean(['Plumber', 'Welder'], 'Electrician', known)) === JSON.stringify(['Plumber', 'Welder']),
    'an array of sub-professions was not accepted');
  ok(JSON.stringify(clean('Plumber,Chief Wizard', 'Electrician', known)) === JSON.stringify(['Plumber']),
    'an invented profession was kept. It reads like a qualification on the record and matches '
    + 'no category for the rest of that worker\'s time here.');
  ok(JSON.stringify(clean('Electrician,Plumber', 'Electrician', known)) === JSON.stringify(['Plumber']),
    'the major profession was kept in the sub list too');
  ok(clean('Plumber,Chief Wizard', 'Electrician', null).length === 2,
    'when the profession list could not be read, the applicant\'s answers were thrown away. '
    + 'Rule 6: a lookup failure must not cost somebody what they filled in.');
  ok(clean(undefined, 'Electrician', known).length === 0,
    'a missing sub-professions field did not come back as an empty list');
}

/* ══════════════════════════════════════════════════════════════════════════
   R-2 · The line is exactly where the arrival code draws it.

   Between `assigned` and `in_progress` a worker is travelling to somebody's
   house. `in_progress` means they validated that client's arrival code, which
   is the first moment EBUTECH knows they actually turned up.
   ══════════════════════════════════════════════════════════════════════════ */
function eligibilityLine() {
  purge('utils/workerEligibility');
  stub('models/ContactInquiry', { distinct: async () => [], findOne: () => query(null) });
  stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
  /* eslint-disable global-require, import/no-dynamic-require */
  const el = require(path.join(ROOT, 'utils', 'workerEligibility'));
  /* eslint-enable global-require, import/no-dynamic-require */

  const busy = el.BUSY_STAGES;
  ok(Array.isArray(busy), 'workerEligibility does not export BUSY_STAGES');
  if (!Array.isArray(busy)) return;

  ['assigned', 'en_route', 'arrived'].forEach((s) => {
    ok(busy.includes(s),
      `"${s}" is not treated as busy. A worker at that stage has been sent to an address and `
      + 'has not started — offering them a second one leaves the first client waiting for '
      + 'somebody who is not coming.');
  });
  ['in_progress', 'completed', 'awaiting_payment', 'paid', 'closed', 'cancelled', 'requested']
    .forEach((s) => {
      ok(!busy.includes(s),
        `"${s}" is treated as busy. The rule says eligible again once the arrival code has been `
        + 'validated and the job is in_progress; anything past that is a worker nobody can book.');
    });
}

/* ══════════════════════════════════════════════════════════════════════════
   R-2 · …and the admin cannot walk around it.
   ══════════════════════════════════════════════════════════════════════════ */
async function adminAssignmentIsGuarded() {
  const BLOCKER = {
    _id: 'job-0', trackingCode: 'EBU-AAAAAA', stage: 'en_route', state: 'Imo',
  };

  function worldForAssign({ blocking }) {
    ['models/ContactInquiry', 'models/Worker', 'utils/logger', 'utils/email', 'utils/sms',
      'utils/push', 'utils/baseUrl', 'utils/workerEligibility', 'utils/professionForJob',
      'controllers/contactController'].forEach(purge);

    const job = makeJob({ stage: 'requested', assignedWorker: { id: null } });
    const worker = makeWorker({ fullName: 'Musa Bello' });

    stub('models/ContactInquiry', {
      findById: () => query(job),
      findOne: () => query(blocking ? BLOCKER : null),
      updateOne: () => ({ catch: () => {} }),
      distinct: async () => (blocking ? [worker._id] : []),
    });
    stub('models/Worker', {
      findById: () => query(worker),
      updateOne: async () => ({ modifiedCount: 1 }),
      find: () => query([]),
    });
    stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
    stub('utils/email', new Proxy({ emailEnabled: () => false }, {
      get: (t, n) => t[n] || (typeof n === 'string' && n.startsWith('send') ? async () => {} : undefined),
    }));
    stub('utils/sms', { sendSms: async () => {} });
    stub('utils/push', { notifyBooking: async () => {}, notifyWorker: async () => {}, notifyClient: async () => {} });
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
    const cc = require(path.join(ROOT, 'controllers', 'contactController'));
    /* eslint-enable global-require, import/no-dynamic-require */
    return { cc, job, worker };
  }

  const asAdmin = (handler, { role = 'admin', body = {} } = {}) => {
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
    return handler(req, res, (e) => { out.err = e; }).then(() => out);
  };

  /* A worker mid-journey is refused, and the refusal names the job. */
  let w = worldForAssign({ blocking: true });
  let r = await asAdmin(w.cc.assignWorker);
  ok(r.err && r.err.statusCode === 409,
    'AN ADMIN ASSIGNED A SECOND JOB TO A WORKER WHO IS ALREADY ON THE WAY TO ONE. '
    + 'The candidate query refuses this; the screen EBUTECH actually dispatches from did not. '
    + 'A rule enforced on one of two doors is not enforced.');
  ok(r.err && /EBU-AAAAAA/.test(r.err.message || ''),
    'the refusal does not name the job that blocks it — a dispatcher who cannot see the reason '
    + `assumes the screen is wrong. Got: "${r.err && r.err.message}"`);
  ok(!w.job.assignedWorker || !w.job.assignedWorker.name,
    'the booking was written to anyway — the guard refused and then assigned');

  /* A sub-admin cannot force it. */
  w = worldForAssign({ blocking: true });
  r = await asAdmin(w.cc.assignWorker, { role: 'subadmin', body: { force: true } });
  ok(r.err && r.err.statusCode === 409,
    'a sub-admin walked the guard with `force: true`. The override exists for a main '
    + 'administrator who knows something the system does not, and for nobody else.');

  /* A main admin can, deliberately. */
  w = worldForAssign({ blocking: true });
  r = await asAdmin(w.cc.assignWorker, { role: 'admin', body: { force: true } });
  ok(!r.err,
    `a main admin's deliberate override was refused: ${r.err && r.err.message}. Dispatch is done `
    + 'by hand and there are real reasons to break this — two jobs in one building, a worker '
    + 'five minutes from finishing.');

  /* And a free worker is assigned normally. */
  w = worldForAssign({ blocking: false });
  r = await asAdmin(w.cc.assignWorker);
  ok(!r.err, `assigning a FREE worker was refused: ${r.err && r.err.message}`);
  ok(w.job.stage === 'assigned', `stage is "${w.job.stage}" after a clean assignment, expected assigned`);
}

/* ══════════════════════════════════════════════════════════════════════════
   R-1 · The shortlist, and what a client is allowed to see of a stranger.

   The world below is the REAL matcher and the REAL controller with the four
   collections replaced. `Worker.find` evaluates the filter the matcher actually
   built, so "the major pass came first" is proved by which rows come back
   rather than by reading the source.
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
      if ('$nin' in want) return !want.$nin.map(String).includes(String(have));
      if ('$ne' in want) return have !== want.$ne;
      if ('$exists' in want) return (have !== undefined) === want.$exists;
    }
    return have === want;
  });
}

function matcherWorld({ workers, covering = ['Electrician', 'Electrical Engineer'], busy = [], job }) {
  ['models/Worker', 'models/Profession', 'models/ContactInquiry', 'utils/logger',
    'utils/cloudinary', 'utils/workerEligibility', 'utils/candidateMatcher',
    'utils/email', 'utils/sms', 'utils/push', 'utils/baseUrl', 'utils/professionForJob',
    'utils/travelEstimate', 'utils/platformFee', 'controllers/jobMessageController',
    'controllers/serviceCatalogController', 'controllers/contactController'].forEach(purge);

  const written = [];

  stub('models/Worker', {
    find: (filter) => query(workers.filter((w) => matches(w, filter))),
    findById: (id) => query(workers.find((w) => String(w._id) === String(id)) || null),
    updateOne: async () => ({ modifiedCount: 1 }),
  });
  stub('models/Profession', {
    find: () => query(covering.map((name, i) => ({ _id: `p${i}`, name }))),
    findOne: () => query(null),
  });
  const busyIds = busy.map(String);
  stub('models/ContactInquiry', {
    /* Filter-aware, because two different callers use findOne on this
       collection: the tracker looks a booking up by code, and
       `blockingJobFor` asks "does THIS worker hold an unstarted job". A stub
       that answered both with the same row made every worker look busy — and
       the refusal codes are exactly what this file is here to tell apart. */
    findOne: (filter) => {
      if (filter && filter['assignedWorker.id']) {
        return query(busyIds.includes(String(filter['assignedWorker.id']))
          ? { _id: 'job-0', trackingCode: 'EBU-AAAAAA', stage: 'en_route', state: 'Imo' }
          : null);
      }
      return query(job);
    },
    findById: () => query(job),
    // The real workerEligibility runs on top of this, so the busy filter is
    // being exercised rather than mocked away.
    distinct: async () => busy,
    findOneAndUpdate: async (filter, update) => {
      if (!matches(job, { stage: filter.stage })) return null;
      if (job.assignedWorker && job.assignedWorker.id) return null;
      Object.assign(job, update.$set);
      job.assignedWorker = update.$set.assignedWorker;
      written.push(update.$set);
      return job;
    },
    updateOne: () => ({ catch: () => {} }),
  });
  stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
  stub('utils/cloudinary', { avatarUrl: (u) => u || null });
  stub('utils/email', new Proxy({ emailEnabled: () => false }, {
    get: (t, n) => t[n] || (typeof n === 'string' && n.startsWith('send') ? async () => {} : undefined),
  }));
  stub('utils/sms', { sendSms: async () => {} });
  stub('utils/push', { notifyBooking: async () => {}, notifyWorker: async () => {}, notifyClient: async () => {} });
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
  return { matcher, cc, written };
}

/** A worker the matcher will consider: on the roster, set up, on duty. */
function eligible(over = {}) {
  return makeWorker({ accessEnabled: true, isActive: true, isAvailable: true, ...over });
}

async function shortlistRules() {
  /* ── The search order is fixed. ────────────────────────────────────────── */
  {
    const major = eligible({ fullName: 'Musa Bello', profession: 'Electrician' });
    const sub = eligible({ fullName: 'Chidi Obi', profession: 'Carpenter', professions: ['Electrician'] });
    const job = makeJob();
    const { matcher } = matcherWorld({ workers: [sub, major], job });

    const out = await matcher.findCandidates(job);
    ok(out.candidates.length === 1 && out.candidates[0].id === String(major._id),
      'THE SEARCH ORDER WAS FLATTENED. With an electrician free, the ring offered the carpenter '
      + `who can also do wiring. Got: ${JSON.stringify(out.candidates.map((c) => c.lastName))}`);
    ok(out.candidates[0].matchedOn === 'major',
      `matchedOn is "${out.candidates[0].matchedOn}", expected "major"`);
    ok(out.searching === true, 'searching is false while candidates are being offered');
  }

  /* ── …and the sub pass runs ONLY when the major one found nobody. ──────── */
  {
    const sub = eligible({ fullName: 'Chidi Obi', profession: 'Carpenter', professions: ['Electrician'] });
    const job = makeJob();
    const { matcher } = matcherWorld({ workers: [sub], job });

    const out = await matcher.findCandidates(job);
    ok(out.candidates.length === 1 && out.candidates[0].matchedOn === 'sub',
      'with no electrician on the roster, the carpenter who can also do wiring was not offered — '
      + 'the fallback pass is the difference between a second-best professional and none at all');
  }

  /* ── At most two, whatever the roster looks like. ──────────────────────── */
  {
    const many = [1, 2, 3, 4, 5].map((n) => eligible({ fullName: `Worker ${n}`, profession: 'Electrician' }));
    const job = makeJob();
    const { matcher } = matcherWorld({ workers: many, job });
    const out = await matcher.findCandidates(job);
    ok(out.candidates.length === 2,
      `${out.candidates.length} candidates were returned. The client drags a face into the middle `
      + 'of a 330pt ring; three faces plus what was booked puts every one under the 44pt tap floor.');
  }

  /* ── Best first, by what EBUTECH already knows. ────────────────────────── */
  {
    const good = eligible({ fullName: 'Ada Strong', profession: 'Electrician', rating: { avg: 4.9, count: 40 }, jobsCompleted: 214 });
    const flagged = eligible({
      fullName: 'Bad Actor', profession: 'Electrician',
      rating: { avg: 4.9, count: 40 }, jobsCompleted: 900,
      flags: { paymentDiversion: 2, impolite: 0 },
    });
    const job = makeJob();
    const { matcher } = matcherWorld({ workers: [flagged, good], job });
    const out = await matcher.findCandidates(job);
    ok(out.candidates[0].id === String(good._id),
      'a worker two clients reported for asking to be paid directly was offered FIRST, ahead of '
      + 'a clean record — the ranking is not reading the flags the payout engine weighs heavily');
  }

  /* ── Nobody who cannot actually take it. ───────────────────────────────── */
  {
    const cases = [
      ['off duty', eligible({ fullName: 'Off Duty', profession: 'Electrician', isAvailable: false })],
      ['deactivated', eligible({ fullName: 'No Longer Here', profession: 'Electrician', isActive: false })],
      ['never set a PIN', eligible({ fullName: 'No Login', profession: 'Electrician', accessEnabled: false })],
    ];
    for (const [why, w] of cases) {
      const job = makeJob();
      const { matcher } = matcherWorld({ workers: [w], job });
      const out = await matcher.findCandidates(job);
      ok(out.candidates.length === 0,
        `a worker who is ${why} was offered to a client. The ring assigns the moment a face is `
        + 'dragged into the middle — nobody is on the phone in this path to check.');
    }
  }

  /* ── Busy per R-2, and anyone who already turned this booking down. ────── */
  {
    const busyWorker = eligible({ fullName: 'On A Job', profession: 'Electrician' });
    const job = makeJob();
    const { matcher } = matcherWorld({ workers: [busyWorker], busy: [busyWorker._id], job });
    const out = await matcher.findCandidates(job);
    ok(out.candidates.length === 0,
      'a worker already on the way to another address was offered. R-2 says the filter belongs on '
      + 'the candidate query as well as on the admin.');
  }
  {
    const decliner = eligible({ fullName: 'Said No', profession: 'Electrician' });
    const job = makeJob({ declinedBy: [{ workerId: decliner._id, name: 'Said No', at: new Date() }] });
    const { matcher } = matcherWorld({ workers: [decliner], job });
    const out = await matcher.findCandidates(job);
    ok(out.candidates.length === 0,
      'somebody who declined THIS booking was offered again. A client who has just watched that '
      + 'face slide into the middle of the ring must not meet it a minute later.');
  }

  /* ── searching: the two empty states are different sentences. ──────────── */
  {
    const fresh = makeJob({ createdAt: new Date() });
    let { matcher } = matcherWorld({ workers: [], job: fresh });
    let out = await matcher.findCandidates(fresh);
    ok(out.searching === true && out.candidates.length === 0,
      'a booking placed seconds ago with nobody found yet reports searching:false — the app then '
      + 'says "we found nobody" during what is the normal first few seconds');

    const old = makeJob({ createdAt: new Date(Date.now() - 10 * 60 * 1000) });
    ({ matcher } = matcherWorld({ workers: [], job: old }));
    out = await matcher.findCandidates(old);
    ok(out.searching === false && out.candidates.length === 0,
      'a booking that has genuinely found nobody still reports searching:true — the ring spins '
      + 'forever and the client is never told anything');

    const assigned = makeJob({ stage: 'assigned', assignedWorker: { id: 'worker-9', name: 'X' } });
    ({ matcher } = matcherWorld({ workers: [eligible({ profession: 'Electrician' })], job: assigned }));
    out = await matcher.findCandidates(assigned);
    ok(out.searching === false && out.candidates.length === 0,
      'an assigned booking is still reported as searching, with candidates on it');
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   R-1/R-6 · A candidate is a shortlist entry, not a contact card.
   ══════════════════════════════════════════════════════════════════════════ */
async function candidatePayloadIsSafe() {
  const w = eligible({
    fullName: 'Musa Bello',
    profession: 'Electrician',
    phone: '2348019999999',
    email: 'musa@example.com',
    rating: { avg: 4.94, count: 40 },
    jobsCompleted: 214,
    photoUrl: 'https://cdn.test/musa.jpg',
  });
  const newcomer = eligible({ fullName: 'Ngozi Eze', profession: 'Electrician', rating: { avg: 0, count: 0 } });

  const job = makeJob();
  const { cc } = matcherWorld({ workers: [w, newcomer], job });

  const out = { body: null, err: null };
  const res = { status: () => res, json: (b) => { out.body = b; return res; } };
  await cc.trackInquiry({ params: { code: TRACKING } }, res, (e) => { out.err = e; });
  ok(!out.err, `the tracker failed outright: ${out.err && out.err.message}`);

  const data = (out.body && out.body.data) || {};
  ok(Array.isArray(data.candidates), 'GET /track/:code carries no `candidates` array');
  ok(typeof data.searching === 'boolean', 'GET /track/:code carries no `searching` flag');
  if (!Array.isArray(data.candidates)) return;

  const seen = JSON.stringify(data.candidates);
  ok(!seen.includes('2348019999999'),
    `A CANDIDATE'S PHONE NUMBER IS ON THE WIRE. These people have not been assigned to anything, `
    + `and this endpoint opens for anyone holding a booking code.\n        ${seen.slice(0, 300)}`);
  ok(!seen.includes('musa@example.com'), "a candidate's email address is on the wire");
  ok(!/verificationCode|workerNumber/.test(seen),
    "a candidate carries a worker's verification code or portal login id");
  ok(!/multiplier|baseShare|payout|signals|Naira|usd/i.test(seen),
    'something from the confidential payout engine reached a client-facing payload (rule 3): '
    + seen.slice(0, 300));

  const musa = data.candidates.find((c) => c.lastName === 'Bello');
  ok(musa && musa.firstName === 'Musa' && musa.lastName === 'Bello',
    `the ring needs a first and last name; got ${JSON.stringify(musa)}`);
  ok(musa && musa.rating === 4.9,
    `rating came through as ${musa && musa.rating}, expected 4.9`);
  ok(musa && musa.jobsCompleted === 214, 'jobsCompleted is missing from the candidate');

  const nobody = data.candidates.find((c) => c.lastName === 'Eze');
  ok(nobody && nobody.rating === null,
    `an unrated professional came through as rating ${nobody && nobody.rating}. The app draws "New" `
    + 'for null; a 0 says something false about somebody on their first job, on the one screen '
    + 'where a client is deciding whether to let them into their house.');
}

/* ══════════════════════════════════════════════════════════════════════════
   R-1 · Choosing. The email is required, and three refusals are distinct.
   ══════════════════════════════════════════════════════════════════════════ */
async function choosingIsProved() {
  const call = (cc, body, job) => {
    const out = { status: null, body: null, err: null };
    const req = { params: { code: TRACKING }, body, ip: '127.0.0.1', headers: {}, get: () => undefined };
    const res = {
      status(c) { out.status = c; return res; },
      json(b) { out.body = b; return res; },
    };
    return cc.chooseCandidate(req, res, (e) => { out.err = e; }).then(() => ({ ...out, job }));
  };

  const setup = (over = {}) => {
    const w = eligible({ fullName: 'Musa Bello', profession: 'Electrician' });
    const job = makeJob(over);
    const world = matcherWorld({ workers: [w], job, ...(over.__world || {}) });
    return { ...world, w, job };
  };

  /* THE EMAIL IS REQUIRED. */
  {
    const { cc, w, job } = setup();
    const r = await call(cc, { workerId: String(w._id) }, job);
    ok(r.err && r.err.statusCode === 400,
      'A CODE-ONLY CALLER CHOSE WHO COMES TO A CLIENT\'S HOUSE. The assigned worker holds the '
      + 'tracking code (rule 4), so this endpoint without the email is an endpoint a worker can '
      + 'use to hand themselves the job.');
    ok(!job.assignedWorker || !job.assignedWorker.id,
      'the booking was assigned anyway by a request that carried no proof at all');
  }

  /* The PHONE is not accepted in its place — the worker is shown the phone. */
  {
    const { cc, w, job } = setup();
    const r = await call(cc, { workerId: String(w._id), phone: '2348012345678' }, job);
    ok(r.err && r.err.statusCode === 400,
      "the booking's PHONE was accepted as proof. It is printed on the assigned worker's own job "
      + 'screen so they can ring the client — accepting it hands the proof to the one party this '
      + 'check exists to keep out.');
  }

  /* A wrong address proves nothing. */
  {
    const { cc, w, job } = setup();
    const r = await call(cc, { workerId: String(w._id), email: 'someone@else.test' }, job);
    ok(r.err && r.err.statusCode === 403,
      `an unrelated email address was accepted as proof (status ${r.err && r.err.statusCode})`);
  }

  /* The happy path assigns, and answers with the tracker's own shape. */
  {
    const { cc, w, job } = setup();
    const r = await call(cc, { workerId: String(w._id), email: CLIENT_EMAIL }, job);
    ok(!r.err, `a valid choice was refused: ${r.err && r.err.message}`);
    ok(job.stage === 'assigned', `stage is "${job.stage}" after a choice, expected assigned`);
    ok(job.assignedWorker && String(job.assignedWorker.id) === String(w._id),
      'the chosen worker was not written onto the booking');
    const data = (r.body && r.body.data) || {};
    ok(data.code === TRACKING && data.assignedWorker && data.assignedWorker.name === 'Musa Bello',
      'choose did not answer with the same shape track returns, so the app has to make a second '
      + `call to paint a ring it just changed. Got: ${JSON.stringify(data).slice(0, 200)}`);
    ok(data.assignedWorker && data.assignedWorker.verificationCode,
      "the assigned worker's verification code is missing — that is the client's half of the "
      + 'on-site impostor check');
  }

  /* Three refusals, three reasons the app can tell apart. */
  {
    const { cc, w, job } = setup({ stage: 'assigned', assignedWorker: { id: 'worker-99', name: 'Someone' } });
    const r = await call(cc, { workerId: String(w._id), email: CLIENT_EMAIL }, job);
    ok(r.err && r.err.statusCode === 409 && r.err.code === 'booking_not_choosable',
      `a booking that already has somebody on it refused with code "${r.err && r.err.code}", `
      + 'expected booking_not_choosable');
  }
  {
    const w = eligible({ fullName: 'Musa Bello', profession: 'Electrician' });
    const job = makeJob();
    const { cc } = matcherWorld({ workers: [w], busy: [w._id], job });
    const r = await call(cc, { workerId: String(w._id), email: CLIENT_EMAIL }, job);
    ok(r.err && r.err.statusCode === 409 && r.err.code === 'worker_taken',
      `a candidate taken by another booking in between refused with code "${r.err && r.err.code}", `
      + 'expected worker_taken — "try again in a moment" and "pick someone else" are different '
      + 'sentences');
  }
  {
    const w = eligible({ fullName: 'Musa Bello', profession: 'Electrician', isAvailable: false });
    const job = makeJob();
    const { cc } = matcherWorld({ workers: [w], job });
    const r = await call(cc, { workerId: String(w._id), email: CLIENT_EMAIL }, job);
    ok(r.err && r.err.statusCode === 409 && r.err.code === 'worker_ineligible',
      `a candidate who went off duty refused with code "${r.err && r.err.code}", `
      + 'expected worker_ineligible');
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   R-4 · Declining puts the ring back, and takes that face off it for good.
   ══════════════════════════════════════════════════════════════════════════ */
async function decliningResumesTheSearch() {
  const WORKER_ID = 'worker-decliner';
  const job = makeJob({
    stage: 'assigned',
    assignedWorker: { id: WORKER_ID, name: 'Chidi Obi', profession: 'Electrician' },
    matching: { candidatesNotifiedAt: new Date() },
  });
  const sent = [];

  ['models/ContactInquiry', 'models/Worker', 'utils/logger', 'utils/email', 'utils/sms',
    'utils/push', 'utils/baseUrl', 'utils/arrivalQr', 'utils/travelEstimate',
    'utils/platformFee', 'controllers/jobMessageController', 'controllers/paymentController',
    'controllers/workerJobController'].forEach(purge);

  stub('models/ContactInquiry', { findById: () => query(job), findOne: () => query(job) });
  stub('models/Worker', { findById: () => query(null), updateOne: async () => ({}) });
  stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
  stub('utils/email', new Proxy({ emailEnabled: () => false }, {
    get: (t, n) => t[n] || (typeof n === 'string' && n.startsWith('send') ? async () => {} : undefined),
  }));
  stub('utils/sms', { sendSms: async () => {} });
  stub('utils/push', {
    notifyBooking: async (j, p) => { sent.push(p); },
    notifyWorker: async (id, p) => { sent.push(p); },
    notifyClient: async () => {},
    isExpoPushToken: () => true,
  });
  stub('utils/baseUrl', () => 'https://example.test');
  stub('utils/arrivalQr', { url: () => 'https://example.test/qr', verify: () => true });

  /* eslint-disable global-require, import/no-dynamic-require */
  const wj = require(path.join(ROOT, 'controllers', 'workerJobController'));
  const routes = require('fs').readFileSync(path.join(ROOT, 'routes', 'workerRoutes.js'), 'utf8');
  /* eslint-enable global-require, import/no-dynamic-require */

  ok(/router\.post\(\s*'\/jobs\/:id\/decline'/.test(routes),
    'there is no POST /api/worker/jobs/:id/decline — R-4 names that method, and a worker who '
    + 'cannot decline is a worker who simply does not turn up');
  ok(/router\.patch\(\s*'\/jobs\/:id\/decline'/.test(routes),
    'PATCH /jobs/:id/decline was removed. Every shipped app build and the website worker portal '
    + 'send PATCH; dropping it strands every worker who has not updated.');

  const out = { err: null, body: null };
  const req = {
    params: { id: 'job-1' }, body: { reason: 'Too far' },
    worker: { _id: WORKER_ID, fullName: 'Chidi Obi', workerNumber: 'EBW-7K3M9QP2' },
    headers: {}, get: () => undefined, protocol: 'https',
  };
  const res = { status: () => res, json: (b) => { out.body = b; return res; } };
  await wj.decline(req, res, (e) => { out.err = e; });

  ok(!out.err, `decline was refused from 'assigned': ${out.err && out.err.message}`);
  ok(job.stage === 'requested', `stage is "${job.stage}" after a decline, expected requested`);
  ok(!job.assignedWorker || !job.assignedWorker.id, 'the assignment was not cleared');

  const recorded = (job.declinedBy || []).some((d) => String(d.workerId) === WORKER_ID);
  ok(recorded,
    'THE DECLINE WAS NOT STORED ON THE BOOKING. `declinedBy` is what the matcher excludes on, so '
    + 'without it the client is offered the same face again a minute later.');

  ok(job.matching && !job.matching.candidatesNotifiedAt,
    'the "we already told this client about a shortlist" mark survived the decline, so the one '
    + 'push that says somebody is available again would never fire for this booking');

  const resumed = sent.find((p) => p.data && p.data.type === 'search_resumed');
  ok(resumed,
    'no { type: "search_resumed" } push was sent. R-4 names that type, and the ring uses it to '
    + `say "Finding you another professional" rather than "Searching". Sent: `
    + JSON.stringify(sent.map((p) => p.data && p.data.type)));
  if (resumed) {
    const text = `${resumed.title} ${resumed.body}`;
    ok(!/Chidi|Obi/.test(text),
      `the push names the worker who declined: "${text}". Rule 5, and it is also not the client's `
      + 'business — that is between EBUTECH and the worker.');
    ok(resumed.data.code === TRACKING, 'the push carries no booking code, so tapping it lands nowhere');
  }

  /* And the routing tables know the new types, or a tapped notification dies. */
  const chrome = require('fs').readFileSync(path.join(ROOT, 'public', 'portal-chrome.js'), 'utf8');
  ['search_resumed', 'candidates_ready'].forEach((t) => {
    ok(new RegExp(`${t}:\\s*\\{`).test(chrome),
      `the website's notification routing table has no entry for "${t}" — a feed row of that type `
      + 'is a row that leads nowhere when tapped');
  });
  const pushSrc = require('fs').readFileSync(path.join(ROOT, 'utils', 'push.js'), 'utf8');
  ['search_resumed', 'candidates_ready'].forEach((t) => {
    ok(new RegExp(`${t}:\\s*'jobUpdates'`).test(pushSrc),
      `"${t}" is not mapped to a notification preference. An unmapped type is unconditional, which `
      + 'means a client who switched job updates off still gets interrupted by it.');
  });
}

/* ══════════════════════════════════════════════════════════════════════════
   R-5 · The phone that is asleep.

   Two things a five-second poll cannot do: fire when the app is not open, and
   know that a professional who did not exist a minute ago now does.
   ══════════════════════════════════════════════════════════════════════════ */
async function livenessRules() {
  /* ── candidates_ready fires ONCE, however many polls land. ─────────────── */
  {
    const w = eligible({ fullName: 'Musa Bello', profession: 'Electrician' });
    const job = makeJob();
    const sent = [];
    // The claim-then-send guard is a conditional update, so the stub has to
    // behave like one: the first caller modifies, everybody after it does not.
    let notifiedAt = null;

    matcherWorld({ workers: [w], job });
    stub('models/ContactInquiry', {
      findOne: (f) => query(f && f['assignedWorker.id'] ? null : job),
      findById: () => query(job),
      distinct: async () => [],
      updateOne: async (filter, update) => {
        const wantsUnset = !!(filter && filter.$or);
        if (wantsUnset && notifiedAt) return { modifiedCount: 0 };
        notifiedAt = (update && update.$set && update.$set['matching.candidatesNotifiedAt']) || new Date();
        return { modifiedCount: 1 };
      },
      findOneAndUpdate: async () => null,
    });
    stub('utils/push', {
      notifyBooking: async (j, p) => { sent.push(p); },
      notifyWorker: async () => {},
      notifyClient: async () => {},
      isExpoPushToken: () => true,
    });
    purge('utils/candidateMatcher');
    /* eslint-disable global-require, import/no-dynamic-require */
    const matcher = require(path.join(ROOT, 'utils', 'candidateMatcher'));
    /* eslint-enable global-require, import/no-dynamic-require */

    await matcher.findCandidates(job);
    await matcher.findCandidates(job);
    await matcher.findCandidates(job);
    // The push is fired without being awaited (rule 6), so let the microtasks run.
    await new Promise((r) => setTimeout(r, 20));

    const ready = sent.filter((p) => p.data && p.data.type === 'candidates_ready');
    ok(ready.length === 1,
      `THREE POLLS PRODUCED ${ready.length} candidates_ready PUSHES. The ring polls every five `
      + 'seconds while it is on screen; without the claim-then-send mark this is not a '
      + 'notification, it is an alarm.');
    if (ready.length) {
      const text = `${ready[0].title} ${ready[0].body}`;
      ok(!/Musa|Bello/.test(text),
        `the push names a candidate: "${text}". Rule 5 — it renders on a locked screen in public, `
        + 'and these people have not been assigned to anything.');
      ok(ready[0].data.code === TRACKING,
        'the push carries no booking code, so tapping it lands nowhere');
    }
  }

  /* ── The sweep: a worker entering the pool re-searches open bookings. ──── */
  {
    const w = eligible({ fullName: 'Musa Bello', profession: 'Electrician' });
    const open = makeJob();
    const searched = [];

    ['utils/candidateSweep', 'utils/candidateMatcher', 'models/ContactInquiry',
      'models/Profession', 'utils/logger', 'utils/professionForJob'].forEach(purge);

    stub('models/ContactInquiry', { find: () => query([open]) });
    stub('models/Profession', { find: () => query([{ _id: 'p0', categories: [CATEGORY_ID] }]) });
    stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
    stub('utils/professionForJob', { canonical: (s) => s });
    stub('utils/candidateMatcher', {
      findCandidates: async (b) => {
        searched.push(b.trackingCode);
        return { searching: true, candidates: [{ id: String(w._id) }] };
      },
    });
    /* eslint-disable global-require, import/no-dynamic-require */
    const sweep = require(path.join(ROOT, 'utils', 'candidateSweep'));
    /* eslint-enable global-require, import/no-dynamic-require */

    let out = await sweep.sweepForWorker(w, 'set their PIN');
    ok(out.scanned === 1 && out.notified === 1 && searched.includes(TRACKING),
      'A NEWLY ACTIVATED WORKER DID NOT RE-OPEN THE SEARCH on a booking they cover. That client '
      + 'has a locked phone: nothing is polling for them, and no event on the device could tell '
      + `them a new professional exists. Got ${JSON.stringify(out)}.`);

    /* …and never for somebody the matcher itself would refuse — that would push
       "your professionals are ready" at a client and then show an empty ring. */
    searched.length = 0;
    for (const [why, bad] of [
      ['off duty', { ...w, isAvailable: false }],
      ['deactivated', { ...w, isActive: false }],
      ['has never set a PIN', { ...w, accessEnabled: false }],
    ]) {
      // eslint-disable-next-line no-await-in-loop
      out = await sweep.sweepForWorker(bad);
      ok(out.scanned === 0,
        `the sweep ran for a worker who is ${why}. The candidate query would refuse them, so this `
        + 'promises a client a shortlist and then hands them an empty ring.');
    }
  }

  /* ── The wiring, at the three moments somebody enters the pool. ────────── */
  {
    const fs = require('fs');
    const cases = [
      ['controllers/workerAuthController.js', /sweepInBackground\(worker/,
        'a worker setting their PIN — the literal "worker number is activated" case in R-5'],
      ['controllers/workerAuthController.js', /if \(next_\) sweepInBackground/,
        'a worker coming back on duty, which is the same event from a waiting client\'s side'],
      ['controllers/workerController.js', /wasActive === false && worker\.isActive/,
        'an admin putting a worker back on the roster'],
    ];
    cases.forEach(([file, re, why]) => {
      const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
      ok(re.test(src), `no candidate sweep runs when ${why} (${file})`);
    });

    /* The re-activation check has to read the OLD value. `findByIdAndUpdate`
       with `new: true` returns the document as it now is, and comparing that to
       itself always says "no change" — so the sweep would never fire. */
    const src = fs.readFileSync(path.join(ROOT, 'controllers/workerController.js'), 'utf8');
    const beforeIdx = src.indexOf('const before = await Worker.findById');
    const updateIdx = src.indexOf('Worker.findByIdAndUpdate(req.params.id, updateFields');
    ok(beforeIdx > -1 && updateIdx > -1 && beforeIdx < updateIdx,
      'the re-activation check does not read isActive BEFORE the update, so it compares the new '
      + 'document to itself and the sweep can never fire');
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   The push has to reach a client with no account.

   R-5 exists for the phone that is asleep, and most EBUTECH clients have no
   account at all — their devices are registered against the BOOKING. If that
   half of notifyBooking does not work, every notification this whole feature
   sends lands only on the minority who happen to be signed in, and looks
   perfect to anyone testing while signed in.
   ══════════════════════════════════════════════════════════════════════════ */
async function bookingScopedPushReachesSignedOutClients() {
  ['models/ContactInquiry', 'models/Client', 'models/Notification', 'models/Worker',
    'utils/logger', 'utils/push'].forEach(purge);

  const TOKEN = 'ExponentPushToken[booking-device]';
  let lookedUp = false;

  stub('models/ContactInquiry', {
    findById: () => ({
      select: () => ({
        lean: async () => {
          lookedUp = true;
          return { _id: 'job-1', pushTokens: [{ token: TOKEN }], phone: null, email: null };
        },
      }),
    }),
    updateOne: async () => ({ modifiedCount: 1 }),
  });
  stub('models/Client', { findOne: () => ({ select: () => ({ lean: async () => null }) }) });
  stub('models/Notification', { create: async () => ({}) });
  stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

  /* eslint-disable global-require, import/no-dynamic-require */
  const push = require(path.join(ROOT, 'utils', 'push'));
  /* eslint-enable global-require, import/no-dynamic-require */

  const sent = [];
  const realFetch = global.fetch;
  global.fetch = async (url, opts) => {
    sent.push(JSON.parse(opts.body));
    return { ok: true, json: async () => ({ data: [{ status: 'ok' }] }) };
  };

  try {
    /* THE SHAPE THAT BROKE IT: a hydrated document loaded without
       `+pushTokens`. Mongoose materialises the unselected array as `[]`, which
       is an array, which is what every caller in this codebase passes. */
    await push.notifyBooking(
      { _id: 'job-1', pushTokens: [], phone: null, email: null },
      { title: 'EBUTECH', body: 'Your professionals are ready.', data: { type: 'candidates_ready', code: TRACKING } },
    );
  } finally {
    global.fetch = realFetch;
  }

  ok(lookedUp,
    'notifyBooking TRUSTED AN EMPTY pushTokens ARRAY. `pushTokens` is select:false, and mongoose '
    + 'gives a hydrated document `[]` rather than undefined for an unselected array — so every '
    + 'caller here (assignWorker, cancelBooking, every worker stage change, and now '
    + 'candidates_ready) reads zero tokens out of an array mongoose invented and never looks for '
    + 'the real ones. Account-scoped devices still work, which is why this looks fine to anyone '
    + 'testing while signed in; a client tracking by code with no account gets nothing, ever.');

  const reached = sent.flat().some((m) => m.to === TOKEN);
  ok(reached,
    `the booking's own registered device was not sent to. Sent: ${JSON.stringify(sent).slice(0, 200)}`);

  /* ── …and a failed device read must not cost the client the FEED ROW ────
     `record()` is documented as writing the row "outside every early return, so
     the record survives all the reasons a push does not happen". The device
     lookup was not one of those reasons until the fix above sent every caller
     through it — so a Mongo blip now has to degrade to "no booking-scoped
     devices" rather than leaving the client with nothing on their phone AND
     nothing in the feed to find later. */
  ['models/ContactInquiry', 'models/Client', 'models/Notification', 'utils/logger',
    'utils/push'].forEach(purge);

  const rows = [];
  stub('models/ContactInquiry', {
    findById: () => ({
      select: () => ({ lean: async () => { throw new Error('connection reset'); } }),
    }),
  });
  stub('models/Client', { findOne: () => ({ select: () => ({ lean: async () => null }) }) });
  stub('models/Notification', { create: async (r) => { rows.push(r); return r; } });
  stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

  /* eslint-disable global-require, import/no-dynamic-require */
  const push2 = require(path.join(ROOT, 'utils', 'push'));
  /* eslint-enable global-require, import/no-dynamic-require */

  process.env.PUSH_ENABLED = 'false';
  try {
    await push2.notifyBooking(
      { _id: 'job-1', pushTokens: [], email: 'Ada@Example.com', phone: '+234 801 234 5678' },
      { title: 'EBUTECH', body: 'Your professionals are ready.', data: { type: 'candidates_ready', code: TRACKING } },
    );
    await new Promise((r) => setTimeout(r, 20));
  } finally {
    delete process.env.PUSH_ENABLED;
  }

  ok(rows.length === 1,
    'A FAILED DEVICE READ LOST THE NOTIFICATION FEED ROW. record() is meant to survive every '
    + 'reason a push does not happen, and a throw in the device lookup is now one of them for '
    + 'every caller — so the client gets nothing on their phone and nothing in the feed to find '
    + `when they next open the app. Rows written: ${rows.length}`);
  if (rows.length) {
    ok(rows[0].email === 'ada@example.com' && rows[0].phone10 === '8012345678',
      `the row was written but not addressed to the client: ${JSON.stringify(rows[0])}`);
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   …and the refusal code survives the error handler.

   Everything above drives controllers directly, which skips the one piece
   between `next(err)` and the app: the error handler. A code the controller
   sets and the handler drops is a code the app never sees, and all three
   refusals collapse back into one indistinguishable 409.
   ══════════════════════════════════════════════════════════════════════════ */
function refusalCodesReachTheClient() {
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';   // sendErrorProd is the one that ships
  purge('middleware/errorHandler');
  stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

  /* eslint-disable global-require, import/no-dynamic-require */
  const AppError = require(path.join(ROOT, 'utils', 'AppError'));
  const handler = require(path.join(ROOT, 'middleware', 'errorHandler'));
  /* eslint-enable global-require, import/no-dynamic-require */

  const run = (err) => {
    const out = {};
    const req = { originalUrl: '/api/contact/track/EBU-K7M2QP/choose', method: 'POST', ip: '127.0.0.1' };
    const res = { status(c) { out.status = c; return res; }, json(b) { out.body = b; return res; } };
    handler(err, req, res, () => {});
    return out;
  };

  try {
    const taken = run(new AppError('That professional has just taken another job.', 409, 'worker_taken'));
    ok(taken.status === 409 && taken.body && taken.body.code === 'worker_taken',
      'the refusal code did not survive the error handler, so every 409 reaches the app looking '
      + `the same and "try again in a moment" cannot be told from "pick someone else". Got: `
      + JSON.stringify(taken.body));
    ok(taken.body && /taken another job/.test(taken.body.message || ''),
      'the message was lost on the way out');

    const plain = run(new AppError('Please enter a valid booking code.', 400));
    ok(plain.body && plain.body.code === undefined,
      'an AppError with no reason grew a `code` out of nowhere — the field has to mean something '
      + 'when it is there');

    /* Mongo's duplicate-key error carries a NUMERIC `code` (11000). Echoing it
       would hand the app a "reason" that is really a database error number. */
    const dup = Object.assign(new Error('E11000 duplicate key'), { code: 11000, keyValue: { email: 'a@b.c' } });
    const out = run(dup);
    ok(!out.body || out.body.code === undefined,
      `Mongo's numeric duplicate-key code (11000) was echoed to the client as a refusal reason: `
      + JSON.stringify(out.body));
  } finally {
    process.env.NODE_ENV = prevEnv;
    purge('middleware/errorHandler');
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   R-3 · …and the form's answer actually reaches the record.

   `_cleanSubProfessions` is asserted directly further up, and the model's
   mirror is asserted on its own. Neither says the SUBMIT ENDPOINT wires them
   together — and a field the form collects, the model stores, and the
   controller forgets to copy across is a field that is silently always empty.
   ══════════════════════════════════════════════════════════════════════════ */
async function applicationSubmitCarriesSubProfessions() {
  ['controllers/professionalApplicationController', 'models/ProfessionalApplication',
    'models/Profession', 'utils/logger', 'utils/email', 'utils/baseUrl',
    'utils/applicationRef', 'utils/identityVerification', 'utils/fieldCrypto'].forEach(purge);

  let created = null;
  stub('models/ProfessionalApplication', {
    create: async (doc) => { created = doc; return { ...doc, _id: 'app-1', fullName: 'Musa Bello' }; },
    countDocuments: async () => 0,
    findOne: () => query(null),
  });
  /* `requirementsOf` is carried through rather than re-implemented. It decides
     which documents the endpoint demands, and a stub that guessed at it would
     be testing my guess instead of the form's actual contract. */
  /* eslint-disable global-require, import/no-dynamic-require */
  const { requirementsOf } = require(path.join(ROOT, 'models', 'Profession'));
  /* eslint-enable global-require, import/no-dynamic-require */
  stub('models/Profession', {
    find: () => query([
      { name: 'CCTV Technician', requirements: {} },
      { name: 'Plumber', requirements: {} },
      { name: 'Electrician', requirements: {} },
    ]),
    findOne: () => query(null),
    requirementsOf,
  });
  stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
  stub('utils/email', new Proxy({ emailEnabled: () => false }, {
    get: (t, n) => t[n] || (typeof n === 'string' && n.startsWith('send') ? async () => {} : undefined),
  }));
  stub('utils/baseUrl', () => 'https://example.test');
  stub('utils/applicationRef', { generateUniqueRef: async () => 'EBA-1234567' });
  stub('utils/identityVerification', { verifyIdentity: async () => ({ status: 'pending_review', provider: 'manual' }) });

  /* eslint-disable global-require, import/no-dynamic-require */
  const ctrl = require(path.join(ROOT, 'controllers', 'professionalApplicationController'));
  /* eslint-enable global-require, import/no-dynamic-require */

  const file = (name) => [{ originalname: `${name}.png`, filename: `${name}-x.png`, mimetype: 'image/png', size: 10 }];
  const out = { err: null, body: null };
  const req = {
    ip: '127.0.0.1',
    // The three the endpoint always demands, so this is refused for the
    // professions rather than for the paperwork.
    files: { governmentId: file('id'), proofOfAddress: file('poa'), selfie: file('selfie') },
    body: {
      firstName: 'Musa', lastName: 'Bello', email: 'musa@example.com', phone: '2348019999999',
      gender: 'Male', stateOfResidence: 'Imo', residentialAddress: '23 Mbaise Road',
      dateOfBirth: '1990-01-01',
      profession: 'CCTV Technician',
      // What the form's hidden field posts: comma-separated, with one label
      // nobody offers.
      subProfessions: 'Plumber,Electrician,Chief Wizard',
      certifyTrue: 'true', consentNDPA: 'true',
    },
  };
  const res = { status: () => res, json: (b) => { out.body = b; return res; } };
  await ctrl.submitApplication(req, res, (e) => { out.err = e; });

  ok(!out.err, `a complete application was refused: ${out.err && out.err.message}`);
  ok(created, 'nothing was created');
  if (!created) return;

  ok(created.majorProfession === 'CCTV Technician',
    `majorProfession on the created record is ${JSON.stringify(created.majorProfession)} — the `
    + 'submit endpoint is not copying the chosen profession across, so every new application is '
    + 'invisible to the matcher');
  ok(JSON.stringify(created.subProfessions) === JSON.stringify(['Plumber', 'Electrician']),
    `subProfessions on the created record is ${JSON.stringify(created.subProfessions)}. Expected `
    + 'the two real trades, with the invented one dropped — the form collects them and the model '
    + 'stores them, but only if the controller carries them between the two.');
}

/* ══ Run ══════════════════════════════════════════════════════════════════ */

async function main() {
  professionVocabulary();
  await applicationSchemaSplit();
  subProfessionsAreVetted();
  await applicationSubmitCarriesSubProfessions();
  eligibilityLine();
  await adminAssignmentIsGuarded();
  await shortlistRules();
  await candidatePayloadIsSafe();
  await choosingIsProved();
  await decliningResumesTheSearch();
  await livenessRules();
  await bookingScopedPushReachesSignedOutClients();
  refusalCodesReachTheClient();

  if (errs.length) {
    console.error(`\nFAIL — ${errs.length} problem${errs.length === 1 ? '' : 's'}:\n`);
    errs.forEach((e, i) => console.error(`  ${i + 1}. ${e}\n`));
    process.exit(1);
  }
  console.log('PASS — the radial matcher holds every rule this script knows how to break.');
}

main().catch((e) => { console.error(e); process.exit(1); });
