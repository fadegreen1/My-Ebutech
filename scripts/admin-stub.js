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
app.get('/api/admin/testimonials', (q, r) => r.json(ok([], { total: 0, page: 1, pages: 1 })));
app.get('/api/admin/contact', (q, r) => r.json(ok([
  { _id: 'r1', name: 'Uche', email: 'u@e.com', phone: '2348030000000', status: 'pending',
    serviceCategory: { id: CAT_WEB, name: 'Web Development' }, specificService: { name: 'Website build' },
    isRemote: true, address: null, state: 'Imo', message: 'Five page site', createdAt: new Date().toISOString(),
    trackingCode: 'EBU-AAA111', stage: 'requested' },
], { total: 1, page: 1, pages: 1 })));
app.all(/^\/api\/.*/, (q, r) => r.json(ok([], { total: 0, page: 1, pages: 1 })));

app.get('/admin/dashboard', (q, r) => r.sendFile(path.join(ROOT, 'public', 'admin-dashboard.html')));
app.listen(4603, () => console.log('admin stub on 4603'));
