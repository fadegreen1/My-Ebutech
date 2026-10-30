// models/PropertyType.js
// WHAT KIND OF BUILDING IS THIS.
//
// WHY THIS EXISTS
// ---------------
// "Full building wiring" is not one job with one price. In a two-bedroom flat
// it is an afternoon; in a secondary school it is a fortnight and a different
// trade altogether. The service is the same word and the work is not, so a
// price attached to the service alone is wrong for almost every client who
// reads it — too high for the flat, and so far too low for the school that it
// would be a lie EBUTECH then has to walk back on site.
//
// The missing variable is the building. Pricing a service PER PROPERTY TYPE is
// what turns "we will confirm on site" into a number a client can trust, which
// is the whole point of the estimate.
//
// WHY IT IS A COLLECTION AND NOT AN ENUM
// --------------------------------------
// Nigeria's building stock is not a fixed list an enum could hold, and the one
// thing certain about the first version of that list is that it is incomplete.
// An admin adding "Filling station" or "Place of worship" must not need a
// deploy — the same reasoning as ServiceCategory.segments, and for the same
// reason: a type that can only be added in code is a type that never gets
// added.
//
// `sizeHint` IS NOT A MULTIPLIER
// -----------------------------
// It is deliberately not used in any arithmetic. The temptation is obvious —
// school = 4× a home, done, one number per service instead of a grid. It is
// also wrong: a school needs more wiring than a home but not four times the
// number of CCTV cameras, and not four times anything for an inverter that
// still hangs on one wall. A multiplier would be confidently wrong across most
// of the catalogue, and confidently wrong is worse than absent, because nobody
// checks a number that looks computed.
//
// So the grid is explicit, every cell is somebody's decision, and `sizeHint`
// only orders the admin UI so the small buildings sit next to each other.
//
// REMOTE WORK HAS NO PROPERTY TYPE
// --------------------------------
// Web Development is delivered to an inbox. There is no building, so asking
// "what kind of property?" is a question with no honest answer, and a required
// field with no honest answer is a field people put rubbish in. The booking
// form never asks it for a remote selection, and a remote service's price band
// is stored against `propertyType: null`. See utils/estimator.js.

'use strict';

const mongoose = require('mongoose');

const slugify = (str) => String(str)
  .trim()
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/(^-|-$)/g, '');

const propertyTypeSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'A property type needs a name'],
      trim: true,
      maxlength: [80, 'Property type name cannot exceed 80 characters'],
      unique: true,
    },
    slug: { type: String, index: true },

    /* What a client reads under the name while choosing. Not decoration: "a
       flat, bungalow or duplex somebody lives in" settles the shop-above-a-
       house question that otherwise gets answered at random, and the estimate
       is only as good as the cell it lands in. */
    hint: {
      type: String,
      trim: true,
      maxlength: [160, 'Keep the hint to a sentence'],
    },

    /* ── OTHER NAMES THE SAME BUILDING HAS BEEN CALLED ─────────────────────
     *
     * `propertyType` has been stored on bookings as a STRING for months, and
     * the four audience forms did not agree with each other: the general form
     * said "Home", the residential one said "Home / House". Both are in the
     * database, on real bookings, and both have to land in the same cell of
     * the price grid.
     *
     * The alternative is a column per spelling — "Home" and "Home / House"
     * side by side in the admin grid, each needing its own band, each a
     * chance to disagree with the other about what a house costs. That is a
     * worse outcome than a list of alternative names, so: one canonical type,
     * and every label it has ever answered to.
     *
     * Read by contactController.resolvePropertyType, which matches a booking's
     * free-text label against name, slug and these. An admin renaming a type
     * should add the old name here rather than orphaning the history.
     */
    aliases: {
      type: [{ type: String, trim: true, maxlength: 80 }],
      default: [],
    },

    icon: { type: String, trim: true, default: '🏠', maxlength: [10, 'Short emoji only'] },

    /* ── WHICH AUDIENCE FORM THIS APPEARS ON ───────────────────────────────
     *
     * Empty means every audience, exactly like ServiceCategory.segments, and
     * for exactly the same reason: hiding by default is how a new type becomes
     * invisible, so the default has to be visible.
     *
     * This field is why the collection exists in the shape it does. The four
     * audience lists used to be hardcoded in views/pages/book-a-service.ejs
     * AND mirrored in a whitelist in middleware/validators.js, with a comment
     * reading "MUST stay in sync with" — which is the same trap the category
     * segments were in before utils/segmentRules.js was retired, and it fails
     * the same way: a property type added in one place and not the other is
     * either invisible or rejected on submit. One list now, in the database,
     * served to every surface by GET /api/property-types.
     */
    segments: {
      type: [{ type: String, enum: ['residential', 'commercial', 'institutions'] }],
      default: [],
    },

    /* Ordering only — see the header. Small to large, so the admin grid reads
       the way somebody thinks about buildings. */
    sizeHint: {
      type: Number,
      default: 50,
      min: 1,
      max: 1000,
    },

    isActive: { type: Boolean, default: true },
    displayOrder: { type: Number, default: 0 },
  },
  { timestamps: true },
);

propertyTypeSchema.pre('validate', function setSlug(next) {
  if (this.name) this.slug = slugify(this.name);
  next();
});

propertyTypeSchema.index({ isActive: 1, displayOrder: 1, sizeHint: 1 });

module.exports = mongoose.model('PropertyType', propertyTypeSchema);
