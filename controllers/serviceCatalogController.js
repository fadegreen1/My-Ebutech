// controllers/serviceCatalogController.js
// Manages the 2-level Service Catalogue: Service Category → Specific Service.
//
// The catalogue used to have a middle "Service Group" layer. It was removed —
// the booking form and the admin both present Category → Service directly.
// Every Service already carried a denormalized `category`, so grouping services
// by category needs no data migration: the tree below reads services straight
// off their category and ignores any legacy `group` ref.
//
//  • Public endpoint  GET /api/services/tree   – active items only, used to
//    populate the booking form's cascading dropdowns.
//  • Admin endpoints  (/api/admin/services/*)  – full CRUD on categories and
//    services so admins manage the catalogue without touching code.
//
// Backward compatibility: the public tree still emits a single synthetic
// `groups` entry per category (name "General Services") wrapping that category's
// services, so older mobile-app builds that read `category.groups[].services`
// keep working until they switch to `category.services`. New clients read
// `category.services` directly. See docs/BACKEND-REQUESTS.md.

const mongoose = require('mongoose');
const ServiceCategory = require('../models/ServiceCategory');
const Service = require('../models/Service');
const AppError = require('../utils/AppError');
const { resolveDeliveryMode, isRemoteSelection } = require('../utils/deliveryMode');
const { serviceAllowed } = require('../utils/serviceFilter');
const { attachToCategory } = require('./professionController');

/** The audience forms a category can be scoped to. */
const SEGMENTS = ['residential', 'commercial', 'institutions'];

/** Normalise whatever the admin panel sent into a clean segment array. */
function cleanSegments(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return [];
  const out = value.map((s) => String(s || '').trim().toLowerCase()).filter((s) => SEGMENTS.includes(s));
  // De-duped, and "all three ticked" is stored as [] — the same meaning as
  // "none ticked", and the form's own default. Storing it as [] means a
  // segment added later automatically includes these categories too.
  const unique = [...new Set(out)];
  return unique.length === SEGMENTS.length ? [] : unique;
}

/** A service's own mode; anything unrecognised means "follow the category". */
function cleanServiceMode(value) {
  const v = String(value || '').trim().toLowerCase();
  return v === 'onsite' || v === 'remote' ? v : 'inherit';
}

/**
 * Narrow a full catalogue tree to one audience.
 *
 * Exported and pure so it can be checked directly against fixtures — the bug
 * this replaces was a rule that existed in two places and drifted, so a rule
 * nothing can verify is not an improvement on it.
 *
 * An unknown or absent segment returns the tree untouched. A form showing too
 * much is a bad form; a form showing nothing is a broken one, and that is the
 * failure that brought us here.
 *
 * @param {Array} tree     output of buildTree()
 * @param {string} segment 'residential' | 'commercial' | 'institutions'
 */
function scopeTreeToSegment(tree, segment) {
  const seg = String(segment || '').trim().toLowerCase();
  if (!SEGMENTS.includes(seg)) return tree;
  return tree
    // 1. Categories an admin scoped to this audience. [] means every audience.
    .filter((cat) => !(cat.segments || []).length || cat.segments.includes(seg))
    // 2. Services whose own name marks them for a different audience — "Church
    //    CCTV" off the residential form. A name with no audience word in it is
    //    generic and shows everywhere, so this can never hide a new service.
    .map((cat) => ({ ...cat, services: (cat.services || []).filter((s) => serviceAllowed(s.name, seg)) }))
    // 3. Anything left with nothing in it.
    .filter((cat) => cat.services.length > 0)
    // 4. Keep the legacy `groups` shim consistent with the filtered services,
    //    or an older app build would still show what we just removed.
    .map((cat) => ({ ...cat, groups: (cat.groups || []).map((g) => ({ ...g, services: cat.services })) }));
}

exports.scopeTreeToSegment = scopeTreeToSegment;
exports.cleanSegments = cleanSegments;
exports.SEGMENTS = SEGMENTS;

const isValidId = (id) => mongoose.Types.ObjectId.isValid(id);

/* ════════════════════════════════════════════════════════════════════════
   TREE BUILDER
   ════════════════════════════════════════════════════════════════════════ */

/**
 * Build the nested Category → Service tree.
 * @param {boolean} activeOnly – when true, filters out disabled items.
 */
