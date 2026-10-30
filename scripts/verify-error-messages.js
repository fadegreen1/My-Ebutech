#!/usr/bin/env node
/**
 * verify-error-messages.js — does check-error-messages.js catch anything?
 *
 * The bug it exists for lived in production for months without anybody
 * noticing, because every symptom of it looked like something else: the
 * response was well-formed, correctly numbered, and carried `isOperational`.
 * Only the sentence was missing, and the clients dutifully replaced it with a
 * placeholder that read like a deliberate design decision.
 *
 * A check for a bug that quiet is worth exactly what it can notice, so each
 * rule is broken here on purpose and the check has to fail every time.
 *
 * THE RESTORE IS THE DANGEROUS PART. Every fault is written into a real source
 * file and undone in a `finally`, so DO NOT kill this script — `pkill -f` on
 * its own name matches the bash command line that started it and takes the
 * caller down with it, which skips the restore and leaves a fault in the
 * working tree. Do not edit these files while it runs either: the restore
 * writes back the copy it captured at the start, and your edit goes with it.
 * If it ever dies mid-run, `git diff` the files below.
 *
 * Run: node scripts/verify-error-messages.js
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, '..', 'ebutech-app');
const p = (rel) => (rel.startsWith('app:') ? path.join(APP, rel.slice(4)) : path.join(ROOT, rel));

function checkPasses() {
  try {
    execFileSync('node', [path.join(__dirname, 'check-error-messages.js')], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

const FAULTS = [
  /* ── The bug itself, exactly as it was ───────────────────────────────── */
  {
    what: 'the Object.assign clone put back, eating every message in production',
    rel: 'middleware/errorHandler.js',
    from: '  let error = err;\n',
    to: '  let error = Object.assign(Object.create(Object.getPrototypeOf(err)), err);\n',
  },
  {
    what: 'a blank message allowed through to the client',
    rel: 'middleware/errorHandler.js',
    from: "      message: err.message || 'That did not work. Please try again.',",
    to: '      message: err.message,',
  },
  {
    what: 'an unexpected error leaking its JavaScript text',
    rel: 'middleware/errorHandler.js',
    from: "    message: 'Something went wrong. Please try again later.',",
    to: '    message: err.message,',
  },

  /* ── No status code on a screen ──────────────────────────────────────── */
  {
    what: 'the worker portal putting the status back in the sentence',
    rel: 'public/worker-dashboard.js',
    from: '        var err = new Error(P.failureMessage(d, res.status));',
    to: "        var err = new Error('That request was refused (error ' + res.status + '). Please try again.');",
  },
  {
    what: "the app's API client building \"Request failed (N)\" again",
    rel: 'app:src/api.ts',
    from: '  return messageForStatus(status);\n}',
    to: '  return `Request failed (${status}).`;\n}',
  },

  /* ── Both surfaces say the same thing ────────────────────────────────── */
  {
    what: 'the two surfaces drifting apart on one status',
    rel: 'app:src/errors.ts',
    from: "  if (status === 404) return 'We could not find that.';",
    to: "  if (status === 404) return 'Not found.';",
  },
  {
    what: 'a sentence that names its own status code',
    rel: 'public/portal-chrome.js',
    from: "    if (s === 429) return 'Too many attempts. Please wait a minute and try again.';",
    to: "    if (s === 429) return 'Too many attempts (429). Please wait a minute.';",
  },

  /* ── A JavaScript fault is not a message ─────────────────────────────── */
  {
    what: 'a raw TypeError rendered to the user again',
    rel: 'app:src/errors.ts',
    from: '  if (!hasStatus) return fallback;',
    to: '  if (!hasStatus) return msg || fallback;',
  },
  {
    what: "the server's own sentence discarded in favour of a generic one",
    rel: 'app:src/errors.ts',
    from: '  if (msg && !PLACEHOLDER.test(msg)) return msg;',
    to: '  if (false) return msg;',
  },

  /* ── Every screen goes through the humaniser ─────────────────────────── */
  {
    what: 'one screen going back to printing what it was handed',
    rel: 'app:app/(worker)/job/[id].tsx',
    from: "      setError(friendlyError(e, 'Could not load this job.'));",
    to: "      setError(e.message || 'Could not load this job.');",
  },
];

console.log('\nverify-error-messages — the check has to see each of these\n');
if (!checkPasses()) {
  console.log('  check-error-messages.js FAILS on the clean tree. Fix that first: '
    + 'this script can only tell you a fault was caught if the baseline is green.\n');
  process.exit(1);
}
console.log('  baseline: check-error-messages.js passes on the clean tree\n');

const originals = new Map();
let missed = 0;

try {
  for (const f of FAULTS) {
    const file = p(f.rel);
    if (!fs.existsSync(file)) {
      console.log(`  SKIP   ${f.what}\n         ${f.rel} is not here (the app repo is not beside this one).`);
      continue;
    }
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
    + 'user being shown a number instead of a sentence, with a green check beside it.\n');
  process.exit(1);
}

console.log(`\nAll ${FAULTS.length} faults caught, and the tree restored.\n`);
