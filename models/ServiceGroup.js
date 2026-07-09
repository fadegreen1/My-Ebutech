// models/ServiceGroup.js
// Level 2 of the Service Catalogue: Service Group (e.g. "Minor Electrical Repairs")
// Belongs to exactly one ServiceCategory.

const mongoose = require('mongoose');

const slugify = (str) =>
  String(str)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');

const serviceGroupSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Group name is required'],
      trim: true,
      maxlength: [120, 'Group name cannot exceed 120 characters'],
    },
    slug: {
      type: String,
      index: true,
    },
    category: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ServiceCategory',
      required: [true, 'A service group must belong to a category'],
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

serviceGroupSchema.pre('validate', function (next) {
  if (this.name) this.slug = slugify(this.name);
  next();
});

serviceGroupSchema.index({ category: 1, displayOrder: 1 });
serviceGroupSchema.index({ category: 1, name: 1 }, { unique: true });

const ServiceGroup = mongoose.model('ServiceGroup', serviceGroupSchema);
module.exports = ServiceGroup;
