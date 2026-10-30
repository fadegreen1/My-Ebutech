// controllers/professionController.js
// Professions as admin-managed data. One list, read by the public application
// form, the admin worker screens and the app — so adding "Frontend Developer"
// here puts it on the application form without a deploy.

'use strict';

const mongoose = require('mongoose');
const Profession = require('../models/Profession');
const { requirementsOf } = require('../models/Profession');
const ServiceCategory = require('../models/ServiceCategory');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');

const isValidId = (id) => mongoose.Types.ObjectId.isValid(id);
const norm = (s) => String(s || '').trim().toLowerCase();

const view = (p) => ({
  _id: p._id,
  name: p.name,
  slug: p.slug,
  categories: (p.categories || []).map(String),
  showOnApplication: p.showOnApplication !== false,
  isActive: p.isActive !== false,
  displayOrder: p.displayOrder || 0,
  /* What the application form asks somebody who picks this. Always complete —
     a role seeded before the field existed still comes back with the full
     shape, so the form never has to guess. */
  requirements: requirementsOf(p),
});

/* ════════════════════════════════════════════════════════════════════════
   PUBLIC
   ════════════════════════════════════════════════════════════════════════ */

/**
 * GET /api/professions
 *   ?forApplication=1   only those offered on the worker application form
 *   ?category=<id>      only those covering that service category
 *
 * Active only. Used by the public application form, the app, and anything else
 * that needs to offer a profession — none of which should carry its own copy
 * of the list, because three copies is exactly what this replaced.
 */
exports.list = async (req, res, next) => {
  try {
    const filter = { isActive: true };
    if (req.query.forApplication === '1' || req.query.forApplication === 'true') {
      filter.showOnApplication = true;
    }
    if (req.query.category && isValidId(req.query.category)) {
      filter.categories = req.query.category;
    }
    const rows = await Profession.find(filter)
      .sort({ displayOrder: 1, name: 1 })
      .select('name slug categories showOnApplication isActive displayOrder')
      .lean();
    res.status(200).json({ status: 'success', results: rows.length, data: rows.map(view) });
  } catch (err) {
    next(err);
  }
};

/* ════════════════════════════════════════════════════════════════════════
   ADMIN
   ════════════════════════════════════════════════════════════════════════ */

/** GET /api/admin/professions — active and disabled. */
exports.adminList = async (req, res, next) => {
  try {
    const rows = await Profession.find({})
      .sort({ displayOrder: 1, name: 1 })
      .lean();
    res.status(200).json({ status: 'success', results: rows.length, data: rows.map(view) });
  } catch (err) {
    next(err);
  }
};

/** Keep only ids that are real categories, so a stale form can't store rubbish. */
async function cleanCategories(ids) {
  if (ids === undefined) return undefined;
  const wanted = (Array.isArray(ids) ? ids : []).filter(isValidId);
  if (!wanted.length) return [];
  const found = await ServiceCategory.find({ _id: { $in: wanted } }).select('_id').lean();
  return found.map((c) => c._id);
}

/** POST /api/admin/professions */
exports.create = async (req, res, next) => {
  try {
    const { name, categories, showOnApplication, isActive, displayOrder } = req.body || {};
    const clean = String(name || '').trim();
    if (!clean) return next(new AppError('A profession name is required.', 400));

    const profession = await Profession.create({
      name: clean,
      categories: (await cleanCategories(categories)) || [],
      showOnApplication: showOnApplication !== false,
      isActive: isActive !== false,
      displayOrder: Number.isFinite(Number(displayOrder)) ? Number(displayOrder) : 0,
    });
    res.status(201).json({ status: 'success', data: view(profession) });
  } catch (err) {
    if (err.code === 11000) return next(new AppError('That profession already exists.', 409));
    next(err);
  }
};

