// utils/ensureProfessions.js
// Seed the Profession collection from the lists that used to be hardcoded, and
// link each one to the service categories it covers. Runs once on boot, same
// pattern as ensureAdmins / ensureCatalogueSegments.
//
// Three lists went in here, and they disagreed with each other:
//
//   Worker.PROFESSIONS                 plurals   ("Plumbers")
//   ProfessionalApplication.PROFESSIONS singulars ("Plumber")
//   admin-dashboard.js CATEGORY_PROFESSION_MAP    a third vocabulary
//
// So an applicant picked "Plumber" and was approved into a worker record whose
// enum only accepted "Plumbers". This seeds the SINGULAR form as canonical —
// it is what a person calls themselves, and it is what the application form
// already showed — and records the plural as an alias so existing worker
// records still resolve.
//
// Only writes when the collection is empty, so it seeds once and never
// overrules an admin afterwards. Never fatal: without it the professions API
// returns an empty list and the forms fall back to their previous behaviour.

'use strict';

const Profession = require('../models/Profession');
const ServiceCategory = require('../models/ServiceCategory');
const logger = require('./logger');

/**
 * Canonical profession → the service categories it covers.
 *
 * Category names are matched case-insensitively against whatever is actually
 * in the catalogue; anything that does not match is simply left unlinked
 * rather than failing the seed, because a category may have been renamed.
 */
const SEED = [
  // ── Electrical & power ────────────────────────────────────────────────────
  { name: 'Electrical Engineer', categories: ['Electrical Services'] },
  { name: 'Electrician', categories: ['Electrical Services'] },
  { name: 'Solar Engineer', categories: ['Solar Services'] },
  { name: 'Generator Technician', categories: ['Electrical Services'] },

  // ── Mechanical / civil / industrial ───────────────────────────────────────
  { name: 'Mechanical Engineer', categories: ['Mechanical & Hydraulic Services', 'Industrial Services'] },
  { name: 'Civil Engineer', categories: ['Fabrication & Construction Support'] },
  { name: 'Industrial Technician', categories: ['Industrial Services', 'Specialized Technical Services'] },
  { name: 'Instrumentation Technician', categories: ['Specialized Technical Services'] },
  { name: 'Automation Technician', categories: ['Specialized Technical Services'] },
  { name: 'Heavy Equipment Operator', categories: ['Fabrication & Construction Support'] },
  { name: 'Marine Technician', categories: ['Industrial Services'] },
  { name: 'Safety Officer (HSE)', categories: ['Oil & Gas Services', 'Industrial Services'] },

  // ── Water / air ───────────────────────────────────────────────────────────
  { name: 'Plumber', categories: ['Plumbing & Water Services'] },
  { name: 'Borehole Technician', categories: ['Plumbing & Water Services'] },
  { name: 'HVAC Technician', categories: ['Air Conditioning Services'] },
  { name: 'Air Conditioning Technician', categories: ['Air Conditioning Services'] },

  // ── Building & finishing ──────────────────────────────────────────────────
  { name: 'Carpenter', categories: ['Furniture & Interior Services'] },
  { name: 'Furniture Installer', categories: ['Furniture & Interior Services'] },
  { name: 'Painter', categories: ['Interior & Finishing Services'] },
  { name: 'POP Installer', categories: ['Interior & Finishing Services'] },
  { name: 'Tiler', categories: ['Interior & Finishing Services'] },
  { name: 'Mason', categories: ['Fabrication & Construction Support'] },
  { name: 'Welder', categories: ['Fabrication & Construction Support'] },
  { name: 'Fabricator', categories: ['Fabrication & Construction Support'] },

  // ── Security / facilities / appliances ────────────────────────────────────
  { name: 'CCTV Technician', categories: ['CCTV & Security Systems'] },
  { name: 'Network Engineer', categories: ['CCTV & Security Systems', 'Specialized Technical Services'] },
  { name: 'Facility Manager', categories: ['Facility Management'] },
  { name: 'Maintenance Technician', categories: ['Appliance Repair Services', 'Facility Management'] },
  { name: 'Appliance Technician', categories: ['Appliance Repair Services'] },

  // ── Software ──────────────────────────────────────────────────────────────
  // Nothing in any of the three old lists covered software work, which is why
  // adding Web Development to the catalogue left applicants with no profession
  // to apply under. Linked by name so they attach if the category exists.
  { name: 'Frontend Developer', categories: ['Web Development'] },
  { name: 'Backend Developer', categories: ['Web Development'] },
  { name: 'Full Stack Developer', categories: ['Web Development'] },
  { name: 'Mobile App Developer', categories: ['Web Development', 'App Development'] },
  { name: 'UI/UX Designer', categories: ['Web Development'] },

  // ── General roles ─────────────────────────────────────────────────────────
  // Deliberately unlinked: a general role must never win a contextual match,
  // because nobody should be presented to a client as a "Driver" on a
  // plumbing job.
  { name: 'Cleaner', categories: [] },
  { name: 'Security Personnel', categories: [] },
  { name: 'Driver', categories: [] },
  { name: 'General Technician', categories: [] },
  { name: 'Gardener', categories: [] },
  { name: 'Other', categories: [], showOnApplication: true },
];

