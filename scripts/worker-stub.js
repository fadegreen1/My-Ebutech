const express = require('express');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const app = express();
app.use(express.json());
app.use(express.static(path.join(ROOT, 'public')));

const WORKER = { displayCurrency: 'NGN', id: 'w1', fullName: process.env.STUB_NAME || 'Chidi Obi', workerNumber: 'EBW-0012', profession: 'Software Developer',
  verificationCode: 'EBU-VC-4471', photoUrl: null, rating: { avg: 4.9, count: 37 }, jobsCompleted: 41,
  email: 'chidi@example.com', emailVerified: true,
  notificationPrefs: { newJobs: true, payouts: true, messages: true }, createdAt: '2026-01-01T00:00:00Z' };

let JOBS = [
  { id: 'j-remote', trackingCode: 'EBU-REMOTE', stage: 'assigned', status: 'in-progress',
    isRemote: true, accepted: false, startCodeSent: false, unreadMessages: 2,
    client: { name: 'Ada Okafor', phone: '2348012345678' },
    service: { category: 'Web Development', specific: 'Website build' },
    state: 'Imo', address: null, propertyType: null,
    message: 'Five-page company site with a contact form and a blog.',
    stageTimes: {}, createdAt: '2026-08-20T08:00:00Z' },
  { id: 'j-onsite', trackingCode: 'EBU-ONSITE', stage: 'assigned', status: 'in-progress',
    isRemote: false, accepted: false, unreadMessages: 0,
    client: { name: 'Uche Nwosu', phone: '2348023456789' },
    service: { category: 'Electrical Services', specific: 'Fan repairs' },
    state: 'Imo', address: '23 Mbaise Road, New Owerri', propertyType: 'Duplex',
    message: 'Two ceiling fans not working.',
    stageTimes: {}, createdAt: '2026-08-21T08:00:00Z' },
  /* A job PARKED AT `in_progress`, which nothing in the fixture reached
     before. It is the only stage that renders the price form — the two
     figures, the live total and the button that bills a client — so without
     it every rule for the most consequential screen in the portal was
     unproven and read as dead CSS. */
  { id: 'j-billing', trackingCode: 'EBU-BILL', stage: 'in_progress', status: 'in-progress',
    isRemote: false, accepted: true, arrivalValidated: true, unreadMessages: 0,
    client: { name: 'Ngozi Eze', phone: '2348034567890' },
    service: { category: 'Plumbing', specific: 'Leaking kitchen tap' },
    state: 'Imo', address: '7 Wetheral Road, Owerri', propertyType: 'Bungalow',
    message: 'Kitchen tap dripping and the cupboard underneath is damp.',
    stageTimes: { acceptedAt: '2026-08-22T08:10:00Z', startedAt: '2026-08-22T09:05:00Z' },
    createdAt: '2026-08-22T08:00:00Z' },
  /* A job AT `arrived`, which is the only stage the payment flow opens from —
     the whole point of asking for materials then rather than beforehand is
     that somebody has SEEN the place. Without it the flow's first screen had
     nothing to offer and every rule in it was unproven. */
  { id: 'j-arrived', trackingCode: 'EBU-ARRIV', stage: 'arrived', status: 'in-progress',
    isRemote: false, accepted: true, unreadMessages: 0,
    client: { name: 'Ada Okafor', phone: '2348012345678' },
    service: { category: 'Solar Services', specific: 'Inverter installation' },
    state: 'Imo', address: '14 Okigwe Road, Owerri', propertyType: 'Home / House',
    message: 'Inverter and battery for the whole flat.',
    paymentRequests: [], clientReports: [], priceAdjustment: null, awaitingMaterials: false,
    stageTimes: { acceptedAt: '2026-08-23T08:10:00Z', arrivedAt: '2026-08-23T09:00:00Z' },
    createdAt: '2026-08-23T08:00:00Z' },
];
/** The fixture as written, so /__reset can put each job back where it started
 *  rather than where the last check left it. */
const JOBS_PRISTINE = JSON.parse(JSON.stringify(JOBS));
/* BASE64, not `utf8,` + encodeURIComponent: react-native-web re-encodes an
   SVG data URI written that way (resolveAssetUri), the doubled encoding does
   not decode, and every app render showed an empty circle where the photo
   was. A browser takes either. */
const PHOTO = 'data:image/svg+xml;base64,' + Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96">'
  + '<rect width="96" height="96" fill="#1FA45C"/></svg>').toString('base64');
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


