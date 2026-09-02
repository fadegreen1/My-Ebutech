#!/usr/bin/env node
/**
 * check-price-breakdown.js — the price a worker sees is the price a client pays.
 *
 * WHY THIS EXISTS
 * ---------------
 * A worker types two figures on a phone in somebody's kitchen and a client is
 * charged the result. Between those two moments the number passes through a
 * band table, a preview in each of two clients, a controller, a Mongo document
 * and a Paystack charge. Every one of those is a place where it could stop
 * matching, and NONE of them would say so — a total that is ₦4,000 out is a
 * perfectly plausible total.
 *
 * So this asserts the properties that have to hold, rather than the code:
 *
 *   1. THE BANDS ARE THE BANDS. The worked examples from the brief, the
 *      boundaries either side of every step, and the fact that the fee is
 *      always a whole naira.
 *   2. THE SERVER OWNS THE ARITHMETIC. A body that carries `platformFee` or
 *      `total` has them ignored. A worker who can set the platform fee can set
 *      it to zero; a total that arrives pre-added is a total nobody checked
 *      against its parts, and it is the figure a client is charged.
 *   3. MATERIALS ARE NOT TAXED. The fee is a function of the service fee
 *      alone — otherwise EBUTECH earns more the more expensive a tap somebody
 *      needed, which is not a service being provided.
 *   4. NOTHING BILLS AT ZERO. An empty box is `Number('') === 0`, and that
 *      used to complete a job and email a client a request to pay ₦0.
 *   5. THE TWO CLIENTS AGREE WITH THE SERVER. Both compute a live preview from
 *      the bands in /api/app-config; this walks the same cases through the
 *      website's own preview code in a real browser and compares every one of
 *      them against the server's answer, to the naira.
 *   6. THE OLD APP STILL WORKS. A build already on a phone sends `{ amount }`.
 *      Refusing it would strand a worker mid-job, standing in a client's house
 *      unable to bill, until they found a store update.
 *
 * Run: sh scripts/stubs.sh && node scripts/check-price-breakdown.js
 */
const path = require('path');
const { chromium } = require('playwright-core');
const { platformFee, platformRate, priceBreakdown, pricingView } = require('../utils/platformFee');

const WORKER = process.env.WORKER_BASE || 'http://localhost:4602/worker/dashboard';
const EXEC = process.env.CHROMIUM || '/opt/pw-browsers/chromium';

const problems = [];
const bad = (m) => problems.push(m);
const naira = (n) => '₦' + Number(n).toLocaleString('en-NG');

/* ── 1. The bands ─────────────────────────────────────────────────────────
   Two worked examples straight from the brief, then the boundary either side
   of each step. The steps are cliffs on purpose (see utils/platformFee.js), so
   the pairs below are asserted rather than smoothed. */
const BANDS = [
  // service fee, expected fee, why this case is here
  [1000, 10, 'a small callout, 1%'],
  [50000, 500, 'mid first band'],
  [99999, 1000, 'last naira before the first step'],
  [100000, 2000, 'the brief: 100,000 x 2% = 2,000'],
  [100001, 2000, 'first naira inside the second band'],
  [350000, 7000, 'the brief: 350,000 x 2% = 7,000'],
  [499999, 10000, 'last naira before the second step'],
  [500000, 6000, 'the volume discount starts, 1.2%'],
  [750000, 9000, 'inside the top band'],
  [1000000, 12000, 'well inside the top band'],
];

console.log('\n1. The bands');
BANDS.forEach(([fee, want, why]) => {
  const got = platformFee(fee);
  if (got !== want) bad(`platformFee(${fee}) = ${got}, expected ${want} — ${why}`);
});
if (!problems.length) console.log(`   ok    ${BANDS.length} cases, including both worked examples`);

// Whole naira, always. A fee with kobo in it is a total that does not add up.
for (let n = 1; n <= 2000; n += 7) {
  const f = platformFee(n * 313);
  if (!Number.isInteger(f)) bad(`platformFee(${n * 313}) = ${f} is not a whole naira`);
}

/* ── 2 & 3. What the server computes, and from what ─────────────────────── */
console.log('\n2. The server owns the arithmetic');
{
  // A body that tries to set the fee and the total.
  const hostile = priceBreakdown({
    serviceFee: 100000,
    materials: 5000,
    platformFee: 0,          // ignored — not a parameter
    total: 1,                // ignored — not a parameter
  });
  if (!hostile.ok) bad('a valid body with extra fields was rejected');
  else if (hostile.pricing.platformFee !== 2000) {
    bad(`platformFee came back as ${hostile.pricing.platformFee}, not the computed 2000 — `
      + 'a submitted fee was honoured');
  } else if (hostile.pricing.total !== 107000) {
    bad(`total came back as ${hostile.pricing.total}, not 100000 + 5000 + 2000`);
  } else {
    console.log('   ok    submitted platformFee and total are ignored');
  }

  // The sum is the sum, across a spread of inputs.
  [[1, 0], [999, 1], [48000, 5000], [100000, 0], [500000, 250000]].forEach(([svc, mat]) => {
    const r = priceBreakdown({ serviceFee: svc, materials: mat });
    if (!r.ok) return bad(`priceBreakdown(${svc}, ${mat}) was rejected: ${r.message}`);
    const p = r.pricing;
    if (p.total !== p.serviceFee + p.materials + p.platformFee) {
      bad(`total ${p.total} != ${p.serviceFee} + ${p.materials} + ${p.platformFee}`);
    }
  });
}

