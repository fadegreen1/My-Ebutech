// Serves the REAL admin dashboard against a stub API, so it can be booted in a
// browser. Any undefined global, TDZ error or bad selector shows up as a
// console error instead of an infinite "Loading dashboard…".
const express = require('express');
const path = require('path');
const ROOT = require('path').resolve(__dirname, '..');
const app = express();
app.use(express.json());
app.use(express.static(path.join(ROOT, 'public')));

const CAT_WEB = '507f1f77bcf86cd799439011';
const CAT_ELEC = '507f1f77bcf86cd799439012';

const ok = (data, extra) => Object.assign({ status: 'success', data }, extra || {});

app.get('/api/admin/auth/me', (q, r) => r.json(ok({ admin: { name: 'Ada', email: 'a@b.c', role: 'admin' } })));
// Held in memory so a profession added through the admin screen is really
// there on the next read — the whole point of the chain being checked.
let PROFESSIONS = [
  { _id: 'p1', name: 'Electrical Engineer', categories: [CAT_ELEC], showOnApplication: true, isActive: true },
  { _id: 'p2', name: 'Solar Engineer', categories: [CAT_ELEC], showOnApplication: true, isActive: true },
  { _id: 'p3', name: 'Frontend Developer', categories: [CAT_WEB], showOnApplication: true, isActive: true },
  { _id: 'p4', name: 'Backend Developer', categories: [CAT_WEB], showOnApplication: false, isActive: true },
];
let nextProf = 5;

app.get('/api/admin/professions', (q, r) => r.json(ok(PROFESSIONS)));
app.post('/api/admin/professions', (q, r) => {
  const p = Object.assign({ _id: 'p' + (nextProf++), showOnApplication: true, isActive: true }, q.body);
  PROFESSIONS.push(p);
  r.status(201).json(ok(p));
});
app.patch('/api/admin/professions/:id', (q, r) => {
  const p = PROFESSIONS.find(x => x._id === q.params.id);
  if (!p) return r.status(404).json({ message: 'Not found' });
  Object.assign(p, q.body);
  r.json(ok(p));
});
app.delete('/api/admin/professions/:id', (q, r) => {
  PROFESSIONS = PROFESSIONS.filter(x => x._id !== q.params.id);
  r.json(ok({}));
});
// The public list the application form reads — same filters as the real one.
app.get('/api/professions', (q, r) => {
  let rows = PROFESSIONS.filter(p => p.isActive !== false);
  if (q.query.forApplication === '1') rows = rows.filter(p => p.showOnApplication !== false);
  if (q.query.category) rows = rows.filter(p => (p.categories || []).includes(q.query.category));
  r.json(ok(rows));
});
app.get('/api/admin/services/tree', (q, r) => r.json(ok([
  { _id: CAT_WEB, name: 'Web Development', segments: [], deliveryMode: 'remote', isActive: true,
    services: [{ _id: 's1', name: 'Website build', deliveryMode: 'inherit', isActive: true }] },
  { _id: CAT_ELEC, name: 'Electrical Services', segments: [], deliveryMode: 'onsite', isActive: true,
    services: [{ _id: 's2', name: 'Fan repairs', deliveryMode: 'inherit', isActive: true }] },
])));
app.get('/api/admin/stats', (q, r) => r.json(ok({ pending: 1, inProgress: 2, completed: 3, cancelled: 0, total: 6 })));
app.get('/api/admin/workers', (q, r) => r.json(ok([
  { _id: 'w1', fullName: 'Chidi Obi', profession: 'Electrical Engineer', professions: ['Solar Engineer'],
    state: 'Imo', phone: '2348010000000', email: 'c@e.com', verificationCode: 'EBU-VC-1', isActive: true,
    isAvailable: false, availabilityChangedAt: new Date(Date.now() - 3 * 3600000).toISOString() },
  { _id: 'w2', fullName: 'Ngozi Eze', profession: 'Frontend Developer', professions: [],
    state: 'Lagos', phone: '2348020000000', email: 'n@e.com', verificationCode: 'EBU-VC-2', isActive: true },
], { total: 2, page: 1, pages: 1 })));
app.get('/api/admin/applications', (q, r) => r.json(ok([], { total: 0, page: 1, pages: 1 })));