let THREAD = [
  { id: 'm1', from: 'client', body: 'Hello, when can you start? I have the logo ready.', authorName: 'Ada Okafor', createdAt: '2026-08-20T09:00:00Z' },
  { id: 'm2', from: 'client', body: 'Also the domain is ebutechglobal.com.', authorName: 'Ada Okafor', createdAt: '2026-08-20T09:05:00Z' },
  { id: 'm3', from: 'client', body: '', image: chatImage(), authorName: 'Ada Okafor', createdAt: '2026-08-20T09:07:00Z' },
  { id: 'm4', from: 'worker', body: 'Got it, thanks. I can start this afternoon.', authorName: 'Chidi Obi', createdAt: '2026-08-20T09:12:00Z' },
  { id: 'm5', from: 'worker', body: 'Send the brand colours when you can.', authorName: 'Chidi Obi', createdAt: '2026-08-20T09:13:00Z' },
];

let AVAILABLE = true;
let AVAIL_AT = null;
app.patch('/api/worker/me/availability', (q, r) => {
  if (typeof q.body.isAvailable !== 'boolean') return r.status(400).json({ message: 'Send isAvailable as true or false.' });
  if (AVAILABLE !== q.body.isAvailable) { AVAILABLE = q.body.isAvailable; AVAIL_AT = new Date().toISOString(); }
  r.json({ status: 'success', data: { worker: Object.assign({}, WORKER, { isAvailable: AVAILABLE, availabilityChangedAt: AVAIL_AT }) } });
});

/* MONGO-SHAPED JOB IDS, not the readable 'j-remote' the job fixtures use.
 *
 * The notification feed is the one place a job id becomes NAVIGATION, and the
 * routing table validates it as a real ObjectId before it does — a payload is
 * not trusted just because it arrived in a response. A fixture carrying
 * 'j-remote' therefore failed that check and fell through to the fallback,
 * which is precisely the "every notification lands on the job list" behaviour
 * being tested for. The ids here are the shape production sends.
 *
 * THREE TYPES, DELIBERATELY, because they are three different destinations:
 * a job (the jobs screen), a message (the conversation, NOT the job), and a
 * payout (earnings, which carries no job id at all and used to route nowhere).
 */
const NOTIF_JOB_ID = 'a1b2c3d4e5f60718293a4b5c';
let NOTIFS = [
  { id: 'x1', type: 'job_assigned', title: 'New job', body: 'You have been assigned a job.',
    data: { type: 'job_assigned', jobId: NOTIF_JOB_ID }, jobId: NOTIF_JOB_ID, read: false,
    createdAt: new Date(Date.now() - 20 * 60000).toISOString() },
  { id: 'x2', type: 'job_message', title: 'New message', body: 'A client sent you a message about a job.',
    data: { type: 'job_message', jobId: NOTIF_JOB_ID }, jobId: NOTIF_JOB_ID, read: true,
    createdAt: new Date(Date.now() - 26 * 3600000).toISOString() },
  { id: 'x3', type: 'payout_paid', title: 'Payout sent', body: 'A payout has been sent to your account.',
    data: { type: 'payout_paid', payoutId: 'b1b2c3d4e5f60718293a4b5c' }, jobId: null, read: true,
    createdAt: new Date(Date.now() - 3 * 24 * 3600000).toISOString() },
  /* A MALFORMED ID, on purpose. The routing table validates a job id as a real
     ObjectId before it becomes navigation, and this row is what proves it: with
     the check in place it falls back to the plain jobs screen, and with the
     check loosened it would put "../../settings" into the URL. */
  { id: 'x4', type: 'job_cancelled', title: 'Job cancelled', body: 'A job has been cancelled.',
    data: { type: 'job_cancelled', jobId: '../../settings' }, jobId: '../../settings', read: true,
    createdAt: new Date(Date.now() - 5 * 24 * 3600000).toISOString() },
];
/** The notifications as written, so /__reset puts them back rather than
 *  rebuilding a shorter version from memory. Same pattern as JOBS_PRISTINE. */
const NOTIFS_PRISTINE = JSON.parse(JSON.stringify(NOTIFS));
app.get('/api/worker/notifications/unread', (q, r) =>
  r.json({ status: 'success', data: { unread: NOTIFS.filter(n => !n.read).length } }));
