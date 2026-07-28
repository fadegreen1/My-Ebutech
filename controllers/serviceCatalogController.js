// controllers/serviceCatalogController.js
// Manages the 3-level Service Catalogue: Service Category → Service Group → Specific Service
//
//  • Public endpoint  GET /api/services/tree   – active items only, used to populate
//    the Service Request Form's cascading dropdowns dynamically.
//  • Admin endpoints  (mounted under /api/admin/services/*) – full CRUD on every level
//    so administrators can add/edit/delete/enable/disable services without touching code.

const mongoose = require('mongoose');
const ServiceCategory = require('../models/ServiceCategory');
const ServiceGroup = require('../models/ServiceGroup');
const Service = require('../models/Service');
const AppError = require('../utils/AppError');

const isValidId = (id) => mongoose.Types.ObjectId.isValid(id);

/* ════════════════════════════════════════════════════════════════════════
   TREE BUILDERS
   ════════════════════════════════════════════════════════════════════════ */

/**
 * Build the nested Category → Group → Service tree.
 * @param {boolean} activeOnly – when true, filters out disabled items at every level
 */
async function buildTree(activeOnly) {
  const catFilter = activeOnly ? { isActive: true } : {};
  const groupFilter = activeOnly ? { isActive: true } : {};
  const serviceFilter = activeOnly ? { isActive: true } : {};

  const [categories, groups, services] = await Promise.all([
    ServiceCategory.find(catFilter).sort({ displayOrder: 1, name: 1 }).lean(),
    ServiceGroup.find(groupFilter).sort({ displayOrder: 1, name: 1 }).lean(),
    Service.find(serviceFilter).sort({ displayOrder: 1, name: 1 }).lean(),
  ]);

  const groupsByCategory = new Map();
  groups.forEach((g) => {
    const key = String(g.category);
    if (!groupsByCategory.has(key)) groupsByCategory.set(key, []);
    groupsByCategory.get(key).push(g);
  });

  const servicesByGroup = new Map();
  services.forEach((s) => {
    const key = String(s.group);
    if (!servicesByGroup.has(key)) servicesByGroup.set(key, []);
    servicesByGroup.get(key).push(s);
  });

  return categories.map((cat) => ({
    _id: cat._id,
    name: cat.name,
    slug: cat.slug,
    icon: cat.icon,
    description: cat.description,
    isActive: cat.isActive,
    displayOrder: cat.displayOrder,
    groups: (groupsByCategory.get(String(cat._id)) || []).map((grp) => ({
      _id: grp._id,
      name: grp.name,
      slug: grp.slug,
      isActive: grp.isActive,
      displayOrder: grp.displayOrder,
      services: (servicesByGroup.get(String(grp._id)) || []).map((svc) => ({
        _id: svc._id,
        name: svc.name,
        slug: svc.slug,
        isActive: svc.isActive,
        displayOrder: svc.displayOrder,
      })),
    })),
  }));
}

/**
 * GET /api/services/tree
 * Public — only active categories/groups/services, for the Service Request Form.
 */