/* ── THE EBUPAY DESK ────────────────────────────────────────────────────────
 * The wallet a support conversation is about, its ledger, and the refund.
 *
 * The ledger fixture carries the three rows that decide what the screen
 * OFFERS: a posted payment (refundable), a posted payment that has already
 * been refunded (offers nothing and says "refunded"), and a refused one
 * (offers nothing, because refunding a payment that never moved money would
 * mint money out of a failure). A fixture of one happy row would leave the
 * whole of that logic unrendered. */
const WALLET_ROWS = [
  { clientId: 'c1', name: 'Ada Okafor', email: 'ada@example.com', phone: '08030000000',
    balance: 24500, lifetimeFunded: 40000, lifetimeSpent: 15500, status: 'active', hasWallet: true },
  { clientId: 'c2', name: 'Uche Nwosu', email: 'uche@example.com', phone: '08031111111',
    balance: 5000, lifetimeFunded: 5000, lifetimeSpent: 0, status: 'active', hasWallet: true },
];
const WALLET_LEDGER = [
  { id: 'l1', kind: 'payment', amount: -15500, balanceAfter: 24500, status: 'posted',
    reference: 'JOB:EBU-BILL01', gatewayReference: null, jobCode: 'EBU-BILL01',
    channel: 'ebupay', note: 'Payment for Deep clean', failureReason: null, reason: null,
    actorAdmin: null, at: '2026-08-30T10:12:00.000Z', createdAt: '2026-08-30T10:12:00.000Z' },
  { id: 'l2', kind: 'payment', amount: -9000, balanceAfter: 31000, status: 'posted',
    reference: 'JOB:EBU-DONE01', gatewayReference: null, jobCode: 'EBU-DONE01',
    channel: 'ebupay', note: 'Payment for Rewiring', failureReason: null, reason: null,
    actorAdmin: null, at: '2026-08-29T09:00:00.000Z', createdAt: '2026-08-29T09:00:00.000Z' },
  { id: 'l3', kind: 'refund', amount: 9000, balanceAfter: 40000, status: 'posted',
    reference: 'RFD:JOB:EBU-DONE01', gatewayReference: null, jobCode: 'EBU-DONE01',
    channel: 'ebupay', note: 'Refunded to your EBUPAY balance', failureReason: null,
    reason: 'Work was not completed as agreed', actorAdmin: 'Ada',
    at: '2026-08-29T14:00:00.000Z', createdAt: '2026-08-29T14:00:00.000Z' },
  { id: 'l4', kind: 'payment', amount: -52000, balanceAfter: null, status: 'failed',
    reference: 'JOB:EBU-RATE01:failed', gatewayReference: null, jobCode: 'EBU-RATE01',
    channel: 'ebupay', note: 'Payment for Rewiring', failureReason: 'insufficient_funds',
    reason: null, actorAdmin: null,
    at: '2026-09-01T09:20:00.000Z', createdAt: '2026-09-01T09:20:00.000Z' },
];
/* Declared BEFORE the handler that closes over it. `let` after the route would
   still work — handlers run long after the module finishes — but a reader
   should not have to reason about that to be sure. */
let DRIFT = 0;
app.get('/api/admin/wallets', (q, r) => {
  const term = String(q.query.q || '').trim().toLowerCase();
  const rows = term
    ? WALLET_ROWS.filter((w) => (w.name + ' ' + w.email).toLowerCase().indexOf(term) !== -1)
    : WALLET_ROWS;
  r.json(ok(rows));
});
app.get('/api/admin/wallets/:clientId', (q, r) => {
  const client = WALLET_ROWS.filter((w) => w.clientId === q.params.clientId)[0];
  if (!client) return r.status(404).json({ status: 'fail', message: 'No such client.' });
  return r.json(ok({
    client,
    entries: WALLET_LEDGER,
    /* The cache against the ledger, on the screen a person is looking at. It
       agrees here; `/__wallet/drift` is what makes it disagree, so the red
       "do not act on this" state can be rendered and checked. */
    reconciliation: {
      cached: client.balance, derived: client.balance + DRIFT,
      drift: -DRIFT, agrees: DRIFT === 0,
    },
  }));
});
app.all('/__wallet/drift', (q, r) => { DRIFT = 500; r.json({ ok: true }); });
app.post('/api/admin/wallets/:clientId/refund', (q, r) => {
  const ref = String((q.body && q.body.reference) || '');
  if (WALLET_LEDGER.some((e) => e.reference === 'RFD:' + ref)) {
    return r.json({ status: 'success', alreadyRefunded: true,
      message: 'This payment has already been refunded. No further money has moved.' });
  }
  return r.json({ status: 'success', message: "Refunded to the client's EBUPAY balance." });
});
app.get('/api/admin/testimonials', (q, r) => r.json(ok([], { total: 0, page: 1, pages: 1 })));
app.get('/api/admin/contact', (q, r) => r.json(ok([
  { _id: 'r1', name: 'Uche', email: 'u@e.com', phone: '2348030000000', status: 'pending',
    serviceCategory: { id: CAT_WEB, name: 'Web Development' }, specificService: { name: 'Website build' },
    isRemote: true, address: null, state: 'Imo', message: 'Five page site', createdAt: new Date().toISOString(),
    trackingCode: 'EBU-AAA111', stage: 'requested' },
], { total: 1, page: 1, pages: 1 })));
/* ── THE SHOP ──────────────────────────────────────────────────────────────
   The draft a fresh deploy seeds (switched off, no price), and one paid order
   waiting to be packed, so the tab draws both of its states. */
