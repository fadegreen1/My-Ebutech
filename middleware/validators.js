// middleware/validators.js
// Input validation rules using express-validator

const { body, validationResult } = require('express-validator');
const AppError = require('../utils/AppError');

/** Run validation and return 422 if any errors exist */
/* LOWER-CASE, AND NOTHING ELSE. express-validator's normalizeEmail()
   defaults rewrite Gmail addresses: "ebutech.global@gmail.com" became
   "ebutechglobal@gmail.com" and a "+tag" was cut off. The admin login looked
   the rewritten address up against the stored one (kept with its dots), so an
   admin whose Gmail address has a dot could never sign in; a booking's email
   stopped matching the client account it belonged to. */
const KEEP_EMAIL_AS_TYPED = {
  all_lowercase: true,
  gmail_lowercase: true, gmail_remove_dots: false, gmail_remove_subaddress: false, gmail_convert_googlemaildotcom: false,
  outlookdotcom_lowercase: true, outlookdotcom_remove_subaddress: false,
  yahoo_lowercase: true, yahoo_remove_subaddress: false,
  icloud_lowercase: true, icloud_remove_subaddress: false,
};

exports.validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    const messages = errors.array().map((e) => e.msg).join('. ');
    return next(new AppError(messages, 422));
  }
  next();
};

// ── Service Request Form (public) ──────────────────────────────────────────────
// The 3-level service selection (category/group/specific service) is cross-checked
// against the live database in contactController so disabled/renamed/deleted
// catalogue items can never be submitted — see serviceCatalogController.resolveSelection.
const mongoose = require('mongoose');
const isObjectId = (value) => mongoose.Types.ObjectId.isValid(value);

/**
 * Normalise however a list of service ids arrives.
 *
 * The booking form posts multipart, so an array reaches Express as repeated
 * keys, as a single string when only one box was ticked, or — from a client
 * that joined them itself — as one comma-separated value. All three mean the
 * same thing and all three have to work, because the alternative is a client
 * whose second and third choices are silently dropped, which is the bug this
 * whole change exists to fix.
 *
 * Returns undefined for an absent field, so `optional()` still sees nothing.
 */
const asIdList = (value) => {
  if (value === undefined || value === null || value === '') return undefined;
  const raw = Array.isArray(value) ? value : String(value).split(',');
  const out = [];
  const seen = new Set();
  raw.forEach((v) => {
    const t = String(v || '').trim();
    if (!t || seen.has(t)) return;
    seen.add(t);
    out.push(t);
  });
  return out.length ? out : undefined;
};

// Allowed property-type values across every booking segment. Kept as a
// whitelist (not free text) because propertyType is rendered unescaped in the
// admin notification email (see utils/email.js infoRow), so only known dropdown
// values may pass. MUST stay in sync with the propTypes lists in
// views/pages/book-a-service.ejs (residential/commercial/institutions/general).
const ALLOWED_PROPERTY_TYPES = [
  // Residential
  'Home / House', 'Apartment / Flat', 'Duplex', 'Bungalow', 'Self-Contained', 'Estate Home',
  // Commercial
  'Office', 'Shop / Store', 'Supermarket', 'Restaurant / Lounge', 'Hotel / Guest House', 'Warehouse', 'Filling Station',
  // Institutions
  'School', 'Church', 'Mosque', 'Hospital / Clinic', 'Estate / Facility', 'Government Building', 'Hall / Event Centre',
  // General (legacy short labels)
  'Home', 'Shop', 'Hotel', 'Factory', 'Estate',
  // Shared
  'Other',
];

