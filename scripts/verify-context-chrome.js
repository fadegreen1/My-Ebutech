// Break the context-aware shell on purpose, one way at a time, and require
// check-context-chrome.js to notice.
//
// Every fault below is a plausible edit — relax a rule, delete a line that
// looks redundant, move a screen from one column to another — and every one of
// them puts the product back to a state that looks correct in a screenshot and
// is not: a trap with no way out, a back control under an iPhone's camera,
// live controls under a full-screen keypad, a bar that never comes back, or a
// desktop with its navigation taken away.
//
// Nothing is left behind: the tree is restored in a finally, and the check is
// re-run afterwards to prove it came back clean.
//
// Needs the stubs (sh scripts/stubs.sh).
//
// Run: node scripts/verify-context-chrome.js   (a few minutes)

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const p = (rel) => path.join(root, rel);

function checkPasses() {
  try {
    execFileSync(process.execPath, [p('scripts/check-context-chrome.js')], {
      cwd: root, stdio: 'ignore', timeout: 420000,
    });
    return true;
  } catch (e) {
    return false;
  }
}

const FAULTS = [
  /* THE TRAP. Settings sheds the shell and its back control at once, which is
     the single worst thing this whole mechanism can do: a screen with no
     navigation and no way out. It looks completely normal. */
  {
    what: 'a focused screen with its own way back removed',
    rel: 'public/account-page.js',
    /* subHead() is the header EVERY focused screen on the account is built
       from, so removing its back control strands eleven screens at once —
       which is exactly how this mistake would really be made. */
    from: `      '<button class="icon-btn" data-back="' + esc(fallback || 'account') + '" aria-label="Back">' +
        icon('i-back') + '</button>' +
`,
    to: '',
  },
  /* THE NOTCH. The top bar was carrying env(safe-area-inset-top); a focused
     screen that does not pick it up puts its back button under the camera on
     an iPhone and nowhere else, so no screenshot will ever show it. */
  {
    what: 'the safe-area inset dropped from a focused screen\'s own header',
    rel: 'public/portal.css',
    from: `  body.chrome-off .detail-head {
    padding-top: calc(18px + env(safe-area-inset-top));
  }`,
    to: `  body.chrome-off .detail-head {
    padding-top: 18px;
  }`,
  },
  /* LIVE CONTROLS UNDER AN OVERLAY. `visibility` is what takes the bar out of
     the tab order; a transform alone moves it off screen and leaves every
     control on it focusable. */
  {
    what: 'the tab bar moved off screen but left in the tab order',
    rel: 'public/portal.css',
    from: `    transform: translateY(100%);
    visibility: hidden;
    transition: transform .26s cubic-bezier(.4, 0, .2, 1), visibility 0s linear .26s;`,
    to: `    transform: translateY(100%);
    transition: transform .26s cubic-bezier(.4, 0, .2, 1);`,
  },
  /* THE BAR THAT NEVER GOES AWAY, which is this slot's fault now, and the
     reason is worth keeping.

     It started as "the bar that never COMES back": delete the `tabs-hidden`
     reset in `chrome()` and watch the check notice. The check MISSED it, and
     was right to. That reset has three siblings — `autoHideTabs` resets on
     hashchange, `measure()` shows the bar inside the top zone, and a reversal
     of scroll direction shows it too — and every view change trips at least
     one of them. Removing any one line, or even the first two TOGETHER,
     leaves the body class byte-for-byte identical; it was measured both ways
     rather than argued about. A property that survives every single-line
     deletion cannot be verified by deleting a single line, and a fault
     nothing can observe says nothing about the check, so it is gone rather
     than sitting here as a permanent MISSED.

     What section 3 CAN prove is that the auto-hide works at all, which is
     what the coming-back assertion rests on: if the bar never hid, "the bar
     came back" is true of a bar that never moved. So the fault is a plausible
     tuning edit — make it less twitchy — that quietly turns the whole
     mechanism off. */
  {
    what: 'the scroll auto-hide tuned until it never fires',
    rel: 'public/portal-chrome.js',
    from: '    var THRESHOLD = 12;',
    to: '    var THRESHOLD = 900;',
  },
  /* THE DESKTOP. Hiding the shell at every width is what `bare` used to do,
     and it takes the navigation off a 1280px screen where nothing was
     competing for the space. */
  {
    what: 'the focused shell applied at every width, rail and all',
    rel: 'public/portal.css',
    from: `@media (max-width: 899px) {
  /* The top bar is GONE rather than collapsed here, unlike \`chrome-min\`: a`,
    to: `@media (max-width: 20000px) {
  /* The top bar is GONE rather than collapsed here, unlike \`chrome-min\`: a`,
  },
  /* A TASK PUT BACK IN THE 'place' COLUMN. The PIN keypad is the one that
     matters most: it is `fixed` and covers the viewport, so the tab bar under
     it is invisible AND focusable. */
  {
    what: 'the PIN keypad back to keeping the tab bar under its overlay',
    rel: 'public/portal-chrome.js',
    from: "      'payment-pin': 'off',  // four digits, full-screen, nothing else to do",
    to: '',
  },
  /* THE WORKER'S CONVERSATION, which was the one screen in the product that
     kept both bars — composer and tabs stacked on the bottom edge. */
  {
    what: "the worker's conversation back to stacking a composer on the tab bar",
    rel: 'public/portal-chrome.js',
    from: `      chat: 'off',           // was the ONE conversation in the product that`,
    to: `      chatX: 'off',          // was the ONE conversation in the product that`,
  },
  /* THE WHOLE MECHANISM UNPLUGGED at one of its two call sites. */
  {
    what: 'the client account no longer telling the shell where it is',
    rel: 'public/account-page.js',
    from: "    P.chrome('account', state.view);",
    to: '',
  },
  {
    what: 'the worker portal no longer telling the shell where it is',
    rel: 'public/worker-dashboard.js',
    from: "    P.chrome('worker', state.view);",
    to: '',
  },
  /* THE SLIDE. A bar that disappears between two frames reads as a glitch. */
  {
    what: 'the tab bar snapping instead of sliding',
    rel: 'public/portal.css',
    from: `  transition: transform .26s cubic-bezier(.4, 0, .2, 1);
}
/* Off the bottom, not shrunk.`,
    to: `  transition: none;
}
/* Off the bottom, not shrunk.`,
  },
];