/** PATCH /api/admin/professions/:id */
exports.update = async (req, res, next) => {
  try {
    const { name, categories, showOnApplication, isActive, displayOrder } = req.body || {};
    const patch = {};
    if (name !== undefined) {
      const clean = String(name).trim();
      if (!clean) return next(new AppError('A profession name is required.', 400));
      patch.name = clean;
    }
    // Only touched when the request carried the key — otherwise a partial
    // PATCH (the enable/disable toggle) would silently wipe the category links,
    // which are what make the contextual profession work at all.
    const cats = await cleanCategories(categories);
    if (cats !== undefined) patch.categories = cats;
    if (showOnApplication !== undefined) patch.showOnApplication = !!showOnApplication;
    if (isActive !== undefined) patch.isActive = !!isActive;
    if (displayOrder !== undefined && Number.isFinite(Number(displayOrder))) {
      patch.displayOrder = Number(displayOrder);
    }

    const profession = await Profession.findByIdAndUpdate(req.params.id, patch, {
      new: true, runValidators: true,
    });
    if (!profession) return next(new AppError('Profession not found.', 404));
    res.status(200).json({ status: 'success', data: view(profession) });
  } catch (err) {
    if (err.code === 11000) return next(new AppError('That profession already exists.', 409));
    next(err);
  }
};

/**
 * DELETE /api/admin/professions/:id
 *
 * Refused while any worker still holds it. Deleting would leave those workers
 * labelled with something that no longer exists anywhere — and the honest fix
 * for "we have enough drivers" is to stop offering it on the application form,
 * which is what showOnApplication is for.
 */
exports.remove = async (req, res, next) => {
  try {
    const profession = await Profession.findById(req.params.id);
    if (!profession) return next(new AppError('Profession not found.', 404));

    const Worker = require('../models/Worker');
    const inUse = await Worker.countDocuments({
      $or: [{ profession: profession.name }, { professions: profession.name }],
    });
    if (inUse > 0) {
      return next(new AppError(
        `${inUse} worker${inUse === 1 ? '' : 's'} still ${inUse === 1 ? 'holds' : 'hold'} this profession. `
        + 'Turn off "Show on application form" to stop new applicants choosing it, '
        + 'or move those workers to another profession first.',
        409,
      ));
    }

    await Profession.findByIdAndDelete(profession._id);
    res.status(200).json({ status: 'success', data: null, message: 'Profession removed.' });
  } catch (err) {
    next(err);
  }
};

/**
 * Create any of these profession names that don't exist yet, and link them all
 * to one category. Used by the category modal so adding "Web Development"
 * can create Frontend / Backend / Full Stack Developer in the same step
 * instead of sending an admin to a second screen to do it by hand.
 *
 * Idempotent, and never throws — a category save must not fail because a
 * profession could not be attached to it.
 *
 * @returns {Promise<string[]>} the names now linked to the category
 */
exports.attachToCategory = async (names, categoryId) => {
  const wanted = (Array.isArray(names) ? names : [])
    .map((n) => String(n || '').trim())
    .filter(Boolean)
    .slice(0, 20);
  if (!wanted.length || !isValidId(categoryId)) return [];

  try {
    const existing = await Profession.find({}).select('name categories').lean();
    const byName = new Map(existing.map((p) => [norm(p.name), p]));
    const linked = [];

    for (const name of wanted) {
      const found = byName.get(norm(name));
      if (found) {
        // Already exists — just make sure it covers this category.
        await Profession.updateOne({ _id: found._id }, { $addToSet: { categories: categoryId } });
      } else {
        await Profession.create({
          name,
          categories: [categoryId],
          showOnApplication: true,
          isActive: true,
          displayOrder: existing.length + linked.length,
        });
      }
      linked.push(name);
    }
    return linked;
  } catch (err) {
    logger.warn(`attachToCategory failed: ${err.message}`);
    return [];
  }
};

/** Is this a profession EBUTECH actually recognises? */
exports.isKnownProfession = async (name) => {
  const clean = String(name || '').trim();
  if (!clean) return false;
  try {
    const hit = await Profession.findOne({
      name: new RegExp(`^${clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      isActive: true,
    }).select('_id').lean();
    return !!hit;
  } catch {
    // Fail open. A validation helper that cannot read the database must not be
    // the thing that stops an admin creating a worker.
    return true;
  }
};
