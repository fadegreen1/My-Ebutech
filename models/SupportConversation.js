// models/SupportConversation.js
// One conversation between a client or a worker and EBUTECH Support.
//
// WHO ANSWERS NEXT is `handler`, and it is the one field the whole feature
// turns on:
//   'ai'     the assistant answers (the built-in FAQ assistant, or an AI model
//            when a key is configured: utils/supportAssistant.js);
//   'queue'  waiting for a person; the assistant is silent;
//   'agent'  a team member has it; the assistant is silent.
// A team member replying moves it to 'agent' in the same atomic update that
// stores the reply, so an assistant answer still in flight is discarded
// rather than posted beside a person's (see `ai.lockUntil`).
//
// Internal notes are NOT here and not in SupportMessage: they live in
// SupportNote, so no customer route can return one by a filter mistake.
//
// docs/SUPPORT-PLAN.md has the whole design.

'use strict';

const mongoose = require('mongoose');

const TOPICS = ['booking', 'payment', 'shop', 'account', 'safety', 'jobs', 'earnings', 'other'];
const STATUSES = ['open', 'resolved'];
const HANDLERS = ['ai', 'queue', 'agent'];
const PRIORITIES = ['normal', 'high', 'urgent'];

/* 24 months after it was last touched, a conversation and its messages go.
   The owner's decision (docs/SUPPORT-PLAN.md, decision 5). */
const RETENTION_SECONDS = 24 * 30 * 24 * 60 * 60;

const supportConversationSchema = new mongoose.Schema(
  {
    customer: {
      kind: { type: String, enum: ['client', 'worker'], required: true },
      client: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', default: null },
      worker: { type: mongoose.Schema.Types.ObjectId, ref: 'Worker', default: null },
      /* A display name frozen at creation, for the inbox list. The live
         record is read for anything that matters. */
      name: { type: String, trim: true, maxlength: 120 },
    },

    topic: { type: String, enum: TOPICS, default: 'other' },

    /* What it is about, ownership-checked when it was attached: a booking's
       tracking code or a shop order's number. Never trusted afterwards: every
       read resolves it again against the customer. */
    context: {
      kind: { type: String, enum: ['booking', 'order', null], default: null },
      ref: { type: String, trim: true, maxlength: 40, default: null },
    },

    status: { type: String, enum: STATUSES, default: 'open', index: true },
    handler: { type: String, enum: HANDLERS, default: 'ai' },
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
    assignedName: { type: String, trim: true, maxlength: 120, default: null },
    priority: { type: String, enum: PRIORITIES, default: 'normal' },

    lastMessageAt: { type: Date, default: Date.now },
    lastPreview: { type: String, trim: true, maxlength: 120, default: '' },
    lastFrom: { type: String, enum: ['customer', 'agent', 'ai', 'system'], default: 'customer' },

    customerUnread: { type: Number, default: 0, min: 0 },
    agentUnread: { type: Number, default: 0, min: 0 },

    escalation: {
      reason: { type: String, trim: true, maxlength: 60, default: null },
      at: { type: Date, default: null },
    },

    ai: {
      turns: { type: Number, default: 0 },
      /* Taken atomically before the assistant starts a turn and checked again
         before it posts. An agent's reply clears `handler: 'ai'`, which is
         what makes a late assistant answer a no-op. */
      lockUntil: { type: Date, default: null },
      provider: { type: String, default: null },  // last provider used: faq | claude | groq
      inputTokens: { type: Number, default: 0 },
      outputTokens: { type: Number, default: 0 },
    },

    rating: { type: Number, min: 1, max: 5, default: null },
    resolvedAt: { type: Date, default: null },
    resolvedBy: { type: String, trim: true, maxlength: 120, default: null },

    /* The retention clock: TTL removes the conversation 24 months after this.
       Messages, notes and audit rows are removed with it by ensureSupport. */
    expiresAt: { type: Date, default: () => new Date(Date.now() + RETENTION_SECONDS * 1000) },
  },
  { timestamps: true },
);

supportConversationSchema.index({ 'customer.client': 1, lastMessageAt: -1 });
supportConversationSchema.index({ 'customer.worker': 1, lastMessageAt: -1 });
supportConversationSchema.index({ status: 1, handler: 1, priority: -1, lastMessageAt: -1 });
supportConversationSchema.index({ assignedTo: 1, status: 1, lastMessageAt: -1 });
supportConversationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

supportConversationSchema.statics.TOPICS = TOPICS;
supportConversationSchema.statics.HANDLERS = HANDLERS;
supportConversationSchema.statics.PRIORITIES = PRIORITIES;
supportConversationSchema.statics.RETENTION_SECONDS = RETENTION_SECONDS;

module.exports = mongoose.model('SupportConversation', supportConversationSchema);
