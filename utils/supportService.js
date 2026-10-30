// utils/supportService.js
// The moving parts of EBUTECH Support that the customer routes and the team's
// routes share: storing a message, running the assistant's turn, handing a
// conversation to a person, telling the customer a person replied, and the
// audit trail.
//
// THE TAKEOVER RULE lives here and nowhere else. The assistant answers only
// while `handler === 'ai'`: it takes `ai.lockUntil` atomically before it
// starts, and stores its answer with an update that matches `handler: 'ai'`
// again. A team member's reply (adminSupportController) sets `handler:
// 'agent'` in its own atomic update, so whichever lands second loses: an
// assistant answer that arrives after a person has replied is dropped, never
// posted beside theirs.

'use strict';

const SupportConversation = require('../models/SupportConversation');
const SupportMessage = require('../models/SupportMessage');
const SupportAudit = require('../models/SupportAudit');
const SupportArticle = require('../models/SupportArticle');
const logger = require('./logger');
const { redact } = require('./supportRedact');
const assistant = require('./supportAssistant');

const ASSISTANT_NAME = 'EBUTECH Assistant';
const LOCK_MS = 45000;
const PRIORITY_RANK = { normal: 0, high: 1, urgent: 2 };

/* ── Articles, cached briefly ───────────────────────────────────────────
   Read on every assistant turn, edited rarely; the dashboard clears the
   cache when an article changes. */
let cache = { at: 0, rows: null };
async function allArticles() {
  if (cache.rows && Date.now() - cache.at < 60000) return cache.rows;
  const rows = await SupportArticle.find({ published: true })
    .sort({ category: 1, order: 1, question: 1 })
    .select('slug category question answer keywords audience order').lean();
  cache = { at: Date.now(), rows };
  return rows;
}
function clearArticleCache() { cache = { at: 0, rows: null }; }
async function articlesFor(audience) {
  return (await allArticles()).filter((a) => (a.audience || []).includes(audience));
}

/* ── Shapes a customer may see ──────────────────────────────────────────
   No admin ids, no engine names, no internal fields. */
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || null;

function customerConversationView(c) {
  return {
    id: c._id,
    topic: c.topic,
    context: c.context && c.context.kind ? { kind: c.context.kind, ref: c.context.ref } : null,
    status: c.status,
    // Who is answering, in the customer's terms.
    with: c.handler === 'agent' ? 'team' : c.handler === 'queue' ? 'waiting' : 'assistant',
    agentName: c.handler === 'agent' ? firstName(c.assignedName) : null,
    typing: c.handler === 'ai' && !!(c.ai && c.ai.lockUntil && new Date(c.ai.lockUntil) > new Date()),
    lastMessageAt: c.lastMessageAt,
    lastPreview: c.lastPreview,
    lastFrom: c.lastFrom,
    unread: c.customerUnread || 0,
    rating: c.rating || null,
    createdAt: c.createdAt,
  };
}

function customerMessageView(m) {
  return {
    id: m._id,
    from: m.from,
    name: m.from === 'agent' ? firstName(m.author && m.author.name) : m.from === 'ai' ? ASSISTANT_NAME : null,
    body: m.body,
    redacted: !!m.redacted,
    articles: (m.articles || []).map((a) => ({ slug: a.slug, question: a.question, answer: a.answer })),
    actions: m.actions || [],
    createdAt: m.createdAt,
  };
}

/* ── Audit ───────────────────────────────────────────────────────────── */
function audit(conversationId, actor, action, detail) {
  return SupportAudit.create({ conversation: conversationId, actor, action, detail: detail || null })
    .catch((e) => logger.warn(`Support audit write failed: ${e.message}`));
}
const SYSTEM = { type: 'system', id: null, name: ASSISTANT_NAME };

/* ── Telling people ──────────────────────────────────────────────────── */