exports.contactFormRules = [
  body('name').trim().notEmpty().withMessage('Name is required')
    .isLength({ min: 2, max: 100 }).withMessage('Name must be 2–100 characters').escape(),
  body('email').trim().notEmpty().withMessage('Email is required')
    .isEmail().withMessage('Please provide a valid email address').normalizeEmail(KEEP_EMAIL_AS_TYPED),
  body('phone').trim().notEmpty().withMessage('Phone number is required')
    .matches(/^[\+]?[\d\s\-\(\)]{7,20}$/).withMessage('Please provide a valid phone number'),

  body('serviceCategoryId').notEmpty().withMessage('Please select a service category')
    .custom(isObjectId).withMessage('Invalid service category selection'),
  // Legacy field — accepted from older clients but no longer required (the
  // catalogue is Category → Service now). Only validated if present.
  body('serviceGroupId').optional({ checkFalsy: true })
    .custom(isObjectId).withMessage('Invalid service group selection'),
  /* ONE OR SEVERAL SERVICES. `specificServiceIds` is the array a client sends
     when somebody ticks switches, sockets and a rewire — one visit, three jobs.
     `specificServiceId` is the single field every shipped build still sends and
     still works.
     Exactly one of the two must be present, and the PER-CATEGORY cap is
     enforced in resolveSelection, where the category is actually loaded —
     five for a trade, one for Web Development. */
  body('specificServiceId').optional({ checkFalsy: true })
    .custom(isObjectId).withMessage('Invalid specific service selection'),
  body('specificServiceIds').optional({ checkFalsy: true })
    .customSanitizer(asIdList)
    .custom((v) => Array.isArray(v) && v.length > 0 && v.every(isObjectId))
    .withMessage('Invalid service selection'),
  body().custom((body) => {
    const list = asIdList(body.specificServiceIds);
    if ((Array.isArray(list) && list.length) || body.specificServiceId) return true;
    throw new Error('Please select at least one service');
  }),

  body('state').trim().notEmpty().withMessage('State is required')
    .isLength({ max: 100 }).withMessage('State name cannot exceed 100 characters').escape(),
  // Address and property type are checked for FORMAT here and for PRESENCE in
  // the controller, because whether they are required depends on the service:
  // a remote job (web development, design) has no address to attend and no
  // property to have a type. That answer lives in the catalogue, which this
  // middleware cannot read, so the controller resolves the service first and
  // then insists on them for on-site work. Optional here is not optional
  // overall — see submitContactForm.
  body('address').optional({ checkFalsy: true }).trim()
    .isLength({ min: 5, max: 300 }).withMessage('Address must be 5–300 characters').escape(),
  body('propertyType').optional({ checkFalsy: true }).trim()
    .isIn(ALLOWED_PROPERTY_TYPES)
    .withMessage('Invalid property type selection'),
  /* The id of a PropertyType, which is what the booking form sends now that
     the list comes from the database rather than from four hardcoded arrays.
     Only the SHAPE is checked here; the controller looks it up and takes the
     NAME off the document it finds. That is the point: the name printed in the
     admin email is then admin-authored rather than client-supplied, which is a
     stronger guarantee than the whitelist above and the reason the whitelist
     can stay frozen at the labels already in the wild rather than having to
     grow every time an admin adds a type. */
  body('propertyTypeId').optional({ checkFalsy: true }).trim()
    .isMongoId()
    .withMessage('Invalid property type selection'),
  body('preferredDate').optional({ checkFalsy: true })
    .isISO8601().withMessage('Please provide a valid preferred date').toDate(),

  body('message').trim().notEmpty().withMessage('Please describe the service you need')
    .isLength({ min: 10, max: 2000 }).withMessage('Description must be 10–2000 characters').escape(),

  body('consent').custom((value) => value === true || value === 'true' || value === 'on')
    .withMessage('You must consent to be contacted regarding this request'),
];

// ── Admin Auth ────────────────────────────────────────────────────────────────
exports.adminLoginRules = [
  body('email').trim().notEmpty().withMessage('Email is required')
    .isEmail().withMessage('Please provide a valid email').normalizeEmail(KEEP_EMAIL_AS_TYPED),
  body('password').notEmpty().withMessage('Password is required')
    .isLength({ min: 8 }).withMessage('Password must be at least 8 characters'),
];

// ── Inquiry Status Update ─────────────────────────────────────────────────────
// Status values per spec: Pending → In Progress → Completed / Cancelled
exports.updateInquiryStatusRules = [
  body('status').notEmpty().withMessage('Status is required')
    .isIn(['pending', 'in-progress', 'completed', 'cancelled'])
    .withMessage('Invalid status value. Must be: pending, in-progress, completed, or cancelled'),
  body('adminNotes').optional().trim()
    .isLength({ max: 1000 }).withMessage('Admin notes cannot exceed 1000 characters').escape(),
  body('technician').optional().trim()
    .isLength({ max: 100 }).withMessage('Technician name cannot exceed 100 characters').escape(),
];

