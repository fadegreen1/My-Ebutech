// utils/ensureCatalogueCategories.js
// Add categories that are in the master list but not in the live catalogue.
//
// WHY THIS HAS TO EXIST FOR WEB DEVELOPMENT TO BE REAL
// ----------------------------------------------------
// There were only two ways a category in `utils/serviceCatalogueData.js` ever
// reached a running database:
//
//   `utils/seed.js`                          — run by hand, on an empty install
//   admin → "Update Catalogue" (the sync)    — DROPS BOTH COLLECTIONS first
//
// So adding Web Development to the master list changes nothing in production
// until a member of staff presses a button whose other effect is to delete and
// rebuild the whole catalogue. Nobody presses that on a live system, and they
// should not have to: the entire point of M-1 is that the category does not
// exist, and shipping a fix that requires a destructive manual step is shipping
// a category that still does not exist.
//
// This is the additive third way. It inserts what is missing, by name, and
// touches nothing that is already there — so an admin who renamed a category,
// reordered it, hid it, or added services to it keeps all of that.
//
// WHAT IT DELIBERATELY DOES NOT DO
// --------------------------------
// It does not update, reconcile or remove anything. An existing category is
// left exactly as the admin left it, even if the master list now disagrees
// about its icon or its delivery mode — this file's job is "the category is
// missing entirely", which is a different problem from "the category has
// drifted", and quietly rewriting live rows at every boot is how an admin's
// deliberate edit disappears overnight.
//
// Idempotent, so a restart is a no-op. Never fatal: a failure leaves the
// catalogue exactly where it already was.

'use strict';

const ServiceCategory = require('../models/ServiceCategory');
const Service = require('../models/Service');
const serviceCatalogueData = require('./serviceCatalogueData');
const logger = require('./logger');

const slugify = (s) => String(s).trim().toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

async function ensureCatalogueCategories() {
  try {
    const existing = await ServiceCategory.find({}).select('name').lean();

    /* An EMPTY catalogue means this install has never been seeded, and that is
       not this file's business — `utils/seed.js` owns the first build, and
       inserting 23 categories from a boot hook would race it. */
    if (!existing.length) return;

    const have = new Set(existing.map((c) => String(c.name || '').trim().toLowerCase()));
    const missing = serviceCatalogueData.filter((c) => !have.has(String(c.name).trim().toLowerCase()));
    if (!missing.length) return;

    // Appended after everything that already exists, so adding a category
    // never reshuffles the order an admin is used to.
    const base = existing.length;

    for (let i = 0; i < missing.length; i += 1) {
      const c = missing[i];
      try {
        // eslint-disable-next-line no-await-in-loop
        const category = await ServiceCategory.create({
          name: c.name,
          slug: slugify(c.name),
          icon: c.icon,
          displayOrder: base + i,
          isActive: true,
          deliveryMode: c.deliveryMode === 'remote' ? 'remote' : 'onsite',
          allowsMultipleProfessions: c.allowsMultipleProfessions === true,
          maxServicesPerBooking: Number(c.maxServicesPerBooking) > 0
            ? Number(c.maxServicesPerBooking) : 5,
        });

        const services = [...new Set((c.services || []).map((s) => String(s).trim()).filter(Boolean))];
        if (services.length) {
          // eslint-disable-next-line no-await-in-loop
          await Service.insertMany(
            services.map((name, si) => ({
              name,
              slug: slugify(name),
              category: category._id,
              displayOrder: si,
              isActive: true,
            })),
            { ordered: false },
          );
        }
        logger.info(`Catalogue: added "${c.name}" with ${services.length} service(s).`);
      } catch (e) {
        /* One bad category must not cost the others. A duplicate-key error
           here is the benign case — two instances booting at once, and the
           other one won. */
        if (e.code !== 11000) logger.warn(`Could not add catalogue category "${c.name}": ${e.message}`);
      }
    }
  } catch (err) {
    logger.error(`Could not reconcile catalogue categories: ${err.message}`);
  }
}

module.exports = ensureCatalogueCategories;