console.log('\nverify-context-chrome — the check has to see each of these\n');

if (!checkPasses()) {
  console.log('  check-context-chrome.js FAILS on the clean tree. Fix that first, and '
    + 'make sure the stubs are up (sh scripts/stubs.sh): this script can only tell '
    + 'you a fault was caught if the baseline is green.\n');
  process.exit(1);
}
console.log('  baseline: check-context-chrome.js passes on the clean tree\n');

const originals = new Map();
let missed = 0;

try {
  for (const f of FAULTS) {
    const file = p(f.rel);
    if (!originals.has(file)) originals.set(file, fs.readFileSync(file, 'utf8'));
    const src = originals.get(file);
    const at = src.indexOf(f.from);
    if (at === -1 || src.indexOf(f.from, at + 1) !== -1) {
      missed += 1;
      console.log(`  SETUP  ${f.what}\n         anchor is ${at === -1 ? 'missing' : 'not unique'} `
        + `in ${f.rel}. The fault was never injected, so a pass below means nothing.`);
      continue;
    }
    fs.writeFileSync(file, src.slice(0, at) + f.to + src.slice(at + f.from.length));
    const caught = !checkPasses();
    fs.writeFileSync(file, src);
    console.log(`  ${caught ? 'caught ' : 'MISSED '} ${f.what}`);
    if (!caught) missed += 1;
  }
} finally {
  for (const [file, src] of originals) fs.writeFileSync(file, src);
}

if (!checkPasses()) {
  console.log('\n  The tree did not come back clean. Run `git diff` on the files above.\n');
  process.exit(1);
}

if (missed) {
  console.log(`\n${missed} of ${FAULTS.length} faults went unnoticed. Each one is a way the `
    + 'shell stops adapting, or becomes a trap, with a green check beside it.\n');
  process.exit(1);
}

console.log(`\nAll ${FAULTS.length} faults caught, and the tree restored.\n`);
