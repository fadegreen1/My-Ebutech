// scripts/support-stub.js
// EBUTECH Support for the stub servers: the customer API (account-stub for
// clients, worker-stub for workers), the public Help Center API, and the
// admin inbox API (admin-stub), in memory, so the screens can be rendered and
// driven without a database.
//
// The ANSWERS are the real ones: the seeded help articles, the real search
// (utils/supportKnowledge.searchArticles), the real "this needs a person" gate
// and the real redaction. Only storage and the AI engines are faked. The
// database-backed behaviour is proved by scripts/check-support.js.
//
// Knobs: POST /__support/reset (back to the demo), POST /__support/empty (no
// conversations), POST /__support/away (out of hours), POST /__support/in.

'use strict';

const path = require('path');
const ROOT = path.join(__dirname, '..');
const K = require(path.join(ROOT, 'utils/supportKnowledge'));
const { redact } = require(path.join(ROOT, 'utils/supportRedact'));
const SEED = require(path.join(ROOT, 'utils/supportArticlesSeed'));

const ASSISTANT = 'EBUTECH Assistant';
let AWAY = false;
let seq = 0;
const id = () => `65f0000000000000000${String((seq += 1)).padStart(5, '0')}`;
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();

function hoursNow() {
  return AWAY
    ? { open: false, line: "We're away now. We reply from 8am tomorrow.", window: '8am to 8pm' }
    : { open: true, line: 'We usually reply within an hour.', window: '8am to 8pm' };
}

let DB;
function demo() {
  seq = 0;
  DB = { convs: [], msgs: [], notes: [] };
  // A client: an order conversation the team answered, and one resolved.
  const c1 = { id: id(), kind: 'client', name: 'Ada Okafor', topic: 'shop', context: { kind: 'order', ref: 'EBS-7QK2MD' },
    status: 'open', handler: 'agent', assignedName: 'Tola Bakare', priority: 'high', escalation: { reason: 'payment_problem', at: ago(50) },
    customerUnread: 1, agentUnread: 0, createdAt: ago(55), rating: null };
  DB.convs.push(c1);
  DB.msgs.push(
    { id: id(), conv: c1.id, from: 'customer', body: 'I paid for my order but it still says waiting for payment', createdAt: ago(55) },
    { id: id(), conv: c1.id, from: 'ai', name: ASSISTANT, body: "I've passed this to our team. A team member will reply here. We usually reply within an hour.", createdAt: ago(54) },
    { id: id(), conv: c1.id, from: 'agent', name: 'Tola', body: 'Hi Ada, Tola here. Your payment reached us and the order now shows as paid. It ships tomorrow.', createdAt: ago(20) },
  );
  const c2 = { id: id(), kind: 'client', name: 'Ada Okafor', topic: 'payment', context: null, status: 'resolved', handler: 'ai',
    priority: 'normal', customerUnread: 0, agentUnread: 0, createdAt: ago(60 * 26), rating: 5 };
  DB.convs.push(c2);
  DB.msgs.push(
    { id: id(), conv: c2.id, from: 'customer', body: 'How do I add money to EBUPAY?', createdAt: ago(60 * 26) },
    { id: id(), conv: c2.id, from: 'ai', name: ASSISTANT, body: 'Here is the answer.', createdAt: ago(60 * 26 - 1),
      articles: [art('ebupay-add')], actions: ['That helped', 'Ask a team member'] },
    { id: id(), conv: c2.id, from: 'customer', body: 'That helped', createdAt: ago(60 * 26 - 2) },
    { id: id(), conv: c2.id, from: 'ai', name: ASSISTANT, body: 'Glad that helped, Ada. Anything else, just ask here.', createdAt: ago(60 * 26 - 2) },
  );
  // A worker: one waiting for a person.
  const w1 = { id: id(), kind: 'worker', name: 'Chidi Obi', topic: 'earnings', context: null, status: 'open', handler: 'queue',
    priority: 'normal', escalation: { reason: 'asked_for_person', at: ago(12) }, customerUnread: 0, agentUnread: 2, createdAt: ago(14) };
  DB.convs.push(w1);
  DB.msgs.push(
    { id: id(), conv: w1.id, from: 'customer', body: 'When do I get paid for last week?', createdAt: ago(14) },
    { id: id(), conv: w1.id, from: 'ai', name: ASSISTANT, body: 'Here is the answer.', createdAt: ago(14), articles: [art('w-payout-when')], actions: ['That helped', 'Ask a team member'] },
    { id: id(), conv: w1.id, from: 'customer', body: 'Ask a team member', createdAt: ago(12) },
    { id: id(), conv: w1.id, from: 'ai', name: ASSISTANT, body: "I've passed this to our team. A team member will reply here. We usually reply within an hour.", createdAt: ago(12) },
  );
  // More for the admin queue.
  const c3 = { id: id(), kind: 'client', name: 'Bola Ade', topic: 'safety', context: { kind: 'booking', ref: 'EBU-DOOR01' }, status: 'open', handler: 'queue',
    priority: 'urgent', escalation: { reason: 'fraud', at: ago(4) }, customerUnread: 0, agentUnread: 1, createdAt: ago(5) };
  DB.convs.push(c3);
  DB.msgs.push(
    { id: id(), conv: c3.id, from: 'customer', body: 'The man at my door asked me to pay into his personal account', createdAt: ago(5) },
    { id: id(), conv: c3.id, from: 'ai', name: ASSISTANT, body: "I've passed this to our team as urgent. A team member will reply here. We usually reply within an hour. If you are in danger now, call the police on 112.", createdAt: ago(4) },
  );
  const c4 = { id: id(), kind: 'client', name: 'Emeka Nwosu', topic: 'other', context: null, status: 'open', handler: 'ai',
    priority: 'normal', customerUnread: 0, agentUnread: 0, createdAt: ago(2) };
  DB.convs.push(c4);
  DB.msgs.push(
    { id: id(), conv: c4.id, from: 'customer', body: 'How long does delivery take?', createdAt: ago(2) },
    { id: id(), conv: c4.id, from: 'ai', name: ASSISTANT, body: 'Here is the answer.', createdAt: ago(2), articles: [art('shop-delivery-time')], actions: ['That helped', 'Ask a team member'] },
  );
  DB.notes.push({ id: id(), conv: c1.id, name: 'Tola Bakare', body: 'Transfer matched in the bank. Marked paid.', createdAt: ago(21) });
}
function art(slug) {
  const a = SEED.find((x) => x.slug === slug);
  return { slug: a.slug, question: a.question, answer: a.answer };
}
demo();