// ── Testimonial ───────────────────────────────────────────────────────────────
exports.testimonialRules = [
  body('clientName').trim().notEmpty().withMessage('Client name is required')
    .isLength({ max: 100 }).withMessage('Client name cannot exceed 100 characters').escape(),
  body('clientTitle').trim().notEmpty().withMessage('Client title is required')
    .isLength({ max: 100 }).withMessage('Client title cannot exceed 100 characters').escape(),
  body('company').optional().trim().isLength({ max: 150 }).escape(),
  body('rating').notEmpty().withMessage('Rating is required')
    .isInt({ min: 1, max: 5 }).withMessage('Rating must be between 1 and 5'),
  body('testimonial').trim().notEmpty().withMessage('Testimonial text is required')
    .isLength({ min: 20, max: 500 }).withMessage('Testimonial must be 20–500 characters').escape(),
  body('industry').optional()
    .isIn(['Healthcare','Commercial','Educational','Industrial','Residential','Other'])
    .withMessage('Invalid industry selection'),
];

// ── Service Catalogue: Category / Group / Specific Service ────────────────────
// These only run on CREATE; PATCH (edit/enable/disable) intentionally skips strict
// validation so admins can toggle a single field (e.g. isActive) without resending
// the whole record — matches the existing pattern used for testimonials.
exports.serviceCategoryRules = [  body('name').trim().notEmpty().withMessage('Category name is required')
    .isLength({ max: 100 }).withMessage('Category name cannot exceed 100 characters'),
  body('icon').optional().trim().isLength({ max: 10 }).withMessage('Icon should be a short emoji'),
  body('description').optional().trim().isLength({ max: 300 }).escape(),
  body('isActive').optional().isBoolean().withMessage('isActive must be true or false'),
  body('displayOrder').optional().isInt().withMessage('displayOrder must be a number'),
];

// A specific service now attaches directly to a category (the middle "group"
// layer was removed).
exports.serviceRules = [
  body('name').trim().notEmpty().withMessage('Service name is required')
    .isLength({ max: 150 }).withMessage('Service name cannot exceed 150 characters'),
  body('category').notEmpty().withMessage('A parent category is required')
    .custom(isObjectId).withMessage('Invalid category id'),
  body('description').optional().trim().isLength({ max: 300 }).escape(),
  body('isActive').optional().isBoolean().withMessage('isActive must be true or false'),
  body('displayOrder').optional().isInt().withMessage('displayOrder must be a number'),
];

// ── Worker (Worker Management / Assignment Workflow) ──────────────────────────
const Worker = require('../models/Worker');

exports.workerRules = [
  body('fullName').trim().notEmpty().withMessage('Full name is required')
    .isLength({ min: 2, max: 100 }).withMessage('Full name must be 2–100 characters').escape(),
  body('phone').trim().notEmpty().withMessage('Phone number is required')
    .matches(/^[\+]?[\d\s\-\(\)]{7,20}$/).withMessage('Please provide a valid phone number'),
  body('email').trim().notEmpty().withMessage('Email is required')
    .isEmail().withMessage('Please provide a valid email address').normalizeEmail(KEEP_EMAIL_AS_TYPED),
  body('state').trim().notEmpty().withMessage('State is required')
    .isLength({ max: 100 }).withMessage('State name cannot exceed 100 characters').escape(),
  // Presence and length only. The `isIn(Worker.PROFESSIONS)` check that used to
  // be here was the bug: professions now live in a collection an admin edits,
  // so a role added this morning would have been rejected by a list compiled at
  // deploy time — which is precisely the thing this change removes. Whether the
  // name is one EBUTECH recognises is checked in the controller, where the
  // collection can actually be read.
  body('profession').trim().notEmpty().withMessage('Profession/sector is required')
    .isLength({ max: 80 }).withMessage('Profession cannot exceed 80 characters'),
  body('professions').optional().isArray({ max: 12 })
    .withMessage('A worker can hold up to 12 professions'),
  body('notes').optional({ checkFalsy: true }).trim()
    .isLength({ max: 500 }).withMessage('Notes cannot exceed 500 characters').escape(),
];

exports.assignWorkerRules = [
  body('workerId').notEmpty().withMessage('A worker must be selected')
    .custom(isObjectId).withMessage('Invalid worker selection'),
];
