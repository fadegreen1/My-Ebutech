// Does the price grid quote the right number, and refuse to invent one?
//
// THE GAP. Every booking went out with no figure on it. A client found out
// what the job cost when a worker was standing in their hallway — so the
// decision to book was made blind, and the first conversation on arrival was
// about money.
//
// WHY A GRID AND NOT A PRICE PER SERVICE. "Full building wiring" in a
// two-bedroom flat is an afternoon; in a secondary school it is a fortnight.
// Same words, different job. A price attached to the service alone is wrong for
// almost every client who reads it — too high for the flat and so far too low
// for the school that EBUTECH would have to walk it back on site.
//
// THE RULES THIS FILE PROTECTS, in order of how much they cost if they break:
//
//   1. AN UNPRICED CELL NEVER BORROWS A NUMBER. Not from another building
//      type, not from the remote cell, not from a midpoint of nothing. A
//      borrowed figure presented as this building's figure is worse than
//      silence, because nobody checks a number that looks computed.
//   2. THE SENTENCE SAYS WHAT IT IS NOT. "Estimate, not a final bill, agreed
//      in person" travels with the number, always, in one breath. Those two
//      facts arriving separately is how an estimate becomes a grievance.
//   3. REMOTE WORK HAS NO PROPERTY TYPE. Web development is delivered to an
//      inbox. A band stored against a building for it is a cell the estimator
//      will never read — filled in the admin grid, quoting nothing to the
//      client.
//   4. THE BOOKING KEEPS ITS OWN COPY. Repricing the catalogue in March must
//      not rewrite what somebody agreed to today.
//   5. `withinBand` IS THE CEILING ON WHAT A WORKER CAN BILL ALONE, so it has
//      to count the WHOLE job rather than one request at a time.
//
// No server, no database.
//
// Run: node scripts/check-price-bands.js

'use strict';

const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const errs = [];
const ok = (cond, m) => { if (!cond) errs.push(m); };