const SHOP_SETTINGS = { checkoutOpen: false, changedBy: null, changedAt: null };
const SHOP_PRODUCTS = [{
  id: 'p1', _id: 'p1', slug: 'ebutech-solar-tank', name: 'EBUTECH Solar Tank', tagline: 'Portable 5-in-1 solar generator',
  description: '', highlights: [], specs: [], images: [], priceNaira: 0, compareAtNaira: null,
  deliveryFeeNaira: 0, deliveryNote: '', warranty: '', maxPerOrder: 5, stock: null, active: false, sortOrder: 0,
  availability: { state: 'in_stock' },
}];
const SHOP_ORDERS = [{
  number: 'EBS-7QK2MD', status: 'paid', createdAt: '2026-10-12T09:02:00Z',
  items: [{ productId: 'p1', name: 'EBUTECH Solar Tank', qty: 1, unitNaira: 450000, lineNaira: 450000 }],
  subtotalNaira: 450000, deliveryNaira: 5000, totalNaira: 455000,
  delivery: { name: 'Ada Okafor', phone: '08012345678', address: '23 Mbaise Road, New Owerri', state: 'Imo', notes: 'Blue gate' },
  payment: { status: 'paid', channel: 'card', paidAt: '2026-10-12T09:14:00Z' },
  client: { name: 'Ada Okafor', email: 'ada@example.com', phone: '08012345678' },
  history: [
    { status: 'pending_payment', at: '2026-10-12T09:02:00Z', note: 'Order placed', by: 'client' },
    { status: 'paid', at: '2026-10-12T09:14:00Z', note: 'Paid', by: 'system' },
  ],
  needsAttention: null,
}];
app.get('/api/admin/shop/settings', (q, r) => r.json(ok(SHOP_SETTINGS)));
app.patch('/api/admin/shop/settings', (q, r) => {
  SHOP_SETTINGS.checkoutOpen = !!(q.body && q.body.checkoutOpen === true);
  SHOP_SETTINGS.changedBy = 'a@b.c'; SHOP_SETTINGS.changedAt = new Date().toISOString();
  r.json(ok(SHOP_SETTINGS));
});
app.get('/api/admin/shop/products', (q, r) => r.json(ok(SHOP_PRODUCTS)));
app.patch('/api/admin/shop/products/:id', (q, r) => {
  const p = SHOP_PRODUCTS.find((x) => x.id === q.params.id);
  if (!p) return r.status(404).json({ status: 'fail', message: 'No such product.' });
  if (q.body.active === true && !(Number(q.body.priceNaira || p.priceNaira) > 0)) {
    return r.status(400).json({ status: 'fail', message: 'Set a price before putting this product on sale.' });
  }
  Object.assign(p, q.body);
  r.json(ok(p));
});
app.get('/api/admin/shop/orders', (q, r) => r.json(ok(SHOP_ORDERS.filter((o) => !q.query.status || o.status === q.query.status))));
app.patch('/api/admin/shop/orders/:number', (q, r) => {
  const o = SHOP_ORDERS.find((x) => x.number === q.params.number);
  if (!o) return r.status(404).json({ status: 'fail', message: 'No such order.' });
  o.history.push({ status: q.body.status, at: new Date().toISOString(), note: q.body.note || '', by: 'a@b.c' });
  o.status = q.body.status;
  r.json(ok(o));
});