app.get('/api/worker/notifications', (q, r) => {
  const unread = NOTIFS.filter(n => !n.read).length;
  const data = NOTIFS.map(n => Object.assign({}, n));
  NOTIFS.forEach(n => { n.read = true; });
  r.json({ status: 'success', results: data.length, unread, data });
});
/* Mark SOME of them read, and answer with what is left.
 *
 * Opening a conversation calls this, so without it every thread opened in the
 * portal fires a 404 that check-chat-worker reports as a failed request — which
 * is how this route came to be here. Same selectors as the real one: ids, a
 * job, or a kind of thing. */
app.post('/api/worker/notifications/read', (q, r) => {
  const b = q.body || {};
  const ids = Array.isArray(b.ids) ? b.ids : [];
  const types = Array.isArray(b.types) ? b.types : [];
  NOTIFS.forEach((n) => {
    if (ids.indexOf(n.id) !== -1) n.read = true;
    if (b.jobId && String(n.jobId) === String(b.jobId)) n.read = true;
    if (types.indexOf(n.type) !== -1) n.read = true;
  });
  r.json({ status: 'success', data: { unread: NOTIFS.filter(n => !n.read).length } });
});
app.delete('/api/worker/notifications/:id', (q, r) => {
  NOTIFS = NOTIFS.filter(n => n.id !== q.params.id);
  r.json({ status: 'success', data: {} });
});

app.get('/api/worker/auth/me', (q, r) => r.json({ status: 'success', data: { worker: Object.assign({}, WORKER, { isAvailable: AVAILABLE, availabilityChangedAt: AVAIL_AT }) } }));
/* WHETHER THIS JOB'S THREAD STILL ACCEPTS MESSAGES.
 *
 * Derived per request rather than written onto each fixture, because the stub
 * MUTATES stages as a check drives a job through its lifecycle — a static
 * `chat: { canSend: true }` would go on saying yes after a check completed the
 * job, which is precisely the case the field exists to catch.
 *
 * Same rule as the server's threadOpen(): shut once closed or cancelled, and
 * four hours after completion. */
const FOUR_HOURS = 4 * 60 * 60 * 1000;
function chatFor(j) {
  const done = j.stageTimes && j.stageTimes.completedAt;
  const shut = ['closed', 'cancelled'].indexOf(j.stage) !== -1
    || (done && Date.now() - new Date(done).getTime() >= FOUR_HOURS);
  return {
    canSend: !shut,
    closesAt: done ? new Date(new Date(done).getTime() + FOUR_HOURS).toISOString() : null,
  };
}
const openReqOf = (j) => {
  const o = (j.paymentRequests || []).filter((x) => x.status === 'pending_admin' || x.status === 'awaiting_payment')[0];
  return o ? { id: o.id, label: o.label, amount: o.amount, status: o.status } : null;
};
const withChat = (j) => Object.assign({}, j, { chat: chatFor(j), openRequest: openReqOf(j) });

app.get('/api/worker/jobs', (q, r) =>
  r.json({ status: 'success', data: JOBS.map(withChat) }));
/* ONE JOB. The portal refetches on the way into #/job/<id> rather than reading
   the list's copy, because that copy can be minutes old and the payment answer
   on that screen has to be current. Without this route the screen still
   rendered — it falls back to the list — but every open fired a 404, which
   check-chat-worker reports as a failed request. Same route the real server
   has at routes/workerRoutes.js. */
app.get('/api/worker/jobs/:id', (q, r) => {
  const j = JOBS.filter((x) => String(x.id) === String(q.params.id))[0];
  if (!j) return r.status(404).json({ status: 'fail', message: 'Job not found.' });
  return r.json({ status: 'success', data: withChat(j) });
});
/* THE PAYOUT ACCOUNT. Missing before, so `#/payout` never got past its
   skeleton — and every rule for the intro block, the account card, the
   confirm-the-name step and the error line came back as dead CSS from
   scripts/check-dead-css.js, which was reporting a screen the fixture could
   not render rather than CSS nobody uses. */
/* THE SHAPE IS `data.payout`, NOT `data`. Read off payoutView() in
   controllers/workerPayoutAccountController.js rather than guessed — the first
   version of this fixture returned the account at `data` and the screen sat on
   its skeleton for ever, which is a fixture that lies rather than a bug. */
