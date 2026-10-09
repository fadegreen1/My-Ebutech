// controllers/servicePriceController.js
// THE PRICE GRID, and the tools to fill it quickly.
//
// There are a few hundred cells here — every service × every building type —
// and a grid nobody can fill is a grid that stays empty, which is the same as
// not having built it. So this file is shaped around how somebody with a
// spreadsheet and an afternoon actually works:
//
//   GET  /price-grid?categoryId=…     one category, all its services, all
//                                     building types, in ONE response, so the
//                                     admin page is a table and not 200 reads
//   PUT  /price-grid/cell             one cell
//   POST /price-grid/bulk             many cells, or one band ACROSS several
//                                     building types in a single call — which
//                                     is the common move: a socket costs the
//                                     same in a shop as in a house
//   POST /price-grid/import           paste from a spreadsheet
//   GET  /price-grid/coverage         what is still unpriced, as a worklist
//
// `bulk` carrying `propertyTypeIds` is the difference between this being usable
// and not. Most services are flat across small buildings and only diverge at
// school/factory scale, so "this band, these six types, go" is the gesture an
// admin makes over and over.
//
// WHO MAY TOUCH IT
// ----------------
// Reading: any admin — a sub-admin dispatching a job needs to see what EBUTECH
// quoted. Writing: main admin only, exactly like the catalogue it prices. A
// price is a commercial commitment and the band also sets the ceiling under
// which a worker can bill a client without anybody approving it (see
// utils/estimator.js → withinBand), so widening a band quietly widens that
// ceiling. That is not a dispatch decision.

'use strict';

const mongoose = require('mongoose');

const PropertyType = require('../models/PropertyType');
const Service = require('../models/Service');
const ServiceCategory = require('../models/ServiceCategory');
const ServicePrice = require('../models/ServicePrice');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const { MAX_NAIRA } = require('../utils/platformFee');
const { resolveDeliveryMode } = require('../utils/deliveryMode');

const isValidId = (id) => mongoose.Types.ObjectId.isValid(id);

/* A paste from a spreadsheet, capped so one request cannot be the whole
   afternoon's work in a single transaction that half-applies on a timeout. */
const MAX_BULK_CELLS = 400;

