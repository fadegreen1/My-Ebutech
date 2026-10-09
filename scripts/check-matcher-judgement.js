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
    /* The accepted-offer path re-checks the worker with findOne before drawing
       them — they agreed two minutes ago and may have taken a job since. A stub
       without this returned undefined, the matcher's own catch swallowed it,
       and the run read as "an accepted offer never becomes a candidate". */
    findOne: (filter) => query(workers.filter((w) => matches(w, filter))[0] || null),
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

/* ══════════════════════════════════════════════════════════════════════════
   M-1 · Web Development is bookable, and reachable without a destructive step.
   ══════════════════════════════════════════════════════════════════════════ */
function webDevelopmentIsBookable() {
  /* eslint-disable global-require, import/no-dynamic-require */
  const catalogue = require(path.join(ROOT, 'utils', 'serviceCatalogueData'));
  const { SEED } = require(path.join(ROOT, 'utils', 'ensureProfessions'));
  const { SPECIALTY } = require(path.join(ROOT, 'utils', 'professionGraph'));
  const fs = require('fs');
  /* eslint-enable global-require, import/no-dynamic-require */

  const web = catalogue.find((c) => String(c.name).toLowerCase() === 'web development');
  ok(web,
    'WEB DEVELOPMENT IS STILL NOT A BOOKABLE CATEGORY. Five software professions have been '
    + 'seeded for months pointing at it, so somebody can apply as a UI/UX Designer and no client '
    + 'can ever book one. "UX/UI does not show up in the app" is correct: there is nothing there.');
  if (!web) return;

  ok(web.deliveryMode === 'remote',
    'Web Development is not marked remote, so a client booking a website would be told a '
    + 'developer is travelling to their house and the worker would be asked to validate an '
    + 'arrival code at a door that does not exist');
  ok(web.allowsMultipleProfessions === true,
    'Web Development does not carry allowsMultipleProfessions, so M-2 cannot apply anywhere');

  /* Every service must resolve to a profession somebody can apply under.
     A bookable service with nobody able to apply for it is the same bug as the
     missing category, one service smaller. */
  const professionNames = new Set(SEED.map((p) => String(p.name).toLowerCase()));
  const table = SPECIALTY['web development'] || {};
  (web.services || []).forEach((svc) => {
    const mapped = table[String(svc).trim().toLowerCase()];
    ok(mapped,
      `the service "${svc}" has no entry in professionGraph's SPECIALTY table, so the matcher `
      + 'cannot tell which profession it is asking for and the search silently widens to the '
      + 'whole category');
    if (mapped) {
      ok(professionNames.has(String(mapped).toLowerCase()),
        `"${svc}" maps to the profession "${mapped}", which is not in the profession seed — so a `
        + 'client can book it and nobody can ever apply to do it');
    }
  });

  /* And it has to reach a RUNNING database. The only two ways in were a
     hand-run seed and the admin's "Update Catalogue", which drops both
     collections first — so the fix would have been invisible in production. */
  const boot = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  ok(/ensureCatalogueCategories/.test(boot),
    'nothing adds a missing catalogue category at boot. Adding Web Development to the master list '
    + 'then changes nothing in production until somebody presses "Update Catalogue", whose other '
    + 'effect is to DROP and rebuild the whole catalogue — which nobody does on a live system.');

  const sync = fs.readFileSync(path.join(ROOT, 'controllers', 'serviceCatalogController.js'), 'utf8');
  ok(/deliveryMode:\s*c\.deliveryMode/.test(sync) && /allowsMultipleProfessions:\s*c\.allowsMultipleProfessions/.test(sync),
    'the catalogue sync drops deliveryMode / allowsMultipleProfessions from the master list, so '
    + 'one "Update Catalogue" turns Web Development back into an on-site single-trade category');

  const boot2 = fs.readFileSync(path.join(ROOT, 'utils', 'ensureProfessions.js'), 'utf8');
  ok(/backfillCategoryLinks/.test(boot2),
    'nothing re-links professions to a category that only exists now. The five software roles '
    + 'resolved their category names ONCE, into an empty collection, so on every existing install '
    + 'they are linked to nothing — and a profession linked to nothing never wins a match.');
}

