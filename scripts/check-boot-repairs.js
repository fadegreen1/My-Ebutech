/**
 * check-boot-repairs.js — the two repairs the server runs on every boot work.
 *
 * The Render log after the October 2026 deploy showed both failing:
 *   - "Could not backfill booking phone10: $split requires a non-empty
 *     separator": the backfill split the phone with an empty separator,
 *     which MongoDB refuses, so it failed on every boot and wrote nothing.
 *   - "Catalogue index repair: syncIndexes deferred ... E11000 duplicate
 *     key ... name: Housekeeper": two services named the same in one
 *     category, so the { category, name } unique index was never built.
 *
 * WHAT THIS PROVES, against stand-in models (no database):
 *   1. The backfill derives the last ten digits from every way a Nigerian
 *      number is written, writes only those, and uses no $split.
 *   2. The duplicate repair keeps the row most bookings and prices use,
 *      switches the other off and renames it "(duplicate …)", deletes
 *      nothing, and does nothing when there are no duplicates.
 *
 * Run: node scripts/check-boot-repairs.js
 */
const fs = require('fs');
const path = require('path');

let problems = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { problems += 1; console.log(`  FAIL  ${m}`); };

(async () => {
  console.log('\n1. The phone10 backfill');
  const CI = require('../models/ContactInquiry');
  const rows = [
    { _id: 'a', phone: '+2348012345678' }, { _id: 'b', phone: '+234 801 234 5678' },
    { _id: 'c', phone: '0801-234-5678' }, { _id: 'd', phone: '12345' },
  ];
  const written = [];
  CI.find = () => ({ lean: () => ({ cursor: () => (async function* () { yield* rows; })() }) });
  CI.bulkWrite = async (ops) => { ops.forEach((o) => written.push([o.updateOne.filter._id, o.updateOne.update.$set.phone10])); return { modifiedCount: ops.length }; };
  const backfill = require('../utils/ensureBookingPhone10');
  await backfill();
  const want = [['a', '8012345678'], ['b', '8012345678'], ['c', '8012345678']];
  if (JSON.stringify(written) === JSON.stringify(want)) ok('three ways of writing one number all give 8012345678; a short number is left alone');
  else bad(`wrote ${JSON.stringify(written)}`);
  const src = fs.readFileSync(path.join(__dirname, '../utils/ensureBookingPhone10.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  if (!/\$split/.test(src)) ok('no $split with an empty separator');
  else bad('the backfill still uses $split');

  console.log('\n2. Two services with one name in a category');
  const Service = require('../models/Service');
  const SP = require('../models/ServicePrice');
  const svc = [
    { _id: 'old000000001', name: 'Housekeeper', isActive: true, createdAt: '2025-01-01' },
    { _id: 'new000000002', name: 'Housekeeper', isActive: true, createdAt: '2026-01-01' },
  ];
  const refs = { old000000001: 0, new000000002: 3 };
  const updates = [];
  let deleted = 0;
  let dupes = [{ _id: { category: 'c1', name: 'Housekeeper' }, ids: svc.map((s) => s._id), n: 2 }];
  Service.aggregate = async () => dupes;
  Service.find = () => ({ select: () => ({ lean: async () => svc }) });
  Service.updateOne = async (f, u) => { updates.push([f._id, u.$set]); };
  Service.deleteOne = Service.deleteMany = async () => { deleted += 1; };
  CI.countDocuments = async (q) => refs[q.$or[0]['services.id']] || 0;
  SP.countDocuments = async () => 0;
  const { settleDuplicateNames } = require('../utils/ensureCatalogueIndexes');
  await settleDuplicateNames();
  if (updates.length === 1 && updates[0][0] === 'old000000001' && updates[0][1].isActive === false
    && /^Housekeeper \(duplicate 000001\)$/.test(updates[0][1].name) && !deleted)
    ok('the row three bookings use is kept; the other is switched off and renamed, nothing deleted');
  else bad(`updates ${JSON.stringify(updates)}, deleted ${deleted}`);
  updates.length = 0; dupes = [];
  await settleDuplicateNames();
  if (!updates.length) ok('with no duplicates it changes nothing');
  else bad('it changed rows with no duplicates');

  console.log(problems ? `\n${problems} problem(s).` : '\nAll good.');
  process.exit(problems ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