const SET_UP = {
  status: 'verified',
  country: 'NG',
  method: 'bank_transfer_ng',
  bankName: 'Guaranty Trust Bank',
  accountLast4: '2515',
  accountName: 'CHIDI OBI',
  holdUntil: null,
  verifiedAt: '2026-02-14T09:12:00Z',
  updatedAt: '2026-02-14T09:12:00Z',
  isSetUp: true,
};
const NOT_SET_UP = {
  status: 'not_started', country: 'NG', method: 'bank_transfer_ng',
  bankName: null, accountLast4: null, accountName: null,
  holdUntil: null, verifiedAt: null, updatedAt: null, isSetUp: false,
};
let PAYOUT = SET_UP;
app.get('/api/worker/payout', (q, r) =>
  r.json({ status: 'success', data: { payout: PAYOUT, paystackReady: true } }));
app.get('/api/worker/payout/banks', (q, r) => r.json({ status: 'success', results: 3, data: [
  { code: '058', name: 'Guaranty Trust Bank' },
  { code: '044', name: 'Access Bank' },
  { code: '057', name: 'Zenith Bank' },
] }));
/* Resolving a number against the bank's own record is the step that stops a
   worker being paid into somebody else's account, so the fixture answers with
   a name to confirm rather than silently succeeding. */
app.post('/api/worker/payout/resolve', (q, r) => r.json({
  status: 'success', data: { accountName: 'CHIDI OBI', matchesYou: true },
}));
app.post('/api/worker/payout', (q, r) => {
  PAYOUT = Object.assign({}, SET_UP, {
    accountLast4: String(q.body.accountNumber || '').slice(-4) || SET_UP.accountLast4,
  });
  r.json({ status: 'success', data: { payout: PAYOUT } });
});
/* Fixture knobs, sticky — a check that sets one must put it back.
   `/__payout/none` is what a worker who has never been paid sees, and the only
   state that renders the "set up where you get paid" prompt; `/__payout/hold`
   is a payout paused, the only state that renders the notice block. */
app.get('/__payout/:state', (q, r) => {
  if (q.params.state === 'none') PAYOUT = NOT_SET_UP;
  else if (q.params.state === 'hold') {
    PAYOUT = Object.assign({}, SET_UP, {
      holdUntil: new Date(Date.now() + 36e5 * 30).toISOString(),
    });
  } else PAYOUT = SET_UP;
  r.json({ ok: true, payout: PAYOUT });
});
app.get('/api/worker/earnings', (q, r) => r.json({ status: 'success', data: { totalUsd: 0, paidJobs: 0, payouts: [] } }));
app.get('/api/app-config', (q, r) => r.json({ status: 'success', data: {
  support: {}, links: {}, features: { support: true },
  // Fixed rates, so a render shows the same converted figures every time.
  currencies: { base: 'USD', asOf: '2026-11-04T09:00:00Z', options: [
    { code: 'NGN', symbol: '₦', name: 'Nigerian naira', rate: 1540 },
    { code: 'USD', symbol: '$', name: 'US dollar', rate: 1 },
  ] },
  /* The platform-fee bands, same shape and same values as app.js serves. The
     price form's live total is dead without them, so a fixture missing them
     would have every check measuring an empty breakdown. */
  pricing: {
    currency: 'NGN',
    platformRates: [
      { from: 500000, rate: 0.012 },
      { from: 100000, rate: 0.02 },
      { from: 0, rate: 0.01 },
    ],
    // The rule the server bills by (1% of the bill, capped), as app.js serves it.
    platformFee: { rate: require('../utils/platformFee').platformRate(),
      capNaira: require('../utils/platformFee').CAP_NAIRA, base: 'subtotal' },
  },
} }));

