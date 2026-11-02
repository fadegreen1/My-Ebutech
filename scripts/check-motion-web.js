#!/usr/bin/env node
/**
 * check-motion-web.js — the website half of the motion scale and the button
 * sequence, and it exists because these two things were APP-ONLY for a while.
 *
 * The product is one design in two runtimes (PRODUCT-SPEC §10a). A rule that
 * lands on the phone and not on the browser is worse than one that landed on
 * neither: it makes the same person, doing the same thing, meet two different
 * products depending on which one is to hand.
 *
 *   1. EVERY TRANSITION COMES FROM THE SCALE. `--motion-tap/control/surface/
 *      screen` in portal.css, matching src/motion.ts in the app number for
 *      number, the same way --radius-* matches the radius scale. There were
 *      nine hand-written durations before it.
 *
 *   2. THE SCALE MATCHES THE APP. Not approximately: a value here that has
 *      drifted from the app's is two products again.
 *
 *   3. A BUTTON SAYS HOW IT WENT. `EbuPortal.btnState()` drives idle →
 *      working → done and idle → working → failed. Before it, every button on
 *      both portals went `disabled = true` and handed the answer to a toast in
 *      the corner.
 *
 *   4. A FAILED BUTTON STAYS PRESSABLE. It is the way to try again; disabling
 *      it is the dead end the state exists to remove.
 *
 *   5. BOTH PORTALS USE IT. The client account and the worker portal, because
 *      "we did the client side" is how the two halves drift apart.
 *
 * Static: every one of these is a fact about the source.
 *
 * Run: node scripts/check-motion-web.js
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { failures += 1; console.log(`  FAIL  ${m}`); };
const check = (cond, good, why) => (cond ? ok(good) : bad(why));

const css = read('public/portal.css');
const chrome = read('public/portal-chrome.js');
const account = read('public/account-page.js');
const worker = read('public/worker-dashboard.js');

console.log('\ncheck-motion-web — the website is on the same scale as the app\n');

/* ══ 1. Every transition is on the scale ═════════════════════════════════ */
const strays = [];
css.split('\n').forEach((line, i) => {
  const m = line.match(/transition:([^;]*)/);
  if (!m) return;
  /* `0s` is a deliberate no-delay, not a duration anybody chose. */
  const body = m[1].replace(/\b0s\b/g, '');
  const num = body.match(/(\d*\.?\d+)\s*m?s/);
  if (num) strays.push(`portal.css:${i + 1} — ${num[0]}`);
});
check(!strays.length,
  `${(css.match(/transition:/g) || []).length} transitions, every one on the scale`,
  `hand-written durations:\n        ${strays.join('\n        ')}\n        `
  + 'Four steps exist in :root and the size of the move picks one.');

/* ══ 2. The scale is the app's ═══════════════════════════════════════════ */
const APP = path.join(ROOT, '..', 'ebutech-app', 'src', 'motion.ts');
if (fs.existsSync(APP)) {
  const app = fs.readFileSync(APP, 'utf8');
  const appStep = (k) => {
    const m = app.match(new RegExp(`\\b${k}:\\s*(\\d+)`));
    return m ? m[1] : null;
  };
  const webStep = (k) => {
    const m = css.match(new RegExp(`--motion-${k}:\\s*(\\d+)ms`));
    return m ? m[1] : null;
  };
  const drifted = ['tap', 'control', 'surface', 'screen']
    .filter((k) => appStep(k) !== webStep(k))
    .map((k) => `${k}: app ${appStep(k)}, web ${webStep(k)}`);
  check(!drifted.length,
    'and it matches src/motion.ts in the app, number for number',
    `drifted: ${drifted.join('; ')}. One design in two runtimes means the same `
    + 'number in both, the way --radius-* already does.');
} else {
  console.log('  --    the app repo is not beside this one, so the scales were not compared');
}

