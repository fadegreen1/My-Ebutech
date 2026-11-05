// Serves the real account page against stubbed API responses, so the booking
// form can be driven end to end in a browser without a database.
const express = require('express');
const ejs = require('ejs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const app = express();
app.use(express.json());
app.set('view engine', 'ejs');
app.set('views', path.join(ROOT, 'views'));
/* The locals app.js gives EVERY rendered page (its res.locals middleware).
   Without LINKS the shared header and footer threw, and /track rendered a
   500 here while working in production. */
app.use((q, r, n) => {
  const site = require('../utils/siteConfig');
  r.locals.currentPath = q.path;
  r.locals.socialProfiles = site.SOCIAL_PROFILES;
  r.locals.LINKS = site.LINKS;
  r.locals.heroVer = r.locals.heroVer || '';
  r.locals.isClientAuthed = false;
  r.locals.clientName = '';
  n();
});
app.use(express.static(path.join(ROOT, 'public')));

// A stand-in portrait. Not a flat block: the live card puts this on a dark
// surface next to gold, and a solid primary-blue square made every screenshot
// look broken when the photo path was in fact working.
/* BASE64, not `utf8,` + encodeURIComponent: react-native-web re-encodes an
   SVG data URI written that way (resolveAssetUri), the doubled encoding does
   not decode, and every app render showed an empty circle where the photo
   was. A browser takes either. */
const PHOTO = 'data:image/svg+xml;base64,' + Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96">'
  + '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">'
  + '<stop offset="0" stop-color="#5B6B7C"/><stop offset="1" stop-color="#33404D"/>'
  + '</linearGradient></defs>'
  + '<rect width="96" height="96" fill="url(#g)"/>'
  + '<circle cx="48" cy="38" r="16" fill="#8E9AA6"/>'
  + '<path d="M16 96c0-18 14-30 32-30s32 12 32 30z" fill="#8E9AA6"/></svg>').toString('base64');
// A URL that will never load, to prove a broken photo falls back to initials.
const BROKEN = '/__no-such-photo.jpg';
const CHAT_PHOTO = 'data:image/svg+xml;base64,' + Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="960" viewBox="0 0 1280 960">'
  + '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3a3f4b"/><stop offset="1" stop-color="#1b1d22"/></linearGradient></defs>'
  + '<rect width="1280" height="960" fill="url(#g)"/><rect x="420" y="250" width="440" height="460" rx="40" fill="#e9e6df"/>'
  + '<circle cx="560" cy="430" r="46" fill="#2a2c31"/><circle cx="720" cy="430" r="46" fill="#2a2c31"/>'
  + '<rect x="610" y="560" width="60" height="90" rx="14" fill="#2a2c31"/></svg>').toString('base64');
/* A photo message: the shape the server sends (controllers/jobMessageController.js
   imageView). A multipart POST with a `photo` gets the same picture back. */
const chatImage = () => ({ url: CHAT_PHOTO, thumb: CHAT_PHOTO, width: 1280, height: 960 });
const chatPhotoParse = require('multer')({ storage: require('multer').memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }).single('photo');


let UNVERIFIED = false;

const CLIENT = {
  id: 'c1', fullName: 'Ada Okafor', email: 'ada@example.com', phone: '2348012345678',
  emailVerified: true, hasPassword: true, avatarUrl: null,
  notificationPrefs: { jobUpdates: true, payments: true, messages: true, offers: false },
  addresses: [
    { id: 'a1', label: 'Home', address: '23 Mbaise Road, New Owerri', state: 'Imo', propertyType: 'Duplex', isDefault: true },
    { id: 'a2', label: 'Shop', address: '5 Douglas Road, Owerri', state: 'Imo', propertyType: 'Shop / Store', isDefault: false },
  ],
  createdAt: '2026-03-02T00:00:00Z',
};
// The profile and addresses are now writable, so a run that saves a name or
// adds an address would hand the next run a different starting state. Same
// stale-stub trap as RATED below.
const CLIENT_PRISTINE = JSON.parse(JSON.stringify(CLIENT));

/* `maxServicesPerBooking` IS ON EVERY ROW, because the real
   /api/services/tree sends it on every row and a fixture thinner than the
   server is a fixture that cannot fail — the same lesson the app-config note
   below records. Without it the booking form fell back to its default of five
   under Web Development, so a browser check could watch a client tick a
   backend AND a frontend service and call it a pass.

   ONE under Web Development, five elsewhere, which is production's own answer:
   an electrician changes switches, replaces sockets and rewires a flat in an
   afternoon; a backend developer is a backend developer. */
const TREE = [
  { _id: 'cat-web', name: 'Web Development', segments: [], deliveryMode: 'remote', isRemote: true,
    maxServicesPerBooking: 1,
    services: [ { _id: 'svc-site', name: 'Website build', deliveryMode: 'inherit', isRemote: true },
                { _id: 'svc-shop', name: 'E-commerce store', deliveryMode: 'inherit', isRemote: true } ] },
  { _id: 'cat-elec', name: 'Electrical Services', segments: [], deliveryMode: 'onsite', isRemote: false,
    maxServicesPerBooking: 5,
    services: [ { _id: 'svc-fan', name: 'Fan repairs', deliveryMode: 'inherit', isRemote: false },
                { _id: 'svc-wire', name: 'Full wiring / rewiring', deliveryMode: 'inherit', isRemote: false } ] },
  /* Two categories was enough to prove the booking form works and not enough
     to render Home's idle sheet honestly: it draws up to four category tiles
     and picks each glyph from the category NAME, so a two-item catalogue left
     half the row empty and exercised two of the seven icon branches. */
  { _id: 'cat-plumb', name: 'Plumbing Services', segments: [], deliveryMode: 'onsite', isRemote: false,
    maxServicesPerBooking: 5,
    services: [ { _id: 'svc-tap', name: 'Leaking tap', deliveryMode: 'inherit', isRemote: false },
                { _id: 'svc-bore', name: 'Borehole repair', deliveryMode: 'inherit', isRemote: false } ] },
  { _id: 'cat-clean', name: 'Cleaning Services', segments: [], deliveryMode: 'onsite', isRemote: false,
    maxServicesPerBooking: 5,
    services: [ { _id: 'svc-deep', name: 'Deep clean', deliveryMode: 'inherit', isRemote: false },
                { _id: 'svc-ten', name: 'End of tenancy clean', deliveryMode: 'inherit', isRemote: false } ] },
  { _id: 'cat-ac', name: 'AC and Refrigeration', segments: [], deliveryMode: 'onsite', isRemote: false,
    maxServicesPerBooking: 5,
    services: [ { _id: 'svc-ac', name: 'AC servicing', deliveryMode: 'inherit', isRemote: false } ] },
  /* SEVEN, WHICH IS WHAT PRODUCTION HAS, AND SIX WAS NOT ENOUGH.
     Home's browse takes `slice(0, 7)` and adds a "More" tile, so a full
     catalogue draws EIGHT tiles — and eight in a three-column grid leaves one
     cell empty. The grid's hairlines are the container background showing
     through 1px gaps, so that empty cell painted a solid grey block on every
     screen wide enough for three columns.

     With five categories the fixture drew six tiles, which divides evenly into
     both two and three columns, so the bug could not appear here at all. The
     stub was quietly rendering a nicer grid than the product. */
  { _id: 'cat-cctv', name: 'CCTV and Security Systems', segments: [], deliveryMode: 'onsite', isRemote: false,
    maxServicesPerBooking: 5,
    services: [ { _id: 'svc-cctv', name: 'CCTV installation', deliveryMode: 'inherit', isRemote: false } ] },
  { _id: 'cat-solar', name: 'Solar and Inverters', segments: [], deliveryMode: 'onsite', isRemote: false,
    maxServicesPerBooking: 5,
    services: [ { _id: 'svc-inv', name: 'Inverter installation', deliveryMode: 'inherit', isRemote: false },
                { _id: 'svc-batt', name: 'Battery installation', deliveryMode: 'inherit', isRemote: false } ] },
  { _id: 'cat-furn', name: 'Furniture and Interior', segments: [], deliveryMode: 'onsite', isRemote: false,
    maxServicesPerBooking: 5,
    services: [ { _id: 'svc-fit', name: 'Fitted wardrobe', deliveryMode: 'inherit', isRemote: false } ] },
];

app.get('/api/client/auth/me', (q, r) => r.json({
  status: 'success',
  // Spread, never mutate: CLIENT is shared with every other route and a
  // toggled flag left on it would hand the next check a client nobody chose.
  data: { client: Object.assign({}, CLIENT, UNVERIFIED ? { emailVerified: false } : {}, { features: Object.assign({}, FEATURES) }) },
}));
/* THE PILOT GATE (utils/ebupayAccess.js): which of EBUPAY and Pay with
   Transfer this client is offered, exactly as the real /me sends it.
     /__features/on       both (the owner during the pilot)
     /__features/off      neither (everybody else during the pilot)
     /__features/ebupay   EBUPAY, but Paystack has not switched transfers on */
let FEATURES = { ebupay: true, payByTransfer: true };
const { EBUPAY_OFF, TRANSFER_OFF } = require('../utils/ebupayAccess');
// EBUTECH Support: the client's conversations and the Help Center, in memory
// (scripts/support-stub.js). The answers are the real search and rules.
const supportStub = require('./support-stub');
supportStub.mountPublic(app);
supportStub.mountCustomer(app, '/api/client/support', 'client');
supportStub.mountHelpCenter(app);

app.all('/__features/:state', (q, r) => {
  const st = q.params.state;
  FEATURES = st === 'off' ? { ebupay: false, payByTransfer: false }
    : st === 'ebupay' ? { ebupay: true, payByTransfer: false }
      : { ebupay: true, payByTransfer: true };
  if (PAY_MODE === 'manual') Object.assign(FEATURES, { payByTransfer: false, ebupayTopUp: false, payments: 'manual' });
  r.json({ ok: true, features: FEATURES });
});
/* THE MAIN ADMIN'S PAYSTACK SWITCH (utils/paymentMode.js):
     /__payments/manual    Paystack off: bills are paid by bank transfer to the
                           company account below, confirmed by staff
     /__payments/paystack  as before (the default)
   With `manual`, the booking, the order, checkout, EBUPAY and the transfer
   routes all answer the way the real server does in that mode. */
let PAY_MODE = 'paystack';
/* A PAYMENT REQUEST mid-job (EBU-WORK01): what the professional asked for,
   so the Payment tab's "what, why, how much" and its pay button render. */
const REQUESTS = [{
  id: 'req-1', purpose: 'materials', label: 'Materials and equipment', amount: 40000,
  items: [{ name: '200Ah battery', qty: 1, amount: 28000 }, { name: 'Mounting rails', qty: 4, amount: 3000 }],
  reason: null, status: 'awaiting_payment', urgent: false, blocksWork: true,
  raisedAt: '2026-11-05T07:05:00.000Z', raisedBy: 'Chidi Obi', paidAt: null,
  reference: 'EBU-WORK01-PMW355N9C', checkoutUrl: 'https://checkout.paystack.com/stub-request',
}];
const COMPANY = { bankName: 'Moniepoint MFB', accountNumber: '5012345678', accountName: 'EBUTECH GLOBAL HUB LTD' };
const payNow = () => ({ mode: PAY_MODE, account: PAY_MODE === 'manual' ? COMPANY : null });
app.all('/__payments/:mode', (q, r) => {
  PAY_MODE = q.params.mode === 'manual' ? 'manual' : 'paystack';
  if (PAY_MODE === 'manual') Object.assign(FEATURES, { payByTransfer: false, ebupayTopUp: false, payments: 'manual' });
  else { delete FEATURES.ebupayTopUp; delete FEATURES.payments; FEATURES.payByTransfer = true; }
  r.json({ ok: true, mode: PAY_MODE, features: FEATURES });
});
// The shape utils/travelEstimate.js emits: derived numbers and a ready-made
// line, and NO coordinates in either direction. If a coordinate ever appears
// here, scripts/check-eta.js is measuring the wrong thing.
const TRAVEL = {
  startedAt: '2026-08-25T09:12:00Z',
  distanceKm: 6.2,
  etaMinutes: 18,
  source: 'google',
  updatedAt: '2026-08-25T09:12:00Z',
  line: 'About 18 min away',
};

/* A booking code the account's router will not accept is a fixture that lies:
   readHash() drops anything that is not EBU- plus EXACTLY six characters (real
   codes come from makeTrackingCode() in contactController.js, which builds
   exactly that), and silently redirects to the bookings list. A card rendered
   from such a code looks perfect and opens the wrong screen. Caught once with
   'EBU-REMOTE1'; asserted here so it cannot happen again. */
const CODE_RE = /^EBU-[A-Z0-9]{6}$/;
function assertCodes(list, where) {
  const bad = list.filter((c) => !CODE_RE.test(c));
  if (bad.length) {
    console.error(`account-stub: invalid booking code(s) in ${where}: ${bad.join(', ')}`
      + ' — the account router only accepts EBU- plus exactly six characters');
    process.exit(1);
  }
}

/* THREE live jobs, not one. A client can have an electrician on the road, a
   cleaner already working and a remote developer mid-build at the same time,
   and the account screens were built and screenshotted against a fixture with
   exactly one — which is how "the live card assumes there is only one job"
   survived review. Anything that renders "the" active booking has to be driven
   with this list before it can be called done. */
