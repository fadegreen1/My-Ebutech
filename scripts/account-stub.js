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
app.use(express.static(path.join(ROOT, 'public')));

const PHOTO = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96">'
  + '<rect width="96" height="96" fill="#2F7BE8"/></svg>');
// A URL that will never load, to prove a broken photo falls back to initials.
const BROKEN = '/__no-such-photo.jpg';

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

const TREE = [
  { _id: 'cat-web', name: 'Web Development', segments: [], deliveryMode: 'remote', isRemote: true,
    services: [ { _id: 'svc-site', name: 'Website build', deliveryMode: 'inherit', isRemote: true },
                { _id: 'svc-shop', name: 'E-commerce store', deliveryMode: 'inherit', isRemote: true } ] },
  { _id: 'cat-elec', name: 'Electrical Services', segments: [], deliveryMode: 'onsite', isRemote: false,
    services: [ { _id: 'svc-fan', name: 'Fan repairs', deliveryMode: 'inherit', isRemote: false },
                { _id: 'svc-wire', name: 'Full wiring / rewiring', deliveryMode: 'inherit', isRemote: false } ] },
];

app.get('/api/client/auth/me', (q, r) => r.json({ status: 'success', data: { client: CLIENT } }));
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

app.get('/api/client/bookings', (q, r) => r.json({ status: 'success', data: [
  { code: 'EBU-ROAD01', stage: 'en_route', status: 'in-progress', isRemote: false, unreadMessages: 0,
    serviceCategory: 'Electrical Services', service: 'Fan repairs', state: 'Imo',
    address: '23 Mbaise Road', createdAt: '2026-08-25T08:40:00Z', updatedAt: '2026-08-25T09:12:00Z',
    worker: { name: 'Chidi Obi', profession: 'Electrician', phone: '2348019999999' },
    travel: TRAVEL, amount: null, paymentStatus: 'none', rated: false },
  { code: 'EBU-PAST01', stage: 'closed', status: 'completed', isRemote: false, unreadMessages: 0,
    serviceCategory: 'Electrical Services', service: 'Fan repairs', state: 'Imo',
    address: '23 Mbaise Road', createdAt: '2026-06-01T09:00:00Z', updatedAt: '2026-06-01T15:00:00Z',
    worker: { name: 'Chidi Obi', profession: 'Electrician', phone: '2348019999999' },
    amount: 25000, paymentStatus: 'paid', rated: true },
] }));
app.get('/api/services/tree', (q, r) => r.json({ status: 'success', data: TREE }));
app.get('/api/services/active-states', (q, r) => r.json({ status: 'success',
  data: { active: ['Imo', 'Lagos', 'Rivers'], all: ['Abia','Anambra','Enugu','Imo','Lagos','Rivers','Yobe'] } }));
app.get('/api/app-config', (q, r) => r.json({ status: 'success', data: { support: {}, links: {}, features: {} } }));

let LAST_BOOKING = null;
app.post('/api/contact', (q, r) => {
  LAST_BOOKING = q.body;
  r.status(201).json({ status: 'success', data: { trackingCode: 'EBU-NEW999', name: q.body.name } });
});
app.get('/__last', (q, r) => r.json(LAST_BOOKING || {}));
app.get('/api/contact/track/:code', (q, r) => r.json({ status: 'success', data: {
  code: q.params.code,
  stage: q.params.code === 'EBU-ROAD01' ? 'en_route' : 'in_progress',
  status: 'in-progress',
  isRemote: q.params.code !== 'EBU-ONSITE' && q.params.code !== 'EBU-ROAD01',
  serviceCategory: 'Web Development', service: 'Website build', state: 'Imo',
  createdAt: new Date().toISOString(),
  travel: q.params.code === 'EBU-ROAD01' ? TRAVEL : null,
  assignedWorker: { name: 'Chidi Obi', profession: 'Software Developer',
                    phone: '2348019999999', verificationCode: 'EBU-VC-4471',
                    rating: { avg: 4.9, count: 37 }, photoUrl: null },
  payment: null, rateable: false, rated: false } }));

let THREAD = [
  { id: 'm1', from: 'worker', body: 'Morning. I have the brief - two questions before I start: do you have a logo file, and is the domain already registered?', authorName: 'Chidi Obi', createdAt: '2026-08-20T09:12:00Z' },
  { id: 'm2', from: 'client', body: 'Logo is coming today. Domain is ebutechglobal.com, already ours.', authorName: 'Ada Okafor', createdAt: '2026-08-20T09:40:00Z' },
];
app.get('/api/client/bookings/:code/messages', (q, r) => r.json({ status: 'success', data: {
  // EBU-ONSITE is the closed job, so its thread comes back read-only — the
  // same answer the real controller gives for a closed or cancelled stage.
  messages: q.params.code === 'EBU-ONSITE' ? [] : THREAD, unread: 0,
  canSend: q.params.code !== 'EBU-ONSITE',
  worker: { name: 'Chidi Obi', profession: 'Software Developer', phone: '2348019999999',
            photoUrl: PHOTO } } }));
app.post('/api/client/bookings/:code/messages', (q, r) => {
  const m = { id: 'm' + (THREAD.length + 1), from: 'client', body: q.body.body,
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
app.delete('/api/client/notifications/:id', (q, r) => {
  CNOTIFS = CNOTIFS.filter(n => n.id !== q.params.id);
  r.json({ status: 'success', data: {} });
});

app.get('/api/client/conversations', (q, r) => r.json({ status: 'success', data: [
  { id: 'EBU-REMOTE', code: 'EBU-REMOTE', jobId: 'j1', service: 'Website build',
    category: 'Web Development', stage: 'in_progress', isRemote: true,
    counterpart: { name: 'Chidi Obi', profession: 'Frontend Developer', phone: '2348019999999',
                   photoUrl: PHOTO },
    lastMessage: { body: 'Logo is coming today.', from: 'client', createdAt: '2026-08-24T10:00:00Z' },
    unread: 2, canSend: true, updatedAt: '2026-08-24T10:00:00Z' },
  { id: 'EBU-ONSITE', code: 'EBU-ONSITE', jobId: 'j2', service: 'Fan repairs',
    category: 'Electrical Services', stage: 'closed', isRemote: false,
    counterpart: { name: 'Uche Nwosu', profession: 'Electrician', phone: '2348020000000',
                   photoUrl: BROKEN },
    lastMessage: { body: 'All done, thanks.', from: 'worker', createdAt: '2026-08-10T15:00:00Z' },
    unread: 0, canSend: false, updatedAt: '2026-08-10T15:00:00Z' },
] }));

// See the note in worker-stub.js — a run must mean the same thing every time.
app.post('/__reset', (q, r) => {
  THREAD = THREAD.filter(m => m.from === 'worker');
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
// The public tracker. Locals mirror app.js's /track route — a stub that renders
// with different locals is measuring a page that does not exist in production.
app.get('/track', (q, r) => r.render('pages/track', {
  title: 'Track Your Booking', desc: '', active: '', mode: 'personal',
}));
app.listen(4601, () => console.log('stub on 4601'));
