// controllers/supportController.js
// EBUTECH Support, the customer's side: clients (/api/client/support) and
// workers (/api/worker/me/support) through the same handlers, plus the public
// Help Center articles and the team's hours (/api/support).
//
// Authorisation, in one sentence: a conversation is yours if its customer is
// your account, and anything else answers 404 exactly as if it did not exist.
//
// THIS FILE NEVER LOADS SupportNote. Internal notes are the team's, and
// scripts/check-support.js fails if a customer route can reach the model.

'use strict';

const mongoose = require('mongoose');
const SupportConversation = require('../models/SupportConversation');
const SupportMessage = require('../models/SupportMessage');
const AppError = require('../utils/AppError');
const { hours } = require('../utils/supportKnowledge');
const { resolveContext } = require('../utils/supportContext');
const assistant = require('../utils/supportAssistant');
const svc = require('../utils/supportService');

const MAX_BODY = 2000;

/** Who is asking, from the session, never from the request body. */
function customerOf(req) {
  if (req.worker) {
    return {
      kind: 'worker', name: req.worker.fullName || null,
      ref: { kind: 'worker', worker: req.worker },
      filter: { 'customer.kind': 'worker', 'customer.worker': req.worker._id },
      set: { kind: 'worker', worker: req.worker._id, name: req.worker.fullName || null },
    };
  }
  return {
    kind: 'client', name: req.client.fullName || null,
    ref: { kind: 'client', client: req.client },
    filter: { 'customer.kind': 'client', 'customer.client': req.client._id },
    set: { kind: 'client', client: req.client._id, name: req.client.fullName || null },
  };
}

function readBody(req) {
  const body = String((req.body && req.body.body) || '').trim();
  if (!body) throw new AppError('Write a message first.', 400);
  if (body.length > MAX_BODY) throw new AppError('That message is too long. Keep it under 2,000 characters.', 400);
  return body;
}

function readClientMsgId(req) {
  const id = String((req.body && req.body.clientMsgId) || '').trim();
  return /^[A-Za-z0-9_-]{6,64}$/.test(id) ? id : null;
}

async function loadOwn(req, customer) {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) throw new AppError('Conversation not found.', 404);
  const conv = await SupportConversation.findOne({ _id: id, ...customer.filter }).lean();
  if (!conv) throw new AppError('Conversation not found.', 404);
  return conv;
}

/* ── Public ──────────────────────────────────────────────────────────── */

/** GET /api/support/meta  The team's hours and whether an assistant is on. */
exports.meta = async (req, res) => {
  const h = hours();
  res.status(200).json({
    status: 'success',
    data: { open: h.open, line: h.line, window: h.window, days: 'Monday to Saturday', assistant: assistant.engine() === 'faq' ? 'faq' : 'ai' },
  });
};

/** GET /api/support/articles?audience=client|worker|public  The Help Center. */
exports.articles = async (req, res, next) => {
  try {
    const audience = ['client', 'worker', 'public'].includes(req.query.audience) ? req.query.audience : 'public';
    const rows = await svc.articlesFor(audience);
    res.set('Cache-Control', 'public, max-age=300');
    res.status(200).json({
      status: 'success',
      results: rows.length,
      data: rows.map((a) => ({ slug: a.slug, category: a.category, question: a.question, answer: a.answer, keywords: a.keywords || [] })),
    });
  } catch (err) { next(err); }
};

/* ── The customer's conversations ────────────────────────────────────── */

/** GET …/support/conversations */
exports.list = async (req, res, next) => {
  try {
    const customer = customerOf(req);
    const rows = await SupportConversation.find(customer.filter).sort({ lastMessageAt: -1 }).limit(30).lean();
    res.status(200).json({
      status: 'success',
      results: rows.length,
      data: {
        conversations: rows.map(svc.customerConversationView),
        unread: rows.reduce((t, c) => t + (c.customerUnread || 0), 0),
      },
    });
  } catch (err) { next(err); }
};

/**
 * POST …/support/conversations  { body, topic?, context?: { kind, ref }, clientMsgId? }
 *
 * ONE CONVERSATION PER THING. An open conversation about the same booking or
 * order (or about nothing in particular) is reused, so a customer's history
 * stays in one thread instead of six.
 */