/** A figure an admin typed, or null. Rejects nonsense rather than storing it. */
function amount(value, label) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(String(value).replace(/[₦,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0) throw new AppError(`${label} is not a number.`, 400);
  if (n > MAX_NAIRA) throw new AppError(`${label} is implausibly large.`, 400);
  return Math.round(n);
}

/* ══════════════════════════════════════════════════════════════════════════
   PROPERTY TYPES — admin CRUD
   ══════════════════════════════════════════════════════════════════════════ */

/** GET /api/admin/property-types — including the deactivated ones. */
exports.listPropertyTypes = async (req, res, next) => {
  try {
    const types = await PropertyType.find({})
      .sort({ displayOrder: 1, sizeHint: 1, name: 1 })
      .lean();
    /* How many cells each type carries, so an admin can see at a glance which
       building types are actually priced and which are decoration. */
    const counts = await ServicePrice.aggregate([
      { $match: { isActive: true, propertyType: { $ne: null } } },
      { $group: { _id: '$propertyType', n: { $sum: 1 } } },
    ]).catch(() => []);
    const byType = new Map((counts || []).map((c) => [String(c._id), c.n]));

    res.status(200).json({
      status: 'success',
      results: types.length,
      data: types.map((t) => ({
        id: String(t._id),
        name: t.name,
        slug: t.slug,
        hint: t.hint || null,
        icon: t.icon || null,
        sizeHint: t.sizeHint,
        displayOrder: t.displayOrder,
        isActive: t.isActive,
        pricedServices: byType.get(String(t._id)) || 0,
      })),
    });
  } catch (err) {
    next(err);
  }
};

/** POST /api/admin/property-types — `{ name, hint?, icon?, sizeHint?, displayOrder? }` */
exports.createPropertyType = async (req, res, next) => {
  try {
    const name = String((req.body && req.body.name) || '').trim();
    if (!name) return next(new AppError('A property type needs a name.', 400));
    const t = await PropertyType.create({
      name,
      hint: String((req.body && req.body.hint) || '').trim() || undefined,
      icon: String((req.body && req.body.icon) || '').trim() || undefined,
      sizeHint: Number(req.body && req.body.sizeHint) || undefined,
      displayOrder: Number(req.body && req.body.displayOrder) || 0,
    });
    res.status(201).json({ status: 'success', data: { id: String(t._id), name: t.name, slug: t.slug } });
  } catch (err) {
    if (err.code === 11000) return next(new AppError('That property type already exists.', 409));
    next(err);
  }
};

/** PATCH /api/admin/property-types/:id */
exports.updatePropertyType = async (req, res, next) => {
  try {
    if (!isValidId(req.params.id)) return next(new AppError('Invalid property type id.', 400));
    const t = await PropertyType.findById(req.params.id);
    if (!t) return next(new AppError('Property type not found.', 404));

    ['name', 'hint', 'icon'].forEach((f) => {
      if (req.body && req.body[f] !== undefined) t[f] = String(req.body[f] || '').trim();
    });
    if (req.body && req.body.sizeHint !== undefined) t.sizeHint = Number(req.body.sizeHint) || t.sizeHint;
    if (req.body && req.body.displayOrder !== undefined) t.displayOrder = Number(req.body.displayOrder) || 0;
    if (req.body && req.body.isActive !== undefined) t.isActive = !!req.body.isActive;

    await t.save();
    res.status(200).json({ status: 'success', data: { id: String(t._id), name: t.name, isActive: t.isActive } });
  } catch (err) {
    if (err.code === 11000) return next(new AppError('That property type already exists.', 409));
    next(err);
  }
};

/**
 * DELETE /api/admin/property-types/:id
 *
 * DEACTIVATES where the type is priced, deletes only where it is not.
 *
 * Deleting a type that bands point at would orphan every one of those cells,
 * and a booking taken last week snapshotted this type's NAME onto itself. An
 * admin tidying a list must not be able to make a historical booking's
 * estimate unexplainable, so the destructive version is only available while
 * there is nothing to destroy.
 */
exports.deletePropertyType = async (req, res, next) => {
  try {
    if (!isValidId(req.params.id)) return next(new AppError('Invalid property type id.', 400));
    const used = await ServicePrice.countDocuments({ propertyType: req.params.id });
    if (used > 0) {
      const t = await PropertyType.findByIdAndUpdate(
        req.params.id, { isActive: false }, { new: true },
      );
      if (!t) return next(new AppError('Property type not found.', 404));
      return res.status(200).json({
        status: 'success',
        data: { id: String(t._id), isActive: false, deactivated: true, pricedCells: used },
        message: `"${t.name}" has ${used} price${used === 1 ? '' : 's'} against it, so it has been `
          + 'hidden from clients rather than deleted — bookings already taken refer to it.',
      });
    }
    const t = await PropertyType.findByIdAndDelete(req.params.id);
    if (!t) return next(new AppError('Property type not found.', 404));
    res.status(200).json({ status: 'success', data: { id: String(t._id), deleted: true } });
  } catch (err) {
    next(err);
  }
};

/* ══════════════════════════════════════════════════════════════════════════
   THE GRID
   ══════════════════════════════════════════════════════════════════════════ */

/**
 * GET /api/admin/price-grid?categoryId=…
 *
 * One category's whole table in one response: every service as a row, every
 * active building type as a column, and whatever is in each cell. Three
 * queries regardless of size — the page is a table, so it must not be 200
 * requests.
 *
 * A REMOTE category returns ONE column, `propertyTypeId: null`, labelled
 * "Remote". Web development has no building, so a grid of ten identical
 * columns would be ten chances to disagree with itself.
 */
exports.getGrid = async (req, res, next) => {
  try {
    const { categoryId } = req.query;
    if (!isValidId(categoryId)) return next(new AppError('Which category?', 400));

    const category = await ServiceCategory.findById(categoryId)
      .select('name deliveryMode')
      .lean();
    if (!category) return next(new AppError('Category not found.', 404));

    const services = await Service.find({ category: categoryId })
      .sort({ displayOrder: 1, name: 1 })
      .select('name isActive deliveryMode displayOrder')
      .lean();

    const remoteCategory = category.deliveryMode === 'remote';
    const types = remoteCategory
      ? []
      : await PropertyType.find({ isActive: true })
        .sort({ displayOrder: 1, sizeHint: 1, name: 1 })
        .select('name slug icon sizeHint')
        .lean();

    const rows = await ServicePrice.find({ categoryId }).lean();
    /* Keyed by service+type so the page can look a cell up without scanning.
       `null` stringifies to "null", which is exactly the remote column's key. */
    const cellKey = (s, p) => `${String(s)}|${p ? String(p) : 'null'}`;
    const byCell = new Map(rows.map((r) => [cellKey(r.service, r.propertyType), r]));

    const columns = remoteCategory
      ? [{ id: null, name: 'Remote', slug: 'remote', icon: '💻', remote: true }]
      : types.map((t) => ({
        id: String(t._id), name: t.name, slug: t.slug, icon: t.icon || null, remote: false,
      }));

    const grid = services.map((s) => {
      /* A single remote service inside an on-site category prices against
         `null` like any other remote work — Service.deliveryMode exists for
         exactly that exception, and the price grid has to honour it or that
         service can never be priced at all. */
      const serviceRemote = resolveDeliveryMode(category, s) === 'remote';
      const cols = serviceRemote && !remoteCategory
        ? [{ id: null, name: 'Remote', slug: 'remote', icon: '💻', remote: true }]
        : columns;
      return {
        serviceId: String(s._id),
        name: s.name,
        isActive: s.isActive,
        remote: serviceRemote,
        columns: cols.map((c) => c.id),
        cells: cols.map((c) => {
          const row = byCell.get(cellKey(s._id, c.id));
          if (!row) {
            return { propertyTypeId: c.id, propertyTypeName: c.name, priced: false };
          }
          const b = ServicePrice.bandOf(row);
          return {
            propertyTypeId: c.id,
            propertyTypeName: c.name,
            priced: true,
            id: String(row._id),
            min: b.min,
            max: b.max,
            typical: b.typical,
            typicalSet: !!(row.typicalAmount && row.typicalAmount > 0),
            note: row.note || null,
            excludesMaterials: !!row.excludesMaterials,
            isActive: row.isActive !== false,
            updatedBy: row.updatedBy || null,
            updatedAt: row.updatedAt || null,
          };
        }),
      };
    });

    const totalCells = grid.reduce((n, r) => n + r.cells.length, 0);
    const pricedCells = grid.reduce((n, r) => n + r.cells.filter((c) => c.priced).length, 0);

    res.status(200).json({
      status: 'success',
      data: {
        category: { id: String(category._id), name: category.name, remote: remoteCategory },
        columns,
        rows: grid,
        coverage: { priced: pricedCells, total: totalCells },
      },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * Write one cell. Shared by the single-cell endpoint and by bulk, so the rules
 * about what a band may contain exist once.
 *
 * `null`/empty min AND max means CLEAR — an admin emptying two boxes means
 * "there is no price here", and making them hunt for a delete button to say
 * the same thing is how half-filled rows survive.
 */
async function writeCell({ serviceId, propertyTypeId, body, by }) {
  if (!isValidId(serviceId)) throw new AppError('Invalid service.', 422);
  if (propertyTypeId && !isValidId(propertyTypeId)) throw new AppError('Invalid property type.', 422);

  const service = await Service.findById(serviceId).select('name category deliveryMode').lean();
  if (!service) throw new AppError('Service not found.', 404);

  const category = await ServiceCategory.findById(service.category).select('name deliveryMode').lean();
  const remote = resolveDeliveryMode(category, service) === 'remote';

  /* REMOTE WORK IS PRICED AGAINST `null`, FULL STOP. A band stored against a
     building for a service delivered to an inbox is a cell the estimator will
     never read — it would look filled in the admin grid and quote nothing to
     the client, which is the worst of both. */
  if (remote && propertyTypeId) {
    throw new AppError(
      `"${service.name}" is delivered remotely, so it has no property type. Price it under Remote.`,
      422,
    );
  }
  if (!remote && !propertyTypeId) {
    throw new AppError(
      `"${service.name}" happens in a building, so it needs a property type — "full building `
      + 'wiring" in a home is not the same job as in a school.',
      422,
    );
  }

  let propertyType = null;
  if (propertyTypeId) {
    propertyType = await PropertyType.findById(propertyTypeId).select('name').lean();
    if (!propertyType) throw new AppError('Property type not found.', 404);
  }

  const min = amount(body.minAmount, 'The lower figure');
  const max = amount(body.maxAmount, 'The upper figure');

  if (min === null && max === null) {
    const r = await ServicePrice.deleteOne({
      service: serviceId, propertyType: propertyTypeId || null,
    });
    return { cleared: true, removed: r.deletedCount || 0 };
  }
  if (min === null || max === null) {
    throw new AppError('A band needs both a lower and an upper figure.', 400);
  }

  const update = {
    serviceName: service.name,
    propertyTypeName: propertyType ? propertyType.name : null,
    categoryId: service.category,
    minAmount: min,
    maxAmount: max,
    typicalAmount: amount(body.typicalAmount, 'The typical figure'),
    updatedBy: by || undefined,
  };
  if (body.note !== undefined) update.note = String(body.note || '').trim().slice(0, 240);
  if (body.excludesMaterials !== undefined) update.excludesMaterials = !!body.excludesMaterials;
  if (body.isActive !== undefined) update.isActive = !!body.isActive;

  /* findOneAndUpdate with upsert, then save, so the model's pre-validate hook
     (which orders the pair and clamps `typical` into it) actually runs — an
     update alone would skip it and store a band back to front. */
  let doc = await ServicePrice.findOne({ service: serviceId, propertyType: propertyTypeId || null });
  if (!doc) doc = new ServicePrice({ service: serviceId, propertyType: propertyTypeId || null });
  Object.assign(doc, update);
  await doc.save();

  const b = doc.band();
  return {
    id: String(doc._id),
    serviceId: String(serviceId),
    serviceName: service.name,
    propertyTypeId: propertyTypeId || null,
    propertyTypeName: propertyType ? propertyType.name : 'Remote',
    ...b,
    note: doc.note || null,
    excludesMaterials: !!doc.excludesMaterials,
  };
}

/**
 * PUT /api/admin/price-grid/cell
 *   { serviceId, propertyTypeId?, minAmount, maxAmount, typicalAmount?, note?,
 *     excludesMaterials?, isActive? }
 */
exports.putCell = async (req, res, next) => {
  try {
    const out = await writeCell({
      serviceId: req.body && req.body.serviceId,
      propertyTypeId: (req.body && req.body.propertyTypeId) || null,
      body: req.body || {},
      by: req.admin && req.admin.email,
    });
    res.status(200).json({ status: 'success', data: out });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/admin/price-grid/bulk
 *
 * Two shapes, because an admin fills this in two different motions:
 *
 *   { serviceId, propertyTypeIds: [...], minAmount, maxAmount, ... }
 *       one band across several buildings — the common one. A socket costs the
 *       same in a shop as in a house, and typing it ten times is how a grid
 *       ends up nine-tenths empty.
 *
 *   { cells: [{ serviceId, propertyTypeId, minAmount, maxAmount, ... }] }
 *       arbitrary cells, which is what the paste importer and a "save all"
 *       button send.
 *
 * Per-cell outcomes, never all-or-nothing: one bad row out of ninety must not
 * discard the eighty-nine an admin just typed.
 */
exports.bulkCells = async (req, res, next) => {
  try {
    const body = req.body || {};
    let cells = [];

    if (Array.isArray(body.propertyTypeIds) && body.serviceId) {
      cells = body.propertyTypeIds.map((p) => ({ ...body, serviceId: body.serviceId, propertyTypeId: p }));
      /* "Across every building type" is a real gesture, and `[]` is how a
         client with nothing ticked expresses it by accident — so an empty
         list is an error, not "all". */
      if (!cells.length) return next(new AppError('Pick at least one property type.', 400));
    } else if (Array.isArray(body.cells)) {
      cells = body.cells;
    } else {
      return next(new AppError('Send either { cells: [...] } or { serviceId, propertyTypeIds: [...] }.', 400));
    }

    if (!cells.length) return next(new AppError('Nothing to save.', 400));
    if (cells.length > MAX_BULK_CELLS) {
      return next(new AppError(`That is more than ${MAX_BULK_CELLS} cells in one go. Send it in batches.`, 400));
    }

    const by = req.admin && req.admin.email;
    const saved = [];
    const failed = [];
    for (const cell of cells) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const out = await writeCell({
          serviceId: cell.serviceId,
          propertyTypeId: cell.propertyTypeId || null,
          body: cell,
          by,
        });
        saved.push(out);
      } catch (e) {
        failed.push({
          serviceId: cell.serviceId || null,
          propertyTypeId: cell.propertyTypeId || null,
          reason: e.message || 'Could not save',
        });
      }
    }

    if (saved.length) {
      logger.info(`Price grid: ${by} saved ${saved.length} cell(s)${failed.length ? `, ${failed.length} refused` : ''}`);
    }
    res.status(200).json({
      status: 'success',
      data: { saved: saved.length, failed: failed.length, cells: saved, problems: failed },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/admin/price-grid/import — `{ text, categoryId? }`
 *
 * Paste from a spreadsheet. Tab- or comma-separated, one row per cell:
 *
 *     Changing sockets    Home    8000    15000    12000    excludes bulbs
 *
 * Matched by NAME, case-insensitively, because the thing an admin has in front
 * of them is a spreadsheet of names and asking them to paste ObjectIds is
 * asking them not to use it. Unmatched rows come back listed rather than
 * silently dropped — a price that quietly did not import is a client quoted
 * nothing.
 */
exports.importGrid = async (req, res, next) => {
  try {
    const text = String((req.body && req.body.text) || '').trim();
    if (!text) return next(new AppError('Paste the rows to import.', 400));

    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length > MAX_BULK_CELLS) {
      return next(new AppError(`That is more than ${MAX_BULK_CELLS} rows. Import it in batches.`, 400));
    }

    const scope = isValidId(req.body && req.body.categoryId) ? { category: req.body.categoryId } : {};
    const [services, types] = await Promise.all([
      Service.find(scope).select('name category deliveryMode').lean(),
      PropertyType.find({}).select('name slug').lean(),
    ]);
    const key = (s) => String(s || '').trim().toLowerCase();
    const svcByName = new Map(services.map((s) => [key(s.name), s]));
    const typeByName = new Map();
    types.forEach((t) => { typeByName.set(key(t.name), t); typeByName.set(key(t.slug), t); });

    const by = req.admin && req.admin.email;
    const saved = [];
    const failed = [];

    for (const line of lines) {
      /* A header row is the first thing anybody pastes. Skip it rather than
         reporting it as a failure somebody has to read past. */
      const parts = line.split(/\t|,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((p) => p.trim().replace(/^"|"$/g, ''));
      if (parts.length < 3) { failed.push({ line, reason: 'Needs at least: service, property type, lower figure, upper figure' }); continue; }
      if (/^(service|name)$/i.test(parts[0])) continue;

      const svc = svcByName.get(key(parts[0]));
      if (!svc) { failed.push({ line, reason: `No service called "${parts[0]}"` }); continue; }

      const remoteWord = /^(remote|none|-|n\/a)$/i.test(parts[1] || '');
      const type = remoteWord ? null : typeByName.get(key(parts[1]));
      if (!remoteWord && !type) { failed.push({ line, reason: `No property type called "${parts[1]}"` }); continue; }

      try {
        // eslint-disable-next-line no-await-in-loop
        const out = await writeCell({
          serviceId: svc._id,
          propertyTypeId: type ? type._id : null,
          body: {
            minAmount: parts[2],
            maxAmount: parts[3],
            typicalAmount: parts[4] || null,
            note: parts[5] || undefined,
          },
          by,
        });
        saved.push(out);
      } catch (e) {
        failed.push({ line, reason: e.message || 'Could not save' });
      }
    }

    res.status(200).json({
      status: 'success',
      data: { saved: saved.length, failed: failed.length, cells: saved, problems: failed },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/admin/price-grid/coverage
 *
 * The worklist. Which categories are priced, and which services inside them
 * still have empty cells.
 *
 * This is the endpoint that makes "start with the top 20 services" a plan
 * rather than an intention: it says what is missing, in order of how much is
 * missing, so somebody can work down it and watch it shrink.
 */
exports.getCoverage = async (req, res, next) => {
  try {
    const [categories, services, typeCount, rows] = await Promise.all([
      ServiceCategory.find({ isActive: true }).select('name deliveryMode displayOrder').sort({ displayOrder: 1 }).lean(),
      Service.find({ isActive: true }).select('name category deliveryMode').lean(),
      PropertyType.countDocuments({ isActive: true }),
      ServicePrice.find({ isActive: true }).select('service propertyType').lean(),
    ]);

    const priced = new Map();
    rows.forEach((r) => {
      const k = String(r.service);
      priced.set(k, (priced.get(k) || 0) + 1);
    });

    const catById = new Map(categories.map((c) => [String(c._id), c]));
    const out = categories.map((c) => ({
      categoryId: String(c._id),
      name: c.name,
      remote: c.deliveryMode === 'remote',
      services: [],
      priced: 0,
      total: 0,
    }));
    const outById = new Map(out.map((o) => [o.categoryId, o]));

    services.forEach((s) => {
      const cat = catById.get(String(s.category));
      const bucket = outById.get(String(s.category));
      if (!cat || !bucket) return;
      /* Remote work needs exactly one cell; on-site work needs one per active
         building type. Counting them the same way would report every web
         service as 1/10 priced forever. */
      const remote = resolveDeliveryMode(cat, s) === 'remote';
      const need = remote ? 1 : typeCount;
      const have = Math.min(priced.get(String(s._id)) || 0, need);
      bucket.total += need;
      bucket.priced += have;
      if (have < need) {
        bucket.services.push({
          serviceId: String(s._id), name: s.name, priced: have, needed: need, remote,
        });
      }
    });

    /* Most-missing first, so the worklist is already in the order to work it. */
    out.forEach((o) => o.services.sort((a, b) => (a.needed - a.priced) - (b.needed - b.priced) || a.name.localeCompare(b.name)));
    const ranked = out.sort((a, b) => (b.total - b.priced) - (a.total - a.priced));

    res.status(200).json({
      status: 'success',
      data: {
        propertyTypes: typeCount,
        totals: {
          priced: ranked.reduce((n, c) => n + c.priced, 0),
          total: ranked.reduce((n, c) => n + c.total, 0),
        },
        categories: ranked,
      },
    });
  } catch (err) {
    next(err);
  }
};
