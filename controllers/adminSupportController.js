// controllers/adminSupportController.js
// The EBUTECH Support inbox, for the team: the queue, a conversation with its
// context, replies, internal notes, assignment, taking over from the
// assistant, resolving, the help articles, and support accounts.
//
// Every route is behind `protect` + restrictTo('admin','subadmin','support')
// (routes/adminRoutes.js). What differs by role:
//   · payment references and the EBUPAY balance: main admin only
//     (utils/supportContext.adminContext masks them for everyone else);
//   · editing help articles and managing support accounts: main admin only.
//
// READ-ONLY WITH RESPECT TO MONEY. Nothing here touches a booking, an order, a
// payment, a payout, a wallet or the ledger. A refund is still decided in the
// Reports tab and sent by a person through Paystack's dashboard.

'use strict';

const mongoose = require('mongoose');
const SupportConversation = require('../models/SupportConversation');
const SupportMessage = require('../models/SupportMessage');
const SupportNote = require('../models/SupportNote');
const SupportAudit = require('../models/SupportAudit');
const SupportArticle = require('../models/SupportArticle');
const Admin = require('../models/Admin');
const AppError = require('../utils/AppError');
const escapeRegex = require('../utils/escapeRegex');
const { redact } = require('../utils/supportRedact');
const { adminContext } = require('../utils/supportContext');
const { hours } = require('../utils/supportKnowledge');
const assistant = require('../utils/supportAssistant');
const svc = require('../utils/supportService');

const MAX_BODY = 4000;
const SUPPORT_ROLES = ['admin', 'subadmin', 'support'];

const me = (req) => ({ type: 'admin', id: req.admin._id, name: req.admin.name || req.admin.email });

function queueView(c) {
  return {
    id: c._id,
    customer: { kind: c.customer && c.customer.kind, name: (c.customer && c.customer.name) || null },
    topic: c.topic,
    context: c.context && c.context.kind ? { kind: c.context.kind, ref: c.context.ref } : null,
    status: c.status,
    handler: c.handler,
    assignedTo: c.assignedTo || null,
    assignedName: c.assignedName || null,
    priority: c.priority,
    lastMessageAt: c.lastMessageAt,
    lastPreview: c.lastPreview,
    lastFrom: c.lastFrom,
    unread: c.agentUnread || 0,
    escalation: c.escalation && c.escalation.reason ? c.escalation : null,
    ai: { turns: (c.ai && c.ai.turns) || 0, provider: (c.ai && c.ai.provider) || null },
    rating: c.rating || null,
    createdAt: c.createdAt,
  };
}

function messageView(m) {
  return {
    id: m._id,
    from: m.from,
    name: m.author && m.author.name ? m.author.name : null,
    body: m.body,
    redacted: !!m.redacted,
    articles: m.articles || [],
    actions: m.actions || [],
    via: m.via || null,
    createdAt: m.createdAt,
  };
}

async function load(req) {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) throw new AppError('Conversation not found.', 404);
  const conv = await SupportConversation.findById(id).lean();
  if (!conv) throw new AppError('Conversation not found.', 404);
  return conv;
}

/* ── The queue ───────────────────────────────────────────────────────── */

const VIEWS = {
  needs: (req) => ({ status: 'open', handler: 'queue' }),
  mine: (req) => ({ status: 'open', assignedTo: req.admin._id }),
  unassigned: (req) => ({ status: 'open', assignedTo: null, handler: { $ne: 'ai' } }),
  ai: (req) => ({ status: 'open', handler: 'ai' }),
  open: (req) => ({ status: 'open' }),
  resolved: (req) => ({ status: 'resolved' }),
};