/** Rule 5: a generic line on a lock screen; detail behind the sign-in. */
function notifyCustomer(conversation) {
  const push = require('./push');
  const c = conversation.customer || {};
  // `audience`: the app keeps a client's and a worker's support screens in
  // two sections, and the conversation id alone cannot say which to open.
  const message = {
    title: 'EBUTECH Support',
    body: 'You have a new reply.',
    data: { type: 'support_message', conversationId: String(conversation._id), audience: c.kind === 'worker' ? 'worker' : 'client' },
  };
  const p = c.kind === 'worker' ? push.notifyWorker(c.worker, message) : push.notifyClient(c.client, message);
  return Promise.resolve(p).catch(() => {});
}

function alertTeam(conversation, reason, priority) {
  try {
    const { sendSupportAlertEmail } = require('./email');
    const { url, LINKS } = require('./siteConfig');
    Promise.resolve(sendSupportAlertEmail({
      reason, priority, kind: conversation.customer && conversation.customer.kind, adminUrl: url(LINKS.adminSupport),
    })).catch((e) => logger.warn(`Support alert email failed: ${e.message}`));
  } catch (e) {
    logger.warn(`Support alert email failed: ${e.message}`);
  }
}

/* ── Messages ────────────────────────────────────────────────────────── */

function preview(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length > 80 ? `${t.slice(0, 79)}…` : t;
}

/**
 * Store a customer's message (redacted first) and update the conversation.
 * Idempotent on `clientMsgId`: a retry after a dropped connection returns the
 * message stored the first time, and runs nothing twice.
 * Returns { message, conversation, duplicate }.
 */
async function addCustomerMessage(conversation, text, clientMsgId) {
  const clean = redact(text);
  let message;
  try {
    message = await SupportMessage.create({
      conversation: conversation._id, from: 'customer', body: clean.text, redacted: clean.redacted,
      clientMsgId: clientMsgId || null,
    });
  } catch (e) {
    if (e && e.code === 11000 && clientMsgId) {
      const existing = await SupportMessage.findOne({ conversation: conversation._id, clientMsgId }).lean();
      return { message: existing, conversation, duplicate: true };
    }
    throw e;
  }
  const reopen = conversation.status === 'resolved';
  const updated = await SupportConversation.findByIdAndUpdate(conversation._id, {
    $set: {
      status: 'open', lastMessageAt: message.createdAt, lastPreview: preview(clean.text), lastFrom: 'customer',
      expiresAt: new Date(Date.now() + SupportConversation.RETENTION_SECONDS * 1000),
      ...(reopen ? { resolvedAt: null, resolvedBy: null, handler: conversation.handler === 'agent' ? 'queue' : conversation.handler } : {}),
    },
    $inc: { agentUnread: 1 },
  }, { new: true }).lean();
  if (reopen) audit(conversation._id, { type: 'customer', id: null, name: null }, 'reopened');
  return { message, conversation: updated, duplicate: false };
}

/**
 * Hand a conversation to a person: the assistant stops, the inbox shows it
 * under "Needs a person", and the team is emailed once.
 */
async function handToPerson(conversationId, { reason, priority = 'normal', body, actor = SYSTEM, onlyIfAi = false }) {
  const current = await SupportConversation.findById(conversationId).lean();
  if (!current) return null;
  if (onlyIfAi && current.handler !== 'ai') return current;
  const rank = Math.max(PRIORITY_RANK[current.priority] || 0, PRIORITY_RANK[priority] || 0);
  const nextPriority = Object.keys(PRIORITY_RANK).find((k) => PRIORITY_RANK[k] === rank);
  const wasWith = current.handler;
  const updated = await SupportConversation.findOneAndUpdate(
    { _id: conversationId, ...(onlyIfAi ? { handler: 'ai' } : {}) },
    {
      $set: {
        handler: current.handler === 'agent' ? 'agent' : 'queue',
        priority: nextPriority, escalation: { reason, at: new Date() }, 'ai.lockUntil': null,
        ...(body ? { lastMessageAt: new Date(), lastPreview: preview(body), lastFrom: 'ai' } : {}),
      },
      ...(body ? { $inc: { customerUnread: 1 } } : {}),
    },
    { new: true },
  ).lean();
  if (!updated) return current;
  if (body) {
    await SupportMessage.create({
      conversation: conversationId, from: 'ai', author: { name: ASSISTANT_NAME }, body, via: 'rules',
    });
  }
  audit(conversationId, actor, 'escalated', reason);
  if (wasWith !== 'agent') alertTeam(updated, reason, nextPriority);
  return updated;
}