const BOOKINGS = [
  { code: 'EBU-ROAD01', stage: 'en_route', status: 'in-progress', isRemote: false, unreadMessages: 1,
    serviceCategory: 'Electrical Services', service: 'Fan repairs', state: 'Imo',
    address: '23 Mbaise Road', createdAt: '2026-08-25T08:40:00Z', updatedAt: '2026-08-25T09:12:00Z',
    worker: { name: 'Chidi Obi', profession: 'Electrician', phone: '2348019999999',
              photoUrl: PHOTO, rating: { avg: 4.9, count: 37 } },
    travel: TRAVEL, amount: null, paymentStatus: 'none', rated: false },
  { code: 'EBU-WORK01', stage: 'in_progress', status: 'in-progress', isRemote: false, unreadMessages: 1,
    serviceCategory: 'Cleaning Services', service: 'Deep clean', state: 'Imo',
    address: '23 Mbaise Road', createdAt: '2026-08-25T07:10:00Z', updatedAt: '2026-08-25T08:55:00Z',
    worker: { name: 'Ngozi Eze', profession: 'Cleaner', phone: '2348012222222',
              rating: { avg: 4.8, count: 112 } },
    travel: null, amount: 18000, paymentStatus: 'none', rated: false },
  { code: 'EBU-WEB001', stage: 'in_progress', status: 'in-progress', isRemote: true, unreadMessages: 2,
    serviceCategory: 'Web Development', service: 'Website build', state: 'Imo',
    address: null, createdAt: '2026-08-20T10:00:00Z', updatedAt: '2026-08-24T16:30:00Z',
    worker: { name: 'Tunde Bello', profession: 'Web Developer', phone: '2348013333333',
              rating: { avg: 5, count: 8 } },
    travel: null, amount: 140000, paymentStatus: 'none', rated: false },
  /* A BILL TO PAY, in the LIST and not only in the detail responses. It was
     missing from here, and that hid two whole screens: Home's "Payment due"
     block and the Pay a job page are both built by filtering this list for
     `awaiting_payment`, so both rendered empty in every check and every
     screenshot while looking, from the code, as though they were covered.
     ₦25,000 against a fixture balance of ₦24,500 also puts EBUPAY 500 short of
     it, which is the branch that is easy to get wrong and impossible to reach
     with a wallet that covers everything. */
  { code: 'EBU-BILL01', stage: 'awaiting_payment', status: 'completed', isRemote: false, unreadMessages: 0,
    serviceCategory: 'Plumbing Services', service: 'Tap replacement', state: 'Imo',
    address: '23 Mbaise Road', createdAt: '2026-08-24T09:00:00Z', updatedAt: '2026-08-24T14:20:00Z',
    worker: { name: 'Musa Danladi', profession: 'Plumber', phone: '2348014444444',
              rating: { avg: 4.7, count: 63 } },
    travel: null, amount: 25000, paymentStatus: 'pending', rated: false },
  /* ── THE FOUR STAGES NOBODY COULD SEE ────────────────────────────────────
     The list above covered en_route, in_progress, awaiting_payment and closed.
     A booking passes through NINE stages, so four of them — requested,
     assigned, arrived and paid — had no fixture at all, which means every
     screenshot, every sweep and every review of this product has been of a
     little over half of the states a client can be in.

     That is not a gap in the fixture so much as a gap in what anybody has
     LOOKED at: the first thing a client ever sees after booking is
     `requested`, and it was the least examined screen in the product.

     `requested` deliberately has NO WORKER. It is the only stage where the
     answer to "who is coming" is "nobody yet", and a screen that assumes a
     worker object is a screen that crashes or renders a blank face there. */
  { code: 'EBU-NEW001', stage: 'requested', status: 'pending', isRemote: false, unreadMessages: 0,
    serviceCategory: 'Cleaning Services', service: 'Deep clean', state: 'Imo',
    address: '23 Mbaise Road', createdAt: '2026-08-26T06:30:00Z', updatedAt: '2026-08-26T06:30:00Z',
    worker: null, travel: null, amount: null, paymentStatus: 'none', rated: false },
  /* Somebody is coming, and has not set off. The stage where a client wants a
     name and a face and nothing else. */
  { code: 'EBU-ASGN01', stage: 'assigned', status: 'in-progress', isRemote: false, unreadMessages: 0,
    serviceCategory: 'Plumbing Services', service: 'Leaking tap', state: 'Imo',
    address: '23 Mbaise Road', createdAt: '2026-08-26T05:00:00Z', updatedAt: '2026-08-26T05:40:00Z',
    worker: { name: 'Musa Danladi', profession: 'Plumber', phone: '2348014444444',
              rating: { avg: 4.7, count: 63 } },
    travel: null, amount: null, paymentStatus: 'none', rated: false },
  /* AT THE DOOR. The one stage with an arrival code to show, and the only one
     where the client has something to DO in the next thirty seconds. */
  { code: 'EBU-DOOR01', stage: 'arrived', status: 'in-progress', isRemote: false, unreadMessages: 0,
    serviceCategory: 'Electrical Services', service: 'Socket replacement', state: 'Imo',
    address: '23 Mbaise Road', createdAt: '2026-08-26T04:00:00Z', updatedAt: '2026-08-26T06:10:00Z',
    worker: { name: 'Chidi Obi', profession: 'Electrician', phone: '2348019999999',
              photoUrl: PHOTO, rating: { avg: 4.9, count: 37 } },
    travel: null, amount: null, paymentStatus: 'none', arrivalCode: '4417',
    rated: false },
  /* PAID BUT NOT RATED. Between `awaiting_payment` and `closed` there is a
     screen whose whole job is to ask for a rating, and it had no fixture
     either — so the one moment the product asks the client for something back
     was never once looked at. */
  { code: 'EBU-PAID01', stage: 'paid', status: 'completed', isRemote: false, unreadMessages: 0,
    serviceCategory: 'Cleaning Services', service: 'Deep clean', state: 'Imo',
    address: '23 Mbaise Road', createdAt: '2026-08-23T09:00:00Z', updatedAt: '2026-08-23T15:30:00Z',
    worker: { name: 'Ngozi Eze', profession: 'Cleaner', phone: '2348012222222',
              rating: { avg: 4.8, count: 112 } },
    travel: null, amount: 18000, paymentStatus: 'paid', rated: false },
  { code: 'EBU-PAST01', stage: 'closed', status: 'completed', isRemote: false, unreadMessages: 0,
    serviceCategory: 'Electrical Services', service: 'Fan repairs', state: 'Imo',
    address: '23 Mbaise Road', createdAt: '2026-06-01T09:00:00Z', updatedAt: '2026-06-01T15:00:00Z',
    worker: { name: 'Chidi Obi', profession: 'Electrician', phone: '2348019999999' },
    amount: 25000, paymentStatus: 'paid', rated: true },
];
assertCodes(BOOKINGS.map((b) => b.code), 'the bookings list');

/* HOW MANY JOBS ARE LIVE is a runtime knob, because Home renders three
   different screens depending on the answer — a rail of cards, a single job
   with the ETA as the headline, or the idle "what do you need done today?"
   sheet — and a fixture that only ever produces one of them leaves the other
   two untested. `GET /__live/:n` keeps the first n active bookings; the past
   ones always stay, since every state needs a history behind it. */
let LIVE_N = null;   // null = all of them
app.get('/__live/:n', (q, r) => {
  // Anything that is not a number resets to "all", so /__live/all reads as
  // what it does. A check that sets this must put it back — it is sticky, and
  // a leaked state makes the NEXT check measure a fixture nobody chose.
  const n = Number(q.params.n);
  LIVE_N = Number.isFinite(n) && n >= 0 ? n : null;
  r.json({ status: 'success', data: { live: LIVE_N } });
});
/* WHAT STAGE THE HERO IS IN is a second knob, because Home's hero renders
   differently for each one and only the FIRST live booking is ever the hero.
   Travelling gives the ETA figure; AT THE DOOR gives a headline and the
   arrival-code cue — the two minutes that matter most to a client, and the
   state a passive sweep could never reach.

   `GET /__stage/:stage` retypes the first live booking; `/__stage/reset` puts
   it back. It does NOT float a different booking to the front, which is what
   a first cut tried: the arrived fixture (EBU-DOOR01) exists only in the
   DETAIL responses, so there was nothing in the list to reorder and the
   control silently did nothing. */
let STAGE_OVERRIDE = null;
/* THE SEARCH, AS A STATE THE STUB CAN BE PUT IN. The real tracker always
   sends `searching` and `candidates` (and `services`); this stub sent none of
   them, so the radial could never be drawn against it. Sticky, like the stage:
     /__search/searching   still looking, nobody on the shortlist yet
     /__search/choosing    two professionals found, pick one
     /__search/none        the search found nobody right now
     /__search/gone        two found, and the first has just taken another job
     /__search/reset       back to searching, and forget any choice */
let SEARCH_MODE = 'searching';
let CHOSEN = {};      // code -> the candidate the client slid in
let CANCELLED = {};   // code -> true
/* What the page last SENT, so a check can assert the body: email, never the
   phone, on both. Read with /__last-search (`/__last` is the booking form's). */
let LAST_CHOOSE = null;
let LAST_CANCEL = null;
app.get('/__last-search', (q, r) => r.json({ choose: LAST_CHOOSE, cancel: LAST_CANCEL }));
const CANDIDATES = [
  { id: 'w-ada', firstName: 'Adaeze', lastName: 'Okafor', profession: 'Electrician',
    rating: 4.9, jobsCompleted: 214, photoUrl: null, matchedOn: 'major' },
  { id: 'w-chi', firstName: 'Chidi', lastName: 'Uche', profession: 'Electrician',
    rating: null, jobsCompleted: 3, photoUrl: null, matchedOn: 'sub' },
];
app.get('/__search/:mode', (q, r) => {
  const m = q.params.mode;
  if (m === 'reset') { SEARCH_MODE = 'searching'; CHOSEN = {}; CANCELLED = {}; LAST_CHOOSE = null; LAST_CANCEL = null; }
  else if (['searching', 'choosing', 'none', 'gone'].indexOf(m) !== -1) SEARCH_MODE = m;
  r.json({ status: 'success', data: { search: SEARCH_MODE } });
});

/* Choosing: the real endpoint re-runs the search and refuses a professional
   who has gone. `w-gone` stands in for that, so the refusal path renders. */
app.post('/api/contact/track/:code/choose', (q, r) => {
  const id = String((q.body && q.body.workerId) || '');
  if (id === 'w-gone') {
    LAST_CHOOSE = q.body;
    return r.status(409).json({ status: 'fail', code: 'worker_taken',
      message: 'That professional has just taken another job. Please choose someone else.' });
  }
  const c = CANDIDATES.filter((x) => x.id === id)[0];
  if (!c) return r.status(409).json({ status: 'fail', code: 'worker_ineligible', message: 'No longer available.' });
  LAST_CHOOSE = q.body;
  CHOSEN[q.params.code] = c;
  r.json({ status: 'success', data: { code: q.params.code } });
});
app.post('/api/contact/track/:code/cancel', (q, r) => {
  LAST_CANCEL = q.body;
  CANCELLED[q.params.code] = true;
  r.json({ status: 'success', message: 'Booking cancelled.' });
});

app.get('/__stage/:stage', (q, r) => {
  const ok = ['requested', 'assigned', 'en_route', 'arrived', 'in_progress',
    'completed', 'awaiting_payment', 'paid', 'closed', 'cancelled'];
  STAGE_OVERRIDE = ok.indexOf(q.params.stage) !== -1 ? q.params.stage : null;
  r.json({ status: 'success', data: { stage: STAGE_OVERRIDE } });
});

/* AN UNVERIFIED EMAIL is a state, not an edge case: it is what every new
   client sees until they click the link in their inbox, and Home's verify
   prompt is the whole of what tells them so. The fixture's client is verified,
   so nothing rendered that prompt and its markup read as dead. */
app.get('/__unverified/:on', (q, r) => {
  UNVERIFIED = q.params.on === '1' || q.params.on === 'true';
  r.json({ status: 'success', data: { unverified: UNVERIFIED } });
});

app.get('/api/client/bookings', (q, r) => {
  // A copy, never a mutation: BOOKINGS is shared with every other route and a
  // retyped stage left on it would hand the next check a fixture nobody chose.
  /* A retyped booking carries what that stage really has: no travel once the
     professional has arrived, a start time while working, an amount when the
     bill is due, nobody yet while the search runs. Otherwise "In progress"
     rendered the en-route fixture's "18 min away". */
  const fit = (b) => {
    const st = b.stage;
    const o = Object.assign({}, b);
    if (st !== 'en_route') o.travel = null;
    if (st === 'requested') o.worker = null;
    if (st === 'in_progress' && !o.startedAt) o.startedAt = new Date(Date.now() - 42 * 60000).toISOString();
    if (st === 'awaiting_payment' && !o.amount) o.amount = 25000;
    return o;
  };
  const retype = (list) => (STAGE_OVERRIDE && list.length
    ? [fit(Object.assign({}, list[0], { stage: STAGE_OVERRIDE }))].concat(list.slice(1).map(fit))
    : list.map(fit));
  const live = BOOKINGS.filter((b) => b.stage !== 'closed');
  const past = BOOKINGS.filter((b) => b.stage === 'closed');
  if (LIVE_N === null) return r.json({ status: 'success', data: retype(live).concat(past) });
  return r.json({ status: 'success', data: retype(live).slice(0, LIVE_N).concat(past) });
});
app.get('/api/services/tree', (q, r) => r.json({ status: 'success', data: TREE }));
/* Electrical as long as the live one, so the app's picker can be driven to
   its cap of five (app/(client)/category/[id].tsx). Off until asked, so every
   other check keeps the two-service list it was written against. */
app.all('/__catalog/full', (q, r) => {
  const elec = TREE.filter((c) => c._id === 'cat-elec')[0];
  [['svc-switch', 'Changing switches'], ['svc-build', 'Complete building wiring'],
    ['svc-socket', 'Changing sockets'], ['svc-db', 'Distribution board installation'],
    ['svc-gen', 'Generator changeover installation'], ['svc-conduit', 'Conduit piping']]
    .forEach(([id, name]) => {
      if (!elec.services.some((s) => s._id === id)) elec.services.push({ _id: id, name, deliveryMode: 'inherit', isRemote: false });
    });
  r.json({ ok: true, services: elec.services.length });
});
// And back to the two-service list, so a check that asked for the long one
// leaves the stub as every other check expects it.
app.all('/__catalog/short', (q, r) => {
  const elec = TREE.filter((c) => c._id === 'cat-elec')[0];
  const extra = ['svc-switch', 'svc-build', 'svc-socket', 'svc-db', 'svc-gen', 'svc-conduit'];
  elec.services = elec.services.filter((s) => extra.indexOf(s._id) === -1);
  r.json({ ok: true, services: elec.services.length });
});
app.get('/api/services/active-states', (q, r) => r.json({ status: 'success',
  data: { active: ['Imo', 'Lagos', 'Rivers'], all: ['Abia','Anambra','Enugu','Imo','Lagos','Rivers','Yobe'] } }));
/* THE REAL SHAPE, not an empty one.
 *
 * This served `{ support: {}, links: {}, features: {} }` for months, and every
 * row that depends on any of it — WhatsApp, email support, the safety link,
 * and every legal document — therefore rendered NOWHERE in any check. A
 * fixture thinner than the server is a fixture that cannot fail: the checks
 * were passing over markup they had never once seen.
 *
 * The values are fake; the KEYS and the shape mirror app.js's /api/app-config
 * exactly (`support.{email,phone,whatsapp}`, `links.standards`,
 * `legal[].{key,title,url}`). If that endpoint gains a key a client reads,
 * add it here in the same commit or the next check proves nothing about it. */