exports.create = async (req, res, next) => {
  try {
    const customer = customerOf(req);
    const body = readBody(req);
    const clientMsgId = readClientMsgId(req);

    // The context is attached only if it is this customer's; otherwise it is
    // silently dropped, the same answer as a code that does not exist.
    let context = { kind: null, ref: null };
    const want = req.body && req.body.context;
    if (want && ['booking', 'order'].includes(want.kind) && want.ref) {
      const found = await resolveContext(customer.ref, want.kind, want.ref);
      if (found) context = { kind: found.kind, ref: found.ref };
    }
    const topics = SupportConversation.TOPICS;
    const topic = topics.includes(req.body && req.body.topic) ? req.body.topic
      : context.kind === 'order' ? 'shop' : context.kind === 'booking' ? (customer.kind === 'worker' ? 'jobs' : 'booking') : 'other';

    let conv = await SupportConversation.findOne({
      ...customer.filter, status: 'open', 'context.kind': context.kind, 'context.ref': context.ref,
    }).sort({ lastMessageAt: -1 }).lean();
    if (!conv) {
      conv = (await SupportConversation.create({ customer: customer.set, topic, context, handler: 'ai' })).toObject();
      svc.audit(conv._id, { type: 'customer', id: null, name: null }, 'created', context.kind ? `${context.kind} ${context.ref}` : null);
    }

    const out = await svc.addCustomerMessage(conv, body, clientMsgId);
    if (!out.duplicate && out.conversation.handler === 'ai') setImmediate(() => svc.runAssistant(conv._id, customer));
    const fresh = await SupportConversation.findById(conv._id).lean();
    res.status(201).json({
      status: 'success',
      data: { conversation: svc.customerConversationView(fresh), message: svc.customerMessageView(out.message) },
    });
  } catch (err) { next(err); }
};

/** GET …/support/conversations/:id/messages?after=<ISO time> */
exports.messages = async (req, res, next) => {
  try {
    const customer = customerOf(req);
    const conv = await loadOwn(req, customer);
    const q = { conversation: conv._id };
    const after = req.query.after ? new Date(String(req.query.after)) : null;
    if (after && !Number.isNaN(after.getTime())) q.createdAt = { $gt: after };
    const rows = await SupportMessage.find(q).sort({ createdAt: 1 }).limit(300).lean();
    res.status(200).json({
      status: 'success',
      results: rows.length,
      data: { conversation: svc.customerConversationView(conv), messages: rows.map(svc.customerMessageView) },
    });
  } catch (err) { next(err); }
};

/** POST …/support/conversations/:id/messages  { body, clientMsgId? } */
exports.send = async (req, res, next) => {
  try {
    const customer = customerOf(req);
    const conv = await loadOwn(req, customer);
    const body = readBody(req);
    const out = await svc.addCustomerMessage(conv, body, readClientMsgId(req));
    if (!out.duplicate && out.conversation.handler === 'ai') setImmediate(() => svc.runAssistant(conv._id, customer));
    const fresh = await SupportConversation.findById(conv._id).lean();
    res.status(201).json({
      status: 'success',
      data: { conversation: svc.customerConversationView(fresh), message: svc.customerMessageView(out.message) },
    });
  } catch (err) { next(err); }
};

/** POST …/support/conversations/:id/read */
exports.read = async (req, res, next) => {
  try {
    const customer = customerOf(req);
    const conv = await loadOwn(req, customer);
    await SupportConversation.updateOne({ _id: conv._id }, { $set: { customerUnread: 0 } });
    res.status(200).json({ status: 'success' });
  } catch (err) { next(err); }
};

/** POST …/support/conversations/:id/human  "Talk to a person", from a button. */
exports.human = async (req, res, next) => {
  try {
    const customer = customerOf(req);
    const conv = await loadOwn(req, customer);
    let updated = conv;
    if (conv.handler === 'ai') {
      updated = await svc.handToPerson(conv._id, {
        reason: 'asked_for_person', priority: 'normal', body: assistant.handoffLine('asked_for_person'),
        actor: { type: 'customer', id: null, name: null },
      });
    }
    res.status(200).json({ status: 'success', data: { conversation: svc.customerConversationView(updated) } });
  } catch (err) { next(err); }
};

/** POST …/support/conversations/:id/resolve  The customer is done. */
exports.resolve = async (req, res, next) => {
  try {
    const customer = customerOf(req);
    const conv = await loadOwn(req, customer);
    const updated = await SupportConversation.findByIdAndUpdate(conv._id, {
      $set: { status: 'resolved', resolvedAt: new Date(), resolvedBy: 'customer', 'ai.lockUntil': null },
    }, { new: true }).lean();
    svc.audit(conv._id, { type: 'customer', id: null, name: null }, 'resolved', 'by the customer');
    res.status(200).json({ status: 'success', data: { conversation: svc.customerConversationView(updated) } });
  } catch (err) { next(err); }
};

/** POST …/support/conversations/:id/rate  { stars: 1..5 } after it is resolved. */
exports.rate = async (req, res, next) => {
  try {
    const customer = customerOf(req);
    const conv = await loadOwn(req, customer);
    const stars = Number(req.body && req.body.stars);
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) throw new AppError('Choose from 1 to 5 stars.', 400);
    if (conv.status !== 'resolved') throw new AppError('You can rate a conversation once it is resolved.', 409);
    const updated = await SupportConversation.findByIdAndUpdate(conv._id, { $set: { rating: stars } }, { new: true }).lean();
    res.status(200).json({ status: 'success', data: { conversation: svc.customerConversationView(updated) } });
  } catch (err) { next(err); }
};

exports.__customerOf = customerOf;