app.patch('/api/worker/jobs/:id/accept', (q, r) => {
  const j = JOBS.find(x => x.id === q.params.id);
  j.accepted = true;
  if (j.isRemote) j.startCodeSent = true;
  r.json({ status: 'success', data: withChat(j) });
});
app.patch('/api/worker/jobs/:id/on-my-way', (q, r) => {
  const j = JOBS.find(x => x.id === q.params.id);
  if (j.isRemote) return r.status(409).json({ message: 'This job is done remotely. There is nowhere to travel to.' });
  j.stage = 'en_route';
  // Records WHETHER coordinates arrived, never the coordinates themselves —
  // the check reads this to prove the portal actually sent a position, without
  // the stub becoming a place where a coordinate is stored and echoed back.
  SENT_POSITION = !!(q.body && q.body.latitude && q.body.longitude);
  // The derived line the real server would compute. Present either way: a
  // worker with no fix still gets "On the way", which is the honest floor.
  j.travel = SENT_POSITION
    ? { startedAt: new Date().toISOString(), distanceKm: 6.2, etaMinutes: 18,
        source: 'google', updatedAt: new Date().toISOString(), line: 'About 18 min away' }
    : { startedAt: new Date().toISOString(), distanceKm: null, etaMinutes: null,
        source: null, updatedAt: new Date().toISOString(), line: 'On the way' };
  r.json({ status: 'success', data: withChat(j) });
});
let SENT_POSITION = false;
app.get('/__profile/last-upload', (q, r) => r.json({ status: 'success', data: LAST_UPLOAD }));
/* A profile with a photo, or without: GET /__profile/photo/1 or /0. */
app.get('/__profile/photo/:on', (q, r) => {
  const on = q.params.on === '1';
  Object.assign(WORKER, { photoUrl: on ? PHOTO : null, photoThumbUrl: on ? PHOTO : null, photoFullUrl: on ? PHOTO : null });
  LAST_UPLOAD = null;   // and forget the last upload, so a check sees only its own
  r.json({ status: 'success', data: { photo: on } });
});
let LAST_UPLOAD = null;
const photoParse = require('multer')({ storage: require('multer').memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }).single('photo');
app.post('/api/worker/me/photo', photoParse, (q, r) => {
  const f = q.file;
  LAST_UPLOAD = f ? { mimetype: f.mimetype, size: f.size, name: f.originalname, head: f.buffer.toString('base64') } : null;
  Object.assign(WORKER, { photoUrl: PHOTO, photoThumbUrl: PHOTO, photoFullUrl: PHOTO });
  r.json({ status: 'success', data: { worker: Object.assign({}, WORKER) } });
});
app.get('/__sent-position', (q, r) => r.json({ sent: SENT_POSITION }));
/* The real controller computes the fee and the total from the two figures and
   NEVER reads them from the body; the fixture does the same, so a check that
   submits a platform fee proves it is ignored rather than proving nothing. */
app.post('/api/worker/jobs/:id/complete', (q, r) => {
  const j = JOBS.find((x) => x.id === q.params.id);
  if (!j) return r.status(404).json({ status: 'fail', message: 'No such job.' });
  // Billed by the server's own rule (utils/platformFee.js), so a preview that
  // drifts from the server shows up here rather than on a client's bill.
  const body = { ...q.body, serviceFee: q.body.serviceFee != null ? q.body.serviceFee : q.body.amount };
  const priced = require('../utils/platformFee').priceBreakdown(body);
  if (!priced.ok) return r.status(400).json({ status: 'fail', message: priced.message });
  j.stage = 'awaiting_payment';
  j.pricing = priced.pricing;
  j.quotedAmount = j.pricing.total;
  r.json({ status: 'success', message: 'Job complete.', data: j });
});

app.post('/api/worker/jobs/:id/validate', (q, r) => {
  const j = JOBS.find(x => x.id === q.params.id);
  j.stage = 'in_progress'; j.arrivalValidated = true; r.json({ status: 'success', data: withChat(j) });
});
app.get('/api/worker/conversations', (q, r) => r.json({ status: 'success', data: [
  /* Completed, inside the four-hour window — live row, and a countdown in the
     thread. The row agrees with THREAD_STATE.DEFAULT below on purpose. */
  { id: 'j-remote', code: 'EBU-REMOTE', jobId: 'j-remote', service: 'Website build',
    category: 'Web Development', stage: 'completed', isRemote: true,
    counterpart: { name: 'Ada Okafor', phone: '2348012345678', photoUrl: PHOTO },
    lastMessage: { body: 'Also the domain is ebutechglobal.com.', from: 'client', createdAt: '2026-08-24T09:05:00Z' },
    unread: 2, canSend: true, closesAt: new Date(Date.now() + 40 * 60000).toISOString(),
    updatedAt: '2026-08-24T09:05:00Z' },
  { id: 'j-onsite', code: 'EBU-ONSITE', jobId: 'j-onsite', service: 'Fan repairs',
    category: 'Electrical Services', stage: 'closed', isRemote: false,
    counterpart: { name: 'Uche Nwosu', phone: '2348023456789', photoUrl: BROKEN },
    lastMessage: { body: 'Thanks, all working.', from: 'client', createdAt: '2026-08-11T12:00:00Z' },
    unread: 0, canSend: false, updatedAt: '2026-08-11T12:00:00Z' },
  // Completed and still on the books, but the four-hour window has run out.
  // A row shut for a reason its STAGE does not explain — the case an inbox
  // gets wrong by reading `stage` instead of `canSend`.
  { id: 'j-timeup', code: 'EBU-TIMEUP', jobId: 'j-timeup', service: 'Bathroom leak',
    category: 'Plumbing', stage: 'completed', isRemote: false,
    counterpart: { name: 'Musa Bello', phone: '2348030000000', photoUrl: null },
    lastMessage: { body: 'Thank you, all sorted.', from: 'client', createdAt: '2026-08-22T18:00:00Z' },
    unread: 0, canSend: false, closesAt: new Date(Date.now() - 90 * 60000).toISOString(),
    updatedAt: '2026-08-22T18:00:00Z' },
] }));

