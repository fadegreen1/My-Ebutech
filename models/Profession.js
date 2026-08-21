// models/Profession.js
// What a worker does, as data an admin edits — not a list baked into a deploy.
//
// WHY THIS EXISTS
// ---------------
// There were three hardcoded profession lists, and they did not agree:
//
//   models/Worker.js                  plurals   — "Plumbers", "Electrical Engineers"
//   models/ProfessionalApplication.js singulars — "Plumber",  "Electrical Engineer"
//   public/admin-dashboard.js         a third category→profession vocabulary
//
// So an applicant chose "Plumber", was approved, and became a worker tagged
// "Plumbers" — two enums that could never validate the same string. And none
// of the three had anything for software work, which is why adding Web
// Development to the catalogue gave nobody a profession to apply under.
//
// One collection now. Everything reads it: the public application form, the
// admin worker screens, the app. Adding "Frontend Developer" here makes it
// appear on the application form without a deploy.
//
// THE LINK TO CATEGORIES IS THE INTERESTING PART
// ----------------------------------------------
// `categories` is what lets EBUTECH show a client the profession that fits the
// job they booked. A worker who covers both electrical and solar is one person
// with two professions; assigned to a solar job, the client should see "Solar
// Engineer", not the label that happens to be first on their record. See
// utils/professionForJob.js — and note it will never present a profession the
// worker does not actually hold.

'use strict';

const mongoose = require('mongoose');

const slugify = (str) =>
  String(str)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');

const professionSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Profession name is required'],
      trim: true,
      maxlength: [80, 'Profession name cannot exceed 80 characters'],
      unique: true,
    },
    slug: { type: String, index: true },

    // Which service categories this profession covers. Drives two things: the
    // profession a client is shown for a given job, and which workers the
    // admin sees first when assigning one.
    //
    // Empty means "not tied to any category" — a general role like Driver or
    // Cleaner. Those never win a contextual match, which is correct: nobody
    // should be presented as a Driver on a plumbing job.
    categories: [{ type: mongoose.Schema.Types.ObjectId, ref: 'ServiceCategory' }],

    // Offered on the public worker application form. Separate from isActive so
    // a profession can stay valid for existing workers while being closed to
    // new applicants — "we have enough drivers" is a real thing to want to say,
    // and deleting the profession would orphan the drivers already on the books.
    showOnApplication: { type: Boolean, default: true },

    isActive: { type: Boolean, default: true },
    displayOrder: { type: Number, default: 0 },
  },
  { timestamps: true },
);

professionSchema.pre('validate', function (next) {
  if (this.name) this.slug = slugify(this.name);
  next();
});

professionSchema.index({ isActive: 1, displayOrder: 1, name: 1 });
// Every contextual lookup is "professions covering this category".
professionSchema.index({ categories: 1, isActive: 1 });

const Profession = mongoose.model('Profession', professionSchema);

module.exports = Profession;
module.exports.slugify = slugify;