function last(conv) { return DB.msgs.filter((m) => m.conv === conv.id).slice(-1)[0] || {}; }
function convView(c) {
  const l = last(c);
  return {
    id: c.id, topic: c.topic, context: c.context, status: c.status,
    with: c.handler === 'agent' ? 'team' : c.handler === 'queue' ? 'waiting' : 'assistant',
    agentName: c.handler === 'agent' && c.assignedName ? c.assignedName.split(' ')[0] : null,
    typing: !!c.typing, lastMessageAt: l.createdAt || c.createdAt, lastPreview: String(l.body || '').slice(0, 80), lastFrom: l.from || 'customer',
    unread: c.customerUnread || 0, rating: c.rating || null, createdAt: c.createdAt,
  };
}
function msgView(m) {
  return { id: m.id, from: m.from, name: m.name || null, body: m.body, redacted: !!m.redacted, articles: m.articles || [], actions: m.actions || [], createdAt: m.createdAt };
}

/** The FAQ assistant, as the server's built-in engine answers. */
function answer(conv, text, audience) {
  conv.typing = true;
  setTimeout(() => {
    conv.typing = false;
    if (conv.handler !== 'ai') return;
    const gate = K.needsPerson(text);
    const push = (m) => { DB.msgs.push({ id: id(), conv: conv.id, from: 'ai', name: ASSISTANT, createdAt: new Date().toISOString(), ...m }); conv.customerUnread += 1; };
    if (gate) {
      conv.handler = 'queue';
      conv.priority = gate.priority;
      conv.escalation = { reason: gate.reason, at: new Date().toISOString() };
      return push({ body: `I've passed this to our team${gate.priority === 'urgent' ? ' as urgent' : ''}. A team member will reply here. ${hoursNow().line}` });
    }
    if (/^\s*(that helped|thanks?|thank you)\b/i.test(text)) return push({ body: 'Glad that helped. Anything else, just ask here.' });
    const found = K.searchArticles(SEED.filter((a) => a.audience.includes(audience)), text, { limit: 2, min: 3 });
    if (found.length) {
      return push({ body: found.length > 1 ? 'Here is what I found.' : 'Here is the answer.',
        articles: found.map((r) => ({ slug: r.article.slug, question: r.article.question, answer: r.article.answer })), actions: ['That helped', 'Ask a team member'] });
    }
    if (text.trim().split(/\s+/).length <= 3) {
      return push({ body: 'Tell me in a few words what you need help with, or pick one below.',
        actions: audience === 'worker' ? ['When do I get paid?', 'How do I get jobs?', 'Ask a team member'] : ['Where is my order?', 'How do I pay?', 'Ask a team member'] });
    }
    conv.handler = 'queue';
    conv.escalation = { reason: 'no_answer', at: new Date().toISOString() };
    return push({ body: `I couldn't find the answer to that, so I've passed it to our team. A team member will reply here. ${hoursNow().line}` });
  }, 900);
}