/**
 * Plural worker-record labels → the canonical singular seeded above.
 * Existing Worker documents carry these, so resolution has to understand them
 * or every worker created before today loses their profession link.
 */
const ALIASES = {
  'electrical engineers': 'Electrical Engineer',
  'solar engineers': 'Solar Engineer',
  'mechanical engineers': 'Mechanical Engineer',
  'civil engineers': 'Civil Engineer',
  'industrial technicians': 'Industrial Technician',
  electricians: 'Electrician',
  plumbers: 'Plumber',
  'ac technicians': 'Air Conditioning Technician',
  'cctv installers': 'CCTV Technician',
  'generator engineers': 'Generator Technician',
  painters: 'Painter',
  carpenters: 'Carpenter',
  'furniture installers': 'Furniture Installer',
  'pop installers': 'POP Installer',
  'tile installers': 'Tiler',
  welders: 'Welder',
  fabricators: 'Fabricator',
  'facility managers': 'Facility Manager',
  cleaners: 'Cleaner',
  'security personnel': 'Security Personnel',
  drivers: 'Driver',
  'heavy equipment operators': 'Heavy Equipment Operator',
  'industrial safety officers': 'Safety Officer (HSE)',
  'maintenance technicians': 'Maintenance Technician',
  'construction workers': 'Mason',
  'general labour': 'General Technician',
};

async function ensureProfessions() {
  try {
    const existing = await Profession.estimatedDocumentCount();
    if (existing > 0) return; // seeded already — never overrule the admin

    const cats = await ServiceCategory.find({}).select('_id name').lean();
    const byName = new Map(cats.map((c) => [String(c.name || '').trim().toLowerCase(), c._id]));

    const docs = SEED.map((p, i) => ({
      name: p.name,
      slug: String(p.name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''),
      categories: (p.categories || [])
        .map((n) => byName.get(String(n).trim().toLowerCase()))
        .filter(Boolean),
      showOnApplication: p.showOnApplication !== false,
      isActive: true,
      displayOrder: i,
    }));

    await Profession.insertMany(docs, { ordered: false });
    const linked = docs.filter((d) => d.categories.length).length;
    logger.info(`Professions seeded: ${docs.length} roles, ${linked} linked to a service category.`);
  } catch (err) {
    // Never block boot. Without this the professions API is empty and the
    // forms keep their previous behaviour — degraded, not broken.
    logger.warn(`Profession seed skipped: ${err.message}`);
  }
}

module.exports = ensureProfessions;
module.exports.SEED = SEED;
module.exports.ALIASES = ALIASES;