/* ══════════════════════════════════════════════════════════════════════════
   M-2 · Several professions are one trade HERE, and nowhere else.
   ══════════════════════════════════════════════════════════════════════════ */
function professionGraphIsNarrow() {
  purge('utils/professionGraph');
  /* eslint-disable global-require, import/no-dynamic-require */
  const g = require(path.join(ROOT, 'utils', 'professionGraph'));
  /* eslint-enable global-require, import/no-dynamic-require */

  const web = { name: 'Web Development', allowsMultipleProfessions: true };
  const ac = { name: 'Air Conditioning Services', allowsMultipleProfessions: true };
  const plain = { name: 'Web Development', allowsMultipleProfessions: false };

  /* THE ONE THAT MUST NOT BE SOFTENED. A category can carry the flag and still
     get no inferences, because the relationships are facts about one trade. */
  ok(g.allowsMultiple(web), 'Web Development does not read as a multi-profession category');
  ok(!g.allowsMultiple(ac),
    'A FLAGGED AIR CONDITIONING CATEGORY GOT INFERENCES. The flag must not be enough on its own — '
    + 'a solar engineer is not an AC technician, and offering one for the other is how a client '
    + 'gets somebody who cannot do the job.');
  ok(!g.allowsMultiple(plain),
    'clearing the flag on Web Development did not switch the graph off, so the table is quietly '
    + 'in charge and an admin cannot turn this off');

  // Full Stack IMPLIES Frontend and Backend.
  ['Frontend Developer', 'Backend Developer'].forEach((wanted) => {
    const sat = g.satisfiedBy(web, wanted).map((s) => s.toLowerCase());
    ok(sat.includes('full stack developer'),
      `a ${wanted} search does not find a Full Stack Developer. Somebody who declared Full Stack `
      + `should be found without ticking three boxes. Got ${JSON.stringify(sat)}.`);
    ok(sat.includes(wanted.toLowerCase()), `a ${wanted} search no longer finds a ${wanted}`);
  });

  // …and not the other way round.
  const fullStack = g.satisfiedBy(web, 'Full Stack Developer').map((s) => s.toLowerCase());
  ok(!fullStack.includes('frontend developer'),
    'a FULL STACK search found a Frontend Developer. The implication is one-directional: a client '
    + 'who booked Full Stack and got a frontend developer got half a developer.');

  // Frontend is UI/UX's NEAR NEIGHBOUR, not a match for it.
  const uiux = g.satisfiedBy(web, 'UI/UX Designer').map((s) => s.toLowerCase());
  ok(!uiux.includes('frontend developer'),
    'FRONTEND IS BEING TREATED AS A MATCH FOR UI/UX. It is the near neighbour — the M-3 fallback, '
    + 'offered privately first. Collapsing the two puts a face on the ring that nobody agreed to.');
  ok(g.nearNeighbours(web, 'UI/UX Designer').join() === 'Frontend Developer',
    `UI/UX's near neighbour is ${JSON.stringify(g.nearNeighbours(web, 'UI/UX Designer'))}, `
    + 'expected exactly Frontend Developer');
  ok(g.nearNeighbours(ac, 'Air Conditioning Technician').length === 0,
    'an AC booking has near neighbours. Outside Web Development there are none, by design.');

  // Outside the flag, satisfiedBy is the conservative answer and nothing else.
  ok(g.satisfiedBy(plain, 'Frontend Developer').length === 1,
    'satisfiedBy inferred something for a category without the flag — the caller cannot forget '
    + 'the check if the function does it');

  // The service → profession lookup.
  ok(g.specialtyFor(web, 'UI/UX Design') === 'UI/UX Designer',
    `"UI/UX Design" resolved to ${g.specialtyFor(web, 'UI/UX Design')}`);
  ok(g.specialtyFor(web, 'Full Stack') === 'Full Stack Developer',
    `"Full Stack" resolved to ${g.specialtyFor(web, 'Full Stack')}`);
  ok(g.specialtyFor(ac, 'AC servicing') === null,
    'a service outside a multi-profession category resolved to a specialty, which would narrow '
    + 'the search for all 22 ordinary categories');
  ok(g.specialtyFor(web, 'Something Nobody Seeded', ['Frontend Developer', 'Backend Developer']) === null,
    'an unknown service guessed a specialty from an ambiguous list. Narrowing a search wrongly is '
    + 'worse than not narrowing it — the client should just get the category-wide list.');
  ok(g.specialtyFor(web, 'Wordpress', ['Wordpress Developer', 'Frontend Developer']) === 'Wordpress Developer',
    'a service an admin adds tomorrow does not resolve even when exactly one profession matches it');
}