app.get('/api/app-config', (q, r) => r.json({
  status: 'success',
  data: {
    configVersion: 1,
    // Fixed rates (utils/fxRates.js serves live ones), so renders repeat.
    currencies: { base: 'USD', asOf: '2026-11-04T09:00:00Z', options: [
      { code: 'NGN', symbol: '₦', name: 'Nigerian naira', rate: 1540 },
      { code: 'USD', symbol: '$', name: 'US dollar', rate: 1 },
    ] },
    support: {
      email: 'support@example.test',
      phone: '+234 000 000 0000',
      whatsapp: 'https://wa.me/2340000000000',
      companyName: 'EBUTECH (stub)',
    },
    links: {
      home: 'http://localhost:4601/home',
      standards: 'http://localhost:4601/community-standards',
    },
    legal: [
      { key: 'terms', title: 'Terms of service', url: 'http://localhost:4601/terms' },
      { key: 'privacy', title: 'Privacy policy', url: 'http://localhost:4601/privacy' },
    ],
    // EBUTECH Support is on, as on a server without SUPPORT_CHAT=off (app.js).
    features: { support: true },
  },
}));

/* ── EBUPAY ───────────────────────────────────────────────────────────────
 *
 * THE SAME SHAPE walletController.walletView() and entryView() return, key for
 * key. A stub thinner than the server is a fixture that cannot fail — that
 * lesson was learned here once already, when /api/app-config served
 * `{support:{}, links:{}}` and every row depending on it rendered nowhere in
 * any check for months.
 *
 * The money rules themselves are NOT modelled here: they live in
 * utils/wallet.js and are proven by scripts/check-wallet.js against the real
 * engine. This stub exists so the SCREEN can be driven. */
const WALLET_0 = {
  balance: 24500, balanceKobo: 2450000, currency: 'NGN', status: 'active',
  hasPin: false, lifetimeFunded: 40000, lifetimeSpent: 15500,
  funding: null, minimumTopUp: 100,
};
let WALLET = Object.assign({}, WALLET_0);
const WALLET_ENTRIES_0 = [
  /* A REFUSED ATTEMPT. Kept in the fixture because it is kept in the product:
     a client who tried to pay and could not is a thing support has to be able
     to see, and it is the only row that renders struck through. */
  { id: 'we4', kind: 'payment', amount: -52000, balanceAfter: null, status: 'failed',
    jobCode: 'EBU-RATE01', channel: 'ebupay', note: 'Payment for Rewiring',
    reference: 'JOB:EBU-RATE01:failed', at: '2026-09-01T09:20:00.000Z' },
  { id: 'we3', kind: 'payment', amount: -15500, balanceAfter: 24500, status: 'posted',
    jobCode: 'EBU-BILL01', channel: 'ebupay', note: 'Payment for Deep clean',
    reference: 'JOB:EBU-BILL01', at: '2026-08-30T10:12:00.000Z' },
  { id: 'we2', kind: 'topup', amount: 30000, balanceAfter: 40000, status: 'posted',
    jobCode: null, channel: 'bank_transfer', note: 'Money added to EBUPAY',
    reference: 'PSK:9F2K11QX', at: '2026-08-28T08:41:00.000Z' },
  { id: 'we1', kind: 'topup', amount: 10000, balanceAfter: 10000, status: 'posted',
    jobCode: null, channel: 'bank_transfer', note: 'Money added to EBUPAY',
    reference: 'PSK:3A8B22MN', at: '2026-08-21T17:05:00.000Z' },
  /* A REFUND, so the one row that carries a staff decision — and the receipt
     block that explains it — renders somewhere. Nothing else in the fixture
     has a `decisionNote`. */
  { id: 'w1', kind: 'refund', amount: 2500, balanceAfter: 27000, status: 'posted',
    jobCode: 'EBU-BILL01', channel: 'ebupay', note: 'Partly refunded to your EBUPAY balance',
    reference: 'RFD:JOB:EBU-BILL01', at: '2026-08-31T11:00:00.000Z' },
];
let WALLET_ENTRIES = WALLET_ENTRIES_0.slice();
/* The real routes put requireEbupay in front of every wallet route and of
   paying an order from EBUPAY; so does this. */
app.use((q, r, next) => {
  if (!FEATURES.ebupay && (/^\/api\/client\/wallet/.test(q.path) || /\/pay-wallet$/.test(q.path))) {
    return r.status(403).json(EBUPAY_OFF);
  }
  return next();
});
app.get('/api/client/wallet', (q, r) => r.json({ status: 'success',
  // Adding money goes through Paystack: paused while it is switched off.
  data: Object.assign({}, WALLET, { topUpOpen: PAY_MODE !== 'manual' }, PAY_MODE === 'manual' ? { funding: null } : {}) }));

/* THE HISTORY, WITH ITS FILTERS — the same shape the real route answers.
   Filtering is modelled rather than ignored: a stub that returns everything
   whatever is asked would let the "nothing matches that" state, the paging
   control and the search box go unrendered, and check-dead-css would report
   every rule that styles them as dead. `nextCursor` is present so the "Show
   more" button renders at all. */
app.get('/api/client/wallet/entries', (q, r) => {
  let rows = WALLET_ENTRIES.slice();
  if (q.query.kind) rows = rows.filter((e) => e.kind === q.query.kind);
  if (q.query.status) rows = rows.filter((e) => e.status === q.query.status);
  if (q.query.q) {
    const term = String(q.query.q).toUpperCase();
    rows = rows.filter((e) => String(e.jobCode || '').toUpperCase().startsWith(term)
      || String(e.reference || '').toUpperCase().startsWith(term));
  }
  const limit = Math.min(100, Number(q.query.limit) || 25);
  const page = rows.slice(0, limit);
  r.json({
    status: 'success',
    results: page.length,
    // A cursor whenever anything was left behind, so the paging control is on
    // screen in the ordinary case rather than only on a long fixture.
    nextCursor: rows.length > limit ? 'stub-cursor' : (page.length ? 'stub-cursor' : null),
    data: page,
  });
});

/* One transaction, in the detail the receipt renders. `balanceBefore` is
   DERIVED on the real route as `balanceAfter - amount`, so it is derived here
   too rather than written into the fixture — a stub that states it
   independently is a stub that can disagree with the thing it stands in for. */
app.get('/api/client/wallet/entries/:id', (q, r) => {
  const e = WALLET_ENTRIES.filter((x) => x.id === q.params.id)[0];
  if (!e) return r.status(404).json({ status: 'fail', message: 'We could not find that transaction on your wallet.' });
  const posted = e.status === 'posted' && e.balanceAfter !== null;
  return r.json({
    status: 'success',
    data: Object.assign({}, e, {
      balanceBefore: posted ? e.balanceAfter - e.amount : null,
      gatewayReference: e.kind === 'topup' ? 'PSK-9F2K11QX' : null,
      failureReason: e.status === 'failed' ? 'insufficient_funds' : null,
      decisionNote: e.kind === 'refund' ? 'Work was not completed as agreed.' : null,
      createdAt: e.at,
      postedAt: posted ? e.at : null,
    }),
  });
});

/* The window totals, computed by the DATABASE on the real route. Fixed figures
   here: what the screen has to prove is that it renders the server's numbers,
   not that it can add. */
app.get('/api/client/wallet/summary', (q, r) => {
  const period = q.query.period === 'year' ? 'year' : 'month';
  r.json({
    status: 'success',
    data: {
      period,
      from: '2026-08-01T00:00:00.000Z',
      to: '2026-09-01T00:00:00.000Z',
      funded: 40000, spent: 15500, refunded: 2500, reversed: 0,
      transactions: 4, failed: 1, pending: 0,
      balance: WALLET.balance,
      months: period === 'year'
        ? Array.from({ length: 12 }, (unused, i) => ({ month: i + 1, funded: 0, spent: 0 }))
        : null,
    },
  });
});

/* THE DEDICATED ACCOUNT IS OPTIONAL ON THE REAL ROUTE and so it is here:
   `transfer: { available, reason }` rides alongside a 200 whether or not there
   is an account number to give. The stub used to hand one back unconditionally,
   which is why the "no transfer rail" copy — the exact state the live business
   was in when Add money answered "Something went wrong" — had never rendered
   once. `/__wallet/notransfer` puts the fixture in it. */
let TRANSFER_OK = true;
app.post('/api/client/wallet/funding-account', (q, r) => {
  if (!TRANSFER_OK) {
    return r.json({
      status: 'success', data: WALLET, transfer: { available: false, reason: 'not_enabled' },
    });
  }
  WALLET.funding = {
    accountNumber: '9903471182', bankName: 'Wema Bank', accountName: 'EBUTECH / ADA OKAFOR',
  };
  r.json({ status: 'success', data: WALLET, transfer: { available: true } });
});
/* The rail that always works: a checkout for a stated amount. Mirrors the real
   route's bounds so a check can drive the refusal as well as the success. */
app.post('/api/client/wallet/topup', (q, r) => {
  const amount = Number((q.body && q.body.amount) || 0);
  if (!amount || amount < 100) {
    return r.status(400).json({ status: 'fail', message: 'The smallest top-up is ₦100.' });
  }
  r.status(201).json({ status: 'success', data: {
    checkoutUrl: `/__checkout?amount=${amount}`, reference: `EBUW-STUB-${amount}`,
  } });
});
// Somewhere for the checkout redirect to land, so a check can prove the browser
// actually left for it rather than silently staying put.
app.get('/__checkout', (q, r) => r.send('<h1>Paystack stub checkout</h1>'));
app.post('/api/client/wallet/pin', (q, r) => {
  const pin = String((q.body && q.body.pin) || '');
  if (!/^\d{4}$/.test(pin)) {
    return r.status(400).json({ status: 'fail', message: 'Your PIN must be 4 digits.' });
  }
  WALLET.hasPin = true;
  RESET_TOKEN = null;   // any live link dies with a normal change, as on the server
  r.json({ status: 'success', data: WALLET });
});
/* FORGETTING IT. The server's rules are proven in check-wallet-pin-reset.js;
   what this models is the two ANSWERS the screen has to tell apart — a live
   link, which lands somebody on the keypad, and a dead one, which must take
   them OFF it rather than leaving them typing into a pad that cannot succeed.
   `STUBTOKEN` is the live one so a check can drive `#/payment-pin/STUBTOKEN`
   without going near an inbox. */
let RESET_TOKEN = null;
app.post('/api/client/wallet/pin/forgot', (q, r) => {
  RESET_TOKEN = 'STUBTOKEN';
  /* The SAME body whether or not there is a PIN — a stub that branches here is
     a stub that would let an oracle through the check. */
  r.json({
    status: 'success',
    message: 'If your EBUPAY wallet has a PIN, we have emailed you a link to change it.',
  });
});
app.post('/api/client/wallet/pin/reset', (q, r) => {
  const token = String((q.body && q.body.token) || '');
  const pin = String((q.body && q.body.pin) || '');
  if (!RESET_TOKEN || token !== RESET_TOKEN) {
    return r.status(400).json({
      status: 'fail',
      code: 'RESET_LINK_DEAD',
      message: 'That link has expired or has already been used. Ask for a new one from Payment settings.',
    });
  }
  if (!/^\d{4}$/.test(pin)) {
    return r.status(400).json({ status: 'fail', message: 'Your PIN must be 4 digits.' });
  }
  RESET_TOKEN = null;      // ONE USE.
  WALLET.hasPin = true;
  r.json({ status: 'success', data: WALLET });
});
/* PAYING. The money rules are proven against the real engine in
   check-wallet.js; what this models is the four ANSWERS the screen has to tell
   apart — no PIN, wrong PIN, not enough money, paid — because each one lands
   somebody on a different screen and a stub that only ever says "paid" cannot
   catch a UI that treats them the same. */
let PAID_CODES = [];
/* THE STALE-WALLET CASE, which no combination of the other knobs can produce.
   The page checks `hasPin` before opening the keypad, so a wallet reporting
   false never reaches the server's 428 at all — the client-side branch takes
   it into the create flow first, which is the path that should normally run.
   The 428 handler exists for the case where the two DISAGREE: the page holds a
   wallet saying a PIN exists and the server says it does not. `/__wallet/stale`
   is that, and without it the handler is unreachable and untested. */