/**
 * The assistant's turn, run after the customer's message is stored and the
 * HTTP response has gone. Never throws.
 */
async function runAssistant(conversationId, customer) {
  try {
    for (let round = 0; round < 2; round += 1) {
      const now = new Date();
      const conv = await SupportConversation.findOneAndUpdate(
        { _id: conversationId, handler: 'ai', status: 'open', $or: [{ 'ai.lockUntil': null }, { 'ai.lockUntil': { $lt: now } }] },
        { $set: { 'ai.lockUntil': new Date(now.getTime() + LOCK_MS) } },
        { new: true },
      ).lean();
      if (!conv) return;

      const history = await SupportMessage.find({ conversation: conversationId })
        .sort({ createdAt: -1 }).limit(40).lean();
      history.reverse();
      const last = [...history].reverse().find((m) => m.from === 'customer');
      if (!last) {
        await SupportConversation.updateOne({ _id: conversationId }, { $set: { 'ai.lockUntil': null } });
        return;
      }
      // Already answered: the newest message is not the customer's.
      if (history[history.length - 1].from !== 'customer') {
        await SupportConversation.updateOne({ _id: conversationId }, { $set: { 'ai.lockUntil': null } });
        return;
      }
      const articles = await articlesFor(customer.kind);

      let out;
      try {
        out = await assistant.reply({ text: last.body, conversation: conv, customer, articles, history });
      } catch (e) {
        logger.warn(`Support assistant turn failed: ${e.message}`);
        out = { handoff: { reason: 'other', priority: 'normal' }, body: assistant.handoffLine('other'), via: 'rules' };
      }

      if (out.handoff) {
        await handToPerson(conversationId, { ...out.handoff, body: out.body, onlyIfAi: true });
        return;
      }

      // Store the answer only if the assistant still has the conversation.
      const stored = await SupportConversation.findOneAndUpdate(
        { _id: conversationId, handler: 'ai' },
        {
          $set: {
            'ai.lockUntil': null, 'ai.provider': out.via || 'faq',
            lastMessageAt: new Date(), lastPreview: preview(out.body), lastFrom: 'ai',
          },
          $inc: {
            'ai.turns': 1, customerUnread: 1,
            'ai.inputTokens': out.inputTokens || 0, 'ai.outputTokens': out.outputTokens || 0,
          },
        },
        { new: true },
      ).lean();
      if (!stored) return; // a person took over while the assistant was thinking
      await SupportMessage.create({
        conversation: conversationId, from: 'ai', author: { name: ASSISTANT_NAME }, body: out.body,
        articles: out.articles || [], actions: out.actions || [], via: out.via || 'faq',
      });

      // A message that arrived while the assistant was answering gets its
      // own answer; otherwise stop.
      const newer = await SupportMessage.exists({ conversation: conversationId, from: 'customer', createdAt: { $gt: last.createdAt } });
      if (!newer) return;
    }
  } catch (e) {
    logger.error(`Support assistant crashed: ${e.message}`);
    SupportConversation.updateOne({ _id: conversationId }, { $set: { 'ai.lockUntil': null } }).catch(() => {});
  }
}

module.exports = {
  ASSISTANT_NAME, allArticles, articlesFor, clearArticleCache,
  customerConversationView, customerMessageView, audit, notifyCustomer, alertTeam,
  addCustomerMessage, handToPerson, runAssistant, preview, PRIORITY_RANK,
};