/* ══════════════════════════════════════════════════════════════════════════
   M-2 · …and the matcher honours it, without touching the other 22.
   ══════════════════════════════════════════════════════════════════════════ */
const WEB_CAT = { _id: 'cat-web', name: 'Web Development', allowsMultipleProfessions: true };
const WEB_PROFESSIONS = [
  'UI/UX Designer', 'Frontend Developer', 'Backend Developer',
  'Full Stack Developer', 'Mobile App Developer', 'SEO Specialist',
];

function webBooking(service, over = {}) {
  return booking({
    isRemote: true,
    serviceCategory: { id: 'cat-web', name: 'Web Development' },
    specificService: { id: 'svc-w', name: service },
    ...over,
  });
}

async function peersInsideOneCategory() {
  /* A Frontend booking finds a Full Stack Developer — the implication. */
  {
    const fs = worker({ fullName: 'Full Stack', profession: 'Full Stack Developer' });
    const job = webBooking('Frontend');
    const { matcher } = matcherWorld({
      workers: [fs], covering: WEB_PROFESSIONS, categories: [WEB_CAT], job,
    });
    const out = await matcher.findCandidates(job);
    ok(out.candidates.length === 1 && out.candidates[0].matchedOn === 'major',
      'a Frontend booking did not find a Full Stack Developer. That is a fact about software, and '
      + `the whole of M-2's first relationship. Got ${JSON.stringify(out.candidates)}.`);
  }

  /* A sub-profession is a PEER here, offered in the same pass as a major. */
  {
    const sub = worker({ fullName: 'Sub Peer', profession: 'Backend Developer', professions: ['Frontend Developer'] });
    const job = webBooking('Frontend');
    const { matcher } = matcherWorld({
      workers: [sub], covering: WEB_PROFESSIONS, categories: [WEB_CAT], job,
    });
    const out = await matcher.findCandidates(job);
    ok(out.candidates.length === 1 && out.candidates[0].matchedOn === 'sub',
      'inside Web Development a declared sub-profession was not treated as a peer. Got '
      + JSON.stringify(out.candidates));
  }

  /* AND THE OTHER 22 ARE UNTOUCHED: major still beats sub, and the sub pass
     only runs when the major one found nobody. */
  {
    const major = worker({ fullName: 'Real Electrician', profession: 'Electrician' });
    const sub = worker({ fullName: 'Carpenter Who Wires', profession: 'Carpenter', professions: ['Electrician'] });
    const job = booking();   // Electrical Services, no flag
    const { matcher } = matcherWorld({ workers: [sub, major], job });
    const out = await matcher.findCandidates(job);
    ok(out.candidates.length === 1 && out.candidates[0].lastName === 'Electrician',
      'M-2 LEAKED OUT OF WEB DEVELOPMENT. With an electrician free, an ordinary category offered '
      + `the carpenter who can also wire. Got ${JSON.stringify(out.candidates.map((c) => c.lastName))}.`);
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   M-3 · Offer, do not display.
   ══════════════════════════════════════════════════════════════════════════ */
async function nearNeighbourIsOfferedNotShown() {
  const frontend = () => worker({ _id: 'worker-fe', fullName: 'Ngozi Frontend', profession: 'Frontend Developer' });

  /* Nobody holds UI/UX. The neighbour is asked, and stays OFF the ring. */
  {
    const fe = frontend();
    const job = webBooking('UI/UX Design');
    const { matcher, pushes } = matcherWorld({
      workers: [fe], covering: WEB_PROFESSIONS, categories: [WEB_CAT], job,
    });
    const out = await matcher.findCandidates(job);

    ok(out.candidates.length === 0,
      'THE NEAR NEIGHBOUR WAS PUT STRAIGHT ON THE RING. The client has not been told anybody '
      + 'agreed to come, and a face that appears and then vanishes is worse than a slower search: '
      + 'they have already started choosing somebody who was never available.');
    ok(out.searching === true,
      'the ring stopped while an offer was out — the client is told the search is over when it '
      + 'is not');

    const offered = pushes.find((p) => p.data && p.data.type === 'job_offered');
    ok(offered,
      'no { type: "job_offered" } push reached the worker, so the offer is unanswerable and will '
      + `always expire. Pushes: ${JSON.stringify(pushes.map((p) => p.data && p.data.type))}`);
    if (offered) {
      ok(offered.to === 'worker', 'the offer push went to the client, not the worker');
      const text = `${offered.title} ${offered.body}`;
      ok(!/Ada|Okafor|Mbaise/.test(text),
        `the offer push carries the client's name or address: "${text}" (rule 5)`);
    }
    const live = (job.matching && job.matching.offer) || null;
    ok(live && live.status === 'pending',
      `the offer was not recorded on the booking: ${JSON.stringify(job.matching)}`);
    /* Guarded, because if the near neighbour were ever treated as a MATCH the
       offer would never be created at all — and a stack trace is a far worse
       way to learn that than the sentence above it. */
    if (!live) return;
    ok(live.specialty === 'UI/UX Designer',
      `the booking records specialty "${live.specialty}" — it has to be WHAT THE `
      + 'CLIENT ASKED FOR, which is the one thing a support call needs. Storing the neighbour '
      + 'trade here loses the question entirely.');
    ok(live.neighbourTrade === 'Frontend Developer',
      `the booking records neighbourTrade "${live.neighbourTrade}", expected the `
      + 'nearest trade this worker was actually asked about');
    ok(live.profession === 'Frontend Developer',
      'the booking does not record the trade the worker actually holds');
  }

  /* A live offer stays silent on every later poll — it does not re-ask. */
  {
    const fe = frontend();
    const job = webBooking('UI/UX Design', {
      matching: {
        candidatesNotifiedAt: null,
        offeredTo: [],
        offer: {
          workerId: 'worker-fe', name: 'Ngozi Frontend', profession: 'Frontend Developer',
          specialty: 'UI/UX Designer', status: 'pending',
          offeredAt: new Date(), expiresAt: new Date(Date.now() + 60000),
        },
      },
    });
    const { matcher, pushes } = matcherWorld({
      workers: [fe], covering: WEB_PROFESSIONS, categories: [WEB_CAT], job,
    });
    const out = await matcher.findCandidates(job);
    ok(out.searching === true && out.candidates.length === 0,
      'a live offer did not keep the ring turning silently');
    ok(!pushes.some((p) => p.data && p.data.type === 'job_offered'),
      'the worker was asked AGAIN while their offer was still live. The client polls every five '
      + 'seconds; without the claim this is a push every five seconds.');
  }

  /* ACCEPTED: now they are a candidate, and the ring draws them. */
  {
    const fe = frontend();
    const job = webBooking('UI/UX Design', {
      matching: {
        candidatesNotifiedAt: null,
        offeredTo: [],
        offer: {
          workerId: 'worker-fe', name: 'Ngozi Frontend', profession: 'Frontend Developer',
          specialty: 'UI/UX Designer', status: 'accepted',
          offeredAt: new Date(), expiresAt: new Date(Date.now() + 60000),
        },
      },
    });
    const { matcher } = matcherWorld({
      workers: [fe], covering: WEB_PROFESSIONS, categories: [WEB_CAT], job,
    });
    const out = await matcher.findCandidates(job);
    ok(out.candidates.length === 1 && out.candidates[0].id === 'worker-fe',
      'AN ACCEPTED OFFER DID NOT BECOME A CANDIDATE, so agreeing to take the job achieves '
      + `nothing and the client never sees anybody. Got ${JSON.stringify(out.candidates)}.`);
    ok(out.candidates.length && /major|sub/.test(out.candidates[0].matchedOn),
      `matchedOn is "${out.candidates[0] && out.candidates[0].matchedOn}" — R-1 fixed it to major `
      + 'or sub, and a third value is one the app has never seen');
  }

  /* EXPIRED: closed, remembered, and the next one asked — silently. */
  {
    const fe = frontend();
    const other = worker({ _id: 'worker-fe2', fullName: 'Second Frontend', profession: 'Frontend Developer' });
    const job = webBooking('UI/UX Design', {
      matching: {
        candidatesNotifiedAt: null,
        offeredTo: [],
        offer: {
          workerId: 'worker-fe', name: 'Ngozi Frontend', profession: 'Frontend Developer',
          specialty: 'UI/UX Designer', status: 'pending',
          offeredAt: new Date(Date.now() - 10 * 60000),
          expiresAt: new Date(Date.now() - 5 * 60000),
        },
      },
    });
    const { matcher, pushes } = matcherWorld({
      workers: [fe, other], covering: WEB_PROFESSIONS, categories: [WEB_CAT], job,
    });
    const out = await matcher.findCandidates(job);
    ok(out.candidates.length === 0,
      'an expired offer put somebody on the ring');
    const asked = pushes.filter((p) => p.data && p.data.type === 'job_offered');
    ok(asked.length === 1,
      `after an expiry the next neighbour was asked ${asked.length} times, expected once`);
    ok(job.matching.offer && String(job.matching.offer.workerId) === 'worker-fe2',
      `the new offer went to ${job.matching.offer && job.matching.offer.workerId}, expected the `
      + 'second frontend developer — the first must never be asked twice');
  }

  /* Nobody left: the search is genuinely over and the client is told so. */
  {
    const job = webBooking('UI/UX Design', { createdAt: new Date(Date.now() - 10 * 60000) });
    const { matcher } = matcherWorld({
      workers: [], covering: WEB_PROFESSIONS, categories: [WEB_CAT], job,
    });
    const out = await matcher.findCandidates(job);
    ok(out.searching === false && out.candidates.length === 0,
      'with nobody to offer at all, the ring spins for ever instead of telling the client the '
      + 'search found nobody');
  }

  /* An offer is never made to somebody M-4 refuses. */
  {
    const unverified = worker({ _id: 'worker-x', fullName: 'No Pin', profession: 'Frontend Developer', accessEnabled: false });
    const job = webBooking('UI/UX Design');
    const { matcher, pushes } = matcherWorld({
      workers: [unverified], covering: WEB_PROFESSIONS, categories: [WEB_CAT], job,
    });
    await matcher.findCandidates(job);
    ok(!pushes.some((p) => p.data && p.data.type === 'job_offered'),
      'a half-provisioned worker was offered a job. M-4 applies to the offer pass too — otherwise '
      + 'the one route that bypasses the candidate query is the one that reaches a client.');
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   M-3 · The worker can actually answer, and accepting is not assignment.
   ══════════════════════════════════════════════════════════════════════════ */
async function theWorkerCanAnswer() {
  const makeWorld = (offerOver = {}, over = {}) => {
    ['models/ContactInquiry', 'models/Worker', 'utils/logger', 'utils/email', 'utils/sms',
      'utils/push', 'utils/baseUrl', 'utils/arrivalQr', 'utils/travelEstimate',
      'utils/platformFee', 'controllers/jobMessageController', 'controllers/paymentController',
      'controllers/workerJobController'].forEach(purge);

    const job = webBooking('UI/UX Design', {
      matching: {
        candidatesNotifiedAt: null,
        offeredTo: [],
        offer: {
          workerId: 'worker-fe', name: 'Ngozi Frontend', profession: 'Frontend Developer',
          specialty: 'UI/UX Designer', status: 'pending',
          offeredAt: new Date(), expiresAt: new Date(Date.now() + 60000),
          ...offerOver,
        },
      },
      ...over,
    });
    const writes = [];
    stub('models/ContactInquiry', {
      findById: () => query(job),
      findOne: () => query(job),
      find: () => query([job]),
      updateOne: async (f, u) => {
        writes.push(u);
        if (u.$set) Object.keys(u.$set).forEach((k) => {
          if (k.startsWith('matching.offer.')) job.matching.offer[k.split('.').pop()] = u.$set[k];
        });
        return { modifiedCount: 1 };
      },
    });
    stub('models/Worker', { findById: () => query(null), updateOne: async () => ({}) });
    stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
    stub('utils/email', new Proxy({ emailEnabled: () => false }, {
      get: (t, n) => t[n] || (typeof n === 'string' && n.startsWith('send') ? async () => {} : undefined),
    }));
    stub('utils/sms', { sendSms: async () => {} });
    stub('utils/push', {
      notifyBooking: async () => {}, notifyWorker: async () => {}, notifyClient: async () => {},
      isExpoPushToken: () => true,
    });
    stub('utils/baseUrl', () => 'https://example.test');
    stub('utils/arrivalQr', { url: () => 'https://x', verify: () => true });
    /* eslint-disable global-require, import/no-dynamic-require */
    const wj = require(path.join(ROOT, 'controllers', 'workerJobController'));
    /* eslint-enable global-require, import/no-dynamic-require */
    return { wj, job, writes };
  };

  const call = (handler, workerId = 'worker-fe', body = {}) => {
    const out = { err: null, body: null };
    const req = {
      params: { id: 'job-1' }, body,
      worker: { _id: workerId, fullName: 'Ngozi Frontend', workerNumber: 'EBW-11111111' },
      headers: {}, get: () => undefined, protocol: 'https',
    };
    const res = { status: () => res, json: (b) => { out.body = b; return res; } };
    return handler(req, res, (e) => { out.err = e; }).then(() => out);
  };

  /* The offer is readable, and carries no client contact details — nothing has
     been assigned, so there is nobody to ring. */
  {
    const { wj, job } = makeWorld();
    ok(typeof wj.getMyOffers === 'function' && typeof wj.acceptOffer === 'function'
      && typeof wj.declineOffer === 'function',
      'the worker has no way to see or answer an offer, so every offer expires and M-3 is dead '
      + 'on arrival');
    if (!wj.__offerView) return;
    const seen = JSON.stringify(wj.__offerView(job));
    ok(!/2348012345678|ada@example\.com|Mbaise/.test(seen),
      `AN OFFER CARRIES THE CLIENT'S CONTACT DETAILS OR ADDRESS: ${seen.slice(0, 200)}. Nothing `
      + 'has been assigned — this person has only been asked.');
    ok(/UI\/UX Designer/.test(seen) && /Frontend Developer/.test(seen),
      'the offer does not say what the client asked for and what this worker holds. The gap '
      + 'between the two is the reason they are being asked at all.');
  }

  /* Accepting says, in words, that it is not an assignment. */
  {
    const { wj, job } = makeWorld();
    const r = await call(wj.acceptOffer);
    ok(!r.err, `accepting a live offer failed: ${r.err && r.err.message}`);
    ok(job.matching.offer.status === 'accepted',
      `status is "${job.matching.offer.status}" after accepting`);
    ok(r.body && /not confirmed|still choose|choose from|shortlist/i.test(r.body.message || ''),
      `accepting did not say that the client still chooses: "${r.body && r.body.message}". `
      + '"Accept" means assignment everywhere else in this product, and a worker who thinks they '
      + 'have a job and then does not is a worker who stops trusting the app.');
  }

  /* Declining is remembered and costs them nothing. */
  {
    const { wj, job, writes } = makeWorld();
    const r = await call(wj.declineOffer, 'worker-fe', { reason: 'Not my thing' });
    ok(!r.err, `declining failed: ${r.err && r.err.message}`);
    ok(job.matching.offer.status === 'declined', 'the decline was not recorded');
    ok(writes.some((u) => u.$addToSet && u.$addToSet['matching.offeredTo']),
      'a declined worker was not added to offeredTo, so they will be asked again — which reads '
      + 'as EBUTECH not listening');
    ok(r.body && /not affect your standing|does not affect/i.test(r.body.message || ''),
      `declining did not say it costs them nothing: "${r.body && r.body.message}". Passing on work `
      + 'outside your own trade is a favour, and charging somebody for refusing a favour is how '
      + 'you stop being told the truth about what they can do.');
    const src = require('fs').readFileSync(path.join(ROOT, 'controllers', 'workerJobController.js'), 'utf8');
    const declineBlock = src.slice(src.indexOf('exports.declineOffer'));
    ok(!/jobsDeclined:\s*1/.test(declineBlock),
      'declining an OFFER increments jobsDeclined, which costs the worker ranking position. That '
      + 'signal is for turning down work you were ASSIGNED.');
  }

  /* Somebody else's offer is not answerable, and a stale one says why. */
  {
    const { wj } = makeWorld();
    const r = await call(wj.acceptOffer, 'worker-someone-else');
    ok(r.err && r.err.statusCode === 403 && r.err.code === 'not_your_offer',
      `another worker accepted an offer addressed to somebody else (${r.err && r.err.statusCode}/`
      + `${r.err && r.err.code})`);
  }
  {
    const { wj } = makeWorld({ expiresAt: new Date(Date.now() - 60000) });
    const r = await call(wj.acceptOffer);
    ok(r.err && r.err.code === 'offer_expired',
      `accepting an expired offer gave code "${r.err && r.err.code}", expected offer_expired — `
      + '"too late" and "not yours" are different things to be told');
    ok(r.err && /nothing you did wrong/i.test(r.err.message || ''),
      'the expiry message blames the worker for a timer they could not see');
  }

  /* The new push type is routed on both of the tables this repo owns. */
  {
    const fs = require('fs');
    const push = fs.readFileSync(path.join(ROOT, 'utils', 'push.js'), 'utf8');
    ok(/job_offered:\s*'newJobs'/.test(push),
      'job_offered is not mapped to a notification preference, so it is unconditional and a '
      + 'worker who silenced new work still gets interrupted by it');
    const chrome = fs.readFileSync(path.join(ROOT, 'public', 'portal-chrome.js'), 'utf8');
    ok(/job_offered:\s*\{/.test(chrome),
      "the website's notification routing table has no entry for job_offered, so tapping that "
      + 'row leads nowhere');
  }
}

/* ══ Run ══════════════════════════════════════════════════════════════════ */

async function main() {
  verificationRule();
  await unverifiedNeverOffered();
  await unverifiedNeverAssignedByHand();
  webDevelopmentIsBookable();
  professionGraphIsNarrow();
  await peersInsideOneCategory();
  await nearNeighbourIsOfferedNotShown();
  await theWorkerCanAnswer();

  if (errs.length) {
    console.error(`\nFAIL — ${errs.length} problem${errs.length === 1 ? '' : 's'}:\n`);
    errs.forEach((e, i) => console.error(`  ${i + 1}. ${e}\n`));
    process.exit(1);
  }
  console.log('PASS — round two holds every rule this script knows how to break.');
}

main().catch((e) => { console.error(e); process.exit(1); });