async function buildTree(activeOnly) {
  const catFilter = activeOnly ? { isActive: true } : {};
  const serviceFilter = activeOnly ? { isActive: true } : {};

  const [categories, services] = await Promise.all([
    ServiceCategory.find(catFilter).sort({ displayOrder: 1, name: 1 }).lean(),
    Service.find(serviceFilter).sort({ displayOrder: 1, name: 1 }).lean(),
  ]);

  // Group services by their (denormalized) category, deduping by lowercased
  // name so any pre-flatten duplicate rows (e.g. a service that lived in two
  // groups of the same category) collapse to one entry.
  const servicesByCategory = new Map();
  const seenByCategory = new Map();
  services.forEach((s) => {
    const key = String(s.category);
    if (!servicesByCategory.has(key)) { servicesByCategory.set(key, []); seenByCategory.set(key, new Set()); }
    const nameKey = String(s.name || '').trim().toLowerCase();
    if (seenByCategory.get(key).has(nameKey)) return;
    seenByCategory.get(key).add(nameKey);
    servicesByCategory.get(key).push({
      _id: s._id,
      name: s.name,
      slug: s.slug,
      isActive: s.isActive,
      displayOrder: s.displayOrder,
      // Raw setting (for the admin panel) and the resolved answer (for every
      // client), so nothing downstream has to re-implement the inherit rule.
      deliveryMode: s.deliveryMode || 'inherit',
      // `isRemote` is added below, where the category is in hand to inherit from.
    });
  });

  return categories.map((cat) => {
    const svcs = (servicesByCategory.get(String(cat._id)) || []).map((s) => ({
      ...s,
      isRemote: resolveDeliveryMode(cat, s) === 'remote',
    }));
    return {
      _id: cat._id,
      name: cat.name,
      slug: cat.slug,
      icon: cat.icon,
      description: cat.description,
      isActive: cat.isActive,
      displayOrder: cat.displayOrder,
      // [] means every audience. See the note on the model.
      segments: Array.isArray(cat.segments) ? cat.segments : [],
      deliveryMode: cat.deliveryMode || 'onsite',
      isRemote: (cat.deliveryMode || 'onsite') === 'remote',
      /* HOW MANY SERVICES ONE BOOKING MAY HOLD, so both clients read the number
         instead of hardcoding it. The app hardcoded three; the real answer is
         five for a trade and ONE for Web Development, because a backend
         developer is not a frontend developer. Here for the same reason every
         URL lives in one file: change it in the admin and every client is
         correct on its next launch, with no app release. */
      maxServicesPerBooking: Number(cat.maxServicesPerBooking) > 0
        ? Number(cat.maxServicesPerBooking) : 5,
      /* Several professions are one trade here — a different axis entirely, and
         Web Development is the exception to both in opposite directions. The
         app does not need it, but a client that wants to say "one of these
         people can cover all of it" has the fact available. */
      allowsMultipleProfessions: !!cat.allowsMultipleProfessions,
      services: svcs,
      // Compatibility shim for older app builds — a single implicit group.
      groups: [
        {
          _id: cat._id,           // reuse the category id; group ids are no longer meaningful
          name: 'General Services',
          slug: 'general-services',
          isActive: true,
          displayOrder: 0,
          services: svcs,
        },
      ],
    };
  });
}

/**
 * GET /api/services/tree — public (active only).
 * GET /api/services/tree?segment=residential — scoped to one audience.
 *
 * The scoping used to live in two places at once: a hardcoded list of category
 * names in utils/segmentRules.js, injected into the page, and a copy of the
 * service-name keyword rules in public/script.js because the browser cannot
 * require a Node module. A category added in the admin panel was in neither,
 * so it appeared on no audience page at all — which is exactly what happened
 * to Web Development.
 *
 * It is one question now, answered here, by data an admin controls. An unknown
 * or absent segment returns everything rather than nothing: a form that shows
 * too much is a bad form, a form that shows nothing is a broken one.
 */