/** GET /api/admin/support/conversations?view=&q=&priority=&before= */
exports.list = async (req, res, next) => {
  try {
    const view = VIEWS[req.query.view] ? req.query.view : 'needs';
    const filter = VIEWS[view](req);
    if (['normal', 'high', 'urgent'].includes(req.query.priority)) filter.priority = req.query.priority;

    const term = String(req.query.q || '').trim().slice(0, 60);
    if (term) {
      const rx = new RegExp(escapeRegex(term), 'i');
      const or = [{ 'customer.name': rx }, { 'context.ref': rx }, { lastPreview: rx }];
      // A search by email or phone finds the customer's account first.
      const Client = require('../models/Client');
      const digits = term.replace(/\D/g, '');
      const people = await Client.find({ $or: [{ email: rx }, ...(digits.length >= 6 ? [{ phone: new RegExp(escapeRegex(digits)) }] : [])] })
        .select('_id').limit(20).lean();
      if (people.length) or.push({ 'customer.client': { $in: people.map((p) => p._id) } });
      filter.$or = or;
    }
    const before = req.query.before ? new Date(String(req.query.before)) : null;
    if (before && !Number.isNaN(before.getTime())) filter.lastMessageAt = { $lt: before };

    /* "Needs a person" is worked oldest-waiting first, most urgent first;
       every other view is newest first. */
    const sort = view === 'needs' ? { priority: -1, lastMessageAt: 1 } : { lastMessageAt: -1 };
    const rows = await SupportConversation.find(filter).sort(sort).limit(50).lean();
    res.status(200).json({ status: 'success', results: rows.length, data: { view, conversations: rows.map(queueView) } });
  } catch (err) { next(err); }
};

/** GET /api/admin/support/stats  The tab badge and the view counts. */
exports.stats = async (req, res, next) => {
  try {
    const [needs, mine, unassigned, ai, urgent] = await Promise.all([
      SupportConversation.countDocuments(VIEWS.needs(req)),
      SupportConversation.countDocuments(VIEWS.mine(req)),
      SupportConversation.countDocuments(VIEWS.unassigned(req)),
      SupportConversation.countDocuments(VIEWS.ai(req)),
      SupportConversation.countDocuments({ status: 'open', priority: 'urgent', handler: { $ne: 'ai' } }),
    ]);
    const h = hours();
    res.status(200).json({
      status: 'success',
      data: { needs, mine, unassigned, ai, urgent, assistant: assistant.engine(), hours: { open: h.open, window: h.window } },
    });
  } catch (err) { next(err); }
};

/** GET /api/admin/support/conversations/:id  Transcript, notes, audit, context. */
exports.get = async (req, res, next) => {
  try {
    const conv = await load(req);
    const [messages, notes, trail, context] = await Promise.all([
      SupportMessage.find({ conversation: conv._id }).sort({ createdAt: 1 }).limit(500).lean(),
      SupportNote.find({ conversation: conv._id }).sort({ createdAt: 1 }).lean(),
      SupportAudit.find({ conversation: conv._id }).sort({ createdAt: -1 }).limit(60).lean(),
      adminContext(conv, req.admin.role).catch(() => null),
    ]);
    if (conv.agentUnread) await SupportConversation.updateOne({ _id: conv._id }, { $set: { agentUnread: 0 } });

    // Looking at someone's payments is recorded, once an hour per person.
    if (context && context.payments) {
      const recent = await SupportAudit.exists({
        conversation: conv._id, action: 'viewed_payments', 'actor.id': req.admin._id,
        createdAt: { $gt: new Date(Date.now() - 3600000) },
      });
      if (!recent) svc.audit(conv._id, me(req), 'viewed_payments', null);
    }

    res.status(200).json({
      status: 'success',
      data: {
        conversation: queueView({ ...conv, agentUnread: 0 }),
        messages: messages.map(messageView),
        notes: notes.map((n) => ({ id: n._id, name: n.adminName, body: n.body, createdAt: n.createdAt })),
        audit: trail.map((a) => ({ action: a.action, actor: a.actor && a.actor.name, detail: a.detail, at: a.createdAt })),
        context,
        role: req.admin.role,
      },
    });
  } catch (err) { next(err); }
};

/**
 * POST /api/admin/support/conversations/:id/messages  { body }
 * A team member replies. Takes the conversation from the assistant in the
 * same atomic update, so the assistant cannot answer beside them.
 */