/* ══ 2b. The surface scale is the app's too ══════════════════════════════
 *
 * Same reasoning as the motion scale above, and the same failure it prevents.
 * `--bg`, `--bg-elevated` and `--surface` were three names for #0A0B0F on this
 * side, and `colors.bg` and `colors.bgElevated` were the same six hex digits
 * on the app's — one tone across the whole product, which is what made both
 * halves read as flat. Two scales that can drift are two products again.
 */
/* THE TONES LIVE IN src/tokens.ts NOW. They moved out of surfaces.ts when the
   app gained a light theme and every level needed a value per palette; this
   kept reading the old file, found nothing, and reported every level as
   drifted from "null". The dark palette is the first one in tokens.ts, and the
   first match is what is compared, because the website's levels are the dark
   ones by default. */
const APP_SURFACES = path.join(ROOT, '..', 'ebutech-app', 'src', 'tokens.ts');
if (fs.existsSync(APP_SURFACES)) {
  const app = fs.readFileSync(APP_SURFACES, 'utf8');
  const appTone = (k) => {
    const m = app.match(new RegExp(`\\b${k}:\\s*'([^']+)'`));
    return m ? m[1].replace(/\s/g, '') : null;
  };
  const webTone = (k) => {
    const m = css.match(new RegExp(`--s-${k}:\\s*([^;]+);`));
    return m ? m[1].replace(/\s/g, '') : null;
  };
  const levels = ['sunken', 'base', 'raised', 'floating', 'overlay'];
  const drifted = levels
    .filter((k) => appTone(k) !== webTone(k))
    .map((k) => `${k}: app ${appTone(k)}, web ${webTone(k)}`);
  check(!drifted.length,
    `the ${levels.length} surface levels match src/tokens.ts number for number`,
    `drifted: ${drifted.join('; ')}. One design in two runtimes means the same `
    + 'tone in both, the way --radius-* and --motion-* already do.');

  /* A scale whose levels are the same colour is one level, and that is the
     exact state this replaced. It would pass every assertion above. */
  const tones = levels.map(webTone);
  check(new Set(tones).size === tones.length,
    'and no two of them are the same colour',
    `the website has ${new Set(tones).size} distinct tones across ${tones.length} levels. `
    + '`--bg`, `--bg-elevated` and `--surface` were three names for one colour '
    + 'for months, and nothing caught it.');
} else {
  console.log('  --    the app repo is not beside this one, so the surface scales were not compared');
}

