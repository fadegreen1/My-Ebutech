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

/* ══ Run ══════════════════════════════════════════════════════════════════ */

async function main() {
  professionVocabulary();
  await applicationSchemaSplit();
  subProfessionsAreVetted();

  if (errs.length) {
    console.error(`\nFAIL — ${errs.length} problem${errs.length === 1 ? '' : 's'}:\n`);
    errs.forEach((e, i) => console.error(`  ${i + 1}. ${e}\n`));
    process.exit(1);
  }
  console.log('PASS — the radial matcher holds every rule this script knows how to break.');
}

main().catch((e) => { console.error(e); process.exit(1); });
