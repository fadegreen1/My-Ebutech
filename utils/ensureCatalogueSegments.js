// utils/ensureCatalogueSegments.js
// One-time backfill of ServiceCategory.segments, run on boot after the DB
// connects — same pattern as ensureAdmins / ensureCatalogueIndexes.
//
// Why this exists
// ---------------
// Which categories appear on /residential, /commercial and /institutions used
// to be a hardcoded list of category NAMES in utils/segmentRules.js. That list
// could only be changed by editing code and redeploying, and — the part that
// actually bit — a category created in the admin panel was in none of the three
// lists, so it appeared on none of the three pages. Web Development was added
// and simply never showed up.
//
// The scoping now lives on the category itself, where an admin can edit it. An
// empty `segments` array means "every audience", so a new category is visible
// by default instead of invisible by default.
//
// This migration carries the old lists across so nothing moves on the live site
// the day it ships: a category that was scoped to two audiences stays scoped to
// those two. Categories in all three lists (and any category the old rules
// never mentioned) get [] — every audience.
//
// It only writes to categories with no `segments` field at all, so it runs once
// and never again overrules an admin's later choice. Idempotent, and safe to
// leave in place permanently.

'use strict';

const ServiceCategory = require('../models/ServiceCategory');
const segmentRules = require('./segmentRules');
const logger = require('./logger');

const SEGMENTS = ['residential', 'commercial', 'institutions'];

/**
 * Invert the old per-segment lists into per-category segment arrays.
 * @returns {Map<string, string[]>} lowercased category name → segments
 */
function segmentsByCategoryName() {
  const map = new Map();
  SEGMENTS.forEach((seg) => {
    const rule = segmentRules[seg];
    if (!rule || !Array.isArray(rule.categories)) return;
    rule.categories.forEach((name) => {
      const key = String(name || '').trim().toLowerCase();
      if (!key) return;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(seg);
    });
  });
  // In every list means unrestricted, which is [] — the same value the model
  // defaults to, and the one that keeps including a segment added later.
  map.forEach((segs, key) => {
    if (segs.length === SEGMENTS.length) map.set(key, []);
  });
  return map;
}

async function ensureCatalogueSegments() {
  try {
    const pending = await ServiceCategory.find({ segments: { $exists: false } })
      .select('_id name')
      .lean();
    if (!pending.length) return;

    const rules = segmentsByCategoryName();
    const ops = pending.map((cat) => ({
      updateOne: {
        filter: { _id: cat._id },
        // A category the old rules never mentioned gets [] — visible
        // everywhere. That is the fix, not an oversight: invisible-by-default
        // is what made this a bug in the first place.
        update: { $set: { segments: rules.get(String(cat.name || '').trim().toLowerCase()) || [] } },
      },
    }));

    const res = await ServiceCategory.bulkWrite(ops, { ordered: false });
    logger.info(
      `Catalogue segments backfill: scoped ${res.modifiedCount || 0} categor`
      + `${(res.modifiedCount || 0) === 1 ? 'y' : 'ies'} from the previous hardcoded rules.`,
    );
  } catch (err) {
    // Never block boot for this. The site works without it — every category
    // simply shows on every audience form, which is the safe direction to fail.
    logger.warn(`Catalogue segments backfill skipped: ${err.message}`);
  }
}

module.exports = ensureCatalogueSegments;
module.exports.segmentsByCategoryName = segmentsByCategoryName;
