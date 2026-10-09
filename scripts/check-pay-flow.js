// Can a worker actually get through the payment flow, on a phone, one-handed?
//
// WHAT THIS IS FOR. The server rules are proven by check-work-payments.js with
// no browser. This file is about the other half: a flow that is correct and
// unusable is a flow that gets abandoned halfway, and an abandoned request is a
// worker picking up the phone and asking the client for a transfer — the exact
// behaviour the whole feature exists to replace.
//
// SO IT DRIVES A REAL BROWSER AT A REAL PHONE WIDTH and checks the things that
// only break there:
//
//   1. THE STEP STATE SURVIVES A RE-RENDER. #view is replaced wholesale on
//      every background poll, so anything held in an input is gone at the next
//      tick. This flow is used standing in somebody's compound; losing four
//      typed items to a poll is the worst failure available to it.
//   2. BACK CARRIES WHAT WAS TYPED. Stepping back to fix a figure and finding
//      the reason gone is what makes people give up.
//   3. NO INPUT IS UNDER 16px. iOS zooms the whole page on focus below that,
//      and this screen is reached one-handed.
//   4. NOTHING OVERFLOWS AT 360px.
//   5. THE LAST SCREEN SAYS WHICH OF TWO THINGS HAPPENED — the client has it,
//      or EBUTECH is checking it. A worker who thinks they billed a client and
//      then hears nothing stops using this.
//   6. The cap is stated BEFORE a reason is written for a figure that cannot
//      be sent.
//
// Needs the worker stub: sh scripts/stubs.sh  (or it starts one itself)
//
// Run: node scripts/check-pay-flow.js

'use strict';

const { chromium } = require('playwright-core');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BASE = 'http://127.0.0.1:4602';
const PHONE = { width: 360, height: 760 };

const errs = [];
const ok = (cond, m) => { if (!cond) errs.push(m); };

function up(url) {
  return new Promise((resolve) => {
    const r = http.get(url, (res) => { res.resume(); resolve(res.statusCode < 500); });
    r.on('error', () => resolve(false));
    r.setTimeout(900, () => { r.destroy(); resolve(false); });
  });
}

async function ensureStub() {
  if (await up(`${BASE}/worker-dashboard.html`)) return null;
  const child = spawn('node', [path.join(ROOT, 'scripts', 'worker-stub.js')], {
    cwd: ROOT, stdio: 'ignore', detached: false,
  });
  for (let i = 0; i < 40; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, 150));
    // eslint-disable-next-line no-await-in-loop
    if (await up(`${BASE}/worker-dashboard.html`)) return child;
  }
  child.kill();
  throw new Error('the worker stub would not start on 4602');
}

/** Sign in the way the real portal does, then land on one job. */
async function openJob(page, jobId) {
  await page.goto(`${BASE}/worker-dashboard.html`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => {
    localStorage.setItem('ebutech_worker_token', 'stub-token');
    localStorage.setItem('ebu_worker_token', 'stub-token');
  });
  await page.goto(`${BASE}/worker-dashboard.html#job/${jobId}`, { waitUntil: 'load' });
  await page.waitForSelector('.jdet-title, .wmast-title', { timeout: 12000 });
  /* The job screen holds a one-second loader floor on the way in. */
  await page.waitForTimeout(1400);
}

