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

console.log(
  failures
    ? `\n${failures} problem${failures === 1 ? '' : 's'}. Each one is the website `
      + 'behaving differently from the app for no reason anybody chose.\n'
    : '\nWeb motion and button states OK — every transition is on the scale, the\n'
      + 'scale matches the app, and both portals say how an action went.\n',
);
process.exit(failures ? 1 : 0);