exports.reply = async (req, res, next) => {
  try {
    const conv = await load(req);
    const raw = String((req.body && req.body.body) || '').trim();
    if (!raw) throw new AppError('Write a reply first.', 400);
    if (raw.length > MAX_BODY) throw new AppError('That reply is too long.', 400);
    const clean = redact(raw);
    const name = req.admin.name || 'EBUTECH';
    const updated = await SupportConversation.findByIdAndUpdate(conv._id, {
      $set: {
        handler: 'agent', status: 'open', 'ai.lockUntil': null,
        assignedTo: conv.assignedTo || req.admin._id, assignedName: conv.assignedTo ? conv.assignedName : name,
        lastMessageAt: new Date(), lastPreview: svc.preview(clean.text), lastFrom: 'agent', agentUnread: 0,
        resolvedAt: null, resolvedBy: null,
      },
      $inc: { customerUnread: 1 },
    }, { new: true }).lean();
    const msg = await SupportMessage.create({
      conversation: conv._id, from: 'agent', author: { admin: req.admin._id, name }, body: clean.text, redacted: clean.redacted,
    });
    if (conv.handler !== 'agent') svc.audit(conv._id, me(req), 'took_over', 'by replying');
    svc.notifyCustomer(updated);
    res.status(201).json({ status: 'success', data: { conversation: queueView(updated), message: messageView(msg) } });
  } catch (err) { next(err); }
};

/** POST /api/admin/support/conversations/:id/notes  { body }  Team only. */
exports.note = async (req, res, next) => {
  try {
    const conv = await load(req);
    const body = String((req.body && req.body.body) || '').trim();
    if (!body) throw new AppError('Write a note first.', 400);
    if (body.length > 2000) throw new AppError('That note is too long.', 400);
    const n = await SupportNote.create({ conversation: conv._id, admin: req.admin._id, adminName: req.admin.name || req.admin.email, body: redact(body).text });
    svc.audit(conv._id, me(req), 'note_added', null);
    res.status(201).json({ status: 'success', data: { note: { id: n._id, name: n.adminName, body: n.body, createdAt: n.createdAt } } });
  } catch (err) { next(err); }
};

/** POST /api/admin/support/conversations/:id/assign  { admin: id | null } */
exports.assign = async (req, res, next) => {
  try {
    const conv = await load(req);
    const target = req.body && req.body.admin;
    if (!target) {
      const updated = await SupportConversation.findByIdAndUpdate(conv._id, {
        $set: { assignedTo: null, assignedName: null, handler: conv.handler === 'agent' ? 'queue' : conv.handler },
      }, { new: true }).lean();
      svc.audit(conv._id, me(req), 'unassigned', null);
      return res.status(200).json({ status: 'success', data: { conversation: queueView(updated) } });
    }
    if (!mongoose.isValidObjectId(target)) throw new AppError('Choose a team member.', 400);
    const who = await Admin.findOne({ _id: target, isActive: true, role: { $in: SUPPORT_ROLES } }).select('name email').lean();
    if (!who) throw new AppError('That team member cannot take conversations.', 400);
    // Assigned is owned: the assistant stops.
    const updated = await SupportConversation.findByIdAndUpdate(conv._id, {
      $set: { assignedTo: who._id, assignedName: who.name || who.email, handler: 'agent', 'ai.lockUntil': null },
    }, { new: true }).lean();
    svc.audit(conv._id, me(req), 'assigned', who.name || who.email);
    res.status(200).json({ status: 'success', data: { conversation: queueView(updated) } });
  } catch (err) { next(err); }
};

/** POST /api/admin/support/conversations/:id/takeover  The assistant stops; it is yours. */
exports.takeover = async (req, res, next) => {
  try {
    const conv = await load(req);
    const updated = await SupportConversation.findByIdAndUpdate(conv._id, {
      $set: { handler: 'agent', assignedTo: req.admin._id, assignedName: req.admin.name || req.admin.email, 'ai.lockUntil': null, status: 'open' },
    }, { new: true }).lean();
    svc.audit(conv._id, me(req), 'took_over', null);
    res.status(200).json({ status: 'success', data: { conversation: queueView(updated) } });
  } catch (err) { next(err); }
};