exports.getPublicTree = async (req, res, next) => {
  try {
    const full = await buildTree(true);
    const tree = scopeTreeToSegment(full, req.query.segment);
    res.status(200).json({ status: 'success', results: tree.length, data: tree });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/admin/services/tree — admin (active + disabled).
 */
exports.getAdminTree = async (req, res, next) => {
  try {
    const tree = await buildTree(false);
    res.status(200).json({ status: 'success', results: tree.length, data: tree });
  } catch (err) {
    next(err);
  }
};

/**
 * Validate & snapshot the chosen category/service for a booking, so historical
 * requests stay accurate even if the catalogue changes later.
 *
 * `groupId` is accepted but IGNORED — kept in the signature so older clients
 * that still send `serviceGroupId` don't error. Only the category and service
 * are validated, and the service must belong to the category.
 */
exports.resolveSelection = async ({ categoryId, serviceId, serviceIds }) => {
  /* ONE OR SEVERAL, because a homeowner asking for switches, sockets and a
     rewire is describing one visit. `serviceIds` is the array; `serviceId` is
     still accepted and still works, because every shipped client sends it and
     a booking form that stops working is worse than one that books less.

     De-duplicated, and ORDER IS KEPT: the first is what `specificService`
     mirrors and what every existing reader shows, so "the main thing" is the
     one the client picked first rather than whichever survived a Set. */
  const wanted = [];
  const seen = new Set();
  [].concat(serviceIds || [], serviceId || []).forEach((raw) => {
    const id = String(raw || '').trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    wanted.push(id);
  });

  if (!isValidId(categoryId) || !wanted.length || wanted.some((id) => !isValidId(id))) {
    throw new AppError('Invalid service selection.', 422);
  }

  const [category, services] = await Promise.all([
    ServiceCategory.findById(categoryId),
    Service.find({ _id: { $in: wanted } }),
  ]);

  if (!category || !category.isActive) {
    throw new AppError('Selected service category is no longer available.', 422);
  }

  /* ── THE CAP IS THE CATEGORY'S, NOT A CONSTANT (see the field's own note) ──
     Checked here rather than trusted from the form, because this endpoint takes
     a plain multipart POST from anywhere and client-side validation is advice.
     The message names the number and the category, so a client who hits it
     knows what to do instead of being told "invalid". */
  const cap = Number(category.maxServicesPerBooking) > 0
    ? Number(category.maxServicesPerBooking) : 5;
  if (wanted.length > cap) {
    throw new AppError(
      cap === 1
        ? `${category.name} is booked one service at a time — each one is its own piece of work, `
          + 'and a professional who does one of them often does not do the others. '
          + 'Please book them separately.'
        : `You can book up to ${cap} ${category.name} services in one request. `
          + `Please remove ${wanted.length - cap} and book ${wanted.length - cap === 1 ? 'it' : 'them'} separately.`,
      422,
    );
  }

  // Resolved in the order the client chose, so the first stays the first.
  const byId = new Map(services.map((s) => [String(s._id), s]));
  const resolved = wanted.map((id) => {
    const s = byId.get(id);
    if (!s || !s.isActive || String(s.category) !== String(categoryId)) {
      throw new AppError('Selected service is no longer available.', 422);
    }
    return s;
  });

  /* ── ONE BOOKING CANNOT BE HALF AT YOUR DOOR ──────────────────────────────
     `deliveryMode` is per service with a category fallback, so a mostly-onsite
     category can hold one remote service. Bundling one of each would produce a
     booking whose lifecycle has to both include and skip the journey: the
     worker would be asked to validate an arrival code at an address nobody is
     visiting, or the client would be told nobody is coming to a job at their
     house. Refused with the reason, rather than resolved to a guess. */
  const modes = new Set(resolved.map((s) => (isRemoteSelection(category, s) ? 'remote' : 'onsite')));
  if (modes.size > 1) {
    throw new AppError(
      'Those services cannot go in one booking: one of them is done remotely and another needs '
      + 'somebody at your address. Please book them separately.',
      422,
    );
  }

  return {
    serviceCategory: { id: category._id, name: category.name },
    // Everything booked, in the order chosen.
    services: resolved.map((s) => ({ id: s._id, name: s.name })),
    // The first of them. Still returned under its old name because roughly
    // thirty things read it — see the note on ContactInquiry.services.
    specificService: { id: resolved[0]._id, name: resolved[0].name },
    // Resolved once, here, and stamped onto the booking by the caller. Never
    // recomputed afterwards — see the note in utils/deliveryMode.js about why a
    // catalogue change must not rewrite a job already under way.
    isRemote: modes.has('remote'),
  };
};

/* ════════════════════════════════════════════════════════════════════════
   ADMIN CRUD — SERVICE CATEGORY
   ════════════════════════════════════════════════════════════════════════ */

exports.createCategory = async (req, res, next) => {
  try {
    const {
      name, icon, description, isActive, displayOrder, segments, deliveryMode,
      allowsMultipleProfessions, maxServicesPerBooking,
    } = req.body;
    const category = await ServiceCategory.create({
      name, icon, description, isActive, displayOrder,
      segments: cleanSegments(segments) || [],
      deliveryMode: deliveryMode === 'remote' ? 'remote' : 'onsite',
      /* "Several professions here are the same trade" — see the field's note on
         models/ServiceCategory.js. Settable so that a second such category
         never needs a deploy; false unless asked for, because the default is
         the one that cannot send a solar engineer to an AC job. */
      allowsMultipleProfessions: allowsMultipleProfessions === true || allowsMultipleProfessions === 'true',
      /* How much work one booking may contain. Five unless told otherwise —
         an electrician does three electrical jobs in a visit; a backend
         developer is not a frontend developer. See the field's own note. */
      maxServicesPerBooking: Number(maxServicesPerBooking) > 0 ? Number(maxServicesPerBooking) : 5,
    });

    // Create and link the professions this category needs, in the same step.
    // Adding "Web Development" and then discovering nobody can apply to work
    // on it — because no profession covers it — is the shape of problem this
    // avoids. Best-effort: a category must not fail to save over a job title.
    const linkedProfessions = await attachToCategory(req.body.professions, category._id);

    res.status(201).json({ status: 'success', data: { ...category.toObject(), linkedProfessions } });
  } catch (err) {
    if (err.code === 11000) return next(new AppError('A category with this name already exists.', 409));
    next(err);
  }
};

exports.updateCategory = async (req, res, next) => {
  try {
    const {
      name, icon, description, isActive, displayOrder, segments, deliveryMode,
      allowsMultipleProfessions, maxServicesPerBooking,
    } = req.body;
    const patch = { name, icon, description, isActive, displayOrder };
    // `segments` is only touched when the request actually carried it —
    // omitUndefined would otherwise be the only thing standing between a
    // partial PATCH (say, the enable/disable toggle) and silently wiping the
    // audience scoping. cleanSegments returns undefined for an absent key.
    const segs = cleanSegments(segments);
    if (segs !== undefined) patch.segments = segs;
    if (deliveryMode !== undefined) patch.deliveryMode = deliveryMode === 'remote' ? 'remote' : 'onsite';
    // Only when the request carried it, for the same reason as `segments`: a
    // partial PATCH must not silently turn the flag off.
    if (allowsMultipleProfessions !== undefined) {
      patch.allowsMultipleProfessions = allowsMultipleProfessions === true || allowsMultipleProfessions === 'true';
    }
    // Same partial-PATCH care as `segments`: only when the request carried it.
    if (maxServicesPerBooking !== undefined && Number(maxServicesPerBooking) > 0) {
      patch.maxServicesPerBooking = Math.min(10, Math.max(1, Number(maxServicesPerBooking)));
    }
    const category = await ServiceCategory.findByIdAndUpdate(
      req.params.id,
      patch,
      { new: true, runValidators: true, omitUndefined: true }
    );
    if (!category) return next(new AppError('Service category not found.', 404));

    const linkedProfessions = await attachToCategory(req.body.professions, category._id);

    res.status(200).json({ status: 'success', data: { ...category.toObject(), linkedProfessions } });
  } catch (err) {
    if (err.code === 11000) return next(new AppError('A category with this name already exists.', 409));
    next(err);
  }
};

exports.deleteCategory = async (req, res, next) => {
  try {
    const category = await ServiceCategory.findById(req.params.id);
    if (!category) return next(new AppError('Service category not found.', 404));

    // Cascade: remove every service under this category.
    const removed = await Service.deleteMany({ category: category._id });
    await ServiceCategory.findByIdAndDelete(category._id);

    res.status(200).json({
      status: 'success',
      data: null,
      message: `Category and its ${removed.deletedCount} service(s) were removed.`,
    });
  } catch (err) {
    next(err);
  }
};

/* ════════════════════════════════════════════════════════════════════════
   ADMIN CRUD — SPECIFIC SERVICE (now attached directly to a category)
   ════════════════════════════════════════════════════════════════════════ */

exports.createService = async (req, res, next) => {
  try {
    const { name, category, description, isActive, displayOrder, deliveryMode } = req.body;
    if (!category || !isValidId(category)) return next(new AppError('A valid category is required.', 422));

    const parentCategory = await ServiceCategory.findById(category);
    if (!parentCategory) return next(new AppError('Parent category not found.', 404));

    const service = await Service.create({
      name, category, description, isActive, displayOrder,
      deliveryMode: cleanServiceMode(deliveryMode),
    });
    res.status(201).json({ status: 'success', data: service });
  } catch (err) {
    if (err.code === 11000) return next(new AppError('A service with this name already exists in this category.', 409));
    next(err);
  }
};

exports.updateService = async (req, res, next) => {
  try {
    const { name, category, description, isActive, displayOrder, deliveryMode } = req.body;

    const update = { name, description, isActive, displayOrder };
    if (deliveryMode !== undefined) update.deliveryMode = cleanServiceMode(deliveryMode);
    if (category) {
      if (!isValidId(category)) return next(new AppError('Invalid category id.', 422));
      const parentCategory = await ServiceCategory.findById(category);
      if (!parentCategory) return next(new AppError('Parent category not found.', 404));
      update.category = category;
    }

    const service = await Service.findByIdAndUpdate(req.params.id, update, {
      new: true,
      runValidators: true,
      omitUndefined: true,
    });
    if (!service) return next(new AppError('Service not found.', 404));
    res.status(200).json({ status: 'success', data: service });
  } catch (err) {
    if (err.code === 11000) return next(new AppError('A service with this name already exists in this category.', 409));
    next(err);
  }
};

exports.deleteService = async (req, res, next) => {
  try {
    const service = await Service.findByIdAndDelete(req.params.id);
    if (!service) return next(new AppError('Service not found.', 404));
    res.status(200).json({ status: 'success', data: null });
  } catch (err) {
    next(err);
  }
};

/* ════════════════════════════════════════════════════════════════════════
   SYNC FROM MASTER LIST
   POST /api/admin/services/sync  (main-admin only)
   Rebuilds the live catalogue from utils/serviceCatalogueData.js so an admin
   can push code-side catalogue changes to the live form without shell access.

   Collections are DROPPED (not just emptied) first, which also clears any
   stale indexes left over from the old 3-level schema, then rebuilt in two
   bulk inserts. Existing service requests keep their own snapshot, so history
   is unaffected.
   ════════════════════════════════════════════════════════════════════════ */
const serviceCatalogueData = require('../utils/serviceCatalogueData');

const slugify = (str) =>
  String(str).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

async function dropCollectionIfExists(model) {
  try {
    await model.collection.drop();
  } catch (err) {
    // 26 = NamespaceNotFound (collection didn't exist yet) — safe to ignore.
    if (err.code !== 26 && !/ns not found/i.test(err.message || '')) throw err;
  }
}

exports.syncCatalogueFromMaster = async (req, res, next) => {
  try {
    // Drop both collections (clears data AND stale indexes), then let Mongoose
    // rebuild the current-schema indexes on the next insert.
    await dropCollectionIfExists(Service);
    await dropCollectionIfExists(ServiceCategory);
    await Promise.all([Service.syncIndexes(), ServiceCategory.syncIndexes()]);

    // Categories (one insert).
    const catDocs = await ServiceCategory.insertMany(
      serviceCatalogueData.map((c, ci) => ({
        name: c.name,
        slug: slugify(c.name),
        icon: c.icon,
        displayOrder: ci,
        isActive: true,
        /* Carried from the master list rather than left to default. Both were
           silently dropped here before, which meant the one category that
           needs them — Web Development, remote and multi-profession — came
           back from a sync as an ordinary on-site trade: clients would have
           been told a developer was travelling to their house. */
        deliveryMode: c.deliveryMode === 'remote' ? 'remote' : 'onsite',
        allowsMultipleProfessions: c.allowsMultipleProfessions === true,
        // Five unless the master list says otherwise. Dropping it here would
        // let one "Update Catalogue" turn Web Development back into a category
        // where three unrelated engagements can be bundled into one booking.
        maxServicesPerBooking: Number(c.maxServicesPerBooking) > 0 ? Number(c.maxServicesPerBooking) : 5,
      }))
    );
    const catIdByName = new Map(catDocs.map((c) => [c.name, c._id]));

    // Services attached directly to their category (one insert), deduped by
    // name within a category to satisfy the { category, name } unique index.
    const servicesToInsert = [];
    serviceCatalogueData.forEach((c) => {
      const catId = catIdByName.get(c.name);
      const seen = new Set();
      (c.services || []).forEach((s, si) => {
        const key = String(s).trim().toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        servicesToInsert.push({
          name: s,
          slug: slugify(s),
          category: catId,
          displayOrder: si,
          isActive: true,
        });
      });
    });
    if (servicesToInsert.length) await Service.insertMany(servicesToInsert);

    res.status(200).json({
      status: 'success',
      message: 'Catalogue updated to the master list.',
      data: { created: { categories: catDocs.length, services: servicesToInsert.length } },
    });
  } catch (err) {
    next(err);
  }
};