/* The three states a thread can be in — open on the clock, shut by stage, shut
 * by the four hours running out — which are three different screens. `closesAt`
 * is computed per request: a hardcoded stamp is in the past by tomorrow, and
 * the check would then assert against a countdown that had stopped rendering. */
const THREAD_STATE = {
  'j-onsite': { canSend: false, stage: 'closed', closesAt: null },
  'j-timeup': { canSend: false, stage: 'completed', closesAt: () => Date.now() - 90 * 60000 },
  DEFAULT: { canSend: true, stage: 'completed', closesAt: () => Date.now() + 40 * 60000 },
};

app.get('/api/worker/jobs/:id/messages', (q, r) => {
  const j = JOBS.find(x => x.id === q.params.id);
  if (j) j.unreadMessages = 0;
  const s = THREAD_STATE[q.params.id] || THREAD_STATE.DEFAULT;
  r.json({ status: 'success', data: {
    messages: s.canSend ? THREAD : [], unread: 0,
    canSend: s.canSend,
    stage: s.stage,
    closesAt: typeof s.closesAt === 'function' ? new Date(s.closesAt()).toISOString() : s.closesAt,
    client: s.canSend
      ? { name: 'Ada Okafor', phone: '2348012345678', photoUrl: PHOTO,
        // The profile, on the first page only (jobMessageController.clientProfile).
        ...(q.query.after ? {} : { since: '2025-03-14T10:00:00Z', jobsDone: 7, withYou: 2, state: 'Imo', photoLarge: PHOTO }) }
      : { name: 'Uche Nwosu', phone: '2348023456789', photoUrl: BROKEN },
  } });
});
app.post('/api/worker/jobs/:id/messages', chatPhotoParse, (q, r) => {
  const m = { id: 'm' + (THREAD.length + 1), from: 'worker', body: (q.body && q.body.body) || '', image: q.file ? chatImage() : null, authorName: 'Chidi Obi', createdAt: new Date().toISOString() };
  THREAD.push(m); r.status(201).json({ status: 'success', data: m });
});
// Put the stub back to a known state. The checks call this first, so a run
// measures this build rather than what the previous run left behind.
/* GET as well as POST. The node-side checks POST it; a check driving a real
   browser navigates to it, and a 404 there resets nothing while looking like
   it worked. */
// EBUTECH Support: the worker's conversations and the Help Center, in memory
// (scripts/support-stub.js). The answers are the real search and rules.
const supportStub = require('./support-stub');
supportStub.mountPublic(app);
supportStub.mountCustomer(app, '/api/worker/me/support', 'worker');

/* Change PIN (workerAuthController.pinOptions / sendPinCode / changePin /
   forgotPin). The fixture's current PIN is 1234 and its email code 424242. */
app.patch('/api/worker/me/preferences', (q, r) => {
  const c = q.body && q.body.displayCurrency;
  if (!['NGN', 'USD'].includes(c)) return r.status(400).json({ status: 'fail', message: 'Choose one of the currencies on the list.' });
  WORKER.displayCurrency = c;
  r.json({ status: 'success', data: { worker: WORKER } });
});
app.get('/api/worker/me/pin', (q, r) => r.json({ status: 'success', data: { email: 'a••••••@example.com', canUseEmail: true } }));
app.post('/api/worker/me/pin/code', (q, r) => r.status(202).json({
  status: 'success', message: 'We sent a code to your email.', data: { email: 'a••••••@example.com', expiresInMinutes: 10 } }));
