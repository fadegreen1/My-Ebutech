// models/ServicePrice.js
// ONE CELL OF THE PRICE GRID: what this service costs in this kind of building.
//
//        │ Home    │ Shop     │ School    │ Factory
//   ─────┼─────────┼──────────┼───────────┼──────────
//   wiring│ 80–150k │ 150–300k │ 600k–1.2m │  …
//   socket│  8–15k  │   8–15k  │   8–15k   │  …
//
// A BAND, NOT A PRICE
// -------------------
// `min`, `typical` and `max`, because a single number is a promise EBUTECH
// cannot keep and a client will hold it to. Three bedrooms is not five, a
// 1970s building is not a new one, and the wire run to the back of the
// compound is however long it is. A range is the honest shape of the answer,
// and it is also the more useful one: it tells a client whether they are
// looking at a ₦10,000 afternoon or a ₦1,000,000 project, which is the
// decision they are actually trying to make before anybody travels.
//
// `typical` is what the client sees largest, because a range alone makes
// people anchor on the wrong end — the client on the low one, and then feel
// overcharged by the true figure.
//
// WHAT IT IS AND IS NOT
// ---------------------
// It is EBUTECH's published expectation. It is NOT the invoice: the real
// figure is agreed between the client and the worker in person, on arrival,
// once somebody has actually seen the building, and it can land outside the
// band — which is why a worker can propose an adjustment (capped) and why the
// payment-request flow exists at all.
//
// It is also the only number on a job that nobody standing in the building has
// an interest in. That makes it the right thing to check an on-site request
// against: a figure inside EBUTECH's own band needs no permission, and one far
// outside it needs a person. See utils/estimator.js → `withinBand`.
//
// THE NULL PROPERTY TYPE IS REMOTE WORK, NOT A WILDCARD
// ----------------------------------------------------
// `propertyType: null` means "this service has no building" — web development,
// design, consulting. It is a real, specific cell and the unique index covers
// it, so a remote service gets exactly one band. It deliberately does NOT act
// as a fallback for an on-site service with a gap in its row: an unpriced cell
// must read as unpriced, because a borrowed number presented as this
// building's number is the confidently-wrong case the whole grid exists to
// avoid. `utils/estimator.js` returns `basis: 'partial'` and says so.

'use strict';

const mongoose = require('mongoose');

const { MAX_NAIRA } = require('../utils/platformFee');

const servicePriceSchema = new mongoose.Schema(
  {
    service: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Service',
      required: [true, 'A price band belongs to a service'],
      index: true,
    },

    /* null = remote work, which has no building. See the header. */
    propertyType: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PropertyType',
      default: null,
      index: true,
    },

    /* Snapshots, so the admin grid and the coverage report can be read without
       populating two collections for every one of several hundred cells. The
       catalogue is the truth; these are refreshed whenever a cell is written. */
    serviceName: { type: String, trim: true },
    propertyTypeName: { type: String, trim: true },
    categoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'ServiceCategory', index: true },

    minAmount: {
      type: Number,
      required: [true, 'A band needs a lower figure'],
      min: [0, 'A price cannot be negative'],
      max: [MAX_NAIRA, 'That figure is implausibly large'],
    },
    maxAmount: {
      type: Number,
      required: [true, 'A band needs an upper figure'],
      min: [0, 'A price cannot be negative'],
      max: [MAX_NAIRA, 'That figure is implausibly large'],
    },
    /* Optional. Where an admin does not set it, the midpoint is used — see
       `band()` below, which is the ONLY place that decision is made. */
    typicalAmount: {
      type: Number,
      min: [0, 'A price cannot be negative'],
      max: [MAX_NAIRA, 'That figure is implausibly large'],
      default: null,
    },

    /* What the client reads under the figure. This is where "excludes the
       inverter itself" lives, and it is the single most important field on the
       document after the numbers: an estimate the client misreads as including
       materials is an argument on somebody's doorstep. */
    note: {
      type: String,
      trim: true,
      maxlength: [240, 'Keep the note to a line or two'],
    },

    /* Does this figure assume the client already owns the hardware?
       The inverter problem, named: EBUTECH cannot know from a booking form
       whether there is an inverter on the wall already. So the band prices the
       INSTALLATION, this flag says so out loud, and the worker raises one
       materials request once they have seen the place. */
    excludesMaterials: { type: Boolean, default: false },

    isActive: { type: Boolean, default: true },

    /* Who set this and when. A price somebody has to defend is a price
       somebody thought about, and an unattributed number in a money table is
       one nobody will ever dare change. */
    updatedBy: { type: String, trim: true },
  },
  { timestamps: true },
);

/* ONE band per service per property type. Mongo indexes `null` as a value, so
   the remote cell is covered by the same index rather than needing its own
   rule. */
servicePriceSchema.index({ service: 1, propertyType: 1 }, { unique: true });
servicePriceSchema.index({ categoryId: 1, isActive: 1 });

/* Keep the pair the right way round rather than rejecting it. An admin typing
   150000 and 80000 into two boxes has told us the band perfectly clearly, and
   a validation error at that point loses the rest of the row they were
   filling. */
servicePriceSchema.pre('validate', function orderBand(next) {
  if (typeof this.minAmount === 'number' && typeof this.maxAmount === 'number'
      && this.minAmount > this.maxAmount) {
    const lo = this.maxAmount;
    this.maxAmount = this.minAmount;
    this.minAmount = lo;
  }
  /* A typical outside its own band is a typo, not an instruction. Clamp rather
     than reject, for the same reason. */
  if (typeof this.typicalAmount === 'number' && this.typicalAmount > 0) {
    this.typicalAmount = Math.min(Math.max(this.typicalAmount, this.minAmount), this.maxAmount);
  }
  next();
});

/**
 * The band as the rest of the codebase reads it. The midpoint default lives
 * here and nowhere else, so "what is the typical price" has one answer.
 */
servicePriceSchema.methods.band = function band() {
  const min = this.minAmount || 0;
  const max = this.maxAmount || 0;
  return {
    min,
    max,
    typical: this.typicalAmount && this.typicalAmount > 0
      ? this.typicalAmount
      : Math.round((min + max) / 2),
  };
};

/** The same, for a `.lean()` object — which is how the estimator reads them. */
servicePriceSchema.statics.bandOf = function bandOf(doc) {
  if (!doc) return null;
  const min = doc.minAmount || 0;
  const max = doc.maxAmount || 0;
  return {
    min,
    max,
    typical: doc.typicalAmount && doc.typicalAmount > 0
      ? doc.typicalAmount
      : Math.round((min + max) / 2),
  };
};

module.exports = mongoose.model('ServicePrice', servicePriceSchema);