let FORCE_PIN_REQUIRED = false;
app.post('/api/client/wallet/pay', (q, r) => {
  const code = String((q.body && q.body.code) || '');
  const pin = String((q.body && q.body.pin) || '');
  if (!WALLET.hasPin || FORCE_PIN_REQUIRED) {
    return r.status(428).json({ status: 'fail', code: 'PIN_REQUIRED', message: 'Create a payment PIN first.' });
  }
  if (PAID_CODES.indexOf(code) !== -1) {
    return r.json({ status: 'success', data: { alreadyPaid: true, wallet: WALLET } });
  }
  // 1234 is the fixture's PIN. Anything else is wrong, which is the branch that
  // has to leave somebody ON the keypad.
  /* 403, matching the server. It answered 401 once, and 401 on this API means
     "your session is gone" to both clients — so mistyping a payment PIN signed
     the client out. The fixture has to carry the corrected code or the check
     passes against a stub that is kinder than the thing it stands for. */
  if (pin !== '1234') {
    return r.status(403).json({
      status: 'fail', code: 'PIN_WRONG', message: 'That PIN is not right. 4 tries left.',
    });
  }
  const booking = BOOKINGS.filter((b) => b.code === code)[0];
  const amount = booking ? Number(booking.amount || 0) : 0;
  if (!amount) {
    return r.status(409).json({ status: 'fail', message: 'This booking has no bill yet.' });
  }
  if (WALLET.balance < amount) {
    return r.status(402).json({
      status: 'fail', code: 'INSUFFICIENT_FUNDS',
      message: `You need ₦${(amount - WALLET.balance).toLocaleString('en-NG')} more in EBUPAY.`,
      data: { wallet: WALLET, shortfall: amount - WALLET.balance },
    });
  }
  WALLET.balance -= amount;
  WALLET.balanceKobo = WALLET.balance * 100;
  WALLET.lifetimeSpent += amount;
  PAID_CODES.push(code);
  booking.stage = 'paid';
  booking.paymentStatus = 'paid';
  STAGES[code] = 'paid';
  WALLET_ENTRIES.unshift({
    id: `we-${code}`, kind: 'payment', amount: -amount, balanceAfter: WALLET.balance,
    status: 'posted', jobCode: code, channel: 'ebupay', note: 'Payment for a booking',
    at: new Date().toISOString(),
  });
  r.json({ status: 'success', data: { paid: true, receiptNumber: 'RCT-STUB-1', wallet: WALLET } });
});
app.all('/__wallet/:state', (q, r) => {
  const s = q.params.state;
  /* PAYING MUTATES THE FIXTURE — the balance drops, a ledger row appears and
     EBU-BILL01 becomes paid, because that is what paying does. So there has to
     be a way back, or the first check that pays hands every check after it a
     fixture nobody chose. Same discipline as /__live and /__stage. */
  if (s === 'reset') {
    WALLET = Object.assign({}, WALLET_0);
    WALLET_ENTRIES = WALLET_ENTRIES_0.slice();
    PAID_CODES = [];
    TRANSFER_OK = true;
    FORCE_PIN_REQUIRED = false;
    RESET_TOKEN = null;
    const bill = BOOKINGS.filter((b) => b.code === 'EBU-BILL01')[0];
    if (bill) { bill.stage = 'awaiting_payment'; bill.paymentStatus = 'pending'; }
    STAGES['EBU-BILL01'] = 'awaiting_payment';
  }
  if (s === 'empty') { WALLET.balance = 0; WALLET.balanceKobo = 0; WALLET_ENTRIES = []; }
  if (s === 'nopin') WALLET.hasPin = false;
  if (s === 'pin') WALLET.hasPin = true;
  // The wallet SAYS it has a PIN and the server refuses anyway — see above.
  if (s === 'stale') { WALLET.hasPin = true; FORCE_PIN_REQUIRED = true; }
  if (s === 'unstale') FORCE_PIN_REQUIRED = false;
  // Enough to cover the ₦25,000 bill, which the default fixture is 500 short of.
  if (s === 'rich') { WALLET.balance = 90000; WALLET.balanceKobo = 9000000; }
  if (s === 'notransfer') { TRANSFER_OK = false; WALLET.funding = null; }
  if (s === 'transfer') TRANSFER_OK = true;
  if (s === 'frozen') WALLET.status = 'frozen';
  if (s === 'active') WALLET.status = 'active';
  /* A live emailed link, without an inbox. `/__wallet/deadlink` is the other
     half: the case where somebody opens yesterday's email, which is the branch
     that has to take them off the keypad rather than leave them typing. */
  if (s === 'link') { RESET_TOKEN = 'STUBTOKEN'; WALLET.hasPin = true; }
  if (s === 'deadlink') RESET_TOKEN = null;
  r.json({ ok: true, wallet: WALLET });
});

/* ══ THE SHOP ════════════════════════════════════════════════════════════════
   The real pricing module (utils/shopPricing, which is pure) and the real
   view functions off the controller, so every figure and every field here is
   what the server would answer. Only storage is faked.

   THE PRODUCTS BELOW ARE DEVELOPMENT SAMPLES. The prices, specifications and
   photographs are placeholders for rendering the screens; the real ones are
   entered in the admin dashboard. Nothing here is seeded into production
   (utils/ensureShopSeed adds an unpriced, switched-off draft and nothing more). */
const shopPricing = require('../utils/shopPricing');
const shopViews = require('../controllers/shopController');

/* A drawn stand-in for the product shot: a carry-case generator with a
   display and a folded panel, so a screenshot shows a product rather than a
   grey box. */
/* BASE64, not percent-encoded: react-native-web re-encodes a URI it is
   given, so `%3C` arrived as `%253C` and the app's render harness drew the
   empty-photo panel instead of the product. */
const svgUri = (svg) => 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
const TANK_SVG = (angle) => svgUri(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1000" viewBox="0 0 1200 1000">'
  + '<defs><radialGradient id="bg" cx="50%" cy="38%" r="75%"><stop offset="0" stop-color="#2A2C33"/><stop offset="1" stop-color="#121318"/></radialGradient>'
  + '<linearGradient id="body" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3A3D46"/><stop offset="1" stop-color="#1E2026"/></linearGradient>'
  + '<linearGradient id="gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F7DA7E"/><stop offset="1" stop-color="#C9962A"/></linearGradient>'
  + '<linearGradient id="cell" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1D3B6B"/><stop offset="1" stop-color="#0E1F3D"/></linearGradient></defs>'
  + '<rect width="1200" height="1000" fill="url(#bg)"/>'
  + '<ellipse cx="600" cy="820" rx="390" ry="38" fill="#000" opacity="0.45"/>'
  + (angle === 2
    ? '<g transform="translate(150 250) rotate(-8)"><rect width="420" height="300" rx="14" fill="#C9CED6"/><rect x="12" y="12" width="396" height="276" rx="8" fill="url(#cell)"/>'
      + '<path d="M144 12v276M276 12v276M12 104h396M12 196h396" stroke="#4E6C9C" stroke-width="3"/></g>'
    : '')
  + '<g transform="translate(' + (angle === 2 ? 520 : 330) + ' 300)">'
  + '<rect x="70" y="-70" width="400" height="80" rx="40" fill="none" stroke="#2C2E35" stroke-width="34"/>'
  + '<rect x="0" y="0" width="540" height="500" rx="46" fill="url(#body)"/>'
  + '<rect x="0" y="0" width="540" height="500" rx="46" fill="none" stroke="#4A4D57" stroke-width="3"/>'
  + '<rect x="0" y="420" width="540" height="80" rx="0" fill="#16171C" opacity="0.6"/>'
  + '<rect x="46" y="54" width="250" height="150" rx="16" fill="#0B0C10"/>'
  + '<text x="72" y="140" font-family="Helvetica, Arial" font-size="64" font-weight="700" fill="#F2CB57">86%</text>'
  + '<rect x="72" y="160" width="190" height="10" rx="5" fill="#2A2C33"/><rect x="72" y="160" width="160" height="10" rx="5" fill="url(#gold)"/>'
  + '<circle cx="420" cy="128" r="56" fill="#0B0C10"/><circle cx="420" cy="128" r="34" fill="none" stroke="url(#gold)" stroke-width="8"/>'
  + '<g fill="#0B0C10"><rect x="46" y="250" width="92" height="64" rx="12"/><rect x="156" y="250" width="92" height="64" rx="12"/><rect x="266" y="250" width="92" height="64" rx="12"/>'
  + '<rect x="376" y="250" width="56" height="64" rx="12"/><rect x="448" y="250" width="46" height="64" rx="12"/></g>'
  + '<g fill="#3A3D46"><circle cx="78" cy="282" r="9"/><circle cx="106" cy="282" r="9"/><circle cx="188" cy="282" r="9"/><circle cx="216" cy="282" r="9"/><circle cx="298" cy="282" r="9"/><circle cx="326" cy="282" r="9"/></g>'
  + '<text x="46" y="388" font-family="Helvetica, Arial" font-size="30" font-weight="800" letter-spacing="8" fill="#F2CB57">EBUTECH</text>'
  + '<text x="46" y="456" font-family="Helvetica, Arial" font-size="22" letter-spacing="4" fill="#9A9DA6">SOLAR TANK</text>'
  + '</g></svg>');
const PANEL_SVG = svgUri(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1000" viewBox="0 0 1200 1000">'
  + '<defs><radialGradient id="bg" cx="50%" cy="38%" r="75%"><stop offset="0" stop-color="#2A2C33"/><stop offset="1" stop-color="#121318"/></radialGradient>'
  + '<linearGradient id="cell" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#22457C"/><stop offset="1" stop-color="#0E1F3D"/></linearGradient></defs>'
  + '<rect width="1200" height="1000" fill="url(#bg)"/><ellipse cx="600" cy="830" rx="400" ry="34" fill="#000" opacity="0.45"/>'
  + '<g transform="translate(250 190) skewX(-6)"><rect width="700" height="560" rx="18" fill="#C9CED6"/><rect x="16" y="16" width="668" height="528" rx="10" fill="url(#cell)"/>'
  + '<path d="M183 16v528M350 16v528M517 16v528M16 148h668M16 280h668M16 412h668" stroke="#4E6C9C" stroke-width="4"/></g></svg>');

const PRODUCTS_0 = [
  {
    _id: '650000000000000000000001', slug: 'ebutech-solar-tank', name: 'EBUTECH Solar Tank',
    tagline: 'Portable 5-in-1 solar generator',
    description: 'Power for the hours the grid takes away. Charge it from the sun or from a wall socket, then run your lights, fan, phones and television from one quiet case you can carry from room to room.',
    highlights: ['Charges from solar panels or a wall socket', 'Silent, with no fuel and no fumes', 'Carry handle, ready for a car boot', 'Built and backed by EBUTECH in Nigeria'],
    specs: [
      { label: 'Battery', value: 'Sample value' }, { label: 'Output', value: 'Sample value' },
      { label: 'Sockets', value: 'Sample value' }, { label: 'Solar input', value: 'Sample value' },
      { label: 'Weight', value: 'Sample value' },
    ],
    images: [{ url: TANK_SVG(1) }, { url: TANK_SVG(2) }],
    priceNaira: 450000, compareAtNaira: 520000, deliveryFeeNaira: 5000,
    deliveryNote: 'Delivered in 3 to 5 working days', warranty: '12 months, repaired by EBUTECH',
    stock: 3, maxPerOrder: 2, active: true, sortOrder: 0,
  },
  {
    _id: '650000000000000000000002', slug: 'ebutech-solar-panel', name: 'EBUTECH Solar Panel',
    tagline: 'Folding panel for the Solar Tank',
    description: 'A folding panel that charges the Solar Tank from the sun.',
    highlights: ['Folds flat for carrying', 'Plugs straight into the Solar Tank'],
    specs: [{ label: 'Rating', value: 'Sample value' }],
    images: [{ url: PANEL_SVG }],
    priceNaira: 95000, compareAtNaira: null, deliveryFeeNaira: 3000,
    deliveryNote: 'Delivered with your Solar Tank, or in 3 to 5 working days', warranty: '12 months',
    stock: null, maxPerOrder: 4, active: true, sortOrder: 1,
  },
];
const ORDER_0 = () => ({
  _id: 'o-seed-1', number: 'EBS-7QK2MD', client: 'c1', status: 'shipped',
  items: [{ product: PRODUCTS_0[1]._id, slug: PRODUCTS_0[1].slug, name: PRODUCTS_0[1].name,
    image: PANEL_SVG, unitNaira: 95000, qty: 1, lineNaira: 95000 }],
  subtotalNaira: 95000, deliveryNaira: 3000, totalNaira: 98000,
  delivery: { name: 'Ada Okafor', phone: '2348012345678', address: '23 Mbaise Road, New Owerri', state: 'Imo',
    notes: 'Blue gate opposite the pharmacy' },
  payment: { status: 'paid', channel: 'card', checkoutUrl: null, paidAt: '2026-10-02T10:14:00.000Z', reference: 'EBUS-7QK2MD-a1b2c3' },
  trackingNote: 'With GIG Logistics, tracking 77201945',
  history: [
    { status: 'pending_payment', at: '2026-10-02T10:02:00.000Z', note: 'Order placed' },
    { status: 'paid', at: '2026-10-02T10:14:00.000Z', note: 'Paid' },
    { status: 'processing', at: '2026-10-03T09:00:00.000Z', note: '' },
    { status: 'shipped', at: '2026-10-04T15:30:00.000Z', note: 'With GIG Logistics, tracking 77201945' },
  ],
  expiresAt: null, createdAt: '2026-10-02T10:02:00.000Z',
});
let PRODUCTS = PRODUCTS_0.map((p) => Object.assign({}, p));
let ORDERS = [ORDER_0()];
let SHOP_SEQ = 0;
const pv = (p, q) => shopViews._productView(p, q);
const ov = (o) => {
  const v = shopViews._orderView(o);
  /* The real orderView reads the mode from its cache, which has no database
     here: say what the real one says in each mode. */
  if (PAY_MODE === 'manual') {
    const waiting = o.status === 'pending_payment' && v.payment.status !== 'paid';
    v.payment.method = 'manual';
    v.payment.checkoutUrl = null;
    v.payment.manual = waiting ? { ...COMPANY, narration: o.number, payerName: null } : null;
  }
  const m = TRANSFERS.filter((t) => t.source === 'manual' && t.purpose === 'order' && t.target === o.number && t.status !== 'rejected')[0];
  v.payment.manualPayment = m ? { reference: m.reference, status: m.status, sentAt: (m.manual && m.manual.sentAt) || null } : null;
  return v;
};
const findOrder = (n) => ORDERS.filter((o) => o.number === String(n || '').toUpperCase())[0];

/* OPEN in the stub, so the screens can be driven end to end; /__shop/closed
   shows what a client sees before the admin has switched ordering on. */
let SHOP_OPEN = true;
app.get('/api/shop/products', (q, r) => r.json({ status: 'success', checkoutOpen: SHOP_OPEN, payments: PAY_MODE,
  data: PRODUCTS.filter((p) => p.active).map((p) => pv(p, q)) }));
/* The offer card's feed, as shopController.promo: on offer, on sale, ready to
   show off (photo, name, price, stock), and nothing while the shop is closed. OFF in the stub until
   /__shop/promo, so every other check renders Home without a card over it. */
app.get('/api/shop/promo', (q, r) => {
  const data = SHOP_OPEN ? PRODUCTS.filter((p) => p.active && p.promo && p.promo.on)
    .map((p) => pv(p, q)).filter((v) => v.showcase.ready).slice(0, 3) : [];
  r.json({ status: 'success', results: data.length, data });
});
app.get('/api/shop/products/:slug', (q, r) => {
  const p = PRODUCTS.filter((x) => x.slug === q.params.slug && x.active)[0];
  if (!p) return r.status(404).json({ status: 'fail', message: 'We could not find that product.' });
  r.json({ status: 'success', checkoutOpen: SHOP_OPEN, payments: PAY_MODE, data: pv(p, q) });
});
app.post('/api/shop/quote', (q, r) => r.json({ status: 'success',
  data: Object.assign(shopPricing.priceBasket((q.body && q.body.items) || [], PRODUCTS), { checkoutOpen: SHOP_OPEN }) }));
/* The basket that follows the account: ids and quantities, drawn from the
   products like the real route (shopController.getCart / putCart). */
