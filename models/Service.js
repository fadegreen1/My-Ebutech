// models/Service.js
// Level 2 (leaf) of the Service Catalogue: Specific Service (e.g. "Changing
// switches"). Belongs directly to one ServiceCategory.
//
// The catalogue used to have a middle "Service Group" layer; it was removed —
// the booking form and admin both present Category -> Service directly. The
// optional `group` field below is retained only so legacy documents created
// before the flatten still load; it is no longer required or used for grouping.

const mongoose = require('mongoose');

const slugify = (str) =>
  String(str)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');

const serviceSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Service name is required'],
      trim: true,
      maxlength: [150, 'Service name cannot exceed 150 characters'],
    },
    slug: {
      type: String,
      index: true,
    },
    // Legacy — the former group ref. Optional now; kept so pre-flatten docs load.
    group: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ServiceGroup',
      required: false,
    },
    category: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ServiceCategory',
      required: [true, 'A specific service must belong to a category'],
      index: true,
    },
    description: {
      type: String,
      trim: true,
      maxlength: [300, 'Description cannot exceed 300 characters'],
    },

    // ── Admin-managed visibility & ordering ─────────────────────────────────
    isActive: {
      type: Boolean,
      default: true,
    },
    displayOrder: {
      type: Number,
      default: 0,
    },

    // ── On-site or delivered remotely ───────────────────────────────────────
    // 'inherit' (the default) takes the category's setting, which is what an
    // admin means almost every time. The two explicit values exist for the
    // exceptions in both directions: a remote category with one service that
    // does need a site visit, or an onsite category with one that doesn't.
    // Without them, every exception would need a category of its own.
    deliveryMode: {
      type: String,
      enum: ['inherit', 'onsite', 'remote'],
      default: 'inherit',
    },
  },
  { timestamps: true }
);

serviceSchema.pre('validate', function (next) {
  if (this.name) this.slug = slugify(this.name);
  next();
});

serviceSchema.index({ category: 1, displayOrder: 1 });
serviceSchema.index({ category: 1, isActive: 1 });
// One service name per category (the group layer that used to scope uniqueness
// is gone). The old { group, name } unique index is dropped at boot by
// utils/ensureCatalogueIndexes.js so it can't reject group-less inserts.
serviceSchema.index({ category: 1, name: 1 }, { unique: true });

const Service = mongoose.model('Service', serviceSchema);
module.exports = Service;
