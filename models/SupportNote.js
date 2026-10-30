// models/SupportNote.js
// A team member's internal note on a support conversation.
//
// ITS OWN COLLECTION, so it cannot leak. A note stored as a message with an
// `internal: true` flag is one forgotten filter away from a customer reading
// "this one is a time-waster". Nothing under the customer routes imports this
// model; scripts/check-support.js fails if anything does.

'use strict';

const mongoose = require('mongoose');

const supportNoteSchema = new mongoose.Schema(
  {
    conversation: { type: mongoose.Schema.Types.ObjectId, ref: 'SupportConversation', required: true, index: true },
    admin: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', required: true },
    adminName: { type: String, trim: true, maxlength: 120 },
    body: { type: String, trim: true, required: true, maxlength: 2000 },
  },
  { timestamps: true },
);

module.exports = mongoose.model('SupportNote', supportNoteSchema);