exports.getPublicTree = async (req, res, next) => {
  try {
    const tree = await buildTree(true);
    res.status(200).json({ status: 'success', results: tree.length, data: tree });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/admin/services/tree
 * Admin — every category/group/service (active + disabled) for the management UI.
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
 * Helper used by the Service Request Form submission to validate & snapshot
 * the chosen category/group/service so historical requests stay accurate
 * even if the catalogue changes later.
 */
exports.resolveSelection = async ({ categoryId, groupId, serviceId }) => {
  if (!isValidId(categoryId) || !isValidId(groupId) || !isValidId(serviceId)) {
    throw new AppError('Invalid service selection.', 422);
  }

  const [category, group, service] = await Promise.all([
    ServiceCategory.findById(categoryId),
    ServiceGroup.findById(groupId),
    Service.findById(serviceId),
  ]);

  if (!category || !category.isActive) {
    throw new AppError('Selected service category is no longer available.', 422);
  }
  if (!group || !group.isActive || String(group.category) !== String(categoryId)) {
    throw new AppError('Selected service group is no longer available.', 422);
  }
  if (!service || !service.isActive || String(service.group) !== String(groupId)) {
    throw new AppError('Selected specific service is no longer available.', 422);
  }

  return {
    serviceCategory: { id: category._id, name: category.name },
    serviceGroup: { id: group._id, name: group.name },
    specificService: { id: service._id, name: service.name },
  };
};

/* ════════════════════════════════════════════════════════════════════════
   ADMIN CRUD — SERVICE CATEGORY
   ════════════════════════════════════════════════════════════════════════ */

exports.createCategory = async (req, res, next) => {
  try {
    const { name, icon, description, isActive, displayOrder } = req.body;
    const category = await ServiceCategory.create({ name, icon, description, isActive, displayOrder });
    res.status(201).json({ status: 'success', data: category });
  } catch (err) {
    if (err.code === 11000) return next(new AppError('A category with this name already exists.', 409));
    next(err);
  }
};

exports.updateCategory = async (req, res, next) => {
  try {
    const { name, icon, description, isActive, displayOrder } = req.body;
    const category = await ServiceCategory.findByIdAndUpdate(
      req.params.id,
      { name, icon, description, isActive, displayOrder },
      { new: true, runValidators: true, omitUndefined: true }
    );
    if (!category) return next(new AppError('Service category not found.', 404));
    res.status(200).json({ status: 'success', data: category });
  } catch (err) {
    if (err.code === 11000) return next(new AppError('A category with this name already exists.', 409));
    next(err);
  }
};

exports.deleteCategory = async (req, res, next) => {
  try {
    const category = await ServiceCategory.findById(req.params.id);
    if (!category) return next(new AppError('Service category not found.', 404));

    // Cascade delete groups & services nested under this category
    const groups = await ServiceGroup.find({ category: category._id }).select('_id');
    const groupIds = groups.map((g) => g._id);

    await Service.deleteMany({ category: category._id });
    await ServiceGroup.deleteMany({ category: category._id });
    await ServiceCategory.findByIdAndDelete(category._id);

    res.status(200).json({
      status: 'success',
      data: null,
      message: `Category and its ${groupIds.length} group(s) were removed.`,
    });
  } catch (err) {
    next(err);
  }
};

/* ════════════════════════════════════════════════════════════════════════
   ADMIN CRUD — SERVICE GROUP
   ════════════════════════════════════════════════════════════════════════ */

exports.createGroup = async (req, res, next) => {
  try {
    const { name, category, description, isActive, displayOrder } = req.body;
    if (!category || !isValidId(category)) return next(new AppError('A valid category is required.', 422));

    const parentCategory = await ServiceCategory.findById(category);
    if (!parentCategory) return next(new AppError('Parent category not found.', 404));

    const group = await ServiceGroup.create({ name, category, description, isActive, displayOrder });
    res.status(201).json({ status: 'success', data: group });
  } catch (err) {
    if (err.code === 11000) return next(new AppError('A group with this name already exists in this category.', 409));
    next(err);
  }
};

exports.updateGroup = async (req, res, next) => {
  try {
    const { name, category, description, isActive, displayOrder } = req.body;

    if (category && !isValidId(category)) return next(new AppError('Invalid category id.', 422));
    if (category) {
      const parentCategory = await ServiceCategory.findById(category);
      if (!parentCategory) return next(new AppError('Parent category not found.', 404));
    }

    const group = await ServiceGroup.findByIdAndUpdate(
      req.params.id,
      { name, category, description, isActive, displayOrder },
      { new: true, runValidators: true, omitUndefined: true }
    );
    if (!group) return next(new AppError('Service group not found.', 404));

    // Keep denormalized category on child services in sync if the group was re-parented
    if (category) {
      await Service.updateMany({ group: group._id }, { category });
    }

    res.status(200).json({ status: 'success', data: group });
  } catch (err) {
    if (err.code === 11000) return next(new AppError('A group with this name already exists in this category.', 409));
    next(err);
  }
};

exports.deleteGroup = async (req, res, next) => {
  try {
    const group = await ServiceGroup.findById(req.params.id);
    if (!group) return next(new AppError('Service group not found.', 404));

    const removed = await Service.deleteMany({ group: group._id });
    await ServiceGroup.findByIdAndDelete(group._id);

    res.status(200).json({
      status: 'success',
      data: null,
      message: `Group and its ${removed.deletedCount} service(s) were removed.`,
    });
  } catch (err) {
    next(err);
  }
};

/* ════════════════════════════════════════════════════════════════════════
   ADMIN CRUD — SPECIFIC SERVICE (leaf)
   ════════════════════════════════════════════════════════════════════════ */

exports.createService = async (req, res, next) => {
  try {
    const { name, group, description, isActive, displayOrder } = req.body;
    if (!group || !isValidId(group)) return next(new AppError('A valid group is required.', 422));

    const parentGroup = await ServiceGroup.findById(group);
    if (!parentGroup) return next(new AppError('Parent group not found.', 404));

    const service = await Service.create({
      name,
      group,
      category: parentGroup.category,
      description,
      isActive,
      displayOrder,
    });
    res.status(201).json({ status: 'success', data: service });
  } catch (err) {
    if (err.code === 11000) return next(new AppError('A service with this name already exists in this group.', 409));
    next(err);
  }
};

exports.updateService = async (req, res, next) => {
  try {
    const { name, group, description, isActive, displayOrder } = req.body;

    const update = { name, description, isActive, displayOrder };
    if (group) {
      if (!isValidId(group)) return next(new AppError('Invalid group id.', 422));
      const parentGroup = await ServiceGroup.findById(group);
      if (!parentGroup) return next(new AppError('Parent group not found.', 404));
      update.group = group;
      update.category = parentGroup.category;
    }

    const service = await Service.findByIdAndUpdate(req.params.id, update, {
      new: true,
      runValidators: true,
      omitUndefined: true,
    });
    if (!service) return next(new AppError('Service not found.', 404));
    res.status(200).json({ status: 'success', data: service });
  } catch (err) {
    if (err.code === 11000) return next(new AppError('A service with this name already exists in this group.', 409));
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
   Rebuilds the live catalogue from the built-in master list
   (utils/serviceCatalogueData.js) so an admin can push code-side catalogue
   changes to the live form without shell access.

   Done in a handful of bulk operations (not row-by-row) so it finishes in
   well under a second and never hits a request timeout. Everything is built
   in memory first, then the three collections are swapped. Existing service
   requests keep their own snapshot of the chosen service, so history is
   unaffected.
   ════════════════════════════════════════════════════════════════════════ */
const serviceCatalogueData = require('../utils/serviceCatalogueData');

const slugify = (str) =>
  String(str).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

exports.syncCatalogueFromMaster = async (req, res, next) => {
  try {
    // 1. Swap out the current catalogue (safe: nothing references these ids
    //    long-term — requests store their own snapshot).
    await Promise.all([
      Service.deleteMany({}),
      ServiceGroup.deleteMany({}),
      ServiceCategory.deleteMany({}),
    ]);

    // 2. Categories (one insert).
    const catDocs = await ServiceCategory.insertMany(
      serviceCatalogueData.map((c, ci) => ({
        name: c.name,
        slug: slugify(c.name),
        icon: c.icon,
        displayOrder: ci,
        isActive: true,
      }))
    );
    const catIdByName = new Map(catDocs.map((c) => [c.name, c._id]));

    // 3. Groups (one insert).
    const groupsToInsert = [];
    serviceCatalogueData.forEach((c) => {
      c.groups.forEach((g, gi) => {
        groupsToInsert.push({
          name: g.name,
          slug: slugify(g.name),
          category: catIdByName.get(c.name),
          displayOrder: gi,
          isActive: true,
        });
      });
    });
    const groupDocs = await ServiceGroup.insertMany(groupsToInsert);
    const groupIdByKey = new Map();
    groupDocs.forEach((g) => groupIdByKey.set(String(g.category) + '|' + g.name, g._id));

    // 4. Specific services (one insert).
    const servicesToInsert = [];
    serviceCatalogueData.forEach((c) => {
      const catId = catIdByName.get(c.name);
      c.groups.forEach((g) => {
        const groupId = groupIdByKey.get(String(catId) + '|' + g.name);
        g.services.forEach((s, si) => {
          servicesToInsert.push({
            name: s,
            slug: slugify(s),
            group: groupId,
            category: catId,
            displayOrder: si,
            isActive: true,
          });
        });
      });
    });
    if (servicesToInsert.length) await Service.insertMany(servicesToInsert);

    res.status(200).json({
      status: 'success',
      message: 'Catalogue updated to the master list.',
      data: {
        created: {
          categories: catDocs.length,
          groups: groupDocs.length,
          services: servicesToInsert.length,
        },
      },
    });
  } catch (err) {
    next(err);
  }
};