let SERVER_CART = [];
const cartLines = () => SERVER_CART.map((x) => {
  const p = PRODUCTS.filter((y) => y._id === x.productId)[0];
  return p ? { productId: p._id, slug: p.slug, name: p.name, image: (p.images[0] && p.images[0].url) || null,
    qty: x.qty, maxPerOrder: p.maxPerOrder } : null;
}).filter(Boolean);
app.get('/api/shop/cart', (q, r) => r.json({ status: 'success', data: cartLines() }));
app.put('/api/shop/cart', (q, r) => {
  SERVER_CART = ((q.body && q.body.items) || []).filter((x) => x && x.productId && x.qty >= 1)
    .map((x) => ({ productId: String(x.productId), qty: Math.min(20, Math.floor(x.qty)) }));
  r.json({ status: 'success', data: cartLines() });
});
app.post('/api/shop/orders', (q, r) => {
  if (!SHOP_OPEN) {
    return r.status(503).json({ status: 'fail', code: 'CHECKOUT_CLOSED',
      message: 'Ordering opens soon. Your basket is kept for you until then.' });
  }
  const d = (q.body && q.body.delivery) || {};
  if (!d.name || !d.phone || !d.address || !d.state) {
    return r.status(400).json({ status: 'fail', code: 'DELIVERY_REQUIRED',
      message: 'Add a name, a phone number, an address and a state for the delivery.' });
  }
  const quote = shopPricing.priceBasket((q.body && q.body.items) || [], PRODUCTS);
  if (!quote.ok) {
    return r.status(409).json({ status: 'fail', code: 'BASKET_CHANGED',
      message: (quote.problems[0] && quote.problems[0].message) || 'Something in your basket has changed.', data: quote });
  }
  quote.lines.forEach((l) => {
    const p = PRODUCTS.filter((x) => x._id === l.productId)[0];
    if (p && p.stock !== null) p.stock -= l.qty;
  });
  SHOP_SEQ += 1;
  const number = 'EBS-' + ('N' + SHOP_SEQ + 'XYZW').slice(0, 6).toUpperCase().replace(/[01IO]/g, 'K');
  const o = {
    _id: 'o-' + SHOP_SEQ, number, client: 'c1', status: 'pending_payment',
    items: quote.lines.map((l) => ({ product: l.productId, slug: l.slug, name: l.name, image: l.image,
      unitNaira: l.unitNaira, qty: l.qty, lineNaira: l.lineNaira })),
    subtotalNaira: quote.subtotalNaira, deliveryNaira: quote.deliveryNaira, totalNaira: quote.totalNaira,
    delivery: { name: d.name, phone: d.phone, address: d.address, state: d.state, notes: d.notes || '' },
    payment: { status: 'unpaid', channel: null, checkoutUrl: `/__checkout?order=${number}`, paidAt: null },
    trackingNote: '',
    history: [{ status: 'pending_payment', at: new Date().toISOString(), note: 'Order placed' }],
    expiresAt: new Date(Date.now() + 120 * 60000).toISOString(),
    createdAt: new Date().toISOString(),
  };
  ORDERS.unshift(o);
  r.status(201).json({ status: 'success', data: ov(o) });
});
app.get('/api/shop/orders', (q, r) => r.json({ status: 'success', data: ORDERS.map(ov) }));
app.get('/api/shop/orders/:number', (q, r) => {
  const o = findOrder(q.params.number);
  if (!o) return r.status(404).json({ status: 'fail', message: 'We could not find that order.' });
  r.json({ status: 'success', data: ov(o) });
});
app.post('/api/shop/orders/:number/checkout', (q, r) => {
  const o = findOrder(q.params.number);
  if (!o) return r.status(404).json({ status: 'fail', message: 'We could not find that order.' });
  if (o.status !== 'pending_payment') return r.status(409).json({ status: 'fail', message: 'This order is no longer waiting for payment.' });
  r.json({ status: 'success', data: { checkoutUrl: `/__checkout?order=${o.number}` } });
});
app.post('/api/shop/orders/:number/cancel', (q, r) => {
  const o = findOrder(q.params.number);
  if (!o || o.status !== 'pending_payment') {
    return r.status(409).json({ status: 'fail', message: 'This order can no longer be cancelled here. Contact us and we will help.' });
  }
  o.status = 'cancelled';
  o.expiresAt = null;
  o.history.push({ status: 'cancelled', at: new Date().toISOString(), note: 'Cancelled by you' });
  o.items.forEach((l) => {
    const p = PRODUCTS.filter((x) => x._id === l.product)[0];
    if (p && p.stock !== null) p.stock += l.qty;
  });
  r.json({ status: 'success', data: ov(o) });
});
app.post('/api/shop/orders/:number/pay-wallet', (q, r) => {
  const o = findOrder(q.params.number);
  if (!o) return r.status(404).json({ status: 'fail', message: 'We could not find that order.' });
  if (o.payment.status === 'paid') return r.json({ status: 'success', data: { alreadyPaid: true, order: ov(o) } });
  if (!WALLET.hasPin || FORCE_PIN_REQUIRED) {
    return r.status(428).json({ status: 'fail', code: 'PIN_REQUIRED', message: 'Create a payment PIN first.' });
  }
  if (String((q.body && q.body.pin) || '') !== '1234') {
    return r.status(403).json({ status: 'fail', code: 'PIN_WRONG', message: 'That PIN is not right. 4 tries left.' });
  }
  if (WALLET.balance < o.totalNaira) {
    return r.status(402).json({ status: 'fail', code: 'INSUFFICIENT_FUNDS',
      message: `You need ₦${(o.totalNaira - WALLET.balance).toLocaleString('en-NG')} more in EBUPAY.`,
      data: { shortfall: o.totalNaira - WALLET.balance } });
  }
  WALLET.balance -= o.totalNaira;
  WALLET.balanceKobo = WALLET.balance * 100;
  WALLET.lifetimeSpent += o.totalNaira;
  WALLET_ENTRIES.unshift({ id: `we-${o.number}`, kind: 'payment', amount: -o.totalNaira, balanceAfter: WALLET.balance,
    status: 'posted', jobCode: null, channel: 'ebupay', note: `EBUTECH shop order ${o.number}`,
    reference: `SHOP:${o.number}`, at: new Date().toISOString() });
  o.status = 'paid';
  o.payment = Object.assign({}, o.payment, { status: 'paid', channel: 'ebupay', paidAt: new Date().toISOString(), checkoutUrl: null });
  o.expiresAt = null;
  o.history.push({ status: 'paid', at: new Date().toISOString(), note: 'Paid from EBUPAY' });
  r.json({ status: 'success', data: { paid: true, order: ov(o) } });
});
/* Knobs: reset, an empty shop, an order paid by card (as the webhook would),
   and the solar tank sold out. */
app.all('/__shop/:state/:arg?', (q, r) => {
  const s = q.params.state;
  if (s === 'reset') { PRODUCTS = PRODUCTS_0.map((p) => Object.assign({}, p)); ORDERS = [ORDER_0()]; SHOP_SEQ = 0; SHOP_OPEN = true; SERVER_CART = []; }
  // A basket left on ANOTHER device: the panel, twice.
  if (s === 'elsewhere') SERVER_CART = [{ productId: PRODUCTS_0[1]._id, qty: 2 }];
  // An order waiting for payment, at a fixed number a check can open.
  if (s === 'pending' && !findOrder('EBS-WAITPY')) {
    const o = ORDER_0();
    Object.assign(o, { _id: 'o-wait', number: 'EBS-WAITPY', status: 'pending_payment',
      payment: { status: 'unpaid', channel: null, checkoutUrl: '/__checkout?order=EBS-WAITPY', paidAt: null },
      trackingNote: '', expiresAt: new Date(Date.now() + 120 * 60000).toISOString(),
      history: [{ status: 'pending_payment', at: new Date().toISOString(), note: 'Order placed' }] });
    ORDERS.unshift(o);
  }
  /* A history to look along: a tank delivered in September and an order
     cancelled, so My orders shows every group (app/(client)/orders.tsx). */
  if (s === 'many' && !findOrder('EBS-DONE01')) {
    const t = PRODUCTS_0[0];
    const done = Object.assign(ORDER_0(), { _id: 'o-done', number: 'EBS-DONE01', status: 'delivered',
      items: [{ product: t._id, slug: t.slug, name: t.name, image: t.images && t.images[0] && t.images[0].url,
        unitNaira: 450000, qty: 1, lineNaira: 450000 }],
      subtotalNaira: 450000, deliveryNaira: 5000, totalNaira: 455000, createdAt: '2026-09-12T09:00:00.000Z' });
    done.history = done.history.concat([{ status: 'delivered', at: '2026-09-16T12:00:00.000Z', note: '' }]);
    const gone = Object.assign(ORDER_0(), { _id: 'o-canc', number: 'EBS-CANC02', status: 'cancelled',
      items: [Object.assign({}, ORDER_0().items[0], { qty: 2, lineNaira: 190000 })],
      subtotalNaira: 190000, totalNaira: 193000, createdAt: '2026-08-28T09:00:00.000Z' });
    ORDERS.push(done, gone);
  }
  // The seeded order delivered, for the journey's finished state.
  if (s === 'delivered') {
    const o = findOrder('EBS-7QK2MD');
    if (o && o.status !== 'delivered') {
      o.status = 'delivered';
      o.history.push({ status: 'delivered', at: '2026-10-06T13:20:00.000Z', note: '' });
    }
  }
  if (s === 'closed') SHOP_OPEN = false;
  if (s === 'open') SHOP_OPEN = true;
  if (s === 'empty') PRODUCTS.forEach((p) => { p.active = false; });
  if (s === 'soldout') PRODUCTS[0].stock = 0;
  // The solar tank as the offer on Home ("Hot"), the panel as a second one.
  if (s === 'promo') {
    PRODUCTS[0].promo = { on: true, label: 'hot', headline: 'Power through every outage, all day and all night' };
    PRODUCTS[1].promo = { on: true, label: 'new', headline: '' };
  }
  if (s === 'paid') {
    const o = findOrder(q.params.arg);
    if (o && o.status === 'pending_payment') {
      o.status = 'paid';
      o.payment = Object.assign({}, o.payment, { status: 'paid', channel: 'card', paidAt: new Date().toISOString(), checkoutUrl: null });
      o.expiresAt = null;
      o.history.push({ status: 'paid', at: new Date().toISOString(), note: 'Paid' });
    }
  }
  r.json({ ok: true, products: PRODUCTS.length, orders: ORDERS.map((o) => [o.number, o.status]) });
});

/* ── PAY BY TRANSFER, INSIDE THE APP ─────────────────────────────────────
   The REAL view and words (utils/payments/attempts.viewFor) and the REAL
   decision about where money goes (utils/payments/settle.decide), so the
   page both clients draw is the one the server will send. The money rules
   are proven against the real modules and a real database in
   scripts/check-payments-core.js; this exists so the SCREENS can be driven
   through every state:
     /__transfer/starting     the next start answers 202 `initiating`
     /__transfer/confirming   Paystack has it and is confirming (processing)
     /__transfer/exact        the right amount arrived (paid)
     /__transfer/over         ₦5,000 more than asked (held for review)
     /__transfer/under        ₦5,000 less than asked (held for review)
     /__transfer/refused      Paystack refused a wrong-amount transfer
                              (bank.transfer.rejected: still pending)
     /__transfer/failed       Paystack failed the charge (rejected)
     /__transfer/expired      the account lapsed with nothing received
     /__transfer/refunding    staff asked Paystack to refund it
     /__transfer/refunded     Paystack processed the refund
     /__transfer/off          Paystack's transfer rail unavailable (503)
     /__transfer/on | reset
   Each applies to the most recent transfer. */
const { viewFor: tView, newReference: tRef } = require('../utils/payments/attempts');
const { decide: tDecide } = require('../utils/payments/settle');
let TRANSFERS = [];
let TRANSFER_RAIL = true;
let NEXT_STARTING = false;
const findTransfer = (ref) => TRANSFERS.filter((t) => t.reference === String(ref || '').toUpperCase())[0];
const giveTransferAccount = (t) => {
  t.status = 'pending';
  t.account = { bank: 'Wema Bank', accountName: 'EBUTECH CHECKOUT', accountNumber: '9912345678' };
  t.expiresAt = new Date(Date.now() + 30 * 60000);
};
/* A MANUAL PAYMENT (Paystack off): a bank transfer to the company account,
   from the client's own name, confirmed by staff. The real words and steps
   (attempts.viewFor). Staff's side is driven with
     /__manual/confirm   staff confirmed it (paid)
     /__manual/hold      the name did not match (held for review)
     /__manual/missing   staff did not find it (not received yet)
   each on the most recent manual payment. */
