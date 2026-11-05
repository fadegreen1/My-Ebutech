// Can a booking hold the whole job, and does everybody see it?
//
// THE BUG THIS EXISTS FOR, and it had been live for a while: the app let a
// client tick up to three services under one category, and
// `ContactInquiry.specificService` is singular. So two of the three were
// SILENTLY DISCARDED. The admin never saw them, the worker never saw them, and
// the client was at home expecting three jobs doing.
//
// A homeowner asking for switches, sockets and a rewire is describing one visit
// from one electrician, and the form was right. The server was throwing two
// thirds of the request away.
//
// What this guards:
//
//   · several services survive a booking, in the order chosen
//   · `specificService` stays the FIRST of them, because ~30 things read it
//   · THE CAP IS PER CATEGORY: five for a trade, ONE for Web Development,
//     because a backend developer is not a frontend developer and bundling
//     those would assign one person work they cannot deliver
//   · a booking cannot be half-remote, which would need a lifecycle that both
//     includes and skips the journey
//   · every surface shows the whole scope — and the worker's matters most: one
//     who arrives for a switch and is asked to rewire a building either refuses
//     in a client's hallway or does it for the price of a switch
//
// No server, no database.
//
// Run: node scripts/check-multi-service.js

'use strict';

const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const errs = [];
const note = (m) => errs.push(m);
const ok = (cond, m) => { if (!cond) note(m); };

