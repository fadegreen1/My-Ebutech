#!/usr/bin/env node
/**
 * check-cat-icons.js — does every service category get its own, correct glyph?
 *
 * WHY THIS EXISTS
 * ---------------
 * `catIcon()` maps a category NAME to an icon, so a category the admin adds
 * gets a sensible glyph without a release. That is the right design and it has
 * exactly two failure modes, both invisible in review:
 *
 *   1. TOO FEW GLYPHS. Seven rules covered 23 live categories, so seven of
 *      them fell through to the same wrench. A column of identical icons is
 *      not an icon set — it is decoration that costs a render and says
 *      nothing. Nobody notices, because each screen shows one or two.
 *   2. A BROAD RULE SWALLOWING A NARROW ONE. The rules were ordered
 *      broad-first, so "Appliance Repair" matched the web rule's /app/ and
 *      rendered a GLOBE. Perfectly plausible on screen, completely wrong, and
 *      only visible if you run every real category name through the function.
 *
 * So: run every real category name through it, and assert the result is a
 * glyph that actually exists in the sprite, that the intended families do not
 * collide, and that the fallback is not doing most of the work.
 *
 * THE NAMES ARE THE REAL ONES. A check against invented categories measures a
 * catalogue nobody has. They come from the admin stub's tree, which mirrors
 * production, plus the families the app's src/catalogue.ts names — the two
 * halves of the product have to agree or a client sees one icon in the app and
 * another on the website for the same thing.
 *
 * Run: node scripts/check-cat-icons.js   (no server needed — it is pure text)
 */
const fs = require('fs');
const path = require('path');

const JS = fs.readFileSync(path.join(__dirname, '..', 'public', 'account-page.js'), 'utf8');
const EJS = fs.readFileSync(path.join(__dirname, '..', 'views', 'pages', 'account.ejs'), 'utf8');

/* Lift catIcon() out of the page script and run it for real. Re-implementing
   the rules here would be checking a copy against a copy: the first time the
   two drifted the check would pass and the screen would be wrong. */
const src = JS.slice(JS.indexOf('function catIcon(name) {'));
const body = src.slice(0, src.indexOf('\n  }') + 4);
// eslint-disable-next-line no-new-func
const catIcon = new Function(`${body}; return catIcon;`)();

/** Every <g id="i-…"> the sprite actually defines. */
const SPRITE = new Set([...EJS.matchAll(/<g id="(i-[a-z-]+)"/g)].map((m) => m[1]));

/* The live categories, and what each one MUST NOT be confused with. The second
   column is the point of the test: it is not enough that a name gets an icon,
   it has to get the right one. */
const CASES = [
  ['Electrical Services', 'i-bolt'],
  ['Solar & Inverter Installation', 'i-sun'],
  ['Plumbing Services', 'i-drop'],
  ['Borehole & Water Treatment', 'i-drop'],
  ['Air Conditioning & Refrigeration', 'i-snow'],
  // THE ONE THAT RENDERED A GLOBE. /app/ used to match the web rule.
  ['Appliance Repair', 'i-wrench'],
  ['Cleaning & Fumigation', 'i-spark'],
  ['Laundry Services', 'i-spark'],
  ['Interior Finishing & POP', 'i-brush'],
  ['Painting & Decoration', 'i-brush'],
  ['Furniture & Carpentry', 'i-bed'],
  ['Fabrication & Welding', 'i-hammer'],
  ['Civil & Construction Works', 'i-hammer'],
  ['Mechanical & Hydraulics', 'i-cog'],
  ['Generator Maintenance', 'i-cog'],
  ['Oil & Gas Support Services', 'i-flame'],
  ['Marine & Offshore Services', 'i-boat'],
  ['Heavy Equipment & Plant Hire', 'i-truck'],
  ['Outdoor & Landscaping', 'i-leaf'],
  ['Workforce Supply', 'i-people'],
  ['Facility Management', 'i-building'],
  ['Industrial Process Support', 'i-gauge'],
  ['Web Development', 'i-globe'],
  ['Software & IT Support', 'i-globe'],
  ['CCTV & Surveillance', 'i-cctv'],
  ['Security Services', 'i-shield'],
  ['Automation & Instrumentation', 'i-chip'],
  ['Technical Training', 'i-school'],
  ['Specialised Services', 'i-flask'],
];

const problems = [];

/* ── Every name gets the glyph it should ─────────────────────────────────── */
CASES.forEach(([name, want]) => {
  const got = catIcon(name);
  if (got !== want) problems.push(`"${name}" → ${got}, expected ${want}`);
});

/* ── Every glyph it can return actually exists ───────────────────────────── */
const returned = new Set(CASES.map(([n]) => catIcon(n)));
returned.add(catIcon('Something Nobody Has Heard Of'));   // the fallback
returned.forEach((id) => {
  if (!SPRITE.has(id)) {
    problems.push(`catIcon returns ${id}, which the sprite in account.ejs does not define — `
      + 'a <use> pointing at nothing renders an empty box');
  }
});

/* ── The fallback is not doing the work ──────────────────────────────────── */
const fellThrough = CASES.filter(([n]) => catIcon(n) === 'i-tools');
if (fellThrough.length > 1) {
  problems.push(`${fellThrough.length} categories fall through to the generic toolbox `
    + `(${fellThrough.map(([n]) => n).join(', ')}) — an icon set where a third of the `
    + 'entries share one glyph is decoration, not information');
}

/* ── Distinctness, which is the whole reason an icon is there ────────────── */
const byGlyph = new Map();
CASES.forEach(([n]) => {
  const g = catIcon(n);
  if (!byGlyph.has(g)) byGlyph.set(g, []);
  byGlyph.get(g).push(n);
});
if (byGlyph.size < 14) {
  problems.push(`${CASES.length} categories share only ${byGlyph.size} glyphs — too few to tell `
    + 'them apart at a glance, which is the only job an icon on a tile has');
}

if (problems.length) {
  console.log('\n  CATEGORY ICON PROBLEMS\n');
  console.log('   - ' + problems.join('\n   - ') + '\n');
  process.exit(1);
}
console.log(`\n  Category icons OK — ${CASES.length} real category names, ${byGlyph.size} distinct`);
console.log('  glyphs, every one defined in the sprite, and the fallback unused.\n');