function stub(rel, exports) {
  const file = require.resolve(path.join(ROOT, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports, children: [], paths: [] };
}
function purge(rel) {
  try { delete require.cache[require.resolve(path.join(ROOT, rel))]; } catch (_) { /* not loaded */ }
}

const HOME = '64b7f1000000000000000011';
const SCHOOL = '64b7f1000000000000000012';
const WIRING = '64b7f20000000000000000a1';
const SOCKETS = '64b7f20000000000000000a2';
const CCTV = '64b7f20000000000000000a3';
const WEBSITE = '64b7f20000000000000000c1';

/* The grid under test. Deliberately holey: wiring and sockets are priced for a
   home, only wiring for a school, CCTV nowhere, and the website against the
   remote cell. Every interesting case is a gap. */
const GRID = [
  { service: WIRING, propertyType: HOME, minAmount: 80000, maxAmount: 150000, typicalAmount: 110000, serviceName: 'Full building wiring', isActive: true },
  { service: SOCKETS, propertyType: HOME, minAmount: 8000, maxAmount: 15000, serviceName: 'Changing sockets', isActive: true },
  { service: WIRING, propertyType: SCHOOL, minAmount: 600000, maxAmount: 1200000, typicalAmount: 850000, serviceName: 'Full building wiring', isActive: true },
  { service: WEBSITE, propertyType: null, minAmount: 250000, maxAmount: 900000, serviceName: 'Business website', isActive: true },
  { service: CCTV, propertyType: HOME, minAmount: 0, maxAmount: 0, serviceName: 'CCTV installation', isActive: false },
];

let queries = [];

function world() {
  ['models/ServicePrice', 'utils/logger', 'utils/estimator', 'utils/platformFee'].forEach(purge);
  queries = [];

  /* The real bandOf — it is the one place the midpoint default lives, and
     stubbing it would be stubbing out the thing under test. */
  const bandOf = (doc) => {
    if (!doc) return null;
    const min = doc.minAmount || 0;
    const max = doc.maxAmount || 0;
    return {
      min,
      max,
      typical: doc.typicalAmount && doc.typicalAmount > 0
        ? doc.typicalAmount : Math.round((min + max) / 2),
    };
  };

  stub('models/ServicePrice', {
    bandOf,
    find: (q) => {
      queries.push(q);
      const want = new Set(((q.service && q.service.$in) || []).map(String));
      const pt = q.propertyType ? String(q.propertyType) : null;
      const rows = GRID.filter((r) => want.has(String(r.service))
        && (r.propertyType ? String(r.propertyType) : null) === pt
        && (q.isActive === undefined || r.isActive === q.isActive));
      return { lean: async () => rows };
    },
  });
  stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

  /* eslint-disable global-require, import/no-dynamic-require */
  return require(path.join(ROOT, 'utils', 'estimator'));
  /* eslint-enable global-require, import/no-dynamic-require */
}

/* ══════════════════════════════════════════════════════════════════════════
   The building changes the answer. That is the entire point.
   ══════════════════════════════════════════════════════════════════════════ */
async function theBuildingChangesThePrice() {
  const est = world();

  const home = await est.estimateFor({
    services: [{ id: WIRING, name: 'Full building wiring' }],
    propertyTypeId: HOME,
    propertyTypeName: 'Home / House',
  });
  const school = await est.estimateFor({
    services: [{ id: WIRING, name: 'Full building wiring' }],
    propertyTypeId: SCHOOL,
    propertyTypeName: 'School',
  });

  ok(home.typical === 110000, `a home wiring job came out at ${home.typical}, expected 110000`);
  ok(school.typical === 850000, `a school wiring job came out at ${school.typical}, expected 850000`);
  ok(school.typical > home.typical * 5,
    'THE SAME SERVICE COSTS THE SAME IN A FLAT AND A SCHOOL. That is the bug the grid exists to '
    + `fix: home ${home.typical}, school ${school.typical}.`);
  ok(home.basis === 'banded' && school.basis === 'banded',
    `a fully priced selection reported basis "${home.basis}"/"${school.basis}"`);

  /* Never reaches across buildings to fill a gap. */
  const cctvHome = await est.estimateFor({
    services: [{ id: CCTV, name: 'CCTV installation' }],
    propertyTypeId: HOME,
    propertyTypeName: 'Home / House',
  });
  ok(cctvHome.basis === 'none' && cctvHome.typical === null,
    `a DEACTIVATED band was quoted anyway (${JSON.stringify(cctvHome.typical)}). A band an admin `
    + 'switched off is a price EBUTECH has withdrawn.');
  ok(queries.every((q) => q.isActive === true),
    'the estimator reads inactive bands — an admin switching a price off must withdraw it');
}

/* ══════════════════════════════════════════════════════════════════════════
   A gap is reported as a gap. It is never papered over.
   ══════════════════════════════════════════════════════════════════════════ */
async function aGapIsNeverFilledIn() {
  const est = world();

  /* Wiring is priced for a school; sockets are not. */
  const mixed = await est.estimateFor({
    services: [
      { id: WIRING, name: 'Full building wiring' },
      { id: SOCKETS, name: 'Changing sockets' },
    ],
    propertyTypeId: SCHOOL,
    propertyTypeName: 'School',
  });

  ok(mixed.basis === 'partial',
    `a half-priced selection reported "${mixed.basis}". A client reading one number for two `
    + 'services, one of which EBUTECH has never priced, is being quoted a guess.');
  ok(mixed.typical === 850000,
    `the unpriced line contributed ${mixed.typical - 850000} to the total. An absent price must `
    + 'count as absent, not as zero folded into a figure that then looks complete.');
  ok(mixed.pricedCount === 1 && mixed.serviceCount === 2,
    `pricedCount/serviceCount came out ${mixed.pricedCount}/${mixed.serviceCount}`);

  const line = mixed.lines.find((l) => l.serviceId === SOCKETS);
  ok(line && line.priced === false && line.typical === null,
    'the unpriced LINE does not say it is unpriced, so a surface rendering the breakdown shows a '
    + 'service at no cost rather than one priced on site');

  /* Nothing priced at all. */
  const nothing = await est.estimateFor({
    services: [{ id: CCTV, name: 'CCTV installation' }],
    propertyTypeId: SCHOOL,
    propertyTypeName: 'School',
  });
  ok(nothing.basis === 'none' && nothing.min === null && nothing.max === null,
    `an entirely unpriced selection produced ${JSON.stringify(nothing)}`);
  ok(nothing.lines.length === 1,
    'the breakdown was dropped when nothing was priced, so the client cannot see WHICH services '
    + 'will be priced on site');

  /* And an empty selection is not an error, it is just nothing. */
  const empty = await est.estimateFor({ services: [] });
  ok(empty.basis === 'none' && Array.isArray(empty.lines) && empty.lines.length === 0,
    'an empty selection did not return an empty estimate');
}

/* ══════════════════════════════════════════════════════════════════════════
   REMOTE WORK HAS NO BUILDING, and `null` is a real cell rather than a wildcard.
   ══════════════════════════════════════════════════════════════════════════ */
async function remoteWorkHasNoBuilding() {
  const est = world();

  const web = await est.estimateFor({
    services: [{ id: WEBSITE, name: 'Business website' }],
    propertyTypeId: null,
  });
  ok(web.basis === 'banded' && web.typical === 575000,
    `remote work priced against the null cell came out ${JSON.stringify(web.typical)}, expected `
    + '575000 (the midpoint, since no typical was set)');

  /* The null cell must NOT answer for a building. */
  const webInAHome = await est.estimateFor({
    services: [{ id: WEBSITE, name: 'Business website' }],
    propertyTypeId: HOME,
    propertyTypeName: 'Home / House',
  });
  ok(webInAHome.basis === 'none',
    'THE REMOTE CELL ACTED AS A WILDCARD and answered for a specific building. It is a real cell, '
    + 'not a fallback — otherwise every unpriced on-site service silently inherits a remote price.');

  /* …and a building's band must not answer for remote work. */
  const wiringRemote = await est.estimateFor({
    services: [{ id: WIRING, name: 'Full building wiring' }],
    propertyTypeId: null,
  });
  ok(wiringRemote.basis === 'none',
    "an on-site service's band was quoted for a remote booking");
}

/* ══════════════════════════════════════════════════════════════════════════
   The sentence a client reads says what the number is NOT.
   ══════════════════════════════════════════════════════════════════════════ */
async function theSentenceIsHonest() {
  const est = world();

  const priced = await est.estimateFor({
    services: [{ id: WIRING, name: 'Full building wiring' }],
    propertyTypeId: HOME,
    propertyTypeName: 'Home / House',
  });
  const s = est.estimateSentence(priced);

  ok(/₦110,000/.test(s), `the sentence does not carry the typical figure: "${s}"`);
  ok(/₦80,000/.test(s) && /₦150,000/.test(s), `the sentence does not carry the range: "${s}"`);
  ok(/not a final bill/i.test(s),
    'THE SENTENCE DOES NOT SAY IT IS NOT A FINAL BILL. A range a client reads as a quote is a '
    + `grievance on somebody's doorstep: "${s}"`);
  ok(/in person/i.test(s),
    `the sentence does not say the real figure is agreed in person: "${s}"`);
  ok(/home \/ house/i.test(s), `the sentence does not say which building it priced: "${s}"`);

  /* Nothing priced → the honest fallback, with no numbers in it at all. */
  const none = est.estimateSentence({ basis: 'none', typical: null });
  ok(/confirm the price with you on site/i.test(none), `the no-estimate sentence is wrong: "${none}"`);
  ok(!/₦/.test(none), `the no-estimate sentence contains a figure: "${none}"`);

  /* Partial → says so, so a client does not read one number as covering all
     three things they ticked. */
  const partial = est.estimateSentence({
    basis: 'partial', min: 1, max: 2, typical: 2, propertyTypeName: 'School',
  });
  ok(/priced on site/i.test(partial),
    `a PARTIAL estimate does not tell the client part of it is unpriced: "${partial}"`);

  /* Materials excluded → says so. The inverter problem: a client who reads an
     installation price as including the inverter is an argument waiting. */
  const mats = est.estimateSentence({
    basis: 'banded', min: 20000, max: 40000, typical: 30000, excludesMaterials: true,
  });
  ok(/materials and equipment are not included/i.test(mats),
    `a materials-excluded band does not say so: "${mats}"`);

  /* And the flag has to survive the sum: one excluded line in three means the
     total excludes materials. */
  const sum = await est.estimateFor({
    services: [
      { id: WIRING, name: 'Full building wiring' },
      { id: SOCKETS, name: 'Changing sockets' },
    ],
    propertyTypeId: HOME,
  });
  ok(sum.min === 88000 && sum.max === 165000 && sum.typical === 121500,
    `the sum is wrong: ${JSON.stringify({ min: sum.min, max: sum.max, typical: sum.typical })}`);
}

/* ══════════════════════════════════════════════════════════════════════════
   `withinBand` — the ceiling on what a worker can bill without a human.
   ══════════════════════════════════════════════════════════════════════════ */
function theCeilingCountsTheWholeJob() {
  const est = world();
  const estimate = { min: 80000, max: 150000, typical: 110000 };

  const inside = est.withinBand({ estimate, amount: 40000 });
  ok(inside.ok, 'a request well inside the band needed an admin, which defeats the urgency this '
    + 'whole flow exists for');

  const far = est.withinBand({ estimate, amount: 400000 });
  ok(!far.ok,
    'A REQUEST NEARLY THREE TIMES THE PUBLISHED BAND WENT STRAIGHT TO THE CLIENT. At that '
    + 'distance "the building was bigger than it looked" and an invented figure cannot be told '
    + 'apart from a desk.');

  /* The one that matters: three plausible requests that are not plausible
     together. Checking them one at a time would wave all three through. */
  const stacked = est.withinBand({ estimate, amount: 80000, alreadyRequested: 160000 });
  ok(!stacked.ok,
    'THE CEILING IS CHECKED PER REQUEST INSTEAD OF PER JOB. Three requests of ₦80,000 each on a '
    + '₦150,000 job is the pattern worth catching, and one-at-a-time never would.');
  ok(stacked.ceiling === Math.round(150000 * est.BAND_TOLERANCE),
    `the ceiling is ${stacked.ceiling}, expected the band's top × ${est.BAND_TOLERANCE}`);

  /* No band at all → an absolute ceiling, not infinity. */
  const unpriced = est.withinBand({ estimate: { basis: 'none', max: null }, amount: 20000 });
  ok(unpriced.ok && unpriced.reason === 'no_band',
    `an unpriced job refused an ordinary request: ${JSON.stringify(unpriced)}`);
  const unpricedBig = est.withinBand({ estimate: null, amount: est.UNPRICED_CEILING_NGN + 1 });
  ok(!unpricedBig.ok,
    'AN UNPRICED JOB HAS NO CEILING AT ALL. That is the one case where a figure has nothing to '
    + 'contradict it, so it is the last place to leave unbounded.');

  ok(est.BAND_TOLERANCE < 2,
    `BAND_TOLERANCE is ${est.BAND_TOLERANCE}. Doubling a published band is not a surprise about a `
    + 'building, it is a different job.');
}

/* ══════════════════════════════════════════════════════════════════════════
   The booking keeps its own copy of what it was quoted.
   ══════════════════════════════════════════════════════════════════════════ */
async function theBookingKeepsItsOwnCopy() {
  const est = world();
  const live = await est.estimateFor({
    services: [{ id: WIRING, name: 'Full building wiring' }],
    propertyTypeId: HOME,
    propertyTypeName: 'Home / House',
  });
  const snap = est.snapshotOf(live);

  ok(snap.typical === 110000 && snap.min === 80000 && snap.max === 150000,
    `the snapshot lost the figures: ${JSON.stringify(snap)}`);
  ok(snap.quotedAt instanceof Date, 'the snapshot has no quotedAt, so nobody can tell WHEN this was promised');
  ok(snap.basis === 'banded', `the snapshot lost the basis: ${snap.basis}`);

  const none = est.snapshotOf({ basis: 'none' });
  ok(none.typical === null && none.basis === 'none',
    `an unpriced snapshot is not empty: ${JSON.stringify(none)}`);

  /* The model has to actually hold it, or the snapshot is computed and thrown
     away — which is the version of this bug that looks like it works. */
  const model = fs.readFileSync(path.join(ROOT, 'models', 'ContactInquiry.js'), 'utf8');
  ok(/estimate:\s*\{/.test(model), 'ContactInquiry has no `estimate` field to snapshot into');
  ok(/propertyTypeRef:/.test(model),
    'ContactInquiry has no `propertyTypeRef`, so nothing records WHICH priced cell a booking '
    + 'landed in and the figure can never be explained afterwards');
  ok(/propertyType:\s*\{[\s\S]{0,400}?type:\s*String/.test(model),
    'the free-text `propertyType` string was replaced rather than mirrored. Around thirty readers '
    + 'expect that string — the admin dashboard filters on it and every booking ever taken carries '
    + 'it. Same mirror pattern as services/specificService.');
}

/* ══════════════════════════════════════════════════════════════════════════
   The grid is fillable, and remote work cannot be priced into a building.
   ══════════════════════════════════════════════════════════════════════════ */
async function theGridIsFillable() {
  /* THE CONTROLLER IS DRIVEN, NOT GREPPED. A first pass at this asserted each
     rule by searching the source for the sentence the error message uses —
     and four mutations walked straight through it, because changing an `if`
     to `if (false)` leaves the message string sitting there untouched. A grep
     proves the text exists. Only a call proves the rule runs. */
  ['models/PropertyType', 'models/Service', 'models/ServiceCategory', 'models/ServicePrice',
    'utils/logger', 'utils/platformFee', 'utils/deliveryMode',
    'controllers/servicePriceController'].forEach(purge);

  const saved = [];
  const CAT_ONSITE = '64b7f1000000000000000001';
  const CAT_REMOTE = '64b7f1000000000000000002';

  stub('models/PropertyType', {
    find: () => ({ sort: () => ({ select: () => ({ lean: async () => [
      { _id: HOME, name: 'Home / House', slug: 'home-house', sizeHint: 20 },
      { _id: SCHOOL, name: 'School', slug: 'school', sizeHint: 85 },
    ] }) }) }),
    findById: (id) => ({ select: () => ({ lean: async () => (
      String(id) === HOME ? { _id: HOME, name: 'Home / House' }
        : String(id) === SCHOOL ? { _id: SCHOOL, name: 'School' } : null) }) }),
    countDocuments: async () => 2,
  });
  stub('models/Service', {
    findById: (id) => ({ select: () => ({ lean: async () => (
      String(id) === WIRING
        ? { _id: WIRING, name: 'Full building wiring', category: CAT_ONSITE, deliveryMode: 'inherit' }
        : String(id) === WEBSITE
          ? { _id: WEBSITE, name: 'Business website', category: CAT_REMOTE, deliveryMode: 'inherit' }
          : null) }) }),
    find: () => ({ sort: () => ({ select: () => ({ lean: async () => [
      { _id: WIRING, name: 'Full building wiring', category: CAT_ONSITE, isActive: true, deliveryMode: 'inherit' },
    ] }) }), select: () => ({ lean: async () => [
      { _id: WIRING, name: 'Full building wiring', category: CAT_ONSITE, isActive: true, deliveryMode: 'inherit' },
    ] }) }),
  });
  stub('models/ServiceCategory', {
    findById: (id) => ({ select: () => ({ lean: async () => (
      String(id) === CAT_REMOTE
        ? { _id: CAT_REMOTE, name: 'Web Development', deliveryMode: 'remote' }
        : { _id: CAT_ONSITE, name: 'Electrical Services', deliveryMode: 'onsite' }) }) }),
    find: () => ({ select: () => ({ sort: () => ({ lean: async () => [
      { _id: CAT_ONSITE, name: 'Electrical Services', deliveryMode: 'onsite', displayOrder: 1 },
    ] }) }) }),
  });

  /* A ServicePrice stand-in that behaves like a document: `save()` records
     what landed, and the real pre-validate hook is what orders the band — so
     this mimics it rather than skipping it, because that hook is a rule. */
  function FakePrice(init) { Object.assign(this, init); }
  FakePrice.prototype.save = async function save() {
    if (this.minAmount > this.maxAmount) {
      const lo = this.maxAmount; this.maxAmount = this.minAmount; this.minAmount = lo;
    }
    this._id = this._id || `cell${saved.length + 1}`;
    saved.push({ ...this });
    return this;
  };
  FakePrice.prototype.band = function band() {
    return {
      min: this.minAmount || 0,
      max: this.maxAmount || 0,
      typical: this.typicalAmount && this.typicalAmount > 0
        ? this.typicalAmount : Math.round(((this.minAmount || 0) + (this.maxAmount || 0)) / 2),
    };
  };
  FakePrice.findOne = async () => null;
  FakePrice.find = (q) => ({ lean: async () => (q && q.categoryId ? [] : []), select: () => ({ lean: async () => [] }) });
  FakePrice.deleteOne = async () => ({ deletedCount: 1 });
  FakePrice.countDocuments = async () => 0;
  FakePrice.aggregate = async () => [];
  FakePrice.bandOf = (doc) => (doc ? {
    min: doc.minAmount || 0,
    max: doc.maxAmount || 0,
    typical: doc.typicalAmount && doc.typicalAmount > 0
      ? doc.typicalAmount : Math.round(((doc.minAmount || 0) + (doc.maxAmount || 0)) / 2),
  } : null);
  stub('models/ServicePrice', FakePrice);
  stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

  /* eslint-disable global-require, import/no-dynamic-require */
  const grid = require(path.join(ROOT, 'controllers', 'servicePriceController'));
  /* eslint-enable global-require, import/no-dynamic-require */

  const call = (handler, body = {}, query = {}) => {
    const out = { status: null, body: null, err: null };
    const req = { body, query, params: body.__params || {}, admin: { email: 'a@ebutech.test', role: 'admin' } };
    const res = { status(c) { out.status = c; return res; }, json(b) { out.body = b; return res; } };
    return handler(req, res, (e) => { out.err = e; }).then(() => out);
  };

  /* ── a remote service priced against a building ───────────────────────── */
  const webInHome = await call(grid.putCell, {
    serviceId: WEBSITE, propertyTypeId: HOME, minAmount: 1000, maxAmount: 2000,
  });
  ok(webInHome.err && webInHome.err.statusCode === 422,
    'A REMOTE SERVICE WAS PRICED AGAINST A BUILDING. That cell is one the estimator will never '
    + `read: it looks filled in the admin grid and quotes nothing to the client. Got `
    + `${webInHome.err ? webInHome.err.statusCode : 'success'}.`);

  /* ── an on-site service priced against no building ───────────────────── */
  const wiringNowhere = await call(grid.putCell, {
    serviceId: WIRING, propertyTypeId: null, minAmount: 1000, maxAmount: 2000,
  });
  ok(wiringNowhere.err && wiringNowhere.err.statusCode === 422,
    'AN ON-SITE SERVICE WAS PRICED AGAINST NO BUILDING, which puts its band in the remote cell '
    + 'where no on-site booking will ever find it');

  /* ── the right way round still works, and the hook orders the band ───── */
  saved.length = 0;
  const good = await call(grid.putCell, {
    serviceId: WIRING, propertyTypeId: SCHOOL, minAmount: 1200000, maxAmount: 600000,
  });
  ok(!good.err, `pricing an on-site service for a building failed: ${good.err && good.err.message}`);
  ok(saved.length === 1 && saved[0].minAmount === 600000 && saved[0].maxAmount === 1200000,
    `a band typed high-then-low was stored back to front: ${JSON.stringify(saved[0] || null)}. An `
    + 'admin typing two numbers into two boxes has told us the band perfectly clearly.');
  ok(saved[0].updatedBy === 'a@ebutech.test',
    'the band records nobody as having set it — an unattributed number in a money table is one '
    + 'nobody will dare change');
  ok(saved[0].categoryId && String(saved[0].categoryId) === CAT_ONSITE,
    "the cell does not snapshot its category, so the admin grid cannot read a category's table "
    + 'without joining the whole catalogue');

  /* ── ONE band across several buildings, in one call ───────────────────── */
  saved.length = 0;
  const spread = await call(grid.bulkCells, {
    serviceId: WIRING, propertyTypeIds: [HOME, SCHOOL], minAmount: 8000, maxAmount: 15000,
  });
  ok(!spread.err, `a spread across property types failed: ${spread.err && spread.err.message}`);
  ok(saved.length === 2,
    `ONE BAND ACROSS SEVERAL PROPERTY TYPES WROTE ${saved.length} CELLS, EXPECTED 2. A socket `
    + 'costs the same in a shop as in a house, and typing it twenty times is how a grid stays '
    + 'nine-tenths empty — which is the same as not having built it.');
  ok(spread.body && spread.body.data && spread.body.data.saved === 2,
    `the response did not report two saves: ${JSON.stringify(spread.body && spread.body.data)}`);

  /* …and an empty tick-list is a mistake, not "all of them". */
  const nothingTicked = await call(grid.bulkCells, {
    serviceId: WIRING, propertyTypeIds: [], minAmount: 1, maxAmount: 2,
  });
  ok(nothingTicked.err,
    'AN EMPTY PROPERTY-TYPE LIST WAS ACCEPTED. A client with nothing ticked sends `[]`, and '
    + 'treating that as "every building" prices the whole row by accident.');

  /* ── one bad row must not discard the good ones ──────────────────────── */
  saved.length = 0;
  const mixed = await call(grid.bulkCells, {
    cells: [
      { serviceId: WIRING, propertyTypeId: HOME, minAmount: 80000, maxAmount: 150000 },
      { serviceId: WEBSITE, propertyTypeId: HOME, minAmount: 1, maxAmount: 2 },
      { serviceId: WIRING, propertyTypeId: SCHOOL, minAmount: 600000, maxAmount: 1200000 },
    ],
  });
  ok(!mixed.err && saved.length === 2,
    `a batch with one bad row saved ${saved.length} of the two good ones. Ninety typed cells must `
    + 'not be discarded because one of them was wrong.');
  ok(mixed.body.data.failed === 1 && mixed.body.data.problems.length === 1,
    'the bad row was not reported back, so an admin cannot tell which cell did not save');

  /* ── a cleared cell is cleared, not zeroed ──────────────────────────── */
  const cleared = await call(grid.putCell, {
    serviceId: WIRING, propertyTypeId: HOME, minAmount: '', maxAmount: '',
  });
  ok(!cleared.err && cleared.body.data.cleared === true,
    'emptying both boxes did not clear the cell. An admin who empties a band means "there is no '
    + 'price here", and a zero band quotes the client ₦0.');

  /* ── half a band is refused ─────────────────────────────────────────── */
  const half = await call(grid.putCell, {
    serviceId: WIRING, propertyTypeId: HOME, minAmount: 8000, maxAmount: '',
  });
  ok(half.err, 'a band with only a lower figure was stored — the upper would read as ₦0');

  /* ── the worklist exists and counts remote work as one cell ─────────── */
  const cov = await call(grid.getCoverage, {});
  ok(!cov.err && cov.body && cov.body.data,
    `the coverage worklist is gone: ${cov.err && cov.err.message}. Without it "start with the top `
    + '20 services" is an intention rather than a worklist.');
  ok(cov.body.data.categories && cov.body.data.categories.length >= 1,
    'the worklist reports no categories at all');
  ok(cov.body.data.totals && cov.body.data.totals.total > 0,
    'the worklist counts nothing as needed, so it can never shrink');

  /* ── the grid reads as a table, in one request ─────────────────────── */
  const table = await call(grid.getGrid, {}, { categoryId: CAT_ONSITE });
  ok(!table.err && table.body.data.rows && table.body.data.columns,
    `the grid endpoint does not return rows and columns: ${table.err && table.err.message}`);
  ok(table.body.data.columns.length === 2,
    `an on-site category offered ${table.body.data.columns.length} building columns, expected 2`);

  const remoteTable = await call(grid.getGrid, {}, { categoryId: CAT_REMOTE });
  ok(!remoteTable.err && remoteTable.body.data.columns.length === 1
     && remoteTable.body.data.columns[0].id === null,
    'A REMOTE CATEGORY GOT A COLUMN PER BUILDING TYPE. Web development has no building, so that is '
    + 'ten identical columns and ten chances to disagree with itself.');

  const src = fs.readFileSync(path.join(ROOT, 'controllers', 'servicePriceController.js'), 'utf8');
  ok(/exports\.importGrid/.test(src),
    'there is no paste-from-a-spreadsheet importer, so filling several hundred cells is several '
    + 'hundred requests');

  const routes = fs.readFileSync(path.join(ROOT, 'routes', 'adminRoutes.js'), 'utf8');
  const stmt = (needle) => {
    const i = routes.indexOf(needle);
    return i === -1 ? '' : routes.slice(i, routes.indexOf(';', i) + 1);
  };
  const write = stmt("router.put('/price-grid/cell'");
  ok(/restrictTo\('admin'\)/.test(write),
    'A SUB-ADMIN CAN REWRITE PRICES. A band is a commercial commitment, and it also sets the '
    + 'ceiling under which a worker can bill a client with nobody approving it — so widening a '
    + 'band quietly widens that ceiling. That is not a dispatch decision.');
  const read = stmt("router.get('/price-grid',");
  ok(/\bprotect\b/.test(read) && !/restrictTo\(/.test(read),
    'reading the grid is main-admin only; a sub-admin dispatching a job needs to see what EBUTECH '
    + 'quoted the client');
}

/* ══════════════════════════════════════════════════════════════════════════
   The four hardcoded property-type lists are gone.
   ══════════════════════════════════════════════════════════════════════════ */
function oneListNotFive() {
  const seed = fs.readFileSync(path.join(ROOT, 'utils', 'ensurePropertyTypes.js'), 'utf8');
  const view = fs.readFileSync(path.join(ROOT, 'views', 'pages', 'book-a-service.ejs'), 'utf8');
  const validators = fs.readFileSync(path.join(ROOT, 'middleware', 'validators.js'), 'utf8');

  /* Every label the form has ever offered must exist as a seeded type, or a
     client on the fallback path sends a name that resolves to nothing and
     silently gets no estimate. */
  const offered = [...view.matchAll(/propTypes:\s*\[([^\]]+)\]/g)]
    .flatMap((m) => m[1].split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')))
    .filter(Boolean);
  ok(offered.length > 20, `only found ${offered.length} fallback labels — the parse is wrong`);

  /* A label counts as covered whether it is a type's NAME or one of its
     aliases — "Home" and "Home / House" are one building, and the alternative
     is a column per spelling in the price grid, each needing its own band and
     each a chance to disagree about what a house costs. */
  const missing = [...new Set(offered)].filter((label) => !seed.includes(`'${label}'`));
  ok(missing.length === 0,
    `these labels are on the booking form but are NOT seeded property types or aliases, so a `
    + `booking using the offline fallback resolves to no cell and quietly gets no estimate: `
    + `${missing.join(', ')}`);

  /* …and the alias has to actually be CONSULTED, or seeding it is decoration. */
  const contact = fs.readFileSync(path.join(ROOT, 'controllers', 'contactController.js'), 'utf8');
  ok(/aliases:\s*exact/.test(contact),
    'the free-text label is matched against name and slug but NOT aliases, so every booking that '
    + 'said "Home" rather than "Home / House" lands in no cell and gets no estimate');

  /* And the validator's whitelist must still cover them, because the
     free-text path still goes through it. */
  const notAllowed = [...new Set(offered)].filter((label) => !validators.includes(`'${label}'`));
  ok(notAllowed.length === 0,
    `these labels are offered by the form but rejected by the validator: ${notAllowed.join(', ')}`);

  /* The form must actually read the API, or this is five lists instead of
     four. */
  const script = fs.readFileSync(path.join(ROOT, 'public', 'script.js'), 'utf8');
  ok(/\/api\/property-types/.test(script),
    'the booking form still uses only its hardcoded lists — the database list is decoration');
  ok(/dataset\.id/.test(script) && /propertyTypeId/.test(script),
    "the form does not send the property type's id, so every booking resolves by name and a type "
    + 'an admin renames stops matching');
  ok(/keep the server-rendered fallback/i.test(script) || /fallback options are already/i.test(script),
    'the fetch has no fallback comment — and more importantly, check it HAS a fallback: a booking '
    + 'form that breaks when one endpoint does is worse than one without an estimate');

  /* The seed must never invent prices. */
  const seedHasMoney = /minAmount|maxAmount|ServicePrice/.test(seed);
  ok(!seedHasMoney,
    'THE SEED CREATES PRICE BANDS. A made-up band quotes a client a number EBUTECH never agreed '
    + 'to, and "we will confirm on site" is the honest answer until a human fills the grid.');
}

/* ══ Run ══════════════════════════════════════════════════════════════════ */

async function main() {
  await theBuildingChangesThePrice();
  await aGapIsNeverFilledIn();
  await remoteWorkHasNoBuilding();
  await theSentenceIsHonest();
  theCeilingCountsTheWholeJob();
  await theBookingKeepsItsOwnCopy();
  await theGridIsFillable();
  oneListNotFive();

  if (errs.length) {
    console.error(`\nFAIL — ${errs.length} problem${errs.length === 1 ? '' : 's'}:\n`);
    errs.forEach((e, i) => console.error(`  ${i + 1}. ${e}\n`));
    process.exit(1);
  }
  console.log('PASS — the building changes the price, and an unpriced cell never borrows a number.');
}

main().catch((e) => { console.error(e); process.exit(1); });
