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
  { name: 'Electrical Engineer', categories: ['Electrical Services'], requirements: { cv: 'required', licence: 'optional' } },
  { name: 'Electrician', categories: ['Electrical Services'] },
  { name: 'Solar Engineer', categories: ['Solar Services'] },
  { name: 'Generator Technician', categories: ['Electrical Services'] },

  // ── Mechanical / civil / industrial ───────────────────────────────────────
  { name: 'Mechanical Engineer', categories: ['Mechanical & Hydraulic Services', 'Industrial Services'], requirements: { cv: 'required', licence: 'optional' } },
  { name: 'Civil Engineer', categories: ['Fabrication & Construction Support'], requirements: { cv: 'required', licence: 'optional' } },
  { name: 'Industrial Technician', categories: ['Industrial Services', 'Specialized Technical Services'] },
  { name: 'Instrumentation Technician', categories: ['Specialized Technical Services'], requirements: { cv: 'required' } },
  { name: 'Automation Technician', categories: ['Specialized Technical Services'], requirements: { cv: 'required' } },
  { name: 'Heavy Equipment Operator', categories: ['Fabrication & Construction Support'], requirements: { driversLicence: 'required', certificate: 'required' } },
  { name: 'Marine Technician', categories: ['Industrial Services'], requirements: { cv: 'required' } },
  { name: 'Safety Officer (HSE)', categories: ['Oil & Gas Services', 'Industrial Services'], requirements: { cv: 'required', certificate: 'required' } },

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
  { name: 'Network Engineer', categories: ['CCTV & Security Systems', 'Specialized Technical Services'], requirements: { cv: 'required' } },
  { name: 'Facility Manager', categories: ['Facility Management'], requirements: { cv: 'required' } },
  { name: 'Maintenance Technician', categories: ['Appliance Repair Services', 'Facility Management'] },
  { name: 'Appliance Technician', categories: ['Appliance Repair Services'] },

  // ── Software ──────────────────────────────────────────────────────────────
  // Nothing in any of the three old lists covered software work, which is why
  // adding Web Development to the catalogue left applicants with no profession
  // to apply under. Linked by name so they attach if the category exists.
  { name: 'Frontend Developer', categories: ['Web Development'], requirements: { workMode: 'remote', cv: 'required', portfolio: 'required' } },
  { name: 'Backend Developer', categories: ['Web Development'], requirements: { workMode: 'remote', cv: 'required', portfolio: 'required' } },
  { name: 'Full Stack Developer', categories: ['Web Development'], requirements: { workMode: 'remote', cv: 'required', portfolio: 'required' } },
  { name: 'Mobile App Developer', categories: ['Web Development', 'App Development'], requirements: { workMode: 'remote', cv: 'required', portfolio: 'required' } },
  { name: 'UI/UX Designer', categories: ['Web Development'], requirements: { workMode: 'remote', cv: 'required', portfolio: 'required' } },
  /* Added with the Web Development CATEGORY, because that category sells an
     "SEO" service and there was no profession anybody could apply under for
     it. A bookable service with no matching profession is the exact bug M-1
     exists to fix, one service smaller. No portfolio: the proof of SEO work is
     somebody else's traffic, which an applicant usually cannot show. */
  { name: 'SEO Specialist', categories: ['Web Development'], requirements: { workMode: 'remote', cv: 'required' } },

  // ── General roles ─────────────────────────────────────────────────────────
  // Deliberately unlinked: a general role must never win a contextual match,
  // because nobody should be presented to a client as a "Driver" on a
  // plumbing job.
  { name: 'Cleaner', categories: [] },
  { name: 'Security Personnel', categories: [] },
  { name: 'Driver', categories: [], requirements: { driversLicence: 'required' } },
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

/**
 * Fill in `requirements` on professions seeded before that field existed.
 *
 * WHY THIS IS NOT PART OF THE SEED. The seed writes only into an empty
 * collection, deliberately — it must never overrule an admin. But every
 * install that already exists has a full collection, so a requirements shape
 * added to SEED would reach exactly nobody, and the live form would keep
 * asking a web developer how they travel to jobs for ever.
 *
 * This is not overruling anybody either: it writes ONLY where the field is
 * absent, which means nobody has ever set it. A profession an admin has since
 * configured, or one they added themselves, is left exactly as it is.
 */
