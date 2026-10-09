// models/ServiceCategory.js
// Level 1 of the Service Catalogue: Service Category (e.g. "Electrical Services")

const mongoose = require('mongoose');

const slugify = (str) =>
  String(str)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');

const serviceCategorySchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Category name is required'],
      trim: true,
      maxlength: [100, 'Category name cannot exceed 100 characters'],
      unique: true,
    },
    slug: {
      type: String,
      index: true,
    },
    icon: {
      type: String,
      trim: true,
      default: '🔧',
      maxlength: [10, 'Icon should be a short emoji/character'],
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

    // ── Which audience forms this category appears on ───────────────────────
    // An empty array means "every audience", and that default is deliberate.
    // This replaces a hardcoded allowlist of category names in
    // utils/segmentRules.js, under which a category added in the admin panel
    // appeared on NO audience page — it wasn't in any list, and only a code
    // edit and a redeploy could add it. Hiding by default is how a new
    // category becomes invisible; showing by default is how it becomes
    // findable. An admin narrows it afterwards if they want to.
    segments: {
      type: [{ type: String, enum: ['residential', 'commercial', 'institutions'] }],
      default: [],
    },

    // ── On-site or delivered remotely ───────────────────────────────────────
    // 'remote' covers work with nothing to travel to — web and app
    // development, design, consulting. Those jobs skip the travel half of the
    // lifecycle entirely (no en_route, no arrived); see utils/deliveryMode.js
    // for how it resolves and controllers/workerJobController.js for what it
    // changes. A single service can differ from its category — see
    // Service.deliveryMode — so a mostly-onsite category can hold one remote
    // service without needing a category of its own.
    deliveryMode: {
      type: String,
      enum: ['onsite', 'remote'],
      default: 'onsite',
    },

    /* ── ARE SEVERAL PROFESSIONS HERE THE SAME TRADE? ──────────────────────
     *
     * False everywhere except Web Development, and that narrowness is the
     * point rather than a starting position.
     *
     * A worker declares one `profession` and a list of `professions` they also
     * hold, and the matcher tries the first then the second (R-3). What that
     * cannot express is which combinations are REAL. A solar engineer is not
     * also an AC technician — those are different trades, and offering one for
     * the other is how a client ends up with somebody who cannot do the job.
     * But a Full Stack Developer genuinely is a Frontend Developer and a
     * Backend Developer, and most Frontend Developers can do UI/UX.
     *
     * So this is a fact about a CATEGORY, not about a person. Where it is set,
     * the worker's declared trades are peers inside this category and the
     * matcher may offer any of them. Where it is not — which is everywhere
     * else — the second list stays a second pass, still only what the worker
     * declared, never an inference.
     *
     * The two relationships that are facts about the trade rather than about a
     * person (Full Stack implies Frontend and Backend; Frontend is UI/UX's near
     * neighbour) live in utils/professionGraph.js, keyed by this category.
     *
     * An admin can set it, which is deliberate: if EBUTECH ever sells another
     * category where the same thing is true, that should not need a deploy.
     */
    allowsMultipleProfessions: {
      type: Boolean,
      default: false,
    },
  },
  { timestamps: true }
);

serviceCategorySchema.pre('validate', function (next) {
  if (this.name) this.slug = slugify(this.name);
  next();
});

serviceCategorySchema.index({ isActive: 1, displayOrder: 1 });

const ServiceCategory = mongoose.model('ServiceCategory', serviceCategorySchema);
module.exports = ServiceCategory;