console.log('\n3. Materials are not taxed');
{
  const withMats = priceBreakdown({ serviceFee: 100000, materials: 900000 });
  const without = priceBreakdown({ serviceFee: 100000, materials: 0 });
  if (withMats.pricing.platformFee !== without.pricing.platformFee) {
    bad('materials changed the platform fee — the rate must depend on the service fee alone');
  } else if (withMats.pricing.platformFee !== 2000) {
    bad(`platform fee on a 100,000 service fee is ${withMats.pricing.platformFee}, not 2000`);
  } else {
    console.log('   ok    ₦900,000 of materials does not move the fee');
  }
  // And the rate itself must never be chosen from the total.
  if (platformRate(400000) !== 0.02) bad('a 400,000 service fee is not in the 2% band');
}

/* ── 4. Nothing bills at zero ────────────────────────────────────────────── */
console.log('\n4. Nothing bills at zero');
{
  const rejects = [
    ['', 'an empty service fee'],
    [0, 'zero'],
    ['0', 'the string zero'],
    [-5000, 'a negative fee'],
    ['abc', 'not a number'],
    [null, 'null'],
    [undefined, 'undefined'],
    [100000001, 'over the ceiling'],
  ];
  rejects.forEach(([v, why]) => {
    const r = priceBreakdown({ serviceFee: v, materials: 0 });
    if (r.ok) bad(`priceBreakdown accepted ${why} as a service fee (${JSON.stringify(v)})`);
  });
  // Materials, by contrast, are optional — most callouts need none.
  const noMats = priceBreakdown({ serviceFee: 5000 });
  if (!noMats.ok) bad('a job with no materials was rejected');
  else if (noMats.pricing.materials !== 0) bad('absent materials did not become 0');
  // But negative materials are not "optional".
  if (priceBreakdown({ serviceFee: 5000, materials: -1 }).ok) {
    bad('negative materials were accepted');
  }
  if (!problems.some((p) => p.includes('bills at zero') || p.includes('accepted'))) {
    console.log(`   ok    ${rejects.length} bad service fees refused, materials optional`);
  }
}

/* ── The serialiser ──────────────────────────────────────────────────────── */
console.log('\n5. What goes on the wire');
{
  if (pricingView({}) !== null) bad('a booking with no pricing did not serialise to null');
  if (pricingView({ pricing: { serviceFee: 100, total: null } }) !== null) {
    bad('a half-populated pricing did not serialise to null — both clients would '
      + 'render three empty money rows');
  }
  const v = pricingView({
    pricing: {
      serviceFee: 48000, materials: 5000, materialsNote: 'Tap',
      platformFee: 480, platformRate: 0.01, total: 53480, currency: 'NGN',
    },
  });
  if (!v) bad('a complete pricing serialised to null');
  else if ('platformRate' in v) {
    bad('platformRate is on the wire — the percentage is a pricing decision, '
      + 'not part of the answer to "what am I paying for?"');
  } else console.log('   ok    null when absent, and the rate stays off the wire');
}