async function backfillRequirements() {
  const wanted = SEED.filter((p) => p.requirements);
  let filled = 0;
  for (const p of wanted) {
    const res = await Profession.updateOne(
      { name: p.name, requirements: { $exists: false } },
      { $set: { requirements: p.requirements } },
    );
    filled += res.modifiedCount || 0;
  }
  if (filled) logger.info(`Professions: requirements backfilled on ${filled} role(s).`);
}

/**
 * Professions added to SEED after the original seed ran.
 *
 * AN EXPLICIT LIST, not "everything in SEED that is missing", and the
 * difference matters. An admin can DELETE a profession, and a hook that
 * re-inserted anything absent would resurrect it at the next boot — an edit
 * undone overnight with no explanation. Only names written here are ever
 * inserted, so adding one is a deliberate act by whoever edits this file.
 */
const ADDED_AFTER_SEED = ['SEO Specialist'];

/**
 * Link professions that declare a category which only exists now.
 *
 * The five software roles have carried `categories: ['Web Development']` since
 * they were seeded, pointing at a category that was not in the catalogue. The
 * seed resolves names to ids ONCE, into an empty collection, so on every
 * install that already existed those five resolved to nothing and stayed
 * linked to nothing — which is why a UI/UX Designer could be approved and no
 * client could ever book one.
 *
 * Writes only where `categories` is EMPTY. The honest caveat: an admin who
 * deliberately UNLINKED a profession also leaves it empty, and this would put
 * the link back. That is the known cost, and it is the right way round —
 * "never linked because the category did not exist" is the state five roles are
 * demonstrably in today, and `isActive` / `showOnApplication` are the supported
 * ways to retire a profession without emptying its links.
 */
async function backfillCategoryLinks() {
  const wanted = SEED.filter((p) => (p.categories || []).length);
  if (!wanted.length) return;

  const cats = await ServiceCategory.find({}).select('_id name').lean();
  const byName = new Map(cats.map((c) => [String(c.name || '').trim().toLowerCase(), c._id]));

  let linked = 0;
  for (const p of wanted) {
    const ids = (p.categories || [])
      .map((n) => byName.get(String(n).trim().toLowerCase()))
      .filter(Boolean);
    if (!ids.length) continue;          // the category still does not exist
    const res = await Profession.updateOne(
      { name: p.name, $or: [{ categories: { $size: 0 } }, { categories: { $exists: false } }] },
      { $set: { categories: ids } },
    );
    linked += res.modifiedCount || 0;
  }
  if (linked) logger.info(`Professions: linked ${linked} role(s) to a category that now exists.`);
}

/** Insert the named additions, if they are not there. See ADDED_AFTER_SEED. */
async function addMissingProfessions() {
  const wanted = SEED.filter((p) => ADDED_AFTER_SEED.includes(p.name));
  if (!wanted.length) return;

  const cats = await ServiceCategory.find({}).select('_id name').lean();
  const byName = new Map(cats.map((c) => [String(c.name || '').trim().toLowerCase(), c._id]));
  const count = await Profession.estimatedDocumentCount();

  for (const p of wanted) {
    const exists = await Profession.findOne({ name: p.name }).select('_id').lean();
    if (exists) continue;
    try {
      await Profession.create({
        name: p.name,
        slug: String(p.name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''),
        categories: (p.categories || [])
          .map((n) => byName.get(String(n).trim().toLowerCase()))
          .filter(Boolean),
        showOnApplication: p.showOnApplication !== false,
        isActive: true,
        displayOrder: count,
        requirements: p.requirements || undefined,
      });
      logger.info(`Professions: added "${p.name}".`);
    } catch (e) {
      // 11000 is two instances booting at once; the other one won.
      if (e.code !== 11000) logger.warn(`Could not add profession "${p.name}": ${e.message}`);
    }
  }
}

async function ensureProfessions() {
  try {
    const existing = await Profession.estimatedDocumentCount();
    if (existing > 0) {
      // Seeded already — never overrule the admin, but a role that has never
      // been given a shape still needs one, a role pointing at a category that
      // only exists now still needs linking, and a role this file has
      // deliberately added since still needs inserting.
      await backfillRequirements();
      await addMissingProfessions();
      await backfillCategoryLinks();
      return;
    }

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
      // Absent here means "the permissive default" — see requirementsOf in
      // models/Profession.js, which fills the gaps for every reader.
      requirements: p.requirements || undefined,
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