app.post('/api/worker/me/pin', (q, r) => {
  const b = q.body || {};
  if (typeof b.newPin !== 'string' || !/^[A-Za-z0-9]{4,12}$/.test(b.newPin)) {
    return r.status(400).json({ status: 'fail', message: 'Your new PIN must be 4 to 12 letters or numbers.' });
  }
  if (b.method === 'email' ? b.code !== '424242' : b.currentPin !== '1234') {
    return b.method === 'email'
      ? r.status(400).json({ status: 'fail', message: 'That code is not right. Check the email and try again.' })
      : r.status(403).json({ status: 'fail', code: 'PIN_WRONG', message: 'That is not your current PIN.' });
  }
  r.json({ status: 'success', token: 'stub-token', data: { worker: WORKER } });
});
app.post('/api/worker/me/pin/forgot', (q, r) => r.status(201).json({ status: 'success', data: { conversation: {
  id: 'pinreset1', topic: 'account', context: null, status: 'open', with: 'waiting', unread: 1,
  lastPreview: 'A person at EBUTECH will check it is you.', lastMessageAt: new Date().toISOString() } } }));

app.all('/__reset', (q, r) => {
  AVAILABLE = true; AVAIL_AT = null;
  SENT_POSITION = false;
  /* Jobs are mutated in place by the lifecycle routes, so a re-run would start
     from wherever the last one left off — a job already `en_route` has no
     "I'm on my way" button to press.

     RESTORED FROM A SNAPSHOT, not forced to `assigned`. Forcing them was fine
     while every fixture job started there; it is wrong the moment one does
     not. `j-billing` is parked at `in_progress` because that is the only
     stage that renders the price form, and a reset that dragged it back to
     `assigned` would delete the fixture it exists to be. */
  JOBS = JSON.parse(JSON.stringify(JOBS_PRISTINE));
  THREAD = THREAD.filter(m => m.from === 'client');
  /* FROM THE SNAPSHOT, exactly like JOBS above — and this was the bug.
     `__reset` used to write its OWN hardcoded copy of the notifications, two
     rows carrying `jobId: 'j-remote'`, which is the fixture from before the
     routing work. So any check that reset the stub left it holding a stale,
     shorter list, and the NEXT check to walk the notification feed reported
     "no notification row of type payout_paid on screen" and two rows landing
     on the job list. That reads exactly like the routing regression it is
     not, and it cost a real investigation twice. A reset that reconstructs a
     fixture by hand is a second definition of it, and the two drift. */
  NOTIFS = JSON.parse(JSON.stringify(NOTIFS_PRISTINE));
  r.json({ ok: true });
});

/* The sign-in page as well as the dashboard. It was missing, so /worker
   answered "Cannot GET /worker" and every render pass over the portal had a
   hole in it exactly where a worker starts. */
app.get('/worker', (q, r) => r.sendFile(path.join(ROOT, 'public', 'worker-login.html')));
app.get('/worker/dashboard', (q, r) => r.sendFile(path.join(ROOT, 'public', 'worker-dashboard.html')));
/* ── Asking the client for money ─────────────────────────────────────────────
 * The stub answers the shape the real controller answers, including the two
 * fields the flow is built around: `goesToAdminAbove`, so a figure over the
 * band can be exercised, and `sentToClient`, so the final screen's two
 * outcomes are both reachable.
 */
app.get('/api/worker/jobs/:id/payment-purposes', (q, r) => {
  const job = JOBS.filter((j) => j.id === q.params.id)[0];
  if (!job) return r.status(404).json({ status: 'fail', message: 'Job not found.' });
  const BY_STAGE = {
    arrived: ['materials', 'labour'],
    in_progress: ['materials', 'labour', 'extra_work', 'shortfall'],
    paid: ['labour', 'extra_work', 'shortfall'],
  };
  const SPEC = {
    materials: { label: 'Materials and equipment', needsItems: true, blocksWork: true,
      hint: 'What the professional needs to buy before the work can be done.' },
    labour: { label: 'Workmanship', needsItems: false, blocksWork: false,
      hint: "The professional's charge for doing the work." },
    extra_work: { label: 'Extra work agreed on site', needsItems: false, blocksWork: false,
      hint: 'Work beyond what you booked, agreed with you on site.' },
    shortfall: { label: 'Balance not collected', needsItems: false, blocksWork: false, urgent: true,
      hint: 'The remainder of what was agreed for this job.' },
  };
  const live = (job.paymentRequests || []).filter(
    (x) => x.status === 'pending_admin' || x.status === 'awaiting_payment');
  r.json({ status: 'success', data: {
    purposes: (BY_STAGE[job.stage] || []).map((k) => {
      const seen = (job.paymentRequests || []).filter((x) => x.purpose === k).length;
      return Object.assign({ purpose: k, timesRaised: seen,
        // One open request at a time, of any kind (the server's openRequest).
        blocked: live.length > 0,
        reasonRequired: seen > 0 || !SPEC[k].needsItems }, SPEC[k]);
    }),
    alreadyRequested: (job.paymentRequests || []).reduce((t, x) => t + (x.amount || 0), 0),
    goesToAdminAbove: 180000,
    estimate: { typical: 90000, min: 60000, max: 120000 },
    blockedOnMaterials: !!job.awaitingMaterials,
    openRequest: live[0] || null,
    billOpen: ['completed', 'awaiting_payment'].includes(job.stage),
  } });
});