async function main() {
  const spawned = await ensureStub();
  const browser = await chromium.launch({
    executablePath: '/opt/pw-browsers/chromium',
    args: ['--no-sandbox'],
  });

  try {
    const ctx = await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    const crashes = [];
    page.on('pageerror', (e) => crashes.push(String(e.message || e)));

    // ── The flow, start to finish ───────────────────────────────────────────
    await openJob(page, 'j-arrived');

    const start = page.locator('[data-pay-start]');
    ok(await start.count() > 0,
      'there is no way into the payment flow from an ARRIVED job — which is the one stage it is '
      + 'meant to open from, because the point of asking then is that somebody has seen the place');
    if (await start.count() === 0) throw new Error('no entry point; the rest cannot run');

    await start.first().click();
    await page.waitForSelector('.payf-opts', { timeout: 8000 });

    /* 1 · The purposes come from the server, and the ceiling is stated. */
    const opts = page.locator('[data-pay-purpose]');
    ok(await opts.count() >= 2,
      `only ${await opts.count()} purpose(s) offered at "arrived" — the flow is reading its own `
      + 'list rather than the server\'s');
    const ceilingText = await page.locator('.payf-note').first().innerText().catch(() => '');
    ok(/180,000|straight to the client/i.test(ceilingText),
      `the ceiling is not stated before a figure is typed: "${ceilingText}". A worker who finds `
      + 'out after submitting that it went to a desk assumes the feature is broken.');

    /* 2 · Materials → the itemised list. */
    await page.locator('[data-pay-purpose="materials"]').click();
    await page.waitForSelector('#payItemName', { timeout: 8000 });

    const nextDisabled = await page.locator('[data-pay-next]').isDisabled();
    ok(nextDisabled,
      'the items step lets a worker continue with an EMPTY list. The list is what turns '
      + '"pay ₦180,000" into something a client can check against a shop price.');

    /* 3 · ADD THREE ITEMS, and check the focus returns to the name box —
           five items should be five words, not five hunts for the right box. */
    const items = [['1', '200Ah battery', '60000'], ['1', '1.5kVA inverter', '30000'], ['4', 'Mounting rails', '5000']];
    for (const [qty, name, amt] of items) {
      /* eslint-disable no-await-in-loop */
      await page.fill('#payItemQty', qty);
      await page.fill('#payItemName', name);
      if (amt) await page.fill('#payItemAmount', amt);
      await page.locator('[data-pay-item-add]').click();
      await page.waitForTimeout(120);
      /* eslint-enable no-await-in-loop */
    }
    ok(await page.locator('.payf-item').count() === 3,
      `${await page.locator('.payf-item').count()} of 3 items survived being added`);
    const focused = await page.evaluate(() => (document.activeElement || {}).id || '');
    ok(focused === 'payItemName',
      `focus went to "${focused}" after adding an item, not back to the name box. Adding five `
      + 'items should be five words, not five hunts for the right field.');

    /* 4 · THE STEP STATE SURVIVES A RE-RENDER. This is the one that matters:
           #view is replaced wholesale on every background poll. */
    await page.evaluate(() => {
      // eslint-disable-next-line no-undef
      if (window.__ebuRender) window.__ebuRender();
      else document.querySelector('#view').dispatchEvent(new Event('x'));
    });
    await page.waitForTimeout(200);
    ok(await page.locator('.payf-item').count() === 3,
      'THREE TYPED ITEMS WERE LOST. The state has to live outside the DOM, because #view is '
      + 'replaced on every background poll and this flow is used standing in a compound.');

    /* 5 · The amount, offered as what the list adds up to — and ONLY when
           every line is priced. A sum over a part-priced list understates the
           total, and a suggested figure that is quietly too low is worse than
           no suggestion: it is the one a tired worker taps. */
    await page.locator('[data-pay-next]').click();
    await page.waitForSelector('#payAmount', { timeout: 8000 });
    const chip = page.locator('[data-pay-use]');
    ok(await chip.count() > 0,
      'the amount step does not offer the total a FULLY priced itemised list adds up to, so a '
      + 'worker has to add up their own receipt on a phone');
    if (await chip.count() > 0) {
      await chip.first().click();
      await page.waitForTimeout(150);
      const prefilled = await page.inputValue('#payAmount');
      ok(Number(prefilled) === 110000,
        `the suggested total came out "${prefilled}", expected 110000 (60,000 + 30,000 + 4 × 5,000)`);
    }

    /* …and it disappears the moment one line has no price. */
    await page.locator('[data-pay-back]').click();
    await page.waitForSelector('#payItemName', { timeout: 8000 });
    await page.fill('#payItemQty', '1');
    await page.fill('#payItemName', 'Cable clips');
    await page.locator('[data-pay-item-add]').click();
    await page.waitForTimeout(150);
    await page.locator('[data-pay-next]').click();
    await page.waitForSelector('#payAmount', { timeout: 8000 });
    ok(await page.locator('[data-pay-use]').count() === 0,
      'a suggested total was offered over a PART-PRICED list. It would be lower than the real '
      + 'figure, and a suggestion that is quietly too low is the one a tired worker taps.');
    await page.fill('#payAmount', '110000');

    /* 6 · NO INPUT UNDER 16px, anywhere in the flow. */
    const smallest = await page.evaluate(() => {
      const els = Array.prototype.slice.call(
        document.querySelectorAll('.payf input, .payf textarea'));
      return els.map((el) => ({
        id: el.id || el.className,
        size: parseFloat(getComputedStyle(el).fontSize),
      }));
    });
    smallest.forEach((f) => {
      ok(f.size >= 16,
        `"${f.id}" is ${f.size}px. Anything under 16px makes iOS zoom the whole page on focus, `
        + 'and this screen is used one-handed.');
    });

    /* 7 · Nothing overflows at 360px. */
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth
      - document.documentElement.clientWidth);
    ok(overflow <= 1, `the flow overflows by ${overflow}px at 360px wide`);

    /* 8 · BACK CARRIES WHAT WAS TYPED. */
    await page.locator('[data-pay-next]').click();     // amount → reason? materials' first is skipped
    await page.waitForTimeout(250);
    const onReview = await page.locator('.payf-review').count() > 0;
    ok(onReview,
      'a FIRST materials request asked for a written reason. The item list explains that one — '
      + 'the reason is for the second, where somebody has to say why the first was not enough.');

    await page.locator('[data-pay-back]').click();
    await page.waitForTimeout(250);
    const carried = await page.inputValue('#payAmount').catch(() => '');
    ok(Number(carried) === 110000,
      `stepping back lost the amount ("${carried}"). Going back to fix one thing and finding `
      + 'another gone is what makes people give up on a flow.');

    /* 9 · THE REVIEW SCREEN IS THE CLIENT'S VIEW, and carries rule 3. */
    await page.locator('[data-pay-next]').click();
    await page.waitForSelector('.payf-review', { timeout: 8000 });
    const review = await page.locator('.payf').innerText();
    ok(/200Ah battery/.test(review), 'the review screen does not show the itemised list back');
    ok(/₦110,000/.test(review), 'the review screen does not show the amount');
    ok(/Materials and equipment/i.test(review), 'the review screen does not say what it is for');
    ok(/never take cash|never a worker|pays EBUTECH/i.test(review),
      'the screen immediately before somebody sends a request for money does not say the client '
      + 'pays EBUTECH. That is the moment it matters most (rule 3).');
    ok(/work starts once this is paid|starts as soon as/i.test(review),
      'a materials request does not say work is waiting on it, so the worker cannot tell the '
      + 'client why nothing is happening');

    /* 10 · SEND, and the last screen says WHICH thing happened. */
    await page.locator('[data-pay-send]').click();
    await page.waitForSelector('.payf-done', { timeout: 10000 });
    const done = await page.locator('.payf-done').innerText();
    ok(/sent to the client/i.test(done),
      `the final screen does not say the client has it: "${done.slice(0, 120)}"`);
    ok(/never collect|pay EBUTECH|EBUTECH directly/i.test(done),
      'the confirmation drops the "they pay EBUTECH" line, which is the last thing a worker reads '
      + 'before walking back to the client');

    await page.locator('[data-pay-done]').click();
    await page.waitForTimeout(1500);

    /* 11 · AND IT IS ON THE JOB, which is what stops somebody telephoning. */
    const jobText = await page.locator('#view').innerText();
    ok(/Money asked for/i.test(jobText),
      'the request does not appear on the job afterwards. A worker who sends one and sees nothing '
      + 'assumes the channel does not work and rings the client — the behaviour this replaces.');
    ok(/Waiting for the client/i.test(jobText),
      'the job does not show the request as waiting on the client');
    ok(/Waiting for the client to pay for materials/i.test(jobText),
      'the job does not say work is blocked on materials, which is the most common reason a '
      + 'worker is standing in a compound doing nothing');
    ok(!/pay\.test|checkout|authorization_url/i.test(jobText),
      "THE WORKER'S SCREEN SHOWS A CHECKOUT LINK. They can see that EBUTECH asked, which is what "
      + 'lets them stop chasing; a link is a way to chase.');

    /* 12 · The one already open cannot be sent twice. */
    await page.locator('[data-pay-start]').first().click();
    await page.waitForSelector('.payf-opts', { timeout: 8000 });
    const matsBtn = page.locator('[data-pay-purpose="materials"]');
    ok(await matsBtn.count() === 0 || await matsBtn.first().isDisabled(),
      'a SECOND live materials request is offered while the first is still with the client, which '
      + 'is a client being asked twice for the same thing');

    // ── The capped adjustment ───────────────────────────────────────────────
    await openJob(page, 'j-onsite');
    const adjStart = page.locator('[data-adj-start]');
    ok(await adjStart.count() > 0,
      'there is no way to say "this job is too small for the trip" on an ASSIGNED job, which is '
      + 'the only stage it is allowed from');
    if (await adjStart.count() > 0) {
      await adjStart.first().click();
      await page.waitForSelector('#adjAmount', { timeout: 8000 });

      const capText = await page.locator('.payf').innerText();
      ok(/10,000/.test(capText),
        'the cap is not stated on the first screen, so somebody writes a reason for a figure that '
        + 'cannot be sent');

      /* OVER THE CAP, caught before the reason screen. */
      await page.fill('#adjAmount', '25000');
      await page.locator('[data-adj-next]').click();
      await page.waitForTimeout(200);
      ok(await page.locator('.payf-err').count() > 0,
        'an over-cap figure got through to the reason screen. The server refuses it, so the only '
        + 'thing that happens is somebody writes a paragraph and then loses it.');

      await page.fill('#adjAmount', '3000');
      await page.locator('[data-adj-next]').click();
      await page.waitForSelector('#adjReason', { timeout: 8000 });

      /* A bare submit is refused, locally, with the reason screen still up. */
      await page.locator('[data-adj-send]').click();
      await page.waitForTimeout(200);
      ok(await page.locator('.payf-err').count() > 0,
        'an adjustment with no reason was submitted. "₦3,000 more" is a demand; the reason is the '
        + 'only thing the client has to decide on.');

      await page.fill('#adjReason', 'This is 40 minutes out and the job is two ceiling fans');
      await page.locator('[data-adj-send]').click();
      await page.waitForSelector('.payf-done', { timeout: 10000 });
      const adjDone = await page.locator('.payf-done').innerText();
      ok(/before you set off|wait for them/i.test(adjDone),
        `the confirmation does not tell the worker not to travel yet: "${adjDone.slice(0, 140)}"`);

      await page.locator('[data-adj-done]').click();
      await page.waitForTimeout(1500);
      const jobAfter = await page.locator('#view').innerText();
      ok(/Do not set off until they answer/i.test(jobAfter),
        'the job screen does not tell the worker to wait. They cannot travel — the server refuses '
        + 'it — so a screen that does not say so is a worker wondering why the button failed.');
      ok(!/data-adj-start/.test(await page.content()),
        'the "too small for the trip" button is still offered after asking once');
    }

    ok(crashes.length === 0, `the flow threw in the browser: ${crashes.join(' · ')}`);

    await ctx.close();
  } finally {
    await browser.close();
    if (spawned) spawned.kill();
  }

  if (errs.length) {
    console.error(`\nFAIL — ${errs.length} problem${errs.length === 1 ? '' : 's'}:\n`);
    errs.forEach((e, i) => console.error(`  ${i + 1}. ${e}\n`));
    process.exit(1);
  }
  console.log('PASS — the flow gets through on a phone, and nothing typed is lost on the way.');
}

main().catch((e) => { console.error(e); process.exit(1); });