const startManual = (b, r) => {
  let target; let kobo;
  if (b.purpose === 'order') {
    const o = findOrder(b.order);
    if (!o) return r.status(404).json({ status: 'fail', message: 'We could not find that order.' });
    if (o.payment.status === 'paid') return r.status(409).json({ status: 'fail', code: 'ALREADY_PAID', message: 'This order is already paid.' });
    target = o.number; kobo = o.totalNaira * 100;
  } else if (b.purpose === 'job') {
    const listed = BOOKINGS.filter((x) => x.code === String(b.code || '').toUpperCase())[0];
    if (!listed) return r.status(404).json({ status: 'fail', message: 'We could not find that booking.' });
    target = listed.code; kobo = (Number(listed.amount) || 25000) * 100;
  } else if (b.purpose === 'request') {
    // A payment request by its own reference (the real server's resolveRequest).
    const rq = REQUESTS.filter((x) => x.reference === String(b.request || '').toUpperCase())[0];
    if (!rq) return r.status(404).json({ status: 'fail', message: 'We could not find that payment request.' });
    if (rq.status === 'paid') return r.status(409).json({ status: 'fail', code: 'ALREADY_PAID', message: 'This is already paid.' });
    target = rq.reference; kobo = rq.amount * 100;
  } else {
    return r.status(409).json({ status: 'fail', code: 'PAYSTACK_OFF', message: 'Adding money to EBUPAY is paused for now. You can still pay bookings and orders by bank transfer to EBUTECH.' });
  }
  if (!/\S+\s+\S+/.test(String(CLIENT.fullName || '').trim())) {
    return r.status(409).json({ status: 'fail', code: 'NAME_REQUIRED', message: 'Add the name on your bank account first.' });
  }
  const open = TRANSFERS.filter((t) => t.source === 'manual' && t.purpose === b.purpose && t.target === target
    && ['pending', 'processing', 'expired'].indexOf(t.status) !== -1)[0];
  if (open) return r.status(200).json({ status: 'success', data: tView(open, { pay: payNow() }) });
  const now = new Date();
  const t = {
    _id: 't' + TRANSFERS.length, reference: tRef('EBUM'), client: 'c1', source: 'manual',
    purpose: b.purpose, target, expectedKobo: kobo, receivedKobo: 0,
    settlement: { state: 'none', appliedKobo: 0, walletKobo: 0, heldKobo: 0, refundedKobo: 0 },
    account: { bank: '', accountName: '', accountNumber: '' }, expiresAt: null,
    manual: { payerName: CLIENT.fullName, narration: target },
    status: 'pending', note: '', createdAt: now, history: [{ from: '', to: 'pending', at: now, by: 'client' }],
  };
  TRANSFERS.unshift(t);
  return r.status(201).json({ status: 'success', data: tView(t, { pay: payNow() }) });
};
app.post('/api/client/transfers/:ref/sent', (q, r) => {
  const t = findTransfer(q.params.ref);
  if (!t || t.source !== 'manual') return r.status(404).json({ status: 'fail', message: 'We could not find that payment.' });
  if (['pending', 'expired'].indexOf(t.status) !== -1) {
    const at = new Date();
    t.history.push({ from: t.status, to: 'processing', at, by: 'client' });
    t.status = 'processing';
    t.manual.sentAt = at;
  }
  r.json({ status: 'success', data: tView(t, { pay: payNow() }) });
});
app.get('/api/client/transfers', (q, r) => r.json({ status: 'success', data: {
  payments: TRANSFERS.map((t) => Object.assign(tView(t, { pay: payNow() }), { account: null })), next: null,
} }));
app.all('/__manual/:state', (q, r) => {
  const t = TRANSFERS.filter((x) => x.source === 'manual')[0];
  if (!t) return r.status(404).json({ ok: false, why: 'no manual payment yet' });
  const at = new Date();
  if (q.params.state === 'confirm') {
    if (t.status !== 'processing') { t.history.push({ from: t.status, to: 'processing', at, by: 'staff' }); t.manual.sentAt = t.manual.sentAt || at; }
    t.history.push({ from: 'processing', to: 'paid', at, by: 'staff' });
    t.status = 'paid'; t.receivedKobo = t.expectedKobo; t.note = `₦${(t.expectedKobo / 100).toLocaleString('en-NG')} received.`;
    t.settlement = { state: 'applied', appliedKobo: t.expectedKobo, walletKobo: 0, heldKobo: 0, refundedKobo: 0 };
    const o = t.purpose === 'order' ? findOrder(t.target) : null;
    if (o && o.status === 'pending_payment') {
      o.status = 'paid';
      o.payment = Object.assign({}, o.payment, { status: 'paid', channel: 'bank_transfer_manual', paidAt: at.toISOString(), checkoutUrl: null });
      o.expiresAt = null;
      o.history.push({ status: 'paid', at: at.toISOString(), note: 'Paid' });
    }
    if (t.purpose === 'job' && PAID_CODES.indexOf(t.target) === -1) PAID_CODES.push(t.target);
  }
  if (q.params.state === 'hold') {
    t.history.push({ from: t.status, to: 'review_required', at, by: 'staff' });
    t.status = 'review_required'; t.receivedKobo = t.expectedKobo;
    t.review = { code: 'NAME_MISMATCH', openedAt: at };
    t.note = `It didn't come from an account in your name (${t.manual.payerName}). We'll return it within one working day.`;
    t.settlement = { state: 'held', appliedKobo: 0, walletKobo: 0, heldKobo: t.expectedKobo, refundedKobo: 0 };
  }
  if (q.params.state === 'missing') {
    t.history.push({ from: t.status, to: 'expired', at, by: 'staff' });
    t.status = 'expired';
  }
  r.json({ ok: true, transfer: tView(t, { pay: payNow() }) });
});

app.post('/api/client/transfers', (q, r) => {
  if (PAY_MODE === 'manual') return startManual(q.body || {}, r);
  if (!FEATURES.payByTransfer || !TRANSFER_RAIL) return r.status(503).json(TRANSFER_OFF);
  const b = q.body || {};
  let target; let kobo;
  if (b.purpose === 'wallet') {
    kobo = Math.round(Number(b.amount) * 100);
    if (!(kobo >= 10000)) return r.status(400).json({ status: 'fail', message: 'The smallest top-up is ₦100.' });
    target = 'w1';
  } else if (b.purpose === 'order') {
    const o = findOrder(b.order);
    if (!o) return r.status(404).json({ status: 'fail', message: 'We could not find that order.' });
    if (o.payment.status === 'paid') return r.status(409).json({ status: 'fail', code: 'ALREADY_PAID', message: 'This order is already paid.' });
    target = o.number; kobo = o.totalNaira * 100;
  } else if (b.purpose === 'job') {
    const listed = BOOKINGS.filter((x) => x.code === String(b.code || '').toUpperCase())[0];
    if (!listed) return r.status(404).json({ status: 'fail', message: 'We could not find that booking.' });
    target = listed.code; kobo = (Number(listed.amount) || 25000) * 100;
  } else {
    return r.status(400).json({ status: 'fail', message: 'Say what the transfer is for.' });
  }
  // The same open account again, as the real server does (openKey).
  const live = TRANSFERS.filter((t) => t.purpose === b.purpose && t.target === target && t.expectedKobo === kobo
    && (t.status === 'initiating' || (t.status === 'pending' && t.expiresAt > Date.now() + 180000)))[0];
  if (live) return r.status(live.status === 'initiating' ? 202 : 200).json({ status: 'success', data: tView(live) });
  const t = {
    _id: 't' + TRANSFERS.length, reference: tRef('EBUT'), client: 'c1', source: 'transfer',
    purpose: b.purpose, target, expectedKobo: kobo, receivedKobo: 0,
    settlement: { state: 'none', appliedKobo: 0, walletKobo: 0, heldKobo: 0, refundedKobo: 0 },
    account: { bank: '', accountName: '', accountNumber: '' }, expiresAt: null,
    status: 'initiating', note: '', createdAt: new Date(), history: [],
  };
  if (NEXT_STARTING) { NEXT_STARTING = false; t.startedAt = Date.now(); } else giveTransferAccount(t);
  TRANSFERS.unshift(t);
  r.status(t.status === 'initiating' ? 202 : 201).json({ status: 'success', data: tView(t) });
});
app.get('/api/client/transfers/:ref', (q, r) => {
  const t = findTransfer(q.params.ref);
  if (!t) return r.status(404).json({ status: 'fail', message: 'We could not find that payment.' });
  // An `initiating` account appears a few seconds later, as Paystack's does.
  if (t.status === 'initiating' && t.startedAt && Date.now() - t.startedAt > 4000) giveTransferAccount(t);
  if (t.source !== 'manual' && t.status === 'pending' && t.expiresAt && new Date(t.expiresAt).getTime() < Date.now()) t.status = 'expired';
  r.json({ status: 'success', data: tView(t, { pay: payNow() }) });
});
app.all('/__transfer/:state', (q, r) => {
  const st = q.params.state;
  if (st === 'reset') { TRANSFERS = []; TRANSFER_RAIL = true; NEXT_STARTING = false; PAID_CODES.length = 0; return r.json({ ok: true }); }
  if (st === 'off') { TRANSFER_RAIL = false; return r.json({ ok: true }); }
  if (st === 'on') { TRANSFER_RAIL = true; return r.json({ ok: true }); }
  if (st === 'starting') { NEXT_STARTING = true; return r.json({ ok: true }); }
  const t = TRANSFERS[0];
  if (!t) return r.status(404).json({ ok: false, why: 'no transfer yet' });
  if (st === 'confirming') t.status = 'processing';
  if (st === 'refused') { t.status = 'pending'; t.providerNotice = { code: 'TRANSFER_REJECTED', at: new Date(), count: 1 }; }
  if (st === 'failed') t.status = 'rejected';
  if (st === 'expired') { t.status = 'expired'; t.expiresAt = new Date(Date.now() - 60000); }
  if (st === 'refunding') {
    t.status = 'refund_pending';
    t.refund = { amountKobo: t.settlement.heldKobo || t.receivedKobo, status: 'pending' };
  }
  if (st === 'refunded') {
    t.status = 'refunded';
    const amt = (t.refund && t.refund.amountKobo) || t.settlement.heldKobo || t.receivedKobo;
    t.refund = Object.assign({}, t.refund, { amountKobo: amt, status: 'processed' });
    t.settlement.refundedKobo = amt; t.settlement.heldKobo = 0; t.settlement.state = 'refunded';
  }
  if (st === 'exact' || st === 'over' || st === 'under') {
    // ₦5,000 either way, or a fifth of a small amount, so a short top-up is never zero.
    const delta = Math.min(500000, Math.round(t.expectedKobo / 500) * 100);
    const got = t.expectedKobo + (st === 'over' ? delta : st === 'under' ? -delta : 0);
    const o = t.purpose === 'order' ? findOrder(t.target) : null;
    const bill = t.purpose === 'wallet' ? null : {
      exists: true, dueKobo: t.expectedKobo, paid: !!(o && o.payment.status === 'paid'), paidByThis: false, payable: true,
    };
    // The default policy (PAYMENT_SURPLUS_POLICY=review): unapplied money is held.
    const plan = tDecide({ purpose: t.purpose, expectedKobo: t.expectedKobo, receivedKobo: got, currency: 'NGN', bill, mayCredit: false });
    t.receivedKobo = got;
    t.note = plan.note;
    t.settlement = {
      state: plan.heldKobo > 0 ? 'held' : (plan.walletKobo > 0 && !plan.applyKobo ? 'credited' : 'applied'),
      appliedKobo: plan.applyKobo || 0, walletKobo: plan.walletKobo, heldKobo: plan.heldKobo, refundedKobo: 0,
    };
    t.status = plan.heldKobo > 0 ? 'review_required' : 'paid';
    if (plan.walletKobo) { WALLET.balanceKobo += plan.walletKobo; WALLET.balance = Math.round(WALLET.balanceKobo / 100); }
    if (o && plan.applyKobo > 0 && o.status === 'pending_payment') {
      o.status = 'paid';
      o.payment = Object.assign({}, o.payment, { status: 'paid', channel: 'bank_transfer', paidAt: new Date().toISOString(), checkoutUrl: null });
      o.expiresAt = null;
      o.history.push({ status: 'paid', at: new Date().toISOString(), note: 'Paid' });
    }
  }
  r.json({ ok: true, transfer: tView(t) });
});

let LAST_BOOKING = null;
app.post('/api/contact', (q, r) => {
  LAST_BOOKING = q.body;
  r.status(201).json({ status: 'success', data: { trackingCode: 'EBU-NEW999', name: q.body.name } });
});
app.get('/__last', (q, r) => r.json(LAST_BOOKING || {}));
// The two states the account could not previously handle at all: a worker at
// the door needing a code read out, and a bill to pay.
app.post('/api/contact/track/:code/arrival-code', (q, r) => {
  // The real endpoint requires the booking's own email or phone. The account
  // supplies the signed-in client's verified phone, so this asserts it arrived.
  const proof = (q.body && (q.body.phone || q.body.email)) || '';
  if (!proof) return r.status(400).json({ message: 'Please confirm the email or phone number on the booking.' });
  r.json({ status: 'success', data: { code: '481902' } });
});
let RATED = false;
let RATED_STARS = null;
app.post('/api/contact/track/:code/rate', (q, r) => {
  const n = Number(q.body && q.body.rating);
  if (!(n >= 1 && n <= 5)) return r.status(400).json({ message: 'Choose a rating from 1 to 5.' });
  RATED = true;
  // Kept, because the real tracker sends `reviewStars` once a job is rated.
  RATED_STARS = n;
  r.json({ status: 'success', data: {} });
});

/* Each code is a state the account has to handle, so the sweep can press every
   control that only exists in one of them:
     EBU-ROAD01  on the way    → the ETA line
     EBU-DOOR01  arrived       → the arrival code
     EBU-BILL01  awaiting pay  → bank transfer + card
     EBU-RATE01  completed     → the rating form
     anything else             → a remote job in progress            */
