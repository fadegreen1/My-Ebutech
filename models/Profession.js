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

    /* ── WHAT THIS PROFESSION ACTUALLY NEEDS ───────────────────────────────
     *
     * The application form used to ask every applicant the same 60 questions,
     * so a Full Stack Developer had to name the towns they could travel to and
     * how they got there, and a cleaner had to produce a CV they have never
     * owned. Both are the same bug: the form was shaped like a site trade,
     * and every profession that is not one had to lie or give up.
     *
     * A profession describes its own shape here, and the form reads it. This
     * is deliberately on the ADMIN-MANAGED collection rather than a lookup
     * table in the code: the reason this collection exists at all is that
     * hardcoding professions meant a deploy to hire for something new, and a
     * hardcoded requirements map would put that right back.
     *
     * `requirements` is enforced in BOTH places. The form uses it to decide
     * what to show; professionalApplicationController re-reads it from the
     * database and refuses a submission missing something the profession
     * genuinely needs, because this endpoint takes a plain multipart POST from
     * anywhere and client-side validation is advice, not a control.
     */
    requirements: {
      /* Where the work happens. `remote` drops the four questions that only
         make sense when somebody has to physically arrive: which areas they
         cover, how they travel, whether they will travel, and their tools.
         `either` shows them and requires none. */
      workMode: {
        type: String,
        enum: ['onsite', 'remote', 'either'],
        default: 'onsite',
      },

      /* A CV IS A CLASS FILTER. Requiring one of everybody quietly excluded
         the cleaners, drivers, gardeners and security staff EBUTECH needs
         most of — people with twenty years of work and no document describing
         it. Their guarantor, their references and their years of experience
         say more than a CV would. Required where a CV is genuinely how the
         work is judged: software, engineering, management. */
      cv: { type: String, enum: ['required', 'optional'], default: 'optional' },

      /* Optional almost everywhere, because a trade certificate is not how
         most Nigerian tradespeople prove they can do the work. Required only
         where the certificate IS the qualification, which in practice means
         safety roles. */
      certificate: { type: String, enum: ['required', 'optional'], default: 'optional' },

      /* The engineering licence and COREN registration. `none` hides both,
         which is the right answer for a cleaner, a driver and a web
         developer — COREN regulates engineers, and putting it in front of
         everybody else reads as a wall rather than as a question. */
      licence: { type: String, enum: ['required', 'optional', 'none'], default: 'none' },

      /* Nobody was ever asked for a driving licence, including the Drivers. */
      driversLicence: { type: String, enum: ['required', 'none'], default: 'none' },

      /* Where the work IS the portfolio. A developer or designer judged on a
         CV alone is a developer nobody can judge, and the form had nowhere to
         put a GitHub link. Shown for remote and either; never for a plumber. */
      portfolio: { type: String, enum: ['required', 'optional', 'none'], default: 'none' },
    },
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

/**
 * The requirements of a profession, with every gap filled.
 *
 * ONE IMPLEMENTATION, because there are three readers — the public professions
 * API, the form, and the submit endpoint that enforces it — and two of them
 * decide whether an application is accepted. A profession seeded before this
 * field existed has no `requirements` at all, and a `.lean()` read does not
 * apply schema defaults, so every reader has to cope with the sub-document
 * being absent. Doing that in three places is how the form and the server end
 * up disagreeing about what is required, which shows up as an applicant being
 * refused for a field they were never shown.
 *
 * The defaults are the PERMISSIVE ones: an admin who adds "Locksmith" tomorrow
 * gets an onsite trade with nothing mandatory beyond identity, which is a form
 * somebody can finish. Tightening it is a field on a screen; loosening it,
 * when the default was strict, is a support ticket from someone who gave up.
 */
const DEFAULT_REQUIREMENTS = Object.freeze({
  workMode: 'onsite',
  cv: 'optional',
  certificate: 'optional',
  licence: 'none',
  driversLicence: 'none',
  portfolio: 'none',
});

const ENUMS = {
  workMode: ['onsite', 'remote', 'either'],
  cv: ['required', 'optional'],
  certificate: ['required', 'optional'],
  licence: ['required', 'optional', 'none'],
  driversLicence: ['required', 'none'],
  portfolio: ['required', 'optional', 'none'],
};

function requirementsOf(profession) {
  const raw = (profession && profession.requirements) || {};
  const out = {};
  for (const key of Object.keys(DEFAULT_REQUIREMENTS)) {
    const value = raw[key];
    // A value outside the enum is treated as absent rather than trusted: this
    // is read straight off a database an admin edits.
    out[key] = ENUMS[key].includes(value) ? value : DEFAULT_REQUIREMENTS[key];
  }
  return out;
}

const Profession = mongoose.model('Profession', professionSchema);

module.exports = Profession;
module.exports.slugify = slugify;
module.exports.requirementsOf = requirementsOf;
module.exports.DEFAULT_REQUIREMENTS = DEFAULT_REQUIREMENTS;
