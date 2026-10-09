// utils/ensurePropertyTypes.js
// Seed the building types the price grid is keyed on.
//
// Additive and idempotent, like ensureCatalogueCategories: it inserts what is
// missing by slug and never touches a type that is already there. An admin who
// renamed "Home" to "Residential home" keeps their name; an admin who
// deactivated one keeps it deactivated. The list below is a starting point,
// not a schema — anything else gets added in the admin panel, which is the
// whole reason this is a collection and not an enum.
//
// NO PRICES ARE SEEDED. The grid starts empty on purpose: a made-up band is
// worse than an absent one, because an absent one says "we will confirm on
// site" and a made-up one quotes a client a number EBUTECH never agreed to.
// The admin grid and the bulk importer exist so the real figures can be put in
// quickly; see controllers/servicePriceController.js.

'use strict';

const PropertyType = require('../models/PropertyType');
const logger = require('./logger');

/* THE EXACT LABELS THE BOOKING FORM ALREADY OFFERED, and that is deliberate
   rather than lazy.

   These four lists lived in views/pages/book-a-service.ejs and were mirrored by
   a whitelist in middleware/validators.js under a comment reading "MUST stay
   in sync with". Moving them into the database is only safe if the labels come
   across unchanged: `propertyType` is stored as a STRING on every booking ever
   taken, the admin dashboard filters on it, and renaming "Home / House" to
   "Home" here would quietly orphan every one of those records.

   So the labels match what clients have been sending for months, and anything
   new gets added in the admin panel — which is the entire point.

   THE SHORT LABELS ARE ALIASES, NOT TYPES. The general form said "Home" while
   the residential one said "Home / House", and both are on real bookings. The
   alternative to an alias is a COLUMN PER SPELLING in the price grid — "Home"
   and "Home / House" side by side, each needing its own band, each a chance to
   disagree about what a house costs. One canonical type, every label it has
   ever answered to. The types carrying an alias also sit on `segments: []`,
   because the general form showed them to everybody.

   `sizeHint` orders the admin grid small → large and is NOT a multiplier; see
   the model header for why that temptation is wrong. */
const SEED = [
  // ── Residential ────────────────────────────────────────────────────────────
  { name: 'Home / House', icon: '🏠', sizeHint: 20, order: 1, segments: [], aliases: ['Home'],
    hint: 'A standard family house' },
  { name: 'Apartment / Flat', icon: '🏢', sizeHint: 15, order: 2, segments: ['residential'],
    hint: 'One unit in a block' },
  { name: 'Duplex', icon: '🏡', sizeHint: 30, order: 3, segments: ['residential'],
    hint: 'Two floors, one household' },
  { name: 'Bungalow', icon: '🏠', sizeHint: 22, order: 4, segments: ['residential'],
    hint: 'Single-storey house' },
  { name: 'Self-Contained', icon: '🚪', sizeHint: 10, order: 5, segments: ['residential'],
    hint: 'A single self-contained room' },
  { name: 'Estate Home', icon: '🏘️', sizeHint: 35, order: 6, segments: ['residential'],
    hint: 'A house inside a managed estate' },

  // ── Commercial ─────────────────────────────────────────────────────────────
  { name: 'Office', icon: '🏢', sizeHint: 45, order: 10, segments: [],
    hint: 'An office floor or suite' },
  { name: 'Shop / Store', icon: '🏪', sizeHint: 30, order: 11, segments: [], aliases: ['Shop'],
    hint: 'A single shop, kiosk or salon' },
  { name: 'Supermarket', icon: '🛒', sizeHint: 65, order: 12, segments: ['commercial'],
    hint: 'A supermarket or large retail floor' },
  { name: 'Restaurant / Lounge', icon: '🍽️', sizeHint: 50, order: 13, segments: ['commercial'],
    hint: 'Somewhere food or drink is served' },
  { name: 'Hotel / Guest House', icon: '🏨', sizeHint: 80, order: 14, segments: [], aliases: ['Hotel'],
    hint: 'A hotel, lodge or short-let block' },
  { name: 'Warehouse', icon: '📦', sizeHint: 95, order: 15, segments: ['commercial'],
    hint: 'Storage premises' },
  { name: 'Filling Station', icon: '⛽', sizeHint: 70, order: 16, segments: ['commercial'],
    hint: 'A fuel station forecourt and shop' },

  // ── Institutions ───────────────────────────────────────────────────────────
  { name: 'School', icon: '🏫', sizeHint: 85, order: 20, segments: [],
    hint: 'A nursery, primary, secondary school or campus block' },
  { name: 'Church', icon: '⛪', sizeHint: 75, order: 21, segments: [],
    hint: 'A church building or hall' },
  { name: 'Mosque', icon: '🕌', sizeHint: 75, order: 22, segments: ['institutions'],
    hint: 'A mosque building' },
  { name: 'Hospital / Clinic', icon: '🏥', sizeHint: 90, order: 23, segments: ['institutions'],
    hint: 'A clinic, hospital or laboratory' },
  { name: 'Estate / Facility', icon: '🏘️', sizeHint: 100, order: 24, segments: [], aliases: ['Estate'],
    hint: 'Several buildings behind one gate' },
  { name: 'Government Building', icon: '🏛️', sizeHint: 90, order: 25, segments: ['institutions'],
    hint: 'A public or government premises' },
  { name: 'Hall / Event Centre', icon: '🎪', sizeHint: 80, order: 26, segments: ['institutions'],
    hint: 'An event hall or centre' },

  // ── Shown on every audience ────────────────────────────────────────────────
  /* "Factory" was only ever on the general list, so it keeps its own type —
     a factory is genuinely not a warehouse to price. */
  { name: 'Factory', icon: '🏭', sizeHint: 100, order: 30, segments: [],
    hint: 'Industrial premises' },
  /* Last, always, and intentionally unpriced: "Other" is a client telling us
     the list does not fit, which is precisely the case where EBUTECH should
     NOT be quoting a number. The estimator returns `basis: 'none'` and the
     client reads "we will confirm on site" — the honest answer. */
  { name: 'Other', icon: '❓', sizeHint: 50, order: 99, segments: [],
    hint: 'Something not on this list' },
];

module.exports = async function ensurePropertyTypes() {
  try {
    const existing = await PropertyType.find({}, 'slug').lean();
    const have = new Set(existing.map((p) => p.slug));

    const missing = SEED
      .map((s) => ({
        name: s.name,
        icon: s.icon,
        hint: s.hint,
        sizeHint: s.sizeHint,
        segments: s.segments || [],
        aliases: s.aliases || [],
        displayOrder: s.order,
        isActive: true,
        slug: String(s.name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''),
      }))
      .filter((s) => !have.has(s.slug));

    if (!missing.length) return;
    /* One at a time, through the model, so the slug hook and the validators
       run — and so one bad row cannot lose the other nine. */
    let added = 0;
    for (const row of missing) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await PropertyType.create(row);
        added += 1;
      } catch (e) {
        /* A duplicate key here means two boots raced, which is fine. */
        if (e.code !== 11000) logger.warn(`Property type "${row.name}" not added: ${e.message}`);
      }
    }
    if (added) logger.info(`Property types: added ${added}`);
  } catch (err) {
    /* Never fatal. A missing property type makes the estimate less precise; a
       server that will not boot makes EBUTECH unavailable. */
    logger.warn(`ensurePropertyTypes skipped: ${err.message}`);
  }
};