/* ══ 3, 4. The button sequence ═══════════════════════════════════════════ */
check(/function btnState\(/.test(chrome) && /btnState: btnState/.test(chrome),
  'EbuPortal.btnState drives the whole sequence',
  'portal-chrome.js has no btnState. A button that only goes `disabled = true` '
  + 'hands its answer to a toast and goes back to looking exactly as it did '
  + 'before you pressed it.');
/* `.btn.` ON EACH ONE, not the bare class. The first cut looked for `is-done`
   and `is-failed` anywhere in the stylesheet and stayed true when the button
   rules were renamed, because the booking timeline has used `.tl-row.is-done`
   since long before this. */
check(/\.btn\.is-busy(?![\w-])/.test(css) && /\.btn\.is-done(?![\w-])/.test(css)
  && /\.btn\.is-failed(?![\w-])/.test(css),
  'and portal.css draws all three states',
  'portal.css is missing .btn.is-done or .btn.is-failed. The sequence has '
  + 'nowhere to show itself.');
check(/btn\.disabled = phase === 'working'/.test(chrome),
  'a failed button stays pressable, because it is the way to try again',
  'btnState disables on anything but `working`. A failed control that cannot '
  + 'be pressed is the dead end the state exists to remove.');
check(/failed'\s*\?\s*\(opts\.failed \|\| 'Try again'\)|opts\.failed \|\| 'Try again'/.test(chrome),
  'and a refusal takes the label with it',
  'a failed button keeps its old label, which invites the identical press '
  + 'with no reason to expect anything different.');

/* ══ 5. Both portals, not just the client ════════════════════════════════ */
/* COUNTED PER PORTAL, because "does it appear at all" passed a portal with one
   of its two wired flows reverted: the profile form back to `disabled = true`
   while the address form still carried the sequence. A partial port is the
   thing this section exists to catch, so a partial port has to fail it.
   Each wired flow contributes three calls: working, done, failed. */
for (const [name, file, src, least] of [
  ['the client account', 'account-page.js', account, 4],
  ['the worker portal', 'worker-dashboard.js', worker, 3],
]) {
  const n = (src.match(/P\.btnState\(/g) || []).length;
  check(n >= least,
    `${name} uses it (${n} calls)`,
    `${file} makes ${n} btnState calls, fewer than the ${least} its wired flows `
    + 'need. "We did the client side", or "we did one of the two forms", is how '
    + 'the halves of one product drift apart.');
}

/* ══ 6. The refusal actually renders ═════════════════════════════════════
 *
 * DRIVEN IN A BROWSER, not inferred from the source. `check-dead-css.js`
 * reports `.btn.is-failed` as styling nothing, and it is right about what it
 * saw: its sweep walks every screen once and nothing on a working stub ever
 * refuses, so the state is unreachable BY THAT SWEEP. Teaching the sweep to
 * abort a request got `is-done` proven and left this one flapping between
 * runs, because a failed request in the middle of a long walk perturbs enough
 * of the page that the button is not always still there to land on.
 *
 * So the proof lives here instead, on its own, in a clean page: open the
 * profile form, refuse the request, and require the button to end up carrying
 * `is-failed` and saying "Try again". That is a stronger guarantee than a
 * selector appearing somewhere during a sweep, and it is why `.btn.is-failed`
 * is on that check's expected-unmatched list pointing at this one.
 */
(async () => {
  let chromium;
  try { ({ chromium } = require('playwright-core')); } catch (e) {
    console.log('\n  --    playwright-core is not installed, so the refusal was not driven');
    finish();
    return;
  }
  const EXEC = process.env.CHROMIUM || '/opt/pw-browsers/chromium';
  const BASE = process.env.ACCOUNT_BASE || 'http://localhost:4601/account';
  let browser;
  try {
    browser = await chromium.launch({ executablePath: EXEC, args: ['--no-sandbox'] });
    const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
    await ctx.addInitScript("try { localStorage.setItem('ebutech_client_token', 'stub-token'); } catch (e) {}");
    const page = await ctx.newPage();
    await page.route('**/api/client/me', (route) => route.abort());
    await page.goto(BASE + '#/profile', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1400);
    const save = await page.$('form button[type="submit"]');
    if (!save) {
      bad('the profile form has no submit button to drive, so the refusal was not proven');
    } else {
      /* Save only shows once something differs (the Personal details band
         slides up on an edit), so make one first, as a person would. */
      if (await page.$('#pName')) {
        await page.fill('#pName', 'Ada Refused');
        await page.waitForTimeout(400);
      }
      await save.click();
      await page.waitForTimeout(700);
      const seen = await page.evaluate(() => {
        const b = document.querySelector('form button[type="submit"]');
        return b ? { cls: b.className, text: b.textContent.trim(), off: b.disabled } : null;
      });
      check(!!seen && /is-failed/.test(seen.cls) && /Try again/i.test(seen.text) && !seen.off,
        'a refused request leaves a pressable "Try again" on the button itself',
        `after a refused save the button is ${seen ? `"${seen.text}" (${seen.cls})${seen.off ? ', DISABLED' : ''}` : 'gone'}. `
        + 'A refusal has to land on the control that was pressed, and stay pressable.');
    }
    await ctx.close();
  } catch (e) {
    bad(`could not drive the refusal: ${e.message}. Is the account stub up on 4601 (sh scripts/stubs.sh)?`);
  } finally {
    if (browser) await browser.close();
  }
  finish();
})();

function finish() {
console.log(
  failures
    ? `\n${failures} problem${failures === 1 ? '' : 's'}. Each one is the website `
      + 'behaving differently from the app for no reason anybody chose.\n'
    : '\nWeb motion and button states OK — every transition is on the scale, the\n'
      + 'scale matches the app, and both portals say how an action went.\n',
);
process.exit(failures ? 1 : 0);
}
