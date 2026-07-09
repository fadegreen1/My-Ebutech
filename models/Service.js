// models/Service.js
// Level 3 of the Service Catalogue: Specific Service (e.g. "Changing switches")
// Belongs to exactly one ServiceGroup, and (denormalized) one ServiceCategory
// so the public catalogue endpoint and reporting queries don't need extra joins.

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
    group: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ServiceGroup',
      required: [true, 'A specific service must belong to a group'],
      index: true,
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
  },
  { timestamps: true }
);

serviceSchema.pre('validate', function (next) {
  if (this.name) this.slug = slugify(this.name);
  next();
});

serviceSchema.index({ group: 1, displayOrder: 1 });
serviceSchema.index({ group: 1, name: 1 }, { unique: true });
serviceSchema.index({ category: 1, isActive: 1 });

const Service = mongoose.model('Service', serviceSchema);
module.exports = Service;
