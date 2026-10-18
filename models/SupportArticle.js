// models/SupportArticle.js
// One help answer. The Help Center on the app, the web account and the main
// website draws these, and the assistant answers from exactly these, so a
// fact is written once and edited in one place (the admin's Support tab).
//
// Short by design: a question a customer would actually type, and an answer
// of two or three sentences. Seeded from utils/supportArticlesSeed.js.

'use strict';

const mongoose = require('mongoose');

const CATEGORIES = ['orders', 'payments', 'bookings', 'account', 'safety', 'jobs', 'earnings'];
const AUDIENCES = ['client', 'worker', 'public'];

const supportArticleSchema = new mongoose.Schema(
  {
    slug: { type: String, required: true, unique: true, trim: true, lowercase: true, maxlength: 80 },
    category: { type: String, enum: CATEGORIES, required: true, index: true },
    question: { type: String, required: true, trim: true, maxlength: 160 },
    answer: { type: String, required: true, trim: true, maxlength: 1200 },
    /* Words a customer might use that the question does not ("money back"
       for a refund question). Search only; never shown. */
    keywords: { type: [String], default: [] },
    audience: { type: [String], enum: AUDIENCES, default: ['client', 'public'] },
    published: { type: Boolean, default: true },
    order: { type: Number, default: 100 },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  },
  { timestamps: true },
);

supportArticleSchema.index({ published: 1, category: 1, order: 1 });

supportArticleSchema.statics.CATEGORIES = CATEGORIES;
supportArticleSchema.statics.AUDIENCES = AUDIENCES;

module.exports = mongoose.model('SupportArticle', supportArticleSchema);
