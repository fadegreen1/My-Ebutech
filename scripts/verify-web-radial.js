#!/usr/bin/env node
/**
 * verify-web-radial.js — put the web ring's faults back and require
 * check-web-radial.js to notice each one.
 *
 * The first is the bug that made the website useless during a search: the
 * detail refresh skipped `requested`, so the shortlist never arrived. It was
 * then reintroduced by accident in the fix (an unknown stage read as "not
 * searching" put the first refresh twenty seconds out), which is exactly why a
 * check that only passes is not enough.
 *
 * THE RESTORE IS THE DANGEROUS PART. Faults are written into real files and
 * undone in a `finally`; do not kill this by name. If it dies mid-run,
 * `git diff public/account-page.js`.
 *
 * Run: node scripts/verify-web-radial.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const FILE = path.join(ROOT, 'public/account-page.js');

function passes() {
  try {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/check-web-radial.js')],
      { cwd: ROOT, stdio: 'pipe', timeout: 240000 });
    return true;
  } catch {
    return false;
  }
}

const FAULTS = [
  {
    name: 'a searching booking left on the slow refresh',
    why: 'THE ORIGINAL BUG: the shortlist never arrives on a screen whose whole job is to show it.',
    from: "      var ms = !d || d.stage === 'requested' ? SEARCH_POLL_MS : WORKING_POLL_MS;",
    to: '      var ms = WORKING_POLL_MS;',
  },
  {
    name: 'the ring held at the door',
    why: 'a client at the door sees "Arrived" and goes looking for their code.',
    from: "  var RD_RING_STAGES = ['assigned', 'en_route', 'in_progress'];",
    to: "  var RD_RING_STAGES = ['assigned', 'en_route', 'arrived', 'in_progress'];",
  },
  {
    name: 'the choice proved by phone',
    why: 'the assigned worker can read the client\'s phone off their own job screen.',
    from: "      { workerId: String(workerId), email: email })",
    to: "      { workerId: String(workerId), phone: (state.client && state.client.phone) || email })",
  },
  {
    name: 'the beam restarted on every refresh',
    why: 'without a phase from the wall clock the beam snaps to the top five times a minute.',
    from: "        '<div class=\"rd-beam\" style=\"animation-delay:' + rdPhase(0) + '\"></div>' +",
    to: "        '<div class=\"rd-beam\"></div>' +",
  },
];

const original = fs.readFileSync(FILE, 'utf8');
let caught = 0;
let missed = 0;
try {
  if (!passes()) {
    console.log('verify-web-radial: SETUP. check-web-radial already fails; fix that first.');
    process.exit(1);
  }
  console.log(`verify-web-radial: break it on purpose, ${FAULTS.length} ways\n`);
  for (const f of FAULTS) {
    if (!original.includes(f.from)) {
      console.log(`  STALE   ${f.name}\n          anchor not found; never injected`);
      missed += 1;
      continue;
    }
    fs.writeFileSync(FILE, original.replace(f.from, f.to));
    const noticed = !passes();
    fs.writeFileSync(FILE, original);
    if (noticed) { caught += 1; console.log(`  caught  ${f.name}`); }
    else { missed += 1; console.log(`  MISSED  ${f.name}\n          ${f.why}`); }
  }
} finally {
  fs.writeFileSync(FILE, original);
}
console.log(`\n${caught} of ${FAULTS.length} faults caught.`);
if (missed) process.exit(1);
console.log('check-web-radial.js notices every one of them.\n');
