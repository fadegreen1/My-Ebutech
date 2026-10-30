#!/usr/bin/env node
/**
 * check-support.js — EBUTECH Support, proved against a real MongoDB.
 *
 * Run:  MONGO_TEST_URI='mongodb://127.0.0.1:27027/ebt_support_check?replicaSet=rs0&directConnection=true' \
 *         node scripts/check-support.js
 *
 * WHAT THIS PROVES
 *   Pure rules (no database):
 *     1. Card numbers, PINs, one-time codes and passwords are removed before
 *        storage; phone numbers, order numbers and "I forgot my PIN" are not.
 *     2. Money, refunds, fraud, safety and "talk to a person" always go to a
 *        person, before any assistant is asked.
 *     3. Search finds the right help answer; the hours line is right on a
 *        weekday, a Saturday night and a Sunday.
 *     4. The seeded answers carry no em dash; the customer controller never
 *        loads SupportNote.
 *   Against the database:
 *     5. Ownership: another client, or a worker, gets 404 on your
 *        conversation; someone else's order attaches nothing.
 *     6. The FAQ assistant answers with the order's REAL status and the
 *        matching article; a refund message goes to a person with high
 *        priority, one team email, and no assistant answer.
 *     7. Takeover: a team reply landing while the assistant is mid-answer
 *        wins; the late assistant answer is discarded.
 *     8. Internal notes never appear in anything a customer can read.
 *     9. Redaction is what is stored; clientMsgId makes a retry idempotent.
 *    10. Payment references are masked for sub-admins and support staff, and
 *        shown to the main admin.
 *    11. A 'support' account is refused every admin route but Support.
 *    12. Audit rows cannot be edited; an article with an em dash is refused.
 *    13. The AI engines: Groq and Claude (both faked) answer through the
 *        scoped tools only; another customer's code comes back null; a reply
 *        promising a refund is replaced with a hand-over; any engine error
 *        falls back to the FAQ assistant.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');

const ROOT = path.resolve(__dirname, '..');
const req = (p) => require(path.join(ROOT, p));
const URI = process.env.MONGO_TEST_URI
  || 'mongodb://127.0.0.1:27027/ebt_support_check?replicaSet=rs0&directConnection=true';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'support-check-secret';

/* ── Quiet, and watch what would be said ───────────────────────────────── */
const logger = req('utils/logger');
const LOG = [];
['info', 'warn', 'debug', 'error', 'http'].forEach((k) => { logger[k] = (m) => LOG.push(`${k.toUpperCase()} ${m}`); });
const email = req('utils/email');
const MAILS = [];
Object.keys(email).forEach((k) => { if (/^send/.test(k)) email[k] = async (x) => { MAILS.push({ ...(x || {}), fn: k }); }; });
const push = req('utils/push');
const PUSHES = [];
push.notifyClient = async (id, m) => { PUSHES.push({ to: String(id), ...m }); return { sent: 0 }; };
push.notifyWorker = async (id, m) => { PUSHES.push({ to: String(id), ...m }); return { sent: 0 }; };

const { redact, MARK } = req('utils/supportRedact');
const K = req('utils/supportKnowledge');
const seed = req('utils/supportArticlesSeed');
const assistant = req('utils/supportAssistant');
const svc = req('utils/supportService');
const ctl = req('controllers/supportController');
const adminCtl = req('controllers/adminSupportController');
const ensureSupport = req('utils/ensureSupport');
const SupportConversation = req('models/SupportConversation');
const SupportMessage = req('models/SupportMessage');
const SupportNote = req('models/SupportNote');
const SupportAudit = req('models/SupportAudit');
const SupportArticle = req('models/SupportArticle');
const Client = req('models/Client');
const Worker = req('models/Worker');
const Admin = req('models/Admin');
const ShopOrder = req('models/ShopOrder');
const ContactInquiry = req('models/ContactInquiry');

