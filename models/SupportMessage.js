// models/SupportMessage.js
// What a customer can see in an EBUTECH Support conversation, and only that.
// Internal notes are a different collection (SupportNote) on purpose.
//
// `articles` and `actions` are how the assistant's reply is drawn: an answer
// can carry up to three help articles as cards, and a few quick replies
// ("That helped", "Talk to a person") as chips. Both are plain data; the
// clients draw them, and a chip sends its label as an ordinary message.

'use strict';

const mongoose = require('mongoose');

const supportMessageSchema = new mongoose.Schema(
  {
    conversation: { type: mongoose.Schema.Types.ObjectId, ref: 'SupportConversation', required: true },
    from: { type: String, enum: ['customer', 'agent', 'ai', 'system'], required: true },

    /* Who, for an agent: the admin id (never sent to the customer) and the
       first name they are shown by. */
    author: {
      admin: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
      name: { type: String, trim: true, maxlength: 60, default: null },
    },

    body: { type: String, trim: true, maxlength: 4000, default: '' },
    /* True when utils/supportRedact.js removed a card number or a PIN. */
    redacted: { type: Boolean, default: false },

    articles: [{
      _id: false,
      slug: String,
      question: String,
      answer: String,
    }],
    actions: [{ type: String, maxlength: 40 }],

    /* Which engine wrote an assistant message: faq, claude, groq, or rules
       (the hand-over gate). The daily AI cap is counted from this; the
       customer never sees it. */
    via: { type: String, default: null },

    /* The sender's own id for this message, so a retry after a dropped
       connection stores it once. */
    clientMsgId: { type: String, trim: true, maxlength: 64, default: null },
  },
  { timestamps: true },
);

supportMessageSchema.index({ conversation: 1, createdAt: 1 });
supportMessageSchema.index(
  { conversation: 1, clientMsgId: 1 },
  { unique: true, partialFilterExpression: { clientMsgId: { $type: 'string' } } },
);

module.exports = mongoose.model('SupportMessage', supportMessageSchema);