/** The customer API under `prefix` for `kind` ('client' | 'worker'). */
function mountCustomer(app, prefix, kind) {
  const mine = (cid) => DB.convs.find((c) => c.id === cid && c.kind === kind);
  const addCustomer = (conv, body, clientMsgId) => {
    const dup = clientMsgId && DB.msgs.find((m) => m.conv === conv.id && m.clientMsgId === clientMsgId);
    if (dup) return dup;
    const clean = redact(body);
    const m = { id: id(), conv: conv.id, from: 'customer', body: clean.text, redacted: clean.redacted, clientMsgId, createdAt: new Date().toISOString() };
    DB.msgs.push(m);
    if (conv.status === 'resolved') { conv.status = 'open'; if (conv.handler === 'agent') conv.handler = 'queue'; }
    conv.agentUnread = (conv.agentUnread || 0) + 1;
    if (conv.handler === 'ai') answer(conv, clean.text, kind);
    return m;
  };
  const bad = (r, code, message) => r.status(code).json({ status: 'fail', message });

  app.get(`${prefix}/conversations`, (q, r) => {
    const rows = DB.convs.filter((c) => c.kind === kind).sort((a, b) => (convView(b).lastMessageAt > convView(a).lastMessageAt ? 1 : -1));
    r.json({ status: 'success', data: { conversations: rows.map(convView), unread: rows.reduce((t, c) => t + (c.customerUnread || 0), 0) } });
  });
  app.post(`${prefix}/conversations`, (q, r) => {
    const body = String((q.body && q.body.body) || '').trim();
    if (!body) return bad(r, 400, 'Write a message first.');
    const want = q.body.context && q.body.context.ref ? { kind: q.body.context.kind, ref: String(q.body.context.ref).toUpperCase() } : null;
    let conv = DB.convs.find((c) => c.kind === kind && c.status === 'open'
      && ((c.context && want && c.context.ref === want.ref) || (!c.context && !want)));
    if (!conv) {
      conv = { id: id(), kind, name: kind === 'worker' ? 'Chidi Obi' : 'Ada Okafor', topic: q.body.topic || (want ? (want.kind === 'order' ? 'shop' : 'booking') : 'other'),
        context: want, status: 'open', handler: 'ai', priority: 'normal', customerUnread: 0, agentUnread: 0, createdAt: new Date().toISOString() };
      DB.convs.push(conv);
    }
    const m = addCustomer(conv, body, q.body.clientMsgId);
    r.status(201).json({ status: 'success', data: { conversation: convView(conv), message: msgView(m) } });
  });
  app.get(`${prefix}/conversations/:id/messages`, (q, r) => {
    const conv = mine(q.params.id);
    if (!conv) return bad(r, 404, 'Conversation not found.');
    const after = q.query.after ? new Date(String(q.query.after)) : null;
    const rows = DB.msgs.filter((m) => m.conv === conv.id && (!after || new Date(m.createdAt) > after));
    r.json({ status: 'success', data: { conversation: convView(conv), messages: rows.map(msgView) } });
  });
  app.post(`${prefix}/conversations/:id/messages`, (q, r) => {
    const conv = mine(q.params.id);
    if (!conv) return bad(r, 404, 'Conversation not found.');
    const body = String((q.body && q.body.body) || '').trim();
    if (!body) return bad(r, 400, 'Write a message first.');
    const m = addCustomer(conv, body, q.body.clientMsgId);
    r.status(201).json({ status: 'success', data: { conversation: convView(conv), message: msgView(m) } });
  });
  app.post(`${prefix}/conversations/:id/read`, (q, r) => {
    const conv = mine(q.params.id);
    if (!conv) return bad(r, 404, 'Conversation not found.');
    conv.customerUnread = 0;
    r.json({ status: 'success' });
  });
  app.post(`${prefix}/conversations/:id/human`, (q, r) => {
    const conv = mine(q.params.id);
    if (!conv) return bad(r, 404, 'Conversation not found.');
    if (conv.handler === 'ai') {
      conv.handler = 'queue';
      conv.escalation = { reason: 'asked_for_person', at: new Date().toISOString() };
      DB.msgs.push({ id: id(), conv: conv.id, from: 'ai', name: ASSISTANT, body: `I've passed this to our team. A team member will reply here. ${hoursNow().line}`, createdAt: new Date().toISOString() });
    }
    r.json({ status: 'success', data: { conversation: convView(conv) } });
  });
  app.post(`${prefix}/conversations/:id/resolve`, (q, r) => {
    const conv = mine(q.params.id);
    if (!conv) return bad(r, 404, 'Conversation not found.');
    conv.status = 'resolved';
    r.json({ status: 'success', data: { conversation: convView(conv) } });
  });
  app.post(`${prefix}/conversations/:id/rate`, (q, r) => {
    const conv = mine(q.params.id);
    if (!conv) return bad(r, 404, 'Conversation not found.');
    conv.rating = Number(q.body && q.body.stars) || null;
    r.json({ status: 'success', data: { conversation: convView(conv) } });
  });
}