/* ── PAYMENTS REVIEW (controllers/adminPaymentsController.js) ─────────────
   The shapes adminView and health send, so the tab can be drawn. */
const PAY_ROWS = [
  { id: 'p1', reference: 'EBUT-K7M2QPA3XC9D', source: 'transfer', channel: 'bank_transfer', purpose: 'order', target: 'EBS-WAITPY',
    client: 'c1', status: 'review_required', expectedNaira: 98000, receivedNaira: 103000, receivedCurrency: 'NGN',
    appliedNaira: 98000, walletNaira: 0, heldNaira: 5000, refundedNaira: 0, providerTransactionId: '4412093', providerReference: null,
    providerStatus: 'success', account: { bank: 'Wema Bank', accountNumber: '******5678' }, expiresAt: '2026-10-13T08:30:00Z',
    review: { code: 'OVERPAID', reason: 'OVERPAID: asked ₦98,000, received ₦103,000, bill ₦98,000', openedAt: '2026-10-13T08:10:00Z' },
    refund: null, notice: null, error: null, reconcile: { attempts: 2 },
    history: [{ from: '', to: 'initiating', at: '2026-10-13T08:00:00Z', by: 'client', note: '' },
      { from: 'initiating', to: 'pending', at: '2026-10-13T08:00:02Z', by: 'system', note: 'account issued' },
      { from: 'pending', to: 'review_required', at: '2026-10-13T08:10:00Z', by: 'webhook', note: 'OVERPAID' }],
    createdAt: '2026-10-13T08:00:00Z', updatedAt: '2026-10-13T08:10:00Z' },
  { id: 'p2', reference: 'EBUX-B3T9WQ2HJK7N', source: 'card_webhook', channel: 'card', purpose: 'job', target: 'EBU-BILL01',
    client: null, status: 'review_required', expectedNaira: 25000, receivedNaira: 25000, receivedCurrency: 'NGN',
    appliedNaira: 0, walletNaira: 0, heldNaira: 25000, refundedNaira: 0, providerTransactionId: '4412110', providerReference: 'EBU-BILL01-LQ2',
    providerStatus: 'success', account: null, expiresAt: null,
    review: { code: 'PAID_ELSEWHERE', reason: 'Booking EBU-BILL01 was already paid', openedAt: '2026-10-13T09:00:00Z' },
    refund: null, notice: null, error: null, reconcile: null,
    history: [{ from: '', to: 'review_required', at: '2026-10-13T09:00:00Z', by: 'webhook', note: 'PAID_ELSEWHERE' }],
    createdAt: '2026-10-13T09:00:00Z', updatedAt: '2026-10-13T09:00:00Z' },
];
app.get('/api/admin/payments/health', (q, r) => r.json(ok({
  transactions: 'working', transferChannel: 'off', ebupayAccess: '1 address', surplusPolicy: 'review',
  needsReview: PAY_ROWS.filter((x) => x.status === 'review_required').length, refundsPending: 0,
  stuckStarting: 0, webhookEventsFailed: 0, webhookEventsDead: 0, lastSweep: { at: '2026-10-13T09:05:00Z' },
})));
app.get('/api/admin/payments/attempts', (q, r) => {
  const st = String(q.query.status || 'attention');
  const rows = PAY_ROWS.filter((x) => (st === 'attention' ? ['review_required', 'refund_pending'].includes(x.status) : x.status === st));
  r.json(ok({ attempts: rows }));
});
app.get('/api/admin/payments/attempts/:ref', (q, r) => {
  const a = PAY_ROWS.find((x) => x.reference === q.params.ref);
  return a ? r.json(ok({ attempt: a })) : r.status(404).json({ status: 'fail', message: 'No payment with that reference.' });
});

app.all(/^\/api\/.*/, (q, r) => r.json(ok([], { total: 0, page: 1, pages: 1 })));

app.get('/admin/dashboard', (q, r) => r.sendFile(path.join(ROOT, 'public', 'admin-dashboard.html')));
app.listen(4603, () => console.log('admin stub on 4603'));