function stub(rel, exports) {
  const file = require.resolve(path.join(ROOT, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports, children: [], paths: [] };
}
function purge(rel) {
  try { delete require.cache[require.resolve(path.join(ROOT, rel))]; } catch (_) { /* not loaded */ }
}
/* REAL ObjectId strings, because resolveSelection validates them with
   mongoose's own checker before it does anything else — SVC[0] is refused as
   an invalid selection, which looks exactly like the cap working. */
const CAT_ID = '64b7f1000000000000000001';
const SVC = [1, 2, 3, 4, 5, 6].map((n) => `64b7f200000000000000000${n}`);

const query = (v) => {
  const c = { select: () => c, lean: () => c, sort: () => c, limit: () => c, then: (r) => r(v), catch: () => c };
  return c;
};

/* ══════════════════════════════════════════════════════════════════════════
   The cap is the category's, and Web Development is the one that is 1.
   ══════════════════════════════════════════════════════════════════════════ */
function theCapIsPerCategory() {
  /* eslint-disable global-require, import/no-dynamic-require */
  const catalogue = require(path.join(ROOT, 'utils', 'serviceCatalogueData'));
  /* eslint-enable global-require, import/no-dynamic-require */

  const web = catalogue.find((c) => String(c.name).toLowerCase() === 'web development');
  ok(web && web.maxServicesPerBooking === 1,
    'WEB DEVELOPMENT DOES NOT CAP AT ONE SERVICE. A backend developer is a backend developer — '
    + 'they often cannot do the frontend, so "backend and frontend and UI/UX" is three '
    + 'engagements, not one job somebody takes. Bundling them assigns one person work they '
    + `cannot deliver. Got ${web && web.maxServicesPerBooking}.`);

  /* …and NOTHING ELSE caps at one, or the trade categories have lost the thing
     this change is for. */
  const trades = catalogue.filter((c) => String(c.name).toLowerCase() !== 'web development');
  const capped = trades.filter((c) => Number(c.maxServicesPerBooking) === 1);
  ok(capped.length === 0,
    `${capped.length} trade categor${capped.length === 1 ? 'y' : 'ies'} now cap at one service `
    + `(${capped.map((c) => c.name).join(', ')}). An electrician really does change switches, `
    + 'replace sockets and rewire a building in one visit — forcing three bookings sends three '
    + 'workers to one house.');

  /* The default has to be the generous one: every existing category carries no
     explicit number and must come out at five, not one. */
  /* eslint-disable global-require, import/no-dynamic-require */
  const ServiceCategory = require(path.join(ROOT, 'models', 'ServiceCategory'));
  /* eslint-enable global-require, import/no-dynamic-require */
  const plain = new ServiceCategory({ name: 'Electrical Services' });
  ok(plain.maxServicesPerBooking === 5,
    `a category with no explicit cap defaults to ${plain.maxServicesPerBooking}, expected 5. `
    + 'Every one of the 22 existing categories relies on that default.');

  /* It reaches both clients off the catalogue tree. The app hardcoded three;
     a number in two places is a number one of them gets wrong. */
  const ctrl = fs.readFileSync(path.join(ROOT, 'controllers', 'serviceCatalogController.js'), 'utf8');
  ok(/maxServicesPerBooking:\s*Number\(cat\.maxServicesPerBooking\)/.test(ctrl),
    'the public catalogue tree does not carry maxServicesPerBooking, so every client has to '
    + 'hardcode the number — which is how the app ended up allowing three while the real answer '
    + 'is five for a trade and one for Web Development');

  /* And through the sync, the seed and the boot adder, or one "Update
     Catalogue" resets Web Development to five. */
  [['controllers/serviceCatalogController.js', 'the catalogue sync'],
    ['utils/seed.js', 'the seed'],
    ['utils/ensureCatalogueCategories.js', 'the boot adder']].forEach(([file, what]) => {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    ok(/maxServicesPerBooking/.test(src),
      `${what} drops maxServicesPerBooking, so Web Development comes back as a five-service `
      + 'category and three unrelated engagements can be bundled into one booking');
  });
}

/* ══════════════════════════════════════════════════════════════════════════
   resolveSelection: several services in, the cap enforced, the first kept first.
   ══════════════════════════════════════════════════════════════════════════ */
function selectionWorld({ cap = 5, remoteServices = [] } = {}) {
  ['models/ServiceCategory', 'models/Service', 'utils/logger',
    'controllers/serviceCatalogController'].forEach(purge);

  const CAT = {
    _id: CAT_ID, name: 'Electrical Services', isActive: true,
    deliveryMode: 'onsite', maxServicesPerBooking: cap,
  };
  const SERVICES = SVC.map((id, i) => ({
    _id: id, name: `Service ${i + 1}`, isActive: true, category: CAT_ID,
    deliveryMode: remoteServices.includes(id) ? 'remote' : 'inherit',
  }));

  stub('models/ServiceCategory', { findById: (id) => query(String(id) === CAT_ID ? CAT : null) });
  stub('models/Service', {
    find: (f) => query(SERVICES.filter((s) => (f._id.$in || []).map(String).includes(String(s._id)))),
    findById: (id) => query(SERVICES.find((s) => String(s._id) === String(id)) || null),
  });
  stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

  /* eslint-disable global-require, import/no-dynamic-require */
  const cat = require(path.join(ROOT, 'controllers', 'serviceCatalogController'));
  /* eslint-enable global-require, import/no-dynamic-require */
  return cat;
}

async function selectionTakesSeveral() {
  /* Five under a trade category, in order. */
  {
    const c = selectionWorld({ cap: 5 });
    const sel = await c.resolveSelection({
      categoryId: CAT_ID, serviceIds: [SVC[2], SVC[0], SVC[1]],
    });
    ok(sel.services && sel.services.length === 3,
      `three services in came out as ${sel.services && sel.services.length}. Two of three were `
      + 'being discarded before this change, which is the whole bug.');
    ok(sel.services.map((s) => String(s.id)).join() === [SVC[2], SVC[0], SVC[1]].join(),
      `the order changed: ${JSON.stringify(sel.services.map((s) => s.id))}. The first is what the `
      + 'admin, the worker and the tracker all lead with, so it has to be the one the client '
      + 'picked first — not whichever survived a Set.');
    ok(String(sel.specificService.id) === SVC[2],
      '`specificService` is not the FIRST service. Around thirty things read that field — the '
      + 'admin list, six email templates, the worker payload, the tracker, the payout engine — '
      + 'and it has to keep meaning "the main thing".');
  }

  /* De-duplicated, and the legacy single field still works alongside. */
  {
    const c = selectionWorld({ cap: 5 });
    const sel = await c.resolveSelection({
      categoryId: CAT_ID, serviceIds: [SVC[0], SVC[0], SVC[1]], serviceId: SVC[0],
    });
    ok(sel.services.length === 2,
      `duplicates survived: ${JSON.stringify(sel.services.map((s) => s.id))}`);
  }
  {
    const c = selectionWorld({ cap: 5 });
    const sel = await c.resolveSelection({ categoryId: CAT_ID, serviceId: SVC[1] });
    ok(sel.services.length === 1 && String(sel.specificService.id) === SVC[1],
      'THE SINGLE `specificServiceId` FIELD STOPPED WORKING. Every shipped app and website build '
      + 'sends it, and a booking form that stops working is far worse than one that books less.');
  }

  /* The cap, with a message somebody can act on. */
  {
    const c = selectionWorld({ cap: 5 });
    let err = null;
    try {
      await c.resolveSelection({
        categoryId: CAT_ID, serviceIds: [SVC[0], SVC[1], SVC[2], SVC[3], SVC[4], SVC[5]],
      });
    } catch (e) { err = e; }
    ok(err && err.statusCode === 422,
      'six services went through a five-service category. The form is advice; this endpoint takes '
      + 'a plain multipart POST from anywhere.');
    ok(err && /up to 5/.test(err.message || ''),
      `the refusal does not name the limit: "${err && err.message}". "Invalid" leaves somebody `
      + 'guessing which of their choices to drop.');
  }

  /* A one-service category refuses two, and says WHY — the reason is about the
     trade, not about a setting. */
  {
    const c = selectionWorld({ cap: 1 });
    let err = null;
    try {
      await c.resolveSelection({ categoryId: CAT_ID, serviceIds: [SVC[0], SVC[1]] });
    } catch (e) { err = e; }
    ok(err && err.statusCode === 422,
      'TWO SERVICES WENT INTO A ONE-SERVICE CATEGORY. That is Web Development, and it would assign '
      + 'one developer two engagements they may not both be able to deliver.');
    ok(err && /separately/.test(err.message || '') && /one service at a time|its own piece of work/.test(err.message || ''),
      `the refusal does not explain itself: "${err && err.message}". A client told only "invalid" `
      + 'will try again rather than book twice.');
  }

  /* One booking cannot be half at your door. */
  {
    const c = selectionWorld({ cap: 5, remoteServices: [SVC[1]] });
    let err = null;
    try {
      await c.resolveSelection({ categoryId: CAT_ID, serviceIds: [SVC[0], SVC[1]] });
    } catch (e) { err = e; }
    ok(err && err.statusCode === 422 && /remotely/.test(err.message || ''),
      'A BOOKING MIXED A REMOTE SERVICE WITH AN ON-SITE ONE. Its lifecycle would have to both '
      + 'include and skip the journey: the worker is asked to validate an arrival code at an '
      + 'address nobody is visiting, or the client is told nobody is coming to a job at their '
      + `house. Got ${err && err.statusCode}: ${err && err.message}`);
  }

  /* An all-remote booking is fine, and reads as remote. */
  {
    const c = selectionWorld({ cap: 5, remoteServices: [SVC[0], SVC[1]] });
    const sel = await c.resolveSelection({ categoryId: CAT_ID, serviceIds: [SVC[0], SVC[1]] });
    ok(sel.isRemote === true, 'two remote services did not produce a remote booking');
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   The model mirrors both ways, so nothing written by an old path reads empty.
   ══════════════════════════════════════════════════════════════════════════ */
async function theMirrorHolds() {
  /* eslint-disable global-require, import/no-dynamic-require */
  const ContactInquiry = require(path.join(ROOT, 'models', 'ContactInquiry'));
  /* eslint-enable global-require, import/no-dynamic-require */
  const mongoose = require(path.join(ROOT, 'node_modules', 'mongoose'));
  const oid = () => new mongoose.Types.ObjectId();

  const a = oid(); const b = oid();

  /* `services` set → `specificService` is the first. A pre-SAVE hook, so this
     drives it the way a real write does. */
  ok(typeof ContactInquiry.mirrorServices === 'function',
    'ContactInquiry does not expose mirrorServices, so the rule can only be reached by firing a '
    + "pre-save hook by hand — which tests mongoose's internals as much as the rule");
  if (typeof ContactInquiry.mirrorServices !== 'function') return;

  const doc = ContactInquiry.mirrorServices(
    new ContactInquiry({ services: [{ id: a, name: 'Changing switches' }, { id: b, name: 'Full wiring' }] }),
  );
  ok(doc.specificService && String(doc.specificService.id) === String(a),
    `specificService is ${doc.specificService && doc.specificService.id}, expected the first `
    + 'service. Around thirty readers depend on it.');
  ok(doc.specificService && doc.specificService.name === 'Changing switches',
    'the mirrored name is wrong');

  /* Only the old field set → `services` becomes that one, so a booking written
     by a path that has not been updated does not read as having no services. */
  const legacy = ContactInquiry.mirrorServices(
    new ContactInquiry({ specificService: { id: a, name: 'Changing switches' } }),
  );
  ok(legacy.services && legacy.services.length === 1 && String(legacy.services[0].id) === String(a),
    `writing only specificService left services as ${JSON.stringify(legacy.services)}. Every `
    + 'booking created by the account, the admin panel or an older path would then look empty to '
    + 'the admin list and the worker.');
}

/* ══════════════════════════════════════════════════════════════════════════
   serviceScope: one helper, because six surfaces show this.
   ══════════════════════════════════════════════════════════════════════════ */
function theScopeHelper() {
  purge('utils/serviceScope');
  /* eslint-disable global-require, import/no-dynamic-require */
  const sc = require(path.join(ROOT, 'utils', 'serviceScope'));
  /* eslint-enable global-require, import/no-dynamic-require */

  const three = {
    serviceCategory: { name: 'Electrical Services' },
    services: [{ name: 'Changing switches' }, { name: 'Changing sockets' }, { name: 'Full wiring' }],
    specificService: { name: 'Changing switches' },
  };
  ok(sc.serviceNames(three).length === 3, 'serviceNames lost a service');
  ok(sc.serviceSummary(three) === 'Changing switches +2 more',
    `serviceSummary gave "${sc.serviceSummary(three)}" — a table cell and an email subject need `
    + 'one line, and a cell that wraps to three makes a list of twenty bookings unscannable');
  ok(sc.serviceLabel(three) === 'Electrical Services › Changing switches +2 more',
    `serviceLabel gave "${sc.serviceLabel(three)}"`);
  ok(sc.serviceList(three).length === 3, 'serviceList did not return the full list');
  ok(/3 services/.test(sc.scopeSentence(three) || ''), 'scopeSentence does not say how many');

  /* A one-service booking must look exactly as it always did — no "+0 more",
     no one-item list repeating the heading above it. */
  const one = {
    serviceCategory: { name: 'Electrical Services' },
    services: [{ name: 'Fan repairs' }],
    specificService: { name: 'Fan repairs' },
  };
  ok(sc.serviceSummary(one) === 'Fan repairs', `a single service summarised as "${sc.serviceSummary(one)}"`);
  ok(sc.serviceList(one).length === 0,
    'serviceList returned a one-item list, which renders as a list repeating the row above it');
  ok(sc.scopeSentence(one) === null, 'scopeSentence spoke on a single-service booking');

  /* EVERY BOOKING THAT ALREADY EXISTS has no `services` array, so the fallback
     is the normal path for the whole table rather than a defensive flourish. */
  const old = { serviceCategory: { name: 'Solar Services' }, specificService: { name: 'Inverter installation' } };
  ok(sc.serviceNames(old).join() === 'Inverter installation',
    'a booking made before this change reads as having NO services. That is the entire existing '
    + 'table, and it would blank the service column for every historical job.');
}

/* ══════════════════════════════════════════════════════════════════════════
   And everybody actually shows it. The worker's is the one that costs money.
   ══════════════════════════════════════════════════════════════════════════ */
/* RENDERED, not grepped: the admin's new-request email and the worker's
   assignment email, from the real templates with three services, must name
   all three on the page (scripts/render-emails.js; nothing is sent). */
async function emailsShowIt() {
  const { CASES, renderAll } = require('./render-emails');
  const all = await renderAll();
  const three = ['Fan repairs', 'Socket replacement', 'Full wiring / rewiring'];
  for (const [file, what] of [['a01-new-booking', "the ADMIN's new-request email"],
    ['w02-job-assigned-multi', "the WORKER's assignment email: somebody who arrives for a switch and is asked to rewire a building either refuses in a hallway or does it for the price of a switch"]]) {
    const caseArgs = CASES.find((c) => c[0] === file);
    let r = all.find((x) => x.file === file);
    if (file === 'a01-new-booking' && caseArgs) {
      const SENT = [];
      const real = global.fetch;
      global.fetch = async (u, o) => { SENT.push(JSON.parse(o.body)); return { ok: true, json: async () => ({}) }; };
      await require('../utils/email').sendContactFormEmail({ ...caseArgs[2], serviceNames: three });
      global.fetch = real;
      r = { visible: require('./render-emails').visibleText(SENT[0].htmlContent) };
    }
    const seen = (r && r.visible) || '';
    ok(three.every((n) => seen.includes(n)), `${what} does not show the whole scope when it is rendered. A booking can hold five services and this surface would name only the first.`);
  }
}

function everySurfaceShowsIt() {
  const surfaces = [
    /* The two EMAILS are proved by rendering them (emailsShowIt, below):
       the redesign lists the scope through `list()`, and a source pattern
       would only ever have proved a function name. */
    ['controllers/workerJobController.js', /all: serviceNames\(j\)/, "the worker's job payload"],
    ['controllers/contactController.js', /services: serviceNames\(inquiry\)/, "the client's tracker"],
    ['public/admin-dashboard.js', /function serviceCell/, "the admin's list"],
    ['public/admin-dashboard.js', /svc-scope/, "the admin's request modal"],
    ['public/script.js', /specificServiceIds/, "the website's booking form"],
    ['views/pages/book-a-service.ejs', /reqExtras/, "the website's booking form markup"],
  ];
  surfaces.forEach(([file, re, what]) => {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    ok(re.test(src),
      `${what} does not show the whole scope (${file}). A booking can hold five services and this '
      + 'surface would name only the first.`);
  });

  /* The admin email's count has to be in the SUBJECT too: somebody triaging an
     inbox on a phone decides what to open from that alone. */
  const email = fs.readFileSync(path.join(ROOT, 'utils', 'email.js'), 'utf8');
  ok(/New Service Request \(\$\{allServices\.length\} services\)/.test(email),
    "the admin email's subject does not say how many services. A five-service job is a different "
    + 'decision from a one-service job, and the subject is all an admin sees in a list.');

  /* And the worker's push, which is where they decide whether to accept. */
  const cc = fs.readFileSync(path.join(ROOT, 'controllers', 'contactController.js'), 'utf8');
  ok(/serviceSummary\(inquiry\)/.test(cc),
    "the worker's assignment push still names only the first service, so somebody deciding from a "
    + 'lock screen is deciding about a job they cannot see the size of');

  /* The website form must not hardcode the cap — the whole point of putting it
     on the catalogue tree. */
  const script = fs.readFileSync(path.join(ROOT, 'public', 'script.js'), 'utf8');
  ok(/maxServicesPerBooking/.test(script),
    "the website's booking form does not read maxServicesPerBooking off the catalogue, so the "
    + 'number is hardcoded in a client again — which is how the app came to allow three');
}

/* ══════════════════════════════════════════════════════════════════════════
   The validator takes a list — and the module LOADS.

   `node --check` validates syntax and nothing else. Writing this change I left
   a helper out of middleware/validators.js: every file passed --check, and the
   app would not boot, because a ReferenceError at module scope is not a syntax
   error. That is the same lesson scripts/README.md already records about the
   admin panel — rendering a page is not running it — in a new costume.
   ══════════════════════════════════════════════════════════════════════════ */
function theValidatorTakesAList() {
  let mod = null;
  let threw = null;
  try {
    purge('middleware/validators');
    /* eslint-disable global-require, import/no-dynamic-require */
    mod = require(path.join(ROOT, 'middleware', 'validators'));
    /* eslint-enable global-require, import/no-dynamic-require */
  } catch (e) { threw = e; }

  ok(!threw,
    `middleware/validators does not LOAD: ${threw && threw.message}. node --check passes on a `
    + 'ReferenceError at module scope, so a missing helper here is a server that boots to '
    + 'nothing while every syntax check is green.');
  if (threw) return;
  ok(Array.isArray(mod.contactFormRules), 'contactFormRules is not an array of rules');

  const src = fs.readFileSync(path.join(ROOT, 'middleware', 'validators.js'), 'utf8');
  ok(/body\('specificServiceIds'\)/.test(src),
    'the booking validator does not accept `specificServiceIds`, so a client sending several '
    + 'services has them stripped before the controller ever sees them');
  ok(/body\('specificServiceId'\)\s*\n?\s*\.optional/.test(src)
    || /body\('specificServiceId'\).optional/.test(src),
    'the single `specificServiceId` is still REQUIRED, so a new client sending only the list is '
    + 'refused — and every shipped client sends only the single field, so both have to be '
    + 'optional with at least one present');
  ok(/at least one service/.test(src),
    'nothing requires at least ONE service, so a booking with no service at all would reach the '
    + 'controller');

  /* And the app itself boots with all of this wired together. */
  let appThrew = null;
  try {
    process.env.NODE_ENV = process.env.NODE_ENV || 'development';
    /* eslint-disable global-require, import/no-dynamic-require */
    require(path.join(ROOT, 'app.js'));
    /* eslint-enable global-require, import/no-dynamic-require */
  } catch (e) { appThrew = e; }
  ok(!appThrew, `app.js does not load: ${appThrew && appThrew.message}`);
}

/* ══════════════════════════════════════════════════════════════════════════
   The admin can still FIND and COUNT what was booked.

   Two things the move to `services[]` quietly broke, both mine, both found by
   reading the aggregation rather than by anything failing:

     · admin search matched `specificService.name` only, so searching
       "Full wiring" missed the booking where it was the third item — which is
       the booking an admin is most likely hunting for;
     · "most requested services" GROUPED on the same field, so a five-service
       booking counted once and the other four were invisible in the one report
       that says what EBUTECH should be hiring for.
   ══════════════════════════════════════════════════════════════════════════ */
function theAdminCanStillFindIt() {
  const src = fs.readFileSync(path.join(ROOT, 'controllers', 'contactController.js'), 'utf8');

  ok(/'services\.name':\s*\{\s*\$regex/.test(src),
    'ADMIN SEARCH MATCHES ONLY THE FIRST SERVICE. A booking can hold five, so searching for one '
    + "that happens to be third finds nothing — and that is exactly the booking somebody is "
    + 'searching for rather than scrolling to.');
  ok(/'specificService\.name':\s*\{\s*\$regex/.test(src),
    'the search dropped `specificService.name`, so every booking made before multi-service '
    + 'support — which is the entire existing table — became unsearchable by service');

  const stats = src.slice(src.indexOf('exports.getInquiryStats'));
  ok(/\$unwind:\s*'\$booked'/.test(stats),
    'MOST-REQUESTED SERVICES COUNTS ONLY THE FIRST SERVICE ON EACH BOOKING. A rewire that is '
    + 'usually booked alongside something else looks like a service nobody wants, in the one '
    + 'report that says what EBUTECH should be hiring for.');
  ok(/\$ifNull:\s*\['\$services',\s*\[\]\]/.test(stats),
    'the services report unwinds without an $ifNull, so every booking made before this change — '
    + 'with no `services` array — unwinds to nothing and the whole history drops out of the '
    + 'report');
  ok(/\$ifNull:\s*\['\$specificService\.name'/.test(stats),
    'the report has no fallback to `specificService.name`, so historical bookings are counted as '
    + 'nothing rather than as the one service they do have');
}

/* ══ Run ══════════════════════════════════════════════════════════════════ */

async function main() {
  theValidatorTakesAList();
  theCapIsPerCategory();
  await selectionTakesSeveral();
  await theMirrorHolds();
  theScopeHelper();
  everySurfaceShowsIt();
  await emailsShowIt();
  theAdminCanStillFindIt();

  if (errs.length) {
    console.error(`\nFAIL — ${errs.length} problem${errs.length === 1 ? '' : 's'}:\n`);
    errs.forEach((e, i) => console.error(`  ${i + 1}. ${e}\n`));
    process.exit(1);
  }
  console.log('PASS — a booking holds the whole job, and every surface says so.');
}

main().catch((e) => { console.error(e); process.exit(1); });