/** POST /api/admin/support/conversations/:id/hand-to-ai  The assistant answers the next message. */
exports.handToAi = async (req, res, next) => {
  try {
    const conv = await load(req);
    if (conv.status !== 'open') throw new AppError('Reopen the conversation first.', 409);
    const updated = await SupportConversation.findByIdAndUpdate(conv._id, {
      $set: { handler: 'ai', assignedTo: null, assignedName: null, 'ai.lockUntil': null, 'ai.turns': 0 },
    }, { new: true }).lean();
    svc.audit(conv._id, me(req), 'handed_to_ai', null);
    res.status(200).json({ status: 'success', data: { conversation: queueView(updated) } });
  } catch (err) { next(err); }
};

/** PATCH /api/admin/support/conversations/:id  { priority?, status? } */
exports.update = async (req, res, next) => {
  try {
    const conv = await load(req);
    const set = {};
    const b = req.body || {};
    if (b.priority !== undefined) {
      if (!['normal', 'high', 'urgent'].includes(b.priority)) throw new AppError('Unknown priority.', 400);
      set.priority = b.priority;
    }
    if (b.status !== undefined) {
      if (b.status === 'resolved') {
        Object.assign(set, { status: 'resolved', resolvedAt: new Date(), resolvedBy: req.admin.name || req.admin.email, 'ai.lockUntil': null });
      } else if (b.status === 'open') {
        Object.assign(set, { status: 'open', resolvedAt: null, resolvedBy: null, handler: conv.handler === 'ai' ? 'ai' : 'queue' });
      } else throw new AppError('Unknown status.', 400);
    }
    if (!Object.keys(set).length) throw new AppError('Nothing to change.', 400);
    const updated = await SupportConversation.findByIdAndUpdate(conv._id, { $set: set }, { new: true }).lean();
    if (set.priority) svc.audit(conv._id, me(req), 'priority', set.priority);
    if (set.status === 'resolved') svc.audit(conv._id, me(req), 'resolved', null);
    if (set.status === 'open') svc.audit(conv._id, me(req), 'reopened', null);
    res.status(200).json({ status: 'success', data: { conversation: queueView(updated) } });
  } catch (err) { next(err); }
};

/** GET /api/admin/support/agents  Who a conversation can be assigned to. */
exports.agents = async (req, res, next) => {
  try {
    const rows = await Admin.find({ isActive: true, role: { $in: SUPPORT_ROLES } }).select('name email role').sort({ name: 1 }).lean();
    res.status(200).json({ status: 'success', data: { me: String(req.admin._id), agents: rows.map((a) => ({ id: a._id, name: a.name || a.email, role: a.role })) } });
  } catch (err) { next(err); }
};

/* ── Help articles (main admin edits; everyone on the team reads) ────── */

function articleView(a) {
  return {
    id: a._id, slug: a.slug, category: a.category, question: a.question, answer: a.answer,
    keywords: a.keywords || [], audience: a.audience || [], published: !!a.published, order: a.order, updatedAt: a.updatedAt,
  };
}

function readArticle(body, partial) {
  const out = {};
  const b = body || {};
  const str = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
  if (!partial || b.question !== undefined) { out.question = str(b.question, 160); if (!out.question) throw new AppError('Write the question.', 400); }
  if (!partial || b.answer !== undefined) { out.answer = str(b.answer, 1200); if (!out.answer) throw new AppError('Write the answer.', 400); }
  if (!partial || b.category !== undefined) {
    if (!SupportArticle.CATEGORIES.includes(b.category)) throw new AppError('Choose a category.', 400);
    out.category = b.category;
  }
  if (b.audience !== undefined) {
    const aud = (Array.isArray(b.audience) ? b.audience : []).filter((x) => SupportArticle.AUDIENCES.includes(x));
    if (!aud.length) throw new AppError('Choose who sees it.', 400);
    out.audience = aud;
  }
  if (b.keywords !== undefined) out.keywords = (Array.isArray(b.keywords) ? b.keywords : String(b.keywords).split(','))
    .map((k) => str(k, 40)).filter(Boolean).slice(0, 20);
  if (b.published !== undefined) out.published = !!b.published;
  if (b.order !== undefined) out.order = Math.max(0, Math.min(999, Number(b.order) || 0));
  if (/, /.test(`${out.question || ''} ${out.answer || ''}`)) throw new AppError('Use a full stop or a comma instead of an em dash.', 400);
  return out;
}

