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

/* ══ Run ══════════════════════════════════════════════════════════════════ */

async function main() {
  professionVocabulary();
  await applicationSchemaSplit();
  subProfessionsAreVetted();
  eligibilityLine();
  await adminAssignmentIsGuarded();

  if (errs.length) {
    console.error(`\nFAIL — ${errs.length} problem${errs.length === 1 ? '' : 's'}:\n`);
    errs.forEach((e, i) => console.error(`  ${i + 1}. ${e}\n`));
    process.exit(1);
  }
  console.log('PASS — the radial matcher holds every rule this script knows how to break.');
}

main().catch((e) => { console.error(e); process.exit(1); });
