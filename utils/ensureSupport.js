// utils/ensureSupport.js
// EBUTECH Support at boot: its indexes, the starter help articles, and the
// daily sweep that keeps the 24-month retention honest.
//
//   · ARTICLES are inserted by slug only when missing. An answer the team has
//     edited in the dashboard is never overwritten by a deploy, and one they
//     deleted stays deleted only if they unpublish it instead (a deleted slug
//     comes back on the next boot, which is the safer failure).
//   · RETENTION: a conversation expires 24 months after creation by TTL on
//     `expiresAt` (models/SupportConversation.js); each new message pushes it
//     out again. The sweep removes the messages, notes and audit rows whose
//     conversation is gone.
// Never fatal: support being slow to start must not stop the site starting.

'use strict';

const logger = require('./logger');

async function ensureSupport() {
  try {
    const SupportArticle = require('../models/SupportArticle');
    const models = ['SupportConversation', 'SupportMessage', 'SupportNote', 'SupportAudit', 'SupportArticle']
      .map((n) => require(`../models/${n}`));
    await Promise.all(models.map((m) => m.createIndexes().catch((e) => logger.warn(`Support index ${m.modelName}: ${e.message}`))));

    const seed = require('./supportArticlesSeed');
    const have = new Set((await SupportArticle.find({}).select('slug').lean()).map((a) => a.slug));
    const missing = seed.filter((a) => !have.has(a.slug));
    if (missing.length) {
      await SupportArticle.insertMany(missing, { ordered: false });
      logger.info(`Support: seeded ${missing.length} help article(s)`);
    }
  } catch (e) {
    logger.warn(`Support setup skipped: ${e.message}`);
  }
}

/** Remove the messages, notes and audit rows of conversations that have expired. */
async function sweepOrphans() {
  try {
    const SupportConversation = require('../models/SupportConversation');
    const kids = ['SupportMessage', 'SupportNote', 'SupportAudit'].map((n) => require(`../models/${n}`));
    for (const M of kids) {
      const ids = await M.distinct('conversation');
      if (!ids.length) continue;
      const alive = new Set((await SupportConversation.find({ _id: { $in: ids } }).select('_id').lean()).map((c) => String(c._id)));
      const gone = ids.filter((id) => !alive.has(String(id)));
      if (gone.length) await M.deleteMany({ conversation: { $in: gone } });
    }
  } catch (e) {
    logger.warn(`Support retention sweep failed: ${e.message}`);
  }
}

module.exports = ensureSupport;
module.exports.sweepOrphans = sweepOrphans;