/* ── 5. The clients agree with the server ────────────────────────────────── */
(async () => {
  console.log('\n6. The website preview matches the server, to the naira');
  const browser = await chromium.launch({ executablePath: EXEC });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 900 }, isMobile: true, hasTouch: true,
  });
  await ctx.addInitScript(() => {
    try { localStorage.setItem('ebutech_worker_token', 'stub-token'); } catch (e) { /* private mode */ }
  });
  const page = await ctx.newPage();
  const pageErrs = [];
  page.on('pageerror', (e) => pageErrs.push(e.message));

  /* PUT THE FIXTURE BACK FIRST. The stub's jobs are mutated in place by the
     lifecycle routes, so any earlier check in the suite that completed the
     billing job leaves it at `awaiting_payment` — and this pass would then
     report "no price form" for a screen that is working perfectly. Running
     alone it passed; running in the suite it did not, which is the whole
     reason the reset is here. */
  await page.goto(`${WORKER.replace(/\/worker\/dashboard$/, '')}/__reset`,
    { waitUntil: 'domcontentloaded' }).catch(() => {});
  await page.goto(`${WORKER}#/jobs`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);

  const form = await page.$('.price-form');
  if (!form) {
    bad('no price form on the Jobs screen — the fixture has no job at in_progress, '
      + 'so nothing below this line proves anything');
  } else {
    /* Drive the REAL fields rather than calling the preview function directly:
       what matters is what a worker sees after typing, which is the input
       handler, the formatter and the band lookup together. */
    const CASES = [
      [48000, 5000], [99999, 0], [100000, 0], [350000, 12000], [499999, 0],
      [500000, 0], [1000000, 250000], [1, 0],
    ];
    for (const [svc, mat] of CASES) {
      // eslint-disable-next-line no-await-in-loop
      await page.fill('[data-service="j-billing"]', String(svc));
      // eslint-disable-next-line no-await-in-loop
      await page.fill('[data-materials="j-billing"]', mat ? String(mat) : '');
      // eslint-disable-next-line no-await-in-loop
      await page.waitForTimeout(120);
      // eslint-disable-next-line no-await-in-loop
      const rows = await page.$$eval('.price-form .price-sum .money-row', (els) =>
        els.map((el) => el.querySelector('.money-value').textContent.trim()));

      const server = priceBreakdown({ serviceFee: svc, materials: mat }).pricing;
      const want = [naira(server.serviceFee), naira(server.materials),
        naira(server.platformFee), naira(server.total)];
      if (rows.join(' / ') !== want.join(' / ')) {
        bad(`preview for ${svc} + ${mat} showed [${rows.join(', ')}], `
          + `server says [${want.join(', ')}]`);
      }
    }
    if (!problems.some((p) => p.startsWith('preview for'))) {
      console.log(`   ok    ${CASES.length} cases typed into the real form, all matching`);
    }

    /* The button must be dead until there is something to bill. An enabled
       "Job done" with an empty fee is the ₦0 charge this system already had
       once. */
    await page.fill('[data-service="j-billing"]', '');
    await page.waitForTimeout(120);
    const disabled = await page.$eval(
      '.price-form [data-action="complete"]', (b) => b.disabled);
    if (!disabled) bad('"Job done" is enabled with an empty service fee');
    else console.log('   ok    "Job done" is dead until a service fee is typed');
  }
  if (pageErrs.length) bad(`page errors: ${[...new Set(pageErrs)].join(' | ').slice(0, 160)}`);

  await browser.close();

  /* ── 7. The old app still bills, and bills what it promised ────────────── */
  console.log('\n7. A build already on a phone still bills, unchanged');
  {
    const src = require('fs').readFileSync(
      path.join(__dirname, '..', 'controllers', 'workerJobController.js'), 'utf8');

    if (!/body\.serviceFee == null && body\.amount != null/.test(src)) {
      bad('workerJobController no longer falls back to { amount } — an app build '
        + 'already on a phone would be unable to bill');
    }
    if (/req\.body\.(platformFee|total)/.test(src)) {
      bad('workerJobController reads platformFee or total from the body');
    }

    /* THE OLD FIGURE IS THE TOTAL, AND NOTHING IS ADDED TO IT. That build's
       own confirmation said "the client will be asked to pay ₦47,500", and the
       worker said that number out loud to somebody standing next to them.
       Reading it as a service fee and adding a platform fee on top would make
       the app a liar in a client's kitchen — scripts/check-payments.js caught
       exactly that, which is why this assertion exists. */
    if (/priceBreakdown\(legacy/.test(src) || /legacy\s*\?\s*\{\s*serviceFee:\s*body\.amount/.test(src)) {
      bad('the legacy { amount } is being run through priceBreakdown — a platform '
        + 'fee is being added to a figure the worker already quoted to their client');
    }
    if (!/total = Math\.round\(amount\)/.test(src)) {
      bad('the legacy path no longer charges exactly the amount that was sent');
    }
    /* And it must leave `pricing` null rather than inventing a split neither
       party agreed to. Both clients already render that case. */
    if (!/if \(pricing\) job\.pricing = pricing;/.test(src)) {
      bad('the legacy path may be writing a pricing breakdown it never collected');
    }
    if (!problems.some((p) => p.includes('legacy') || p.includes('workerJobController'))) {
      console.log('   ok    { amount } is charged exactly, and leaves pricing null');
    }
  }

  if (problems.length) {
    console.log('\nISSUES:');
    [...new Set(problems)].forEach((p) => console.log(' - ' + p));
    console.log('');
    process.exit(1);
  }
  console.log('\nNO ISSUES — the bands are right, the server owns the arithmetic,\n'
    + 'materials are untaxed, nothing bills at zero, the website preview matches\n'
    + 'the server to the naira, and an older app build can still bill a job.\n');
})().catch((e) => { console.error(e); process.exit(1); });