let passed = 0; let failed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok    ${name}`); } catch (e) {
    failed += 1;
    console.log(`  FAIL  ${name}\n        ${e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n        ') : e}`);
  }
}
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }
function yes(v, msg) { if (!v) throw new Error(msg); }
function fakeRes() {
  const r = { code: 200, body: null, headers: {} };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.set = (k, v) => { r.headers[k] = v; return r; };
  return r;
}
async function call(fn, reqObj) {
  const res = fakeRes();
  let error = null;
  await fn({ query: {}, params: {}, body: {}, headers: {}, ...reqObj }, res, (e) => { error = e; });
  return error ? { error, code: error.statusCode || 500 } : res;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(40); }
  return null;
}

(async () => {
  console.log('\ncheck-support: EBUTECH Support, rules and database\n');

  /* ═══ 1-4. Pure rules ═════════════════════════════════════════════════ */
  await check('a Luhn-valid card number is removed; a phone number and an order number are not', () => {
    const r = redact('card 4111 1111 1111 1111 and phone 08031234567 order EBS-7QK2MD');
    yes(r.redacted && r.text.includes(MARK) && !r.text.includes('4111'), `card kept: ${r.text}`);
    yes(r.text.includes('08031234567') && r.text.includes('EBS-7QK2MD'), `over-redacted: ${r.text}`);
  });
  await check('a PIN, an OTP and a password are removed; "I forgot my PIN" is left alone', () => {
    for (const s of ['my pin is 4821', 'OTP: 552901', 'cvv 123', 'my password is sunshine22']) {
      const r = redact(s);
      yes(r.redacted && r.text.includes(MARK), `not removed: ${s} -> ${r.text}`);
    }
    const r = redact('I forgot my PIN, please help');
    yes(!r.redacted && r.text === 'I forgot my PIN, please help', `touched: ${r.text}`);
  });
  await check('money, refunds, fraud, safety and asking for a person always go to a person', () => {
    const cases = {
      'I paid but it still shows unpaid': 'payment_problem',
      'I want a refund': 'refund',
      'the man asked me to pay him directly': 'fraud',
      'the worker threatened me': 'safety',
      'can I talk to a person': 'asked_for_person',
      // The chip's own words, old and new: a thread from before the rename
      // still offers 'Talk to a person'.
      'Ask a team member': 'asked_for_person',
      'Talk to a person': 'asked_for_person',
      'I need a team member': 'asked_for_person',
      'I was charged twice': 'payment_problem',
    };
    for (const [t, want] of Object.entries(cases)) eq((K.needsPerson(t) || {}).reason, want, t);
    for (const t of ['where is my order', 'how do I pay', 'how do I add money to EBUPAY']) eq(K.needsPerson(t), null, t);
  });
  await check('search finds the right answer', () => {
    const top = (q) => (K.searchArticles(seed, q)[0] || {}).article;
    eq(top('where is my order').slug, 'shop-track-order', 'order');
    eq(top('how do i pay').slug, 'pay-how', 'pay');
    eq(top('forgot my payment pin').slug, 'ebupay-pin', 'pin');
    eq(top('when do i get paid').slug, 'w-payout-when', 'payout');
  });
  await check('hours: in on a weekday, away on Saturday night and Sunday, with the right promise', () => {
    yes(K.hours(new Date('2026-10-19T10:00:00Z')).open, 'Monday 11am should be open');
    eq(K.hours(new Date('2026-10-17T20:30:00Z')).line, "We're away now. We reply from 8am Monday.", 'Saturday night');
    eq(K.hours(new Date('2026-10-18T10:00:00Z')).line, "We're away now. We reply from 8am tomorrow.", 'Sunday');
  });
  await check('seeded answers have no em dash; the customer controller never loads SupportNote', () => {
    yes(!seed.some((a) => /—/.test(a.question + a.answer)), 'an em dash in a seeded answer');
    const src = fs.readFileSync(path.join(ROOT, 'controllers/supportController.js'), 'utf8').replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, '');
    yes(!/SupportNote/.test(src), 'supportController mentions SupportNote');
    const svcSrc = fs.readFileSync(path.join(ROOT, 'utils/supportService.js'), 'utf8');
    yes(!/require\([^)]*SupportNote/.test(svcSrc), 'supportService loads SupportNote');
  });
  await check('the engine follows the keys: none is FAQ, Groq then Claude, SUPPORT_AI=off wins', () => {
    const save = { a: process.env.ANTHROPIC_API_KEY, g: process.env.GROQ_API_KEY, o: process.env.SUPPORT_AI };
    delete process.env.ANTHROPIC_API_KEY; delete process.env.GROQ_API_KEY; delete process.env.SUPPORT_AI;
    eq(assistant.engine(), 'faq', 'no keys');
    process.env.GROQ_API_KEY = 'g'; eq(assistant.engine(), 'groq', 'groq');
    process.env.ANTHROPIC_API_KEY = 'a'; eq(assistant.engine(), 'claude', 'claude wins');
    process.env.SUPPORT_AI = 'off'; eq(assistant.engine(), 'faq', 'off');
    if (save.a) process.env.ANTHROPIC_API_KEY = save.a; else delete process.env.ANTHROPIC_API_KEY;
    if (save.g) process.env.GROQ_API_KEY = save.g; else delete process.env.GROQ_API_KEY;
    if (save.o) process.env.SUPPORT_AI = save.o; else delete process.env.SUPPORT_AI;
  });

  /* ═══ Database ════════════════════════════════════════════════════════ */
  try {
    await mongoose.connect(URI, { serverSelectionTimeoutMS: 4000 });
  } catch (e) {
    console.log(`\n  SKIP  database checks: cannot reach ${URI.replace(/\/\/[^@]*@/, '//')} (${e.message})`);
    console.log(`\n${passed} passed, ${failed} failed (database checks not run).\n`);
    process.exit(failed ? 1 : 2);
  }
  await Promise.all([SupportConversation, SupportMessage, SupportNote, SupportAudit, SupportArticle, ShopOrder, ContactInquiry, Admin]
    .map((M) => M.deleteMany({})));
  await Client.deleteMany({ email: /@support-check\.test$/ });
  await Worker.collection.deleteMany({ workerNumber: /^EBW-SUPCHK/ });
  await ensureSupport();

  const mkClient = async (em, name) => {
    const _id = new mongoose.Types.ObjectId();
    await Client.collection.insertOne({ _id, email: em, fullName: name, emailVerifiedAt: new Date(), createdAt: new Date() });
    return Client.findById(_id);
  };
  const A = await mkClient('ada@support-check.test', 'Ada Okafor');
  const B = await mkClient('bola@support-check.test', 'Bola Ade');
  const wId = new mongoose.Types.ObjectId();
  await Worker.collection.insertOne({ _id: wId, fullName: 'Chidi Obi', workerNumber: 'EBW-SUPCHK01', email: 'chidi@support-check.test', createdAt: new Date() });
  const W = await Worker.findById(wId);
  const mkOrder = async (c, number, status, tracking) => {
    await ShopOrder.collection.insertOne({
      number, client: c._id, items: [{ product: new mongoose.Types.ObjectId(), slug: 'x1', name: 'EBUTECH X1 (BASIC)', unitNaira: 190000, qty: 1, lineNaira: 190000 }],
      subtotalNaira: 190000, deliveryNaira: 3000, totalNaira: 193000, delivery: {}, status, history: [],
      payment: { status: status === 'pending_payment' ? 'unpaid' : 'paid', reference: 'EBUS-SECRETREF-9921', channel: 'card' },
      trackingNote: tracking || '', createdAt: new Date(), updatedAt: new Date(),
    });
  };
  await mkOrder(A, 'EBS-SUPA01', 'shipped', 'With GIG Logistics, tracking 77201945');
  await mkOrder(B, 'EBS-SUPB01', 'paid');
  await ContactInquiry.collection.insertOne({
    trackingCode: 'EBU-SUPA01', email: A.email, name: A.fullName, phone: '08030000000', stage: 'awaiting_payment', status: 'in-progress',
    specificService: { id: new mongoose.Types.ObjectId(), name: 'Socket replacement' },
    payment: { status: 'paid', amount: 25000, reference: 'EBU-PAYREF-55313', channel: 'card', paidAt: new Date() },
    assignedWorker: { id: W._id, name: 'Chidi Obi' }, stageTimes: {}, isDeleted: false, createdAt: new Date(), updatedAt: new Date(),
  });
  const asA = { client: A }; const asB = { client: B }; const asW = { worker: W };
  const ADMIN = { _id: new mongoose.Types.ObjectId(), name: 'Main Admin', email: 'boss@support-check.test', role: 'admin' };
  const SUB = { _id: new mongoose.Types.ObjectId(), name: 'Tola Sub', email: 'tola@support-check.test', role: 'subadmin' };

  let convA;
  await check('5. a client asks "Where is my order?" about their order: the FAQ assistant answers with its real status', async () => {
    const r = await call(ctl.create, { ...asA, body: { body: 'Where is my order?', context: { kind: 'order', ref: 'EBS-SUPA01' }, clientMsgId: 'm-000001' } });
    eq(r.code, 201, `create: ${r.error && r.error.message}`);
    convA = r.body.data.conversation;
    eq(convA.context && convA.context.ref, 'EBS-SUPA01', 'context attached');
    const ai = await until(() => SupportMessage.findOne({ conversation: convA.id, from: 'ai' }).lean());
    yes(ai, 'no assistant answer');
    yes(/EBS-SUPA01: On its way\./.test(ai.body) && /77201945/.test(ai.body), `answer: ${ai.body}`);
    yes((ai.articles || []).some((a) => a.slug === 'shop-track-order'), 'no matching article');
    eq(ai.via, 'faq', 'engine');
  });
  await check('5. someone else\'s order attaches nothing, and answers the same', async () => {
    const r = await call(ctl.create, { ...asA, body: { body: 'Help with this one', context: { kind: 'order', ref: 'EBS-SUPB01' } } });
    eq(r.code, 201, 'create');
    eq(r.body.data.conversation.context, null, 'context should be dropped');
  });
  await check('5. another client and a worker get 404 on the conversation; their lists do not show it', async () => {
    for (const who of [asB, asW]) {
      eq((await call(ctl.messages, { ...who, params: { id: convA.id } })).code, 404, 'read');
      eq((await call(ctl.send, { ...who, params: { id: convA.id }, body: { body: 'hi' } })).code, 404, 'send');
      const list = await call(ctl.list, who);
      yes(!list.body.data.conversations.some((c) => String(c.id) === String(convA.id)), 'listed to a stranger');
    }
  });

  let refundConv;
  await check('6. "I want a refund" goes to a person: high priority, one team email, no assistant answer', async () => {
    MAILS.length = 0;
    const r = await call(ctl.create, { ...asB, body: { body: 'I want a refund for my order' } });
    refundConv = r.body.data.conversation;
    const conv = await until(async () => { const c = await SupportConversation.findById(refundConv.id).lean(); return c.handler === 'queue' ? c : null; });
    yes(conv, 'not handed to a person');
    eq(conv.priority, 'high', 'priority');
    eq(conv.escalation.reason, 'refund', 'reason');
    const msgs = await SupportMessage.find({ conversation: refundConv.id, from: 'ai' }).lean();
    eq(msgs.length, 1, 'one hand-over message');
    eq(msgs[0].via, 'rules', 'from the gate, not an engine');
    yes(/passed this to our team/.test(msgs[0].body), msgs[0].body);
    await until(async () => MAILS.some((m) => m.fn === 'sendSupportAlertEmail'), 1500);
    eq(MAILS.filter((m) => m.fn === 'sendSupportAlertEmail' && m.reason === 'refund').length, 1, `team emails (log: ${LOG.filter((l) => /upport/.test(l)).join(' | ')})`);
    const alert = MAILS.find((m) => m.fn === 'sendSupportAlertEmail' && m.reason === 'refund');
    yes(!JSON.stringify(alert).includes('refund for my order'), 'the alert email carries the message text');
  });

  await check('7. a team reply during the assistant\'s turn wins; the late assistant answer is discarded', async () => {
    // A fresh thread: the worker's, so no earlier conversation is reused.
    const r = await call(ctl.create, { ...asW, body: { body: 'When do I get paid?' } });
    const id = r.body.data.conversation.id;
    yes(await until(() => SupportMessage.findOne({ conversation: id, from: 'ai' }).lean()), 'first answer missing');
    // A slow assistant: it is asked, and before it answers a person replies.
    const real = assistant.reply;
    let release = null;
    assistant.reply = async (args) => { await new Promise((ok) => { release = ok; }); return real(args); };
    try {
      await call(ctl.send, { ...asW, params: { id }, body: { body: 'How do I change my payout account?' } });
      yes(await until(async () => !!release), 'the assistant was never asked');
      const rep = await call(adminCtl.reply, { admin: SUB, params: { id }, body: { body: 'Hi Chidi, Tola here. Settings, then Payout account.' } });
      eq(rep.code, 201, 'agent reply');
      release();
      await sleep(300);
    } finally {
      assistant.reply = real;
      if (release) release();
    }
    const after = await SupportMessage.find({ conversation: id }).sort({ createdAt: 1 }).lean();
    const agentAt = after.findIndex((m) => m.from === 'agent');
    yes(!after.slice(agentAt + 1).some((m) => m.from === 'ai'), 'an assistant answer was posted after the person');
    eq((await SupportConversation.findById(id).lean()).handler, 'agent', 'handler');
    yes(PUSHES.some((p) => p.data && p.data.type === 'support_message' && p.data.audience === 'worker' && p.to === String(W._id)), 'worker not notified');
    yes(!PUSHES.some((p) => /Tola|Payout/.test(`${p.title} ${p.body}`)), 'push carries detail on a lock screen');
  });

  await check('8. an internal note never reaches the customer', async () => {
    const n = await call(adminCtl.note, { admin: SUB, params: { id: convA.id }, body: { body: 'SECRET-NOTE customer is impatient' } });
    eq(n.code, 201, 'note');
    const seen = await call(ctl.messages, { ...asA, params: { id: convA.id } });
    const list = await call(ctl.list, asA);
    yes(!JSON.stringify(seen.body).includes('SECRET-NOTE') && !JSON.stringify(list.body).includes('SECRET-NOTE'), 'note leaked');
    const team = await call(adminCtl.get, { admin: SUB, params: { id: convA.id } });
    yes(JSON.stringify(team.body).includes('SECRET-NOTE'), 'team cannot see the note');
  });

  await check('9. what is stored is redacted; a retried clientMsgId is stored once', async () => {
    const id = convA.id;
    await call(ctl.send, { ...asA, params: { id }, body: { body: 'my card is 4111111111111111', clientMsgId: 'retry-0001' } });
    await call(ctl.send, { ...asA, params: { id }, body: { body: 'my card is 4111111111111111', clientMsgId: 'retry-0001' } });
    const rows = await SupportMessage.find({ conversation: id, clientMsgId: 'retry-0001' }).lean();
    eq(rows.length, 1, 'stored twice');
    yes(rows[0].redacted && !rows[0].body.includes('4111'), `stored: ${rows[0].body}`);
    const raw = JSON.stringify(await SupportMessage.find({}).lean());
    yes(!raw.includes('4111111111111111'), 'a card number is in the database');
  });

  await check('10. payment references: masked for a sub-admin and support, shown to the main admin', async () => {
    const r = await call(ctl.create, { ...asA, body: { body: 'Question about my booking', context: { kind: 'booking', ref: 'EBU-SUPA01' } } });
    const id = r.body.data.conversation.id;
    const sub = await call(adminCtl.get, { admin: SUB, params: { id } });
    const sup = await call(adminCtl.get, { admin: { ...SUB, role: 'support' }, params: { id } });
    const main = await call(adminCtl.get, { admin: ADMIN, params: { id } });
    eq(sub.body.data.context.payments.reference, '••••5313', 'sub-admin');
    eq(sup.body.data.context.payments.reference, '••••5313', 'support');
    eq(main.body.data.context.payments.reference, 'EBU-PAYREF-55313', 'main admin');
    yes(!JSON.stringify(sub.body).includes('PAYREF'), 'reference leaked to a sub-admin');
    yes(await SupportAudit.exists({ conversation: id, action: 'viewed_payments' }), 'viewing payments was not audited');
  });

  await check('11. a support account reaches Support and is refused everything else', async () => {
    const jwt = require('jsonwebtoken');
    const { protect } = req('middleware/auth');
    const sid = 'sid-support-check';
    const a = await Admin.create({ name: 'Support Sam', email: 'sam@support-check.test', password: 'Support-check-2026', role: 'support', sessions: [{ sid }] });
    const token = jwt.sign({ id: a._id, sid }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const run = async (baseUrl, p) => {
      let err = null;
      await protect({ headers: { authorization: `Bearer ${token}` }, cookies: {}, baseUrl, path: p }, fakeRes(), (e) => { err = e || null; });
      return err ? err.statusCode : 200;
    };
    eq(await run('/api/admin', '/support/conversations'), 200, 'support inbox');
    eq(await run('/api/admin', '/auth/me'), 200, 'own sign-in');
    eq(await run('/api/admin', '/workers'), 403, 'workers');
    eq(await run('/api/admin', '/payments/review'), 403, 'payments');
    eq(await run('/api/admin', '/supportive'), 403, 'a path that only starts with "support"');
  });

  await check('12. audit rows cannot be edited; an article with an em dash is refused', async () => {
    let threw = false;
    try { await SupportAudit.updateOne({}, { $set: { detail: 'edited' } }); } catch (e) { threw = true; }
    yes(threw, 'an audit row was editable');
    const r = await call(adminCtl.createArticle, { admin: ADMIN, body: { category: 'orders', question: 'Test — question', answer: 'An answer.' } });
    eq(r.code, 400, 'em dash accepted');
    const ok = await call(adminCtl.createArticle, { admin: ADMIN, body: { category: 'orders', question: 'Do you deliver to Abuja?', answer: 'Yes, to every state.', audience: ['client'] } });
    eq(ok.code, 201, `article: ${ok.error && ok.error.message}`);
  });

  /* ═══ 13. The AI engines, faked ═══════════════════════════════════════ */
  const realFetch = global.fetch;
  const customerA = { kind: 'client', name: A.fullName, ref: { kind: 'client', client: A } };
  const articles = await svc.articlesFor('client');
  const convStub = { ai: { turns: 0 }, context: {} };
  const history = (t) => [{ from: 'customer', body: t }];

  /* Groq's model list, as GET /openai/v1/models answers. llama-3.3-70b is NOT
     on it: Groq retired it, and naming it was what broke the assistant. */
  const GROQ_MODELS = ['openai/gpt-oss-120b', 'llama-3.1-8b-instant', 'openai/gpt-oss-20b', 'whisper-large-v3'];
  const modelsReply = (ids) => ({ ok: true, status: 200, json: async () => ({ data: ids.map((id) => ({ id, active: true })) }) });

  await check('13. Groq: answers through the scoped tool; another customer\'s order comes back null', async () => {
    process.env.GROQ_API_KEY = 'test-groq'; delete process.env.ANTHROPIC_API_KEY;
    assistant.resetGroqModel();
    const seen = [];
    let n = 0;
    global.fetch = async (url, opts) => {
      if (/\/models$/.test(String(url))) return modelsReply(GROQ_MODELS);
      const body = JSON.parse(opts.body);
      n += 1;
      if (n === 1) {
        return { ok: true, json: async () => ({ usage: {}, choices: [{ message: { content: '', tool_calls: [
          { id: 't1', type: 'function', function: { name: 'order_status', arguments: JSON.stringify({ number: 'EBS-SUPA01' }) } },
          { id: 't2', type: 'function', function: { name: 'order_status', arguments: JSON.stringify({ number: 'EBS-SUPB01' }) } },
        ] } }] }) };
      }
      body.messages.filter((m) => m.role === 'tool').forEach((m) => seen.push(m.content));
      return { ok: true, json: async () => ({ usage: { prompt_tokens: 10, completion_tokens: 5 }, choices: [{ message: { content: 'Your order is on its way with GIG Logistics.' } }] }) };
    };
    const out = await assistant.reply({ text: 'is my parcel moving', conversation: convStub, customer: customerA, articles, history: history('is my parcel moving') });
    eq(out.via, 'groq', 'engine');
    eq(out.body, 'Your order is on its way with GIG Logistics.', 'reply');
    yes(/On its way/.test(seen[0]), `own order: ${seen[0]}`);
    eq(seen[1], 'null', 'someone else\'s order must come back null');
  });
  await check('13. Groq: the model is chosen from Groq\'s own list, the smallest that uses tools, thinking kept low', async () => {
    assistant.resetGroqModel();
    let sent = null;
    global.fetch = async (url, opts) => {
      if (/\/models$/.test(String(url))) return modelsReply(GROQ_MODELS);
      sent = JSON.parse(opts.body);
      return { ok: true, json: async () => ({ usage: {}, choices: [{ message: { content: 'Here you go.' } }] }) };
    };
    const out = await assistant.reply({ text: 'how long is delivery to Abuja', conversation: convStub, customer: customerA, articles, history: history('x') });
    eq(out.via, 'groq', 'engine');
    eq(sent && sent.model, 'openai/gpt-oss-20b', 'model');
    eq(sent && sent.reasoning_effort, 'low', 'reasoning_effort');
  });
  await check('13. Groq: a model retired mid-day (404) is dropped, the list asked again, and the turn still answered', async () => {
    let list = ['openai/gpt-oss-20b', 'llama-3.1-8b-instant'];
    const models = [];
    global.fetch = async (url, opts) => {
      if (/\/models$/.test(String(url))) return modelsReply(list);
      const body = JSON.parse(opts.body);
      models.push(body.model);
      if (body.model === 'openai/gpt-oss-20b') {
        list = ['llama-3.1-8b-instant'];
        return { ok: false, status: 404, json: async () => ({ error: { code: 'model_not_found' } }) };
      }
      return { ok: true, json: async () => ({ usage: {}, choices: [{ message: { content: 'Answered.' } }] }) };
    };
    const out = await assistant.reply({ text: 'what can you help with', conversation: convStub, customer: customerA, articles, history: history('x') });
    eq(out.via, 'groq', 'engine');
    eq(out.body, 'Answered.', 'reply');
    eq(models.join(' > '), 'openai/gpt-oss-20b > llama-3.1-8b-instant', 'models tried');
  });
  await check('13. Groq down: a question the FAQ cannot answer keeps the chat with the assistant, no hand-over', async () => {
    assistant.resetGroqModel();
    global.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
    const out = await assistant.reply({ text: 'do you have a branch near Ikeja market road', conversation: convStub, customer: customerA, articles, history: history('x') });
    eq(out.via, 'faq', 'engine');
    yes(!out.handoff, 'handed to the team because the AI was down: the assistant would go silent');
    yes(/Ask a team member/.test((out.actions || []).join()), 'the team is still offered');
  });
  await check('13. a reply promising a refund is replaced with a hand-over', async () => {
    global.fetch = async (url) => (/\/models$/.test(String(url)) ? modelsReply(GROQ_MODELS)
      : { ok: true, json: async () => ({ usage: {}, choices: [{ message: { content: 'Good news, I have refunded your money.' } }] }) });
    const out = await assistant.reply({ text: 'my product arrived scratched, what can I do', conversation: convStub, customer: customerA, articles, history: history('x') });
    yes(out.handoff, `not handed over: ${out.body}`);
  });
  await check('13. an engine error falls back to the FAQ assistant', async () => {
    global.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
    const out = await assistant.reply({ text: 'how do I pay', conversation: convStub, customer: customerA, articles, history: history('how do I pay') });
    eq(out.via, 'faq', 'engine');
    yes((out.articles || []).some((a) => a.slug === 'pay-how'), 'FAQ answer missing');
  });
  await check('13. Claude: tools are strict, results go back in one turn, hand_to_person is honoured', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-claude';
    const sdkPath = require.resolve('@anthropic-ai/sdk');
    const realSdk = require.cache[sdkPath];
    const calls = [];
    class FakeAnthropic {
      constructor() {
        const create = async (params) => {
          calls.push(params);
          if (calls.length === 1) {
            return { stop_reason: 'tool_use', usage: { input_tokens: 5, output_tokens: 3 }, content: [
              { type: 'tool_use', id: 'u1', name: 'my_recent_activity', input: {} },
              { type: 'tool_use', id: 'u2', name: 'booking_status', input: { code: 'EBU-SUPA01' } },
            ] };
          }
          return { stop_reason: 'tool_use', usage: { input_tokens: 5, output_tokens: 3 }, content: [
            { type: 'tool_use', id: 'u3', name: 'hand_to_person', input: { reason: 'complaint' } },
          ] };
        };
        this.messages = { create };
        this.beta = { messages: { create } };
      }
    }
    require.cache[sdkPath] = { ...realSdk, exports: { Anthropic: FakeAnthropic } };
    try {
      const out = await assistant.reply({ text: 'the job was not finished properly', conversation: convStub, customer: customerA, articles, history: history('the job was not finished properly') });
      eq(calls.length, 2, 'two requests');
      yes(calls[0].tools.every((t) => t.strict === true), 'tools not strict');
      eq(calls[0].model, 'claude-opus-5-5', 'default model');
      yes(calls[0].fallbacks === 'default' && calls[0].betas.includes('server-side-fallback-2026-07-01'), 'no refusal fallback');
      const second = calls[1].messages;
      const results = second[second.length - 1];
      eq(results.role, 'user', 'results turn');
      eq(results.content.filter((b) => b.type === 'tool_result').length, 2, 'both results in one message');
      yes(results.content.some((b) => /Socket replacement/.test(b.content)), 'booking result missing');
      yes(out.handoff && out.handoff.reason === 'complaint', `handoff: ${JSON.stringify(out.handoff)}`);
    } finally {
      require.cache[sdkPath] = realSdk;
      delete process.env.ANTHROPIC_API_KEY; delete process.env.GROQ_API_KEY;
      global.fetch = realFetch;
    }
  });

  await Promise.all([SupportConversation, SupportMessage, SupportNote, SupportAudit, SupportArticle, ShopOrder, ContactInquiry, Admin].map((M) => M.deleteMany({})));
  await Client.deleteMany({ email: /@support-check\.test$/ });
  await Worker.collection.deleteMany({ workerNumber: /^EBW-SUPCHK/ });
  await mongoose.disconnect();
  console.log(failed ? `\n${passed} passed, ${failed} FAILED.\n` : `\nAll ${passed} support checks passed.\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
