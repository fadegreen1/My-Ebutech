// models/SupportAudit.js
// What the team did to a support conversation, and when.
//
// APPEND-ONLY. There is no route that updates or deletes a row, and the
// model refuses updates outright. A record somebody can edit is a record
// nobody can rely on when a customer says "I was told my refund was approved".

'use strict';

const mongoose = require('mongoose');

const ACTIONS = [
  'created', 'assigned', 'unassigned', 'took_over', 'handed_to_ai', 'queued',
  'priority', 'resolved', 'reopened', 'note_added', 'viewed_payments', 'escalated',
];

const supportAuditSchema = new mongoose.Schema(
  {
    conversation: { type: mongoose.Schema.Types.ObjectId, ref: 'SupportConversation', required: true, index: true },
    actor: {
      type: { type: String, enum: ['admin', 'customer', 'system'], required: true },
      id: { type: mongoose.Schema.Types.ObjectId, default: null },
      name: { type: String, trim: true, maxlength: 120, default: null },
    },
    action: { type: String, enum: ACTIONS, required: true },
    detail: { type: String, trim: true, maxlength: 200, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

function refuse(next) { next(new Error('Support audit rows cannot be changed.')); }
['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace'].forEach((op) => {
  supportAuditSchema.pre(op, refuse);
});

supportAuditSchema.statics.ACTIONS = ACTIONS;

module.exports = mongoose.model('SupportAudit', supportAuditSchema);