/** The public Help Center API and the knobs. */
function mountPublic(app) {
  app.get('/api/support/meta', (q, r) => r.json({ status: 'success', data: { ...hoursNow(), days: 'Monday to Saturday', assistant: 'faq' } }));
  app.get('/api/support/articles', (q, r) => {
    const audience = ['client', 'worker', 'public'].includes(q.query.audience) ? q.query.audience : 'public';
    r.json({ status: 'success', data: SEED.filter((a) => a.audience.includes(audience)).map((a) => ({ slug: a.slug, category: a.category, question: a.question, answer: a.answer, keywords: a.keywords || [] })) });
  });
  app.post('/__support/reset', (q, r) => { demo(); AWAY = false; r.json({ ok: true }); });
  app.post('/__support/empty', (q, r) => { DB = { convs: [], msgs: [], notes: [] }; r.json({ ok: true }); });
  app.post('/__support/away', (q, r) => { AWAY = true; r.json({ ok: true }); });
  app.post('/__support/in', (q, r) => { AWAY = false; r.json({ ok: true }); });
}

/** The admin inbox API, read and write, enough to drive the Support tab. */
function mountAdmin(app, getAdmin) {
  const view = (c) => ({
    id: c.id, customer: { kind: c.kind, name: c.name }, topic: c.topic, context: c.context, status: c.status, handler: c.handler,
    assignedTo: c.assignedTo || null, assignedName: c.assignedName || null, priority: c.priority,
    lastMessageAt: last(c).createdAt || c.createdAt, lastPreview: String(last(c).body || '').slice(0, 80), lastFrom: last(c).from || 'customer',
    unread: c.agentUnread || 0, escalation: c.escalation || null, ai: { turns: 1, provider: 'faq' }, rating: c.rating || null, createdAt: c.createdAt,
  });
  const ADMIN_ID = '65a000000000000000000001';
  const VIEWS = {
    needs: (c) => c.status === 'open' && c.handler === 'queue',
    mine: (c) => c.status === 'open' && c.assignedTo === ADMIN_ID,
    unassigned: (c) => c.status === 'open' && !c.assignedTo && c.handler !== 'ai',
    ai: (c) => c.status === 'open' && c.handler === 'ai',
    resolved: (c) => c.status === 'resolved',
  };
  const PR = { urgent: 2, high: 1, normal: 0 };
  app.get('/api/admin/support/stats', (q, r) => r.json({ status: 'success', data: {
    needs: DB.convs.filter(VIEWS.needs).length, mine: DB.convs.filter(VIEWS.mine).length, unassigned: DB.convs.filter(VIEWS.unassigned).length,
    ai: DB.convs.filter(VIEWS.ai).length, urgent: DB.convs.filter((c) => c.status === 'open' && c.priority === 'urgent' && c.handler !== 'ai').length,
    assistant: 'faq', hours: { open: !AWAY, window: '8am to 8pm' } } }));
  app.get('/api/admin/support/agents', (q, r) => r.json({ status: 'success', data: { me: ADMIN_ID, agents: [
    { id: ADMIN_ID, name: 'EBUTECH Admin', role: 'admin' }, { id: '65a000000000000000000002', name: 'Tola Bakare', role: 'support' }] } }));
  app.get('/api/admin/support/conversations', (q, r) => {
    const v = VIEWS[q.query.view] ? q.query.view : 'needs';
    const term = String(q.query.q || '').toLowerCase();
    let rows = DB.convs.filter(VIEWS[v]).filter((c) => !term || `${c.name} ${(c.context || {}).ref || ''}`.toLowerCase().includes(term));
    rows = rows.sort((a, b) => (v === 'needs' ? (PR[b.priority] - PR[a.priority]) || (view(a).lastMessageAt > view(b).lastMessageAt ? 1 : -1)
      : (view(b).lastMessageAt > view(a).lastMessageAt ? 1 : -1)));
    r.json({ status: 'success', data: { view: v, conversations: rows.map(view) } });
  });
  app.get('/api/admin/support/conversations/:id', (q, r) => {
    const c = DB.convs.find((x) => x.id === q.params.id);
    if (!c) return r.status(404).json({ status: 'fail', message: 'Conversation not found.' });
    c.agentUnread = 0;
    const admin = getAdmin();
    const full = admin.role === 'admin';
    r.json({ status: 'success', data: {
      conversation: view(c),
      messages: DB.msgs.filter((m) => m.conv === c.id).map((m) => ({ ...msgView(m), via: m.from === 'ai' ? 'faq' : null })),
      notes: DB.notes.filter((n) => n.conv === c.id).map((n) => ({ id: n.id, name: n.name, body: n.body, createdAt: n.createdAt })),
      audit: [{ action: 'escalated', actor: ASSISTANT, detail: c.escalation ? c.escalation.reason : null, at: c.createdAt }],
      context: {
        customer: c.kind === 'worker'
          ? { kind: 'worker', name: c.name, workerNumber: 'EBW-K7M2QX9A', email: 'chidi@example.com', phone: '0803 111 2222', memberSince: '2026-03-02T09:00:00Z' }
          : { kind: 'client', name: c.name, email: 'ada@example.com', phone: '0801 234 5678', emailVerified: true, memberSince: '2026-03-10T09:00:00Z', ...(full ? { ebupay: '₦24,500' } : {}) },
        recent: { orders: [{ kind: 'order', ref: 'EBS-7QK2MD', title: 'EBUTECH Solar Panel', status: 'On its way', payment: 'Paid' }],
          bookings: [{ kind: 'booking', ref: 'EBU-DOOR01', title: 'Socket replacement', status: 'At the door', payment: 'Not billed yet' }] },
        linked: c.context ? (c.context.kind === 'order'
          ? { kind: 'order', ref: c.context.ref, title: 'EBUTECH Solar Panel', status: 'On its way', payment: 'Paid' }
          : { kind: 'booking', ref: c.context.ref, title: 'Socket replacement', status: 'At the door', payment: 'Not billed yet' }) : null,
        payments: c.context ? { status: c.context.kind === 'order' ? 'paid' : 'none', amount: c.context.kind === 'order' ? '₦98,000' : null, channel: 'card', paidAt: ago(70), reference: full ? 'EBUS-EBS-7QK2MD-4F2K' : '••••4F2K' } : null,
      },
      role: admin.role,
    } });
  });
  app.post('/api/admin/support/conversations/:id/messages', (q, r) => {
    const c = DB.convs.find((x) => x.id === q.params.id);
    if (!c) return r.status(404).json({ status: 'fail', message: 'Conversation not found.' });
    c.handler = 'agent'; c.status = 'open'; c.assignedTo = c.assignedTo || ADMIN_ID; c.assignedName = c.assignedName || 'EBUTECH Admin';
    c.customerUnread += 1;
    const m = { id: id(), conv: c.id, from: 'agent', name: 'EBUTECH Admin', body: redact(String(q.body.body || '')).text, createdAt: new Date().toISOString() };
    DB.msgs.push(m);
    r.status(201).json({ status: 'success', data: { conversation: view(c), message: msgView(m) } });
  });
  app.post('/api/admin/support/conversations/:id/notes', (q, r) => {
    const n = { id: id(), conv: q.params.id, name: 'EBUTECH Admin', body: String(q.body.body || ''), createdAt: new Date().toISOString() };
    DB.notes.push(n);
    r.status(201).json({ status: 'success', data: { note: n } });
  });
  const act = (fn) => (q, r) => {
    const c = DB.convs.find((x) => x.id === q.params.id);
    if (!c) return r.status(404).json({ status: 'fail', message: 'Conversation not found.' });
    fn(c, q.body || {});
    r.json({ status: 'success', data: { conversation: view(c) } });
  };
  app.post('/api/admin/support/conversations/:id/takeover', act((c) => { c.handler = 'agent'; c.assignedTo = ADMIN_ID; c.assignedName = 'EBUTECH Admin'; }));
  app.post('/api/admin/support/conversations/:id/hand-to-ai', act((c) => { c.handler = 'ai'; c.assignedTo = null; c.assignedName = null; }));
  app.post('/api/admin/support/conversations/:id/assign', act((c, b) => {
    if (!b.admin) { c.assignedTo = null; c.assignedName = null; if (c.handler === 'agent') c.handler = 'queue'; return; }
    c.assignedTo = b.admin; c.assignedName = b.admin === ADMIN_ID ? 'EBUTECH Admin' : 'Tola Bakare'; c.handler = 'agent';
  }));
  app.patch('/api/admin/support/conversations/:id', act((c, b) => {
    if (b.priority) c.priority = b.priority;
    if (b.status === 'resolved') c.status = 'resolved';
    if (b.status === 'open') { c.status = 'open'; if (c.handler === 'agent') c.handler = 'queue'; }
  }));
  let ARTS = SEED.map((a, i) => ({ id: `65b0000000000000000${String(i).padStart(5, '0')}`, ...a, published: true, keywords: a.keywords || [] }));
  app.get('/api/admin/support/articles', (q, r) => r.json({ status: 'success', data: { articles: ARTS } }));
  app.post('/api/admin/support/articles', (q, r) => { const a = { id: id(), ...q.body, keywords: String(q.body.keywords || '').split(',').map((s) => s.trim()).filter(Boolean) }; ARTS.push(a); r.status(201).json({ status: 'success', data: { article: a } }); });
  app.patch('/api/admin/support/articles/:id', (q, r) => { const a = ARTS.find((x) => x.id === q.params.id); Object.assign(a, q.body, { keywords: String(q.body.keywords || '').split(',').map((s) => s.trim()).filter(Boolean) }); r.json({ status: 'success', data: { article: a } }); });
  app.delete('/api/admin/support/articles/:id', (q, r) => { ARTS = ARTS.filter((x) => x.id !== q.params.id); r.json({ status: 'success' }); });
  const TEAM = [{ id: '65a000000000000000000002', name: 'Tola Bakare', email: 'tola@ebutech.example', active: true, lastLogin: ago(60 * 3) }];
  app.get('/api/admin/support/team', (q, r) => r.json({ status: 'success', data: { team: TEAM } }));
  app.post('/api/admin/support/team', (q, r) => { const m = { id: id(), name: q.body.name, email: q.body.email, active: true, lastLogin: null }; TEAM.push(m); r.status(201).json({ status: 'success', data: { member: m } }); });
  app.patch('/api/admin/support/team/:id', (q, r) => { const m = TEAM.find((x) => x.id === q.params.id); if (m) m.active = !!q.body.active; r.json({ status: 'success', data: { member: m } }); });
}

/** The main site's Help Center page, from the seeded answers (account-stub only). */
function mountHelpCenter(app) {
  const site = require(path.join(ROOT, 'utils/siteConfig'));
  app.get('/support', (q, r) => {
    const TOPICS = [['orders', 'Orders and delivery'], ['payments', 'Payments and EBUPAY'],
      ['bookings', 'Bookings and services'], ['account', 'Account and security'], ['safety', 'Safety']];
    const rows = SEED.filter((a) => a.audience.includes('public'));
    r.render('pages/support', {
      title: 'EBUTECH Support: Help Center', desc: '', active: 'support', mode: 'personal',
      topics: TOPICS.map(([key, title]) => ({ key, title, items: rows.filter((a) => a.category === key) })).filter((t) => t.items.length),
      hoursLine: hoursNow().line, chatUrl: site.LINKS.accountSupport, whatsapp: site.SUPPORT.whatsapp,
    });
  });
}

module.exports = { mountCustomer, mountPublic, mountAdmin, mountHelpCenter };