app.post('/api/worker/jobs/:id/payment-requests', (q, r) => {
  const job = JOBS.filter((j) => j.id === q.params.id)[0];
  if (!job) return r.status(404).json({ status: 'fail', message: 'Job not found.' });
  const b = q.body || {};
  if (!b.purpose) return r.status(400).json({ status: 'fail', message: 'What is this payment for?' });
  if (!(Number(b.amount) > 0)) return r.status(400).json({ status: 'fail', message: 'How much is this payment for?' });
  if ((job.paymentRequests || []).some((x) => x.status === 'pending_admin' || x.status === 'awaiting_payment')) {
    return r.status(409).json({ status: 'fail', code: 'request_open', message: 'The client has not paid your last request yet.' });
  }
  if (b.purpose === 'materials' && !(b.items || []).length) {
    return r.status(400).json({ status: 'fail', code: 'items_required',
      message: 'List what you need to buy. The client sees this list.' });
  }
  const over = Number(b.amount) > 180000;
  const LABEL = { materials: 'Materials and equipment', labour: 'Workmanship',
    extra_work: 'Extra work agreed on site', shortfall: 'Balance not collected' };
  job.paymentRequests = job.paymentRequests || [];
  const made = {
    id: 'req-' + (job.paymentRequests.length + 1),
    purpose: b.purpose, label: LABEL[b.purpose] || b.purpose,
    amount: Number(b.amount), reason: b.reason || null, items: b.items || [],
    status: over ? 'pending_admin' : 'awaiting_payment',
    blocksWork: b.purpose === 'materials', urgent: b.purpose === 'shortfall',
    raisedAt: new Date().toISOString(), raisedBy: WORKER.fullName,
  };
  job.paymentRequests.push(made);
  if (made.blocksWork) job.awaitingMaterials = true;
  r.status(201).json({ status: 'success',
    message: over
      ? "That is more than EBUTECH's estimate for this job, so we will check it before asking the "
        + 'client. We will come back to you quickly.'
      : 'Sent to the client. They pay EBUTECH directly. Never collect cash or a transfer '
        + 'yourself.',
    data: Object.assign({}, made, { needsAdmin: over, sentToClient: !over }) });
});

app.post('/api/worker/jobs/:id/payment-requests/:requestId/cancel', (q, r) => {
  const job = JOBS.filter((j) => j.id === q.params.id)[0];
  if (!job) return r.status(404).json({ status: 'fail', message: 'Job not found.' });
  const req = (job.paymentRequests || []).filter((x) => x.id === q.params.requestId)[0];
  if (!req) return r.status(404).json({ status: 'fail', message: 'That request no longer exists.' });
  req.status = 'cancelled';
  job.awaitingMaterials = (job.paymentRequests || []).some(
    (x) => x.blocksWork && (x.status === 'awaiting_payment' || x.status === 'pending_admin'));
  r.json({ status: 'success', data: req });
});

app.post('/api/worker/jobs/:id/adjustment', (q, r) => {
  const job = JOBS.filter((j) => j.id === q.params.id)[0];
  if (!job) return r.status(404).json({ status: 'fail', message: 'Job not found.' });
  const b = q.body || {};
  if (Number(b.amount) > 10000) {
    return r.status(400).json({ status: 'fail', code: 'over_cap',
      message: 'The most you can add is ₦10,000.' });
  }
  if (String(b.reason || '').trim().length < 5) {
    return r.status(400).json({ status: 'fail', code: 'reason_required',
      message: 'Tell the client why. They see this.' });
  }
  job.priceAdjustment = { amount: Number(b.amount), reason: b.reason, status: 'proposed',
    proposedAt: new Date().toISOString(), cap: 10000 };
  r.status(201).json({ status: 'success',
    message: 'Sent to the client. Wait for them to accept before you set off.',
    data: job.priceAdjustment });
});

const PORT = Number(process.env.PORT) || 4602;   // PORT lets a second copy run beside the first

app.listen(PORT, () => console.log('worker stub on ' + PORT));