const STAGES = {
  'EBU-ROAD01': 'en_route', 'EBU-DOOR01': 'arrived',
  'EBU-BILL01': 'awaiting_payment', 'EBU-RATE01': 'completed',
  // The two the user hit and nothing here had ever rendered. Every unknown
  // code used to fall through to a remote in_progress job, so the detail
  // screen was never once drawn for a booking with NO WORKER ASSIGNED
  // (pending) or one that is FINISHED — which is exactly where it broke.
  'EBU-WAIT01': 'requested', 'EBU-PAST01': 'closed',
  // The other two live jobs from the bookings list. Without these the deck's
  // second and third cards would open a detail screen that disagreed with the
  // card the client just tapped.
  'EBU-WORK01': 'in_progress', 'EBU-WEB001': 'in_progress',
  /* COMPLETED, AND ITS FOUR HOURS ARE UP. The one fixture where the stage and
     the chat disagree — `completed` looks live, the thread is shut — which is
     the only way to catch a screen that decides whether to offer "Message your
     professional" from the stage instead of from `chat.canSend`. It is also in
     the conversations list, shut there too. */
  'EBU-TIMEUP': 'completed',
  // A SECOND rateable booking — see the note on `rateable` below. One is not
  // enough to catch a rating that follows the client from job to job.
  'EBU-RATE02': 'closed',
  /* THE FOUR THAT ARE NOW IN THE LIST TOO. `requested`, `assigned`, `arrived`
     and `paid` existed here only as detail-screen codes nothing linked to
     (EBU-WAIT01, EBU-DOOR01) or not at all, so four of a booking's nine stages
     never appeared on the bookings list, on Home, or in any screenshot. A
     stage you cannot reach by tapping is a stage nobody reviews. */
  'EBU-NEW001': 'requested',
  'EBU-ASGN01': 'assigned',
  'EBU-PAID01': 'paid',
};
assertCodes(Object.keys(STAGES), 'the STAGES map');
/* Every live job in the list must also have a stage here, or tapping its card
   opens a detail screen the stub invented rather than the one the card
   promised. */
{
  const missing = BOOKINGS.map((b) => b.code).filter((c) => !STAGES[c]);
  if (missing.length) {
    console.error(`account-stub: ${missing.join(', ')} appear in the bookings list but have `
      + 'no entry in STAGES, so their detail screens would not match their cards');
    process.exit(1);
  }
}
const manualOf = (purpose, target) => {
  const m = TRANSFERS.filter((t) => t.source === 'manual' && t.purpose === purpose && t.target === target && t.status !== 'rejected')[0];
  return m ? { reference: m.reference, status: m.status, sentAt: (m.manual && m.manual.sentAt) || null } : null;
};
app.get('/api/contact/track/:code', (q, r) => {
  const c = q.params.code;
  // ?stage=&remote= lets a check drive EVERY lifecycle stage through the detail
  // screen without inventing a code per stage. The bug that prompted this was
  // "tap a pending or former job and it just keeps loading", and the reason
  // nothing caught it is that this stub only ever answered four stages.
  /* THE DETAIL SCREEN HONOURS `/__stage/:s` TOO.
     It used to retype only the bookings LIST, so a check could put a card at
     the door and then open it to find a detail screen at a different stage —
     and there was no way at all to drive the detail through the lifecycle from
     a browser, because `?stage=` rides on the API call and the account does
     not send it. Walking one booking from `requested` to `closed` is the only
     way to see what a screen still shows after it has stopped being useful,
     which is what scripts/check-stale-ui.js does.

     Sticky, like the other knobs: reset with /__stage/reset. */
  let stage = q.query.stage || STAGE_OVERRIDE || STAGES[c] || 'in_progress';
  if (CANCELLED[c]) stage = 'cancelled';
  else if (stage === 'requested' && CHOSEN[c]) stage = 'assigned';
  /* THE CARD AND THE SCREEN IT OPENS MUST AGREE.
     This response used to invent every field — always "Fan repairs" under
     "Electrical Services", or the remote pair — so tapping a booking in the
     list opened a detail screen describing a DIFFERENT JOB. EBU-PAID01 is a
     Deep clean in the list and rendered as Fan repairs here.

     It also meant `amount` was never sent, which is how the price block came
     to tell a client who had paid ₦18,000 that the breakdown was still on its
     way: the block asks `d.amount` and the stub had none to give, so nobody
     reviewing a screenshot could see the sentence was wrong.

     So the fixture wins where there is one, and the invented shape stays for
     codes that are only ever opened directly. */
  const listed = BOOKINGS.filter((b) => b.code === c)[0] || null;
  const remote = q.query.remote != null
    ? q.query.remote === '1'
    : (listed ? !!listed.isRemote : (!STAGES[c] && c !== 'EBU-ONSITE'));
  r.json({ status: 'success', data: {
    code: c, stage, status: stage === 'completed' ? 'completed' : 'in-progress',
    isRemote: remote,
    serviceCategory: listed ? listed.serviceCategory
      : (remote ? 'Web Development' : 'Electrical Services'),
    service: listed ? listed.service : (remote ? 'Website build' : 'Fan repairs'),
    amount: listed ? listed.amount : null,
    paymentStatus: listed ? listed.paymentStatus : 'none',
    rated: listed ? !!listed.rated : false,
    address: listed ? listed.address : null,
    state: 'Imo',
    createdAt: listed ? listed.createdAt : new Date().toISOString(),
    travel: c === 'EBU-ROAD01' ? TRAVEL : null,
    startCodeSent: remote,
    /* CAN THIS BOOKING STILL BE MESSAGED. The real tracker computes it with
       threadOpen(); here it is stated per fixture, and the point of the table
       is that it does NOT simply track `stage`:

         requested            no worker yet, so nobody to message
         closed / cancelled   shut by stage
         EBU-TIMEUP           COMPLETED, and shut — the four hours ran out.
                              This is the row that catches a screen deciding
                              from the stage instead of from the server. */
    chat: {
      canSend: stage !== 'requested'
        && ['closed', 'cancelled'].indexOf(stage) === -1
        && c !== 'EBU-TIMEUP',
      closesAt: c === 'EBU-TIMEUP'
        ? new Date(Date.now() - 90 * 60000).toISOString()
        : (stage === 'completed' ? new Date(Date.now() + 40 * 60000).toISOString() : null),
    },
    /* A PENDING booking has no professional yet. The real API sends null here,
       and the detail screen had never been handed one.

       THE FIXTURE'S WORKER WINS, for the same reason the fixture's `amount`
       does: this invented Chidi Obi on every code, so EBU-PAID01's card said
       "Ngozi Eze · Cleaner · 4.8" and the detail screen it opened said "Chidi
       Obi · Electrician · 4.9". Anything reviewing the two side by side would
       have been reviewing a disagreement the real API cannot produce. */
    /* THE SEARCH, always present, exactly as the real tracker sends it. */
    services: listed && listed.services ? listed.services
      : (listed ? [listed.service] : ['Fan repairs', 'Socket replacement', 'Full wiring / rewiring']),
    searching: stage === 'requested' ? SEARCH_MODE !== 'none' : false,
    candidates: stage === 'requested' && SEARCH_MODE === 'choosing' ? CANDIDATES
      : stage === 'requested' && SEARCH_MODE === 'gone'
        ? [Object.assign({}, CANDIDATES[0], { id: 'w-gone' }), CANDIDATES[1]] : [],
    assignedWorker: CHOSEN[c] && stage !== 'cancelled'
      ? { name: CHOSEN[c].firstName + ' ' + CHOSEN[c].lastName, profession: CHOSEN[c].profession,
          phone: '2348019999999', verificationCode: 'EBU-VC-4471',
          rating: { avg: CHOSEN[c].rating || 0, count: CHOSEN[c].rating ? 37 : 0 }, photoUrl: null }
      : stage === 'requested' ? null
      : (listed && listed.worker
        ? Object.assign({
          verificationCode: 'EBU-VC-4471',
          rating: { avg: 4.9, count: 37 },
          photoUrl: PHOTO,
        }, listed.worker)
        : { name: 'Chidi Obi', profession: remote ? 'Software Developer' : 'Electrician',
            phone: '2348019999999', verificationCode: 'EBU-VC-4471',
            rating: { avg: 4.9, count: 37 }, photoUrl: PHOTO }),
    /* THE PRICE, ITEMISED. On the billed booking and the paid one, so both the
       "here is what you owe" and the "here is what you paid" paths render it —
       and deliberately NOT on EBU-PAST01, which stands in for a booking
       completed before the breakdown existed and must still render from the
       single amount alone. */
    /* Through the REAL serialiser, with materials AND equipment and a long
       material list, so the parts row is labelled "Materials & equipment
       used", ends in an ellipsis and opens its list. 15,000 + 2,752 + 7,000
       is 24,752; 1% of that is 248; the total stays the 25,000 every other
       check in this fixture pays. */
    paymentRequests: c === 'EBU-WORK01' ? REQUESTS.map((x) => {
      const ma = TRANSFERS.filter((t) => t.source === 'manual' && t.purpose === 'request' && t.target === x.reference).slice(-1)[0];
      return Object.assign({}, x, {
        method: PAY_MODE,
        checkoutUrl: PAY_MODE === 'paystack' ? x.checkoutUrl : null,
        manual: PAY_MODE === 'manual' && x.status === 'awaiting_payment'
          ? { bankName: 'Fidelity Bank', accountNumber: '5601768330', accountName: 'EBUTECH GLOBAL HUB INNOVATIONS', narration: x.reference, payerName: CLIENT.fullName } : null,
        manualPayment: ma ? { reference: ma.reference, status: ma.status, sentAt: (ma.manual && ma.manual.sentAt) || null } : null,
      });
    }) : [],
    pricing: (c === 'EBU-BILL01' || c === 'EBU-RATE01')
      ? require('../utils/platformFee').pricingView({ pricing: {
          serviceFee: 15000,
          materials: 2752,
          materialItems: ['Panel hinges', 'Bolts', 'Washers', 'Screws', 'Cable ties', '2m of pipe', 'Tap'],
          equipment: 7000,
          equipmentItems: ['200W solar panel', 'Charge controller'],
          platformFee: 248, total: 25000, currency: 'NGN' } })
      : null,
    /* PAID IS A STATE THIS FIXTURE CAN REACH NOW, not only one it can be born
       in. Paying EBU-BILL01 from the wallet has to turn its detail screen into
       the paid one — receipt, no rails — or a check could "pay" and never
       notice the screen it landed on still asks for the money. */
    payment: c === 'EBU-BILL01'
      ? (PAID_CODES.indexOf(c) !== -1
        ? { status: 'paid', amount: 25000, method: PAY_MODE, manualPayment: manualOf('job', c) }
        : PAY_MODE === 'manual'
          /* Paystack off: no checkout and no Paystack account, the company
             account and the name rule instead (contactController.trackView). */
          ? { status: 'pending', amount: 25000, method: 'manual', checkoutUrl: null, virtualAccount: null,
              manual: { ...COMPANY, narration: c, payerName: CLIENT.fullName || 'Ada Okafor' }, manualPayment: manualOf('job', c) }
          : { status: 'pending', amount: 25000, method: 'paystack',
              virtualAccount: { bank: 'Wema Bank', accountNumber: '7712345678', accountName: 'EBUTECH / Ada Okafor' },
              checkoutUrl: 'https://checkout.paystack.com/stub', manual: null, manualPayment: manualOf('job', c) })
      : ((c === 'EBU-RATE01' || c === 'EBU-PAST01') ? { status: 'paid', amount: 25000 } : null),
    /* RATEABLE FOLLOWS THE STAGE, the way the real API does: a job can be
       rated once the work is finished and has not been rated yet.
       Hardcoding it to two codes meant EVERY other finished booking — the
       paid one, the closed one — reported `rateable: false`, so the screens
       that offer a rating on a finished job were only ever exercised on the
       two fixtures named after the feature. The completion screen was the one
       that found it: on EBU-PAID01 it drew "Done" where it should have drawn
       "Rate your experience", because the fixture said an eight-hour-old paid
       job could not be rated.

       TWO rateable bookings still matter and both are still here (RATE01
       completed, RATE02 closed): with a single one there was no way to leave a
       half-picked rating on one job and open another, which is the whole shape
       of the bug where `state.rateStars` followed the client to a different
       professional. */
    rated: c === 'EBU-RATE01' ? RATED : (listed ? !!listed.rated : false),
    reviewStars: c === 'EBU-RATE01' && RATED ? RATED_STARS : null,
    rateable: ['completed', 'awaiting_payment', 'paid', 'closed'].indexOf(stage) !== -1
      && !(c === 'EBU-RATE01' ? RATED : (listed ? !!listed.rated : false)) } });
});

let THREAD = [
  { id: 'm1', from: 'worker', body: 'Morning. I have the brief - two questions before I start: do you have a logo file, and is the domain already registered?', authorName: 'Chidi Obi', createdAt: '2026-08-20T09:12:00Z' },
  { id: 'm2', from: 'client', body: 'Logo is coming today. Domain is ebutechglobal.com, already ours.', authorName: 'Ada Okafor', createdAt: '2026-08-20T09:40:00Z' },
  { id: 'm3', from: 'worker', body: 'This is the socket I mean.', image: chatImage(), authorName: 'Chidi Obi', createdAt: '2026-08-20T10:05:00Z' },
];
const THREAD_PRISTINE = JSON.parse(JSON.stringify(THREAD));

/* The three states a thread can be in, which are three different screens:
 *
 *   open and on the clock — the four-hour window is running down, so the
 *     composer is live AND carries the countdown above it;
 *   shut because the job was closed  — one sentence;
 *   shut because the four hours ran out — a different sentence.
 *
 * `closesAt` is computed per request rather than hardcoded: a fixed timestamp
 * is in the past by tomorrow, and the check would then be asserting against a
 * countdown that had silently stopped rendering. */
const THREAD_STATE = {
  'EBU-ONSITE': { canSend: false, stage: 'closed', closesAt: null },
  'EBU-TIMEUP': { canSend: false, stage: 'completed', closesAt: () => Date.now() - 90 * 60000 },
  DEFAULT: { canSend: true, stage: 'completed', closesAt: () => Date.now() + 40 * 60000 },
};

app.get('/api/client/bookings/:code/messages', (q, r) => {
  const s = THREAD_STATE[q.params.code] || THREAD_STATE.DEFAULT;
  r.json({ status: 'success', data: {
    messages: s.canSend ? THREAD : [], unread: 0,
    canSend: s.canSend,
    stage: s.stage,
    closesAt: typeof s.closesAt === 'function' ? new Date(s.closesAt()).toISOString() : s.closesAt,
    // The header's "who is this" panel reads these. A stub that omits them
    // renders an empty panel and the check measures a screen nobody ships.
    worker: { name: 'Chidi Obi', profession: 'Software Developer', phone: '2348019999999',
              photoUrl: PHOTO, rating: { avg: 4.9, count: 37 }, jobsCompleted: 41 } } });
});
app.post('/api/client/bookings/:code/messages', chatPhotoParse, (q, r) => {
  const m = { id: 'm' + (THREAD.length + 1), from: 'client', body: (q.body && q.body.body) || '',
              image: q.file ? chatImage() : null,
              authorName: 'Ada Okafor', createdAt: new Date().toISOString() };
  THREAD.push(m);
  r.status(201).json({ status: 'success', data: m });
});

let CNOTIFS = [
  { id: 'c1', type: 'job_assigned', title: 'Professional assigned',
    body: 'A professional has been assigned to your booking.',
    data: { type: 'job_assigned', code: 'EBU-REMOTE' }, code: 'EBU-REMOTE', read: false,
    createdAt: new Date(Date.now() - 35 * 60000).toISOString() },
  { id: 'c2', type: 'job_message', title: 'New message',
    body: 'Your professional sent you a message.',
    data: { type: 'job_message', code: 'EBU-REMOTE' }, code: 'EBU-REMOTE', read: true,
    createdAt: new Date(Date.now() - 3 * 86400000).toISOString() },
];
app.get('/api/client/notifications/unread', (q, r) =>
  r.json({ status: 'success', data: { unread: CNOTIFS.filter(n => !n.read).length } }));
app.get('/api/client/notifications', (q, r) => {
  const unread = CNOTIFS.filter(n => !n.read).length;
  const data = CNOTIFS.map(n => Object.assign({}, n));
  CNOTIFS.forEach(n => { n.read = true; });
  r.json({ status: 'success', results: data.length, unread, data });
});
/* Mark SOME of them read. Opening a conversation calls this, so without it
   every thread opened in the account fires a 404 that the sweep reports as a
   failed request. Same selectors as the real one: ids, a booking, or a kind. */
app.post('/api/client/notifications/read', (q, r) => {
  const b = q.body || {};
  const ids = Array.isArray(b.ids) ? b.ids : [];
  const types = Array.isArray(b.types) ? b.types : [];
  CNOTIFS.forEach((n) => {
    if (ids.indexOf(n.id) !== -1) n.read = true;
    if (b.code && String(n.code) === String(b.code)) n.read = true;
    if (types.indexOf(n.type) !== -1) n.read = true;
  });
  r.json({ status: 'success', data: { unread: CNOTIFS.filter(n => !n.read).length } });
});
app.delete('/api/client/notifications/:id', (q, r) => {
  CNOTIFS = CNOTIFS.filter(n => n.id !== q.params.id);
  r.json({ status: 'success', data: {} });
});

