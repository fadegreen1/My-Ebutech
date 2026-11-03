#!/usr/bin/env node
/**
 * verify-worker-panel.js — does check-worker-panel.js actually catch anything?
 *
 * That check RENDERS the portal, which makes it strong and also makes it easy
 * to fool yourself: a browser check that quietly measures the wrong thing
 * looks exactly like one that passes. Every rule it enforces is a decision
 * somebody could undo in one line — put Account back in the bar, bracket a
 * block in gold again, let the drawer open under the tab bar — and all of them
 * are invisible in a diff.
 *
 * So: break the source in each of those ways, one at a time, and require the
 * check to fail every time.
 *
 * THE RESTORE IS THE DANGEROUS PART. Every fault is written into a real source
 * file and undone in a `finally`, so DO NOT kill this script — `pkill -f` on
 * its own name matches the bash command line that started it and takes the
 * caller down with it, which skips the restore and leaves a fault in the
 * working tree. If it ever dies mid-run, `git diff` the files below.
 *
 * Run: sh scripts/stubs.sh && node scripts/verify-worker-panel.js
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const p = (rel) => path.join(ROOT, rel);

function checkPasses() {
  try {
    execFileSync('node', [path.join(__dirname, 'check-worker-panel.js')], {
      stdio: 'pipe', timeout: 240000,
    });
    return true;
  } catch {
    return false;
  }
}

const FAULTS = [
  {
    /* The earnings hero is Home's inset card now (the owner's redesign), so
       the old fault, deleting its de-banding override, put nothing back: the
       card has no gold edge to restore. This plants the bracket itself, a
       2px gold rule above and below the figure, which is the construction
       the rule exists to refuse. */
    what: 'the gold bracket back on the earnings hero',
    rel: 'public/portal.css',
    from: `[data-portal="worker"] .we-hero { margin-top: 4px; cursor: default; }`,
    to: `[data-portal="worker"] .we-hero { margin-top: 4px; cursor: default; border-top: 2px solid var(--gold); border-bottom: 2px solid var(--gold); }`,
  },
  /* THE ONE THE CHECK USED TO BE BLIND TO. The status ledger's lit row is a
     gold band between two 2px gold rules for a client, and the worker portal
     overrides it back to ink. Renaming the override's selector puts the band
     back on the job screen — which the check only sees now that `#/job/<id>`
     is one of the screens it walks. */
  {
    what: 'the gold band back on the job screen ledger',
    rel: 'public/portal.css',
    from: `[data-portal="worker"] .tl-row.is-now {
  background: none;`,
    to: `[data-portal="worker"] .tl-row.is-not-now {
  background: none;`,
  },
  {
    what: 'the whole worker de-banding override deleted',
    rel: 'public/portal.css',
    from: `  border-top: 0;
  border-bottom: 0;
}
/* A message a worker has to FIND in a hurry keeps an edge`,
    to: `  border-top-width: 2px;
  border-bottom-width: 2px;
}
/* A message a worker has to FIND in a hurry keeps an edge`,
  },
  {
    what: 'Account put back in the bar',
    rel: 'public/worker-dashboard.html',
    from: `      <button class="tab" role="tab" data-view="chats" aria-selected="false">`,
    to: `      <button class="tab" role="tab" data-view="account" aria-selected="false">
        <svg viewBox="0 0 24 24"><use href="#i-person" /></svg><span>Account</span>
      </button>
      <button class="tab" role="tab" data-view="chats" aria-selected="false">`,
  },
  {
    what: 'EBUCHAT dropped back out of the bar',
    rel: 'public/worker-dashboard.html',
    from: `data-view="chats" aria-selected="false"`,
    to: `data-view="account" aria-selected="false"`,
  },
  {
    what: 'the unread badge moved back onto Jobs',
    rel: 'public/worker-dashboard.html',
    from: `        <span class="tab-badge" id="chatsBadge" hidden></span>`,
    to: ``,
  },
  {
    what: 'the portrait taken out of the top bar',
    rel: 'public/worker-dashboard.html',
    from: `id="drawerBtn"`,
    to: `id="drawerBtnX"`,
  },
  {
    what: 'the drawer left under the tab bar',
    rel: 'public/portal.css',
    from: `[data-portal="worker"] .wdrawer {
  position: fixed; inset: 0;
  z-index: 90;
}`,
    to: `[data-portal="worker"] .wdrawer {
  position: fixed; inset: 0;
  z-index: 1;
}`,
  },
  {
    what: 'Escape left unable to close it',
    rel: 'public/worker-dashboard.js',
    from: `    if (e.key === 'Escape') closeDrawer();`,
    to: `    if (e.key === 'EscapeX') closeDrawer();`,
  },
  {
    what: 'the scrim left inert',
    rel: 'public/worker-dashboard.js',
    from: `  if (scrim) scrim.addEventListener('click', closeDrawer);`,
    to: `  if (scrim) scrim.addEventListener('clickX', closeDrawer);`,
  },
  {
    what: 'the drawer rendered empty',
    rel: 'public/worker-dashboard.js',
    from: `    drawerPanel.innerHTML = drawerHtml();`,
    to: `    drawerPanel.innerHTML = '';`,
  },
  {
    what: 'the old #/account path left to dead-end',
    rel: 'public/worker-dashboard.js',
    from: `    profile: viewProfile, account: viewProfile,`,
    to: `    profile: viewProfile,`,
  },
  {
    what: 'the settings screen unrouted',
    rel: 'public/worker-dashboard.js',
    from: `    settings: viewSettings,`,
    to: ``,
  },

  /* ── The drawer stays two rows ───────────────────────────────────────── */
  {
    what: 'a duplicate row put back in the drawer',
    rel: 'public/worker-dashboard.js',
    from: `      rowBtn('i-gear', 'Settings', 'Availability, payouts, alerts, sign out', 'data-go="settings"'),`,
    to: `      rowBtn('i-gear', 'Settings', 'Availability, payouts, alerts, sign out', 'data-go="settings"'),\n`
      + `      rowBtn('i-card', 'Payout account', 'Where your money goes', 'data-go="payout"'),`,
  },

  /* ── A notification lands on the thing it is about ───────────────────── */
  {
    what: 'every notification back on the job list',
    rel: 'public/worker-dashboard.js',
    from: `    var r = P.notifRoute(n, 'worker');`,
    to: `    var r = null;`,
  },
  {
    what: 'a message routed to the job instead of the conversation',
    rel: 'public/portal-chrome.js',
    from: `    job_message: { worker: 'chat', client: 'chat' },`,
    to: `    job_message: { worker: 'jobs', client: 'chat' },`,
  },
  {
    what: 'a payout left with nowhere to go',
    rel: 'public/portal-chrome.js',
    from: `    payout_paid: { fixed: 'earnings' },`,
    to: ``,
  },
  {
    what: 'the job-id shape check loosened, so a crafted row can steer',
    rel: 'public/portal-chrome.js',
    from: `  var OBJECT_ID_RE = /^[a-f0-9]{24}$/i;`,
    to: `  var OBJECT_ID_RE = /^.+$/;`,
  },
  {
    what: 'the row no longer carrying its type, so nothing can be routed',
    rel: 'public/worker-dashboard.js',
    from: `          'data-notif-type="' + esc(n.type || '') + '" ' +`,
    to: ``,
  },
];

console.log('\nverify-worker-panel — the check has to see each of these\n');

if (!checkPasses()) {
  console.log('  check-worker-panel.js FAILS on the clean tree. Fix that first, '
    + 'and make sure the stubs are up (sh scripts/stubs.sh): this script can '
    + 'only tell you a fault was caught if the baseline is green.\n');
  process.exit(1);
}
console.log('  baseline: check-worker-panel.js passes on the clean tree\n');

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
  console.log(`\n${missed} of ${FAULTS.length} faults went unnoticed. Each one is a `
    + 'way the worker portal comes apart with a green check beside it.\n');
  process.exit(1);
}

console.log(`\nAll ${FAULTS.length} faults caught, and the tree restored.\n`);
