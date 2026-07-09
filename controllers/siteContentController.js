// controllers/siteContentController.js
// Manages editable website content via the admin CMS

const SiteContent = require('../models/SiteContent');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');

/**
 * GET /api/site-content
 * Public – returns the current editable site content (used by the main website)
 */
exports.getSiteContent = async (req, res, next) => {
  try {
    let content = await SiteContent.findById('main');

    // Auto-create defaults if no content document exists yet
    if (!content) {
      content = await SiteContent.create({ _id: 'main' });
      logger.info('SiteContent: created default document');
    }

    res.status(200).json({ status: 'success', data: content });
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /api/admin/site-content
 * Admin – update a specific section of site content
 * Body: { section: 'hero'|'about'|'contact'|'company', data: { ...fields } }
 */
exports.updateSiteContent = async (req, res, next) => {
  try {
    const { section, data } = req.body;

    const allowed = ['hero', 'about', 'contact', 'company'];
    if (!section || !allowed.includes(section)) {
      return next(new AppError(`Section must be one of: ${allowed.join(', ')}`, 400));
    }
    if (!data || typeof data !== 'object') {
      return next(new AppError('Data payload is required', 400));
    }

    // Build a dot-notation update to only touch the specified section
    const update = { updatedBy: req.admin._id };
    Object.keys(data).forEach((field) => {
      update[`${section}.${field}`] = data[field];
    });

    const content = await SiteContent.findByIdAndUpdate(
      'main',
      { $set: update },
      { new: true, upsert: true, runValidators: false }
    );

    logger.info(`SiteContent section "${section}" updated by admin ${req.admin.email}`);
    res.status(200).json({ status: 'success', data: content });
  } catch (err) {
    next(err);
  }
};