app.get('/api/client/conversations', (q, r) => r.json({ status: 'success', data: [
  /* Completed, inside the four-hour window — so the row is live AND the thread
     carries a countdown. The row and THREAD_STATE.DEFAULT agree on purpose: a
     fixture that says one thing in the inbox and another in the conversation
     is a fixture that teaches the next reader the wrong thing. */
  { id: 'EBU-REMOTE', code: 'EBU-REMOTE', jobId: 'j1', service: 'Website build',
    category: 'Web Development', stage: 'completed', isRemote: true,
    counterpart: { name: 'Chidi Obi', profession: 'Frontend Developer', phone: '2348019999999',
                   photoUrl: PHOTO },
    lastMessage: { body: 'Logo is coming today.', from: 'client', createdAt: '2026-08-24T10:00:00Z' },
    unread: 2, canSend: true, closesAt: new Date(Date.now() + 40 * 60000).toISOString(),
    updatedAt: '2026-08-24T10:00:00Z' },
  { id: 'EBU-ONSITE', code: 'EBU-ONSITE', jobId: 'j2', service: 'Fan repairs',
    category: 'Electrical Services', stage: 'closed', isRemote: false,
    counterpart: { name: 'Uche Nwosu', profession: 'Electrician', phone: '2348020000000',
                   photoUrl: BROKEN },
    lastMessage: { body: 'All done, thanks.', from: 'worker', createdAt: '2026-08-10T15:00:00Z' },
    unread: 0, canSend: false, updatedAt: '2026-08-10T15:00:00Z' },
  // Completed, still open on the books, but the four hours ran out. A row that
  // is shut for a reason the STAGE does not explain — which is the case the
  // closed-thread copy exists for, and the one an inbox is most likely to get
  // wrong by reading `stage` instead of `canSend`.
  { id: 'EBU-TIMEUP', code: 'EBU-TIMEUP', jobId: 'j3', service: 'Bathroom leak',
    category: 'Plumbing', stage: 'completed', isRemote: false,
    counterpart: { name: 'Musa Bello', profession: 'Plumber', phone: '2348030000000',
                   photoUrl: null },
    lastMessage: { body: 'Thank you, all sorted.', from: 'client', createdAt: '2026-08-22T18:00:00Z' },
    unread: 0, canSend: false, closesAt: new Date(Date.now() - 90 * 60000).toISOString(),
    updatedAt: '2026-08-22T18:00:00Z' },
] }));

/* ── Profile, addresses and preferences ──────────────────────────────────────
 *
 * These were missing, and their absence was invisible: Express answered the
 * POST with its default 404 HTML page, the page showed "Something went wrong",
 * and sweep-account.js reported the button as a DEAD CONTROL. Half a day could
 * go into an app bug that was only ever a hole in this file.
 *
 * A stub that does not implement an endpoint the page calls is not neutral —
 * it manufactures a failure and attributes it to the code under test. So these
 * mirror controllers/clientController.js closely enough to be wrong in the same
 * places: the same 10-address cap, the same "first one is the default", the
 * same "never leave the account without a default" on delete.
 */
let ADDR_SEQ = 3;

app.patch('/api/client/me', (q, r) => {
  const b = q.body || {};
  if (b.fullName !== undefined) CLIENT.fullName = String(b.fullName).trim();
  if (b.phone !== undefined) CLIENT.phone = String(b.phone).trim();
  if (b.email !== undefined) CLIENT.email = String(b.email).trim().toLowerCase();
  r.json({ status: 'success', data: { client: CLIENT } });
});

app.patch('/api/client/me/notifications', (q, r) => {
  CLIENT.notificationPrefs = Object.assign({}, CLIENT.notificationPrefs, q.body || {});
  r.json({ status: 'success', data: { notificationPrefs: CLIENT.notificationPrefs } });
});

app.post('/api/client/addresses', (q, r) => {
  const b = q.body || {};
  const line = String(b.address || '').trim();
  if (!line) return r.status(400).json({ status: 'fail', message: 'Enter the address.' });
  if (line.length > 300) return r.status(400).json({ status: 'fail', message: 'That address is too long.' });
  if (CLIENT.addresses.length >= 10) {
    return r.status(409).json({ status: 'fail', message: 'You can save up to 10 addresses.' });
  }
  const entry = {
    id: 'a' + (ADDR_SEQ += 1),
    label: String(b.label || '').trim().slice(0, 40) || undefined,
    address: line,
    state: String(b.state || '').trim().slice(0, 60) || undefined,
    propertyType: String(b.propertyType || '').trim().slice(0, 60) || undefined,
    isDefault: !!b.isDefault,
  };
  if (entry.isDefault) CLIENT.addresses.forEach((a) => { a.isDefault = false; });
  if (!CLIENT.addresses.length) entry.isDefault = true;
  CLIENT.addresses.push(entry);
  return r.status(201).json({ status: 'success', data: CLIENT.addresses });
});

app.patch('/api/client/addresses/:id/default', (q, r) => {
  if (!CLIENT.addresses.some((a) => a.id === q.params.id)) {
    return r.status(404).json({ status: 'fail', message: 'Address not found.' });
  }
  CLIENT.addresses.forEach((a) => { a.isDefault = (a.id === q.params.id); });
  return r.json({ status: 'success', data: CLIENT.addresses });
});

app.delete('/api/client/addresses/:id', (q, r) => {
  const before = CLIENT.addresses.length;
  const wasDefault = CLIENT.addresses.some((a) => a.id === q.params.id && a.isDefault);
  CLIENT.addresses = CLIENT.addresses.filter((a) => a.id !== q.params.id);
  if (CLIENT.addresses.length === before) {
    return r.status(404).json({ status: 'fail', message: 'Address not found.' });
  }
  if (wasDefault && CLIENT.addresses.length) CLIENT.addresses[0].isDefault = true;
  return r.json({ status: 'success', data: CLIENT.addresses });
});

app.post('/api/client/auth/verify-email/request', (q, r) =>
  r.json({ status: 'success', message: 'If that address needs verifying, a link is on its way.' }));
app.post('/api/client/auth/logout', (q, r) => r.json({ status: 'success' }));
/* SIGN IN, SIGN UP, VERIFY: enough to walk a new client through the web
   onboarding (scripts/check-auth-web.js). Password "wrong" is refused as the
   real API refuses it; a new account starts unverified; code 123456 verifies. */
app.post('/api/client/auth/login', (q, r) => {
  if ((q.body || {}).password === 'wrong') return r.status(401).json({ status: 'fail', message: 'Incorrect email or password.' });
  UNVERIFIED = false;
  r.json({ status: 'success', data: { client: CLIENT } });
});
app.post('/api/client/auth/register', (q, r) => {
  const b = q.body || {};
  if (b.email === 'taken@example.com') return r.status(409).json({ status: 'fail', message: 'This email is already registered. Sign in, or reset your password if you have forgotten it.' });
  UNVERIFIED = true;
  r.status(201).json({ status: 'success', data: { client: Object.assign({}, CLIENT, { fullName: b.fullName, email: b.email, emailVerified: false }) } });
});
app.post('/api/client/auth/verify-email/confirm', (q, r) => {
  if ((q.body || {}).code !== '123456') return r.status(400).json({ status: 'fail', message: 'That code is not right. Check the email and try again.' });
  UNVERIFIED = false;
  r.json({ status: 'success' });
});
app.delete('/api/client/me', (q, r) => r.json({ status: 'success' }));
/* The photo is parsed and REMEMBERED (GET /__profile/last-upload), so
   scripts/check-profile-photo.js can see what the page really sent: its type,
   its size and its first bytes. */
let LAST_UPLOAD = null;
app.post('/api/client/me/photo', chatPhotoParse, (q, r) => {
  const f = q.file;
  LAST_UPLOAD = f ? { mimetype: f.mimetype, size: f.size, name: f.originalname, head: f.buffer.toString('base64') } : null;
  Object.assign(CLIENT, { avatarUrl: PHOTO, avatarThumbUrl: PHOTO, avatarFullUrl: PHOTO });
  r.json({ status: 'success', data: { client: Object.assign({}, CLIENT) } });
});
app.get('/__profile/last-upload', (q, r) => r.json({ status: 'success', data: LAST_UPLOAD }));
/* The profile header's figures (controllers/clientController.js mySummary). */
app.get('/api/client/me/summary', (q, r) =>
  r.json({ status: 'success', data: { bookings: 12, orders: 3 } }));
/* A profile with a photo, or without: GET /__profile/photo/1 or /0. */
app.get('/__profile/photo/:on', (q, r) => {
  const on = q.params.on === '1';
  Object.assign(CLIENT, { avatarUrl: on ? PHOTO : null, avatarThumbUrl: on ? PHOTO : null, avatarFullUrl: on ? PHOTO : null });
  LAST_UPLOAD = null;   // and forget the last upload, so a check sees only its own
  r.json({ status: 'success', data: { photo: on } });
});
app.post('/api/client/devices', (q, r) => r.json({ status: 'success' }));
app.delete('/api/client/devices/:token', (q, r) => r.json({ status: 'success' }));

/* See the note in worker-stub.js — a run must mean the same thing every time.
 *
 * GET AS WELL AS POST. The node-side checks POST it; a check driving a real
 * browser navigates to it, and a 404 there resets nothing while looking like
 * it worked. Exactly the trap the worker stub already documents: rating
 * EBU-RATE01 in one check left the next one with no form to press, and it
 * reported "this check cannot run" rather than a wrong answer only because
 * that guard happened to be there. */
app.all('/__reset', (q, r) => {
  // Rating is one-way in the real API too, so a run that rates EBU-RATE01
  // leaves the next run with no form to press. Same stale-stub trap as the
  // worker portal's job stages — see scripts/README.
  RATED = false;
  RATED_STARS = null;
  /* RESTORE, do not FILTER. This used to be
       THREAD = THREAD.filter(m => m.from === 'worker')
     which drops every client message — including the SEEDED one, which is
     fixture data rather than something a run sent. So the first reset deleted
     it permanently and the thread was worker-only for the rest of the
     process's life: `.msg-mine` could never render, and the whole
     client-side-bubble design read as dead CSS. Exactly the stale-stub trap
     the comment above warns about, committed in the line trying to avoid it.
     CLIENT two lines down already does this correctly. */
  THREAD = JSON.parse(JSON.stringify(THREAD_PRISTINE));
  Object.assign(CLIENT, JSON.parse(JSON.stringify(CLIENT_PRISTINE)));
  ADDR_SEQ = 3;
  CNOTIFS = [
    { id: 'c1', type: 'job_assigned', title: 'Professional assigned',
      body: 'A professional has been assigned to your booking.',
      data: { type: 'job_assigned', code: 'EBU-REMOTE' }, code: 'EBU-REMOTE', read: false,
      createdAt: new Date(Date.now() - 35 * 60000).toISOString() },
    { id: 'c2', type: 'job_message', title: 'New message',
      body: 'Your professional sent you a message.',
      data: { type: 'job_message', code: 'EBU-REMOTE' }, code: 'EBU-REMOTE', read: true,
      createdAt: new Date(Date.now() - 3 * 86400000).toISOString() },
  ];
  r.json({ ok: true });
});

app.get('/account', (q, r) => r.render('pages/account', {
  title: 'Your account', desc: '', active: 'account',
}));
/* The public shop, as app.js's route: a GUEST unless ?signedin=1 (the stub
   has no session to read, so the query stands in for the cjwt cookie). */
/* And indexed for a guest, with each product at its own address, exactly as
   app.js builds it (utils/storeSeo.js), from the stub's own products. */
const storeSeo = require('../utils/storeSeo');
storeSeo._setSource(async () => PRODUCTS);
const STUB_ORIGIN = 'http://localhost:' + (process.env.PORT || 4601);
const stubStore = (q, r, page) => {
  const guest = q.query.signedin !== '1';
  r.render('pages/account', Object.assign({ active: 'shop', mode: 'personal', noindex: !guest, guest }, page, { seo: guest ? page.seo : null }));
};
app.get(require('../utils/siteConfig').LINKS.shop, async (q, r) => {
  storeSeo._resetCache();
  stubStore(q, r, storeSeo.storeLocals(await storeSeo.listedProducts(), STUB_ORIGIN));
});
app.get(require('../utils/siteConfig').LINKS.shop + '/:slug', async (q, r) => {
  storeSeo._resetCache();
  const p = (await storeSeo.listedProducts()).find((x) => x.slug === q.params.slug);
  if (!p) return r.status(404).send('Not found');
  stubStore(q, r, storeSeo.productLocals(p, STUB_ORIGIN));
});
app.get('/sitemap-store.xml', async (q, r) => {
  storeSeo._resetCache();
  r.type('text/plain').send((await storeSeo.listedProducts()).map((p) => storeSeo.productPath(p.slug)).join('\n'));
});
// The public tracker. Locals mirror app.js's /track route — a stub that renders
// with different locals is measuring a page that does not exist in production.
app.get('/track', (q, r) => r.render('pages/track', {
  title: 'Track Your Booking', desc: '', active: '', mode: 'personal',
}));
/* The four auth pages. Locals mirror app.js's clientPage() exactly — a stub
   that renders with different locals is measuring a page that does not exist
   in production, which is how a missing `googleEnabled` would hide the Google
   button here and ship it live. */
const authPage = (view, title, desc, active) => (q, r) => r.render(view, {
  title, desc, active, mode: 'personal', noindex: true,
  googleEnabled: q.query.google !== '0',
});
app.get('/login', authPage('pages/login', 'Sign in | EBUTECH',
  'Sign in to your EBUTECH account.', 'login'));
app.get('/create-account', authPage('pages/create-account', 'Create your account | EBUTECH',
  'Create an EBUTECH account to book verified professionals and track your jobs.', 'create-account'));
app.get('/forgot-password', authPage('pages/forgot-password', 'Reset your password | EBUTECH',
  'Reset your EBUTECH password.', 'login'));
app.get('/verify-email', authPage('pages/verify-email', 'Verify your email | EBUTECH',
  'Confirm your EBUTECH email address.', 'login'));

const PORT = Number(process.env.PORT) || 4601;   // PORT lets a second copy run beside the first

app.listen(PORT, () => console.log('stub on ' + PORT));