/** GET /api/admin/support/articles */
exports.listArticles = async (req, res, next) => {
  try {
    const rows = await SupportArticle.find({}).sort({ category: 1, order: 1, question: 1 }).lean();
    res.status(200).json({ status: 'success', results: rows.length, data: { articles: rows.map(articleView) } });
  } catch (err) { next(err); }
};

/** POST /api/admin/support/articles  (main admin) */
exports.createArticle = async (req, res, next) => {
  try {
    const fields = readArticle(req.body, false);
    const base = String((req.body && req.body.slug) || fields.question).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'article';
    let slug = base;
    for (let i = 2; await SupportArticle.exists({ slug }); i += 1) slug = `${base}-${i}`;
    const a = await SupportArticle.create({ ...fields, slug, updatedBy: req.admin._id });
    svc.clearArticleCache();
    res.status(201).json({ status: 'success', data: { article: articleView(a) } });
  } catch (err) { next(err); }
};

/** PATCH /api/admin/support/articles/:id  (main admin) */
exports.updateArticle = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Article not found.', 404);
    const fields = readArticle(req.body, true);
    const a = await SupportArticle.findByIdAndUpdate(req.params.id, { $set: { ...fields, updatedBy: req.admin._id } }, { new: true, runValidators: true }).lean();
    if (!a) throw new AppError('Article not found.', 404);
    svc.clearArticleCache();
    res.status(200).json({ status: 'success', data: { article: articleView(a) } });
  } catch (err) { next(err); }
};

/** DELETE /api/admin/support/articles/:id  (main admin) */
exports.deleteArticle = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Article not found.', 404);
    const a = await SupportArticle.findByIdAndDelete(req.params.id).lean();
    if (!a) throw new AppError('Article not found.', 404);
    svc.clearArticleCache();
    res.status(200).json({ status: 'success' });
  } catch (err) { next(err); }
};

/* ── Support accounts (main admin) ───────────────────────────────────── */

/** GET /api/admin/support/team */
exports.listTeam = async (req, res, next) => {
  try {
    const rows = await Admin.find({ role: 'support' }).select('name email isActive lastLogin createdAt').sort({ createdAt: -1 }).lean();
    res.status(200).json({ status: 'success', data: { team: rows.map((a) => ({ id: a._id, name: a.name, email: a.email, active: a.isActive !== false, lastLogin: a.lastLogin || null })) } });
  } catch (err) { next(err); }
};

/**
 * POST /api/admin/support/team  { name, email, password }
 * A support account: the Support inbox and nothing else. The main admin
 * hands over the temporary password; the person changes it in Settings.
 */
exports.createTeamMember = async (req, res, next) => {
  try {
    const name = String((req.body && req.body.name) || '').trim().slice(0, 80);
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    const password = String((req.body && req.body.password) || '');
    if (!name) throw new AppError('Add their name.', 400);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError('Add a valid email.', 400);
    if (password.length < 12 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
      throw new AppError('Use a temporary password of at least 12 characters, with letters and numbers.', 400);
    }
    if (await Admin.exists({ email })) throw new AppError('That email already has an account.', 409);
    const a = await Admin.create({ name, email, password, role: 'support', isActive: true });
    res.status(201).json({ status: 'success', data: { member: { id: a._id, name: a.name, email: a.email, active: true } } });
  } catch (err) { next(err); }
};

/** PATCH /api/admin/support/team/:id  { active }  Support accounts only. */
exports.updateTeamMember = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Account not found.', 404);
    const active = !!(req.body && req.body.active);
    // Only a support account can be switched here: never the main admin or a sub-admin.
    const a = await Admin.findOneAndUpdate(
      { _id: req.params.id, role: 'support' },
      { $set: { isActive: active, ...(active ? {} : { sessions: [] }) } },
      { new: true },
    ).select('name email isActive').lean();
    if (!a) throw new AppError('Account not found.', 404);
    res.status(200).json({ status: 'success', data: { member: { id: a._id, name: a.name, email: a.email, active: a.isActive } } });
  } catch (err) { next(err); }
};

exports.__queueView = queueView;
