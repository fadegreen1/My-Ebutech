#!/usr/bin/env node
/**
 * verify-no-lines.js — put a long line back on the web app, four ways, and
 * require check-no-lines.js to notice each one.
 *
 * Each fault is one of the lines that came out, restored in the stylesheet
 * exactly as it was: the rule under the top bar, the hairline between status
 * entries, the gold rules around the loudest block, and the <div class="rule">
 * drawn as a line again. A check that has only ever passed is a check nobody
 * knows the state of.
 *
 * THE RESTORE IS THE DANGEROUS PART. Faults are written into public/portal.css
 * and undone in a `finally`; do not kill this by name. If it dies mid-run,
 * `git diff public/portal.css`. It needs the stubs running (sh scripts/stubs.sh),
 * and reads ACCOUNT_BASE / WORKER_BASE like the check does.
 *
 * Run: node scripts/verify-no-lines.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const FILE = path.join(ROOT, 'public/portal.css');

function passes() {
  try {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/check-no-lines.js')],
      { cwd: ROOT, stdio: 'pipe', timeout: 600000, env: Object.assign({}, process.env, { PHONE_ONLY: '1' }) });
    return true;
  } catch {
    return false;
  }
}

const FAULTS = [
  {
    name: 'the rule back under the top bar',
    from: '  -webkit-backdrop-filter: none;\n  border-bottom: 0;\n  padding-left: var(--sp-wrap-x);',
    to: '  -webkit-backdrop-filter: none;\n  border-bottom: 1px solid var(--hair);\n  padding-left: var(--sp-wrap-x);',
  },
  {
    name: 'a hairline back between status entries',
    from: '[data-portal] .tl-row + .tl-row { border-top: 0; }',
    to: '[data-portal] .tl-row + .tl-row { border-top: 1px solid var(--hair); }',
  },
  {
    name: 'the gold rules back around the loudest block',
    from: '  background: var(--gold-soft);\n  border: 0;\n  border-radius: var(--radius-lg);\n}',
    to: '  background: var(--gold-soft);\n  border: 0; border-top: 2px solid var(--gold); border-bottom: 2px solid var(--gold);\n'
      + '  border-radius: var(--radius-lg);\n}',
  },
  {
    name: 'a section rule drawn as a line again',
    from: '[data-portal] .rule.is-strong { height: 14px; background: none; }',
    to: '[data-portal] .rule.is-strong { height: 2px; background: var(--rule); }',
  },
];

const original = fs.readFileSync(FILE, 'utf8');
let caught = 0;
let missed = 0;
try {
  if (!passes()) {
    console.log('verify-no-lines: SETUP. check-no-lines already fails (or the stubs are down); fix that first.');
    process.exit(1);
  }
  console.log(`verify-no-lines: break it on purpose, ${FAULTS.length} ways\n`);
  for (const f of FAULTS) {
    if (original.split(f.from).length !== 2) {
      console.log(`  STALE   ${f.name}\n          anchor not found once; never injected`);
      missed += 1;
      continue;
    }
    fs.writeFileSync(FILE, original.replace(f.from, f.to));
    const noticed = !passes();
    fs.writeFileSync(FILE, original);
    if (noticed) { caught += 1; console.log(`  caught  ${f.name}`); }
    else { missed += 1; console.log(`  MISSED  ${f.name}`); }
  }
} finally {
  fs.writeFileSync(FILE, original);
}
console.log(`\n${caught} of ${FAULTS.length} faults caught.`);
if (missed) process.exit(1);
console.log('check-no-lines.js notices every one of them.\n');
