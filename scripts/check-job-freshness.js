#!/usr/bin/env node
/**
 * check-job-freshness.js — the worker portal holds a job twice, and both
 * copies have to move together.
 *
 * THE BUG THIS CLOSES. `state.jobs` is the list; `state.job[id]` is the copy
 * the DETAIL view draws, and the detail view prefers the cached copy over the
 * list. Every lifecycle action called `refresh()`, which reloads the list and
 * nothing else. So a worker tapped "Accept this job", watched the button say
 * Accepted, and then sat looking at "Accept this job" — the stage had moved on
 * the server and in the list, and the only screen they were on was reading the
 * copy nobody had touched. Reloading the page fixed it, which is exactly how it
 * was reported.
 *
 * THREE RULES, and they are about one idea: there is one writer, it writes both
 * copies, and nothing else assigns to either.
 *
 *   1. `cacheJob` EXISTS AND WRITES BOTH. One function sets `state.job[id]` and
 *      maps the same record into `state.jobs`.
 *   2. NOTHING ELSE ASSIGNS TO `state.job[...]`. A second writer is how the two
 *      copies drift, and it is invisible in a diff.
 *   3. A LIFECYCLE ACTION TAKES THE NEW STAGE FROM ITS OWN ANSWER, rather than
 *      waiting for a reload that does not reach the screen it is on. Every
 *      worker job endpoint returns the job it just moved.
 *
 * Run: node scripts/check-job-freshness.js
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FILE = 'public/worker-dashboard.js';
const src = fs.readFileSync(path.join(ROOT, FILE), 'utf8');

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { failures += 1; console.log(`  FAIL  ${m}`); };
const check = (cond, good, why) => (cond ? ok(good) : bad(why));

/** Comments blanked, so a note ABOUT a rule never satisfies the rule. */
const code = src
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .split('\n')
  .map((l) => l.replace(/\/\/.*$/, ''))
  .join('\n');

console.log('\ncheck-job-freshness — one job, two copies, one writer\n');

/* ── 1. There is one writer ──────────────────────────────────────────────── */
console.log('1. One function writes both copies');
{
  const fn = code.match(/function cacheJob\s*\([^)]*\)\s*\{([\s\S]{0,600}?)\n  \}/);
  check(!!fn, 'cacheJob exists',
    `${FILE} has no cacheJob(). The per-job cache and the list are then written `
    + 'at whatever call sites happen to remember, which is the state this check '
    + 'was written after.');
  if (fn) {
    const body = fn[1];
    check(/state\.job\[id\]\s*=/.test(body),
      'and it sets the detail copy',
      'cacheJob does not assign state.job[id]. It is not the writer.');
    check(/state\.jobs\s*=\s*state\.jobs\.map/.test(body),
      'and maps the same record into the list',
      'cacheJob does not put the record back into state.jobs. The two copies '
      + 'would then disagree the moment one of them moved, and which one you '
      + 'see depends on which screen you are on.');
  }
}

/* ── 2. Nothing else writes the detail copy ──────────────────────────────── */
console.log('\n2. Nothing else assigns to the cache');
{
  /* TWO NAMED FUNCTIONS, and nothing else. `cacheJob` writes one record;
     `syncJobCache` reconciles every cached record against a freshly loaded
     list. Both are legitimate and they sit next to each other. Anything
     outside them is a third writer, which is how the two copies drift. */
  const OWNERS = ['cacheJob', 'syncJobCache'];
  let outside = code;
  const missing = [];
  for (const name of OWNERS) {
    const m = outside.match(new RegExp('function ' + name + '\\s*\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n  \\}'));
    if (!m) { missing.push(name); continue; }
    outside = outside.replace(m[0], ' ');
  }
  check(missing.length === 0,
    `both writers exist: ${OWNERS.join(' and ')}`,
    `missing: ${missing.join(', ')}. The cache has no named owner, so every `
    + 'call site writes it however it remembers.');

  const strays = [...outside.matchAll(/state\.job\[[^\]]+\]\s*=(?!=)/g)];
  check(strays.length === 0,
    'and nothing outside them assigns to state.job[...]',
    `${strays.length} assignment(s) to state.job[...] outside ${OWNERS.join(' and ')}. `
    + 'A third writer is how the list and the detail drift apart, and it looks '
    + 'completely reasonable at the call site.');
}

/* ── 3. An action takes the stage from its own answer ────────────────────── */
console.log('\n3. A lifecycle action does not wait for a reload');
{
  const run = code.match(/function run\s*\(btn, id, promise, labels\)\s*\{([\s\S]*?)\n  \}/);
  check(!!run, 'the lifecycle funnel is one named function',
    `${FILE} has no run(btn, id, promise, labels). Every lifecycle action goes `
    + 'through it, and this rule cannot see them separately.');
  if (run) {
    const body = run[1];
    check(/if \(d && d\.data\) cacheJob\(id, d\.data\)/.test(body),
      'and it caches the job the endpoint just returned',
      'run() does not write the returned job into the cache. It calls '
      + 'refresh(), which reloads the LIST — and the detail view the worker is '
      + 'standing on reads the cache. The button says Accepted and the screen '
      + 'still offers Accept.');
    check(/return refresh\(\);/.test(body),
      'and still refreshes everything else',
      'run() no longer calls refresh(). Earnings, conversations and the unread '
      + 'count would go stale instead, which is the same bug moved.');
  }
}

/* ── 4. And the reload keeps the cache honest ────────────────────────────── */
console.log('\n4. Reloading the list cannot leave a stale cache behind');
{
  const ref = code.match(/function refresh\s*\(\)\s*\{([\s\S]*?)\n  \}/);
  check(!!ref && /\.then\(syncJobCache\)/.test(ref[1]),
    'refresh reconciles the cache against the list it just loaded',
    'refresh() replaces state.jobs from the server and never calls '
    + 'syncJobCache. The cached copy is then the older of the two, and it is '
    + 'the one the detail view draws.');

  const sync = code.match(/function syncJobCache\s*\(\)\s*\{([\s\S]*?)\n  \}/);
  check(!!sync && /state\.job\[j\.id\]\s*=\s*j/.test(sync[1]),
    'and the reconcile actually overwrites the cached copy',
    'syncJobCache does not assign the list record over the cached one, so it '
    + 'reconciles nothing.');
}

if (failures) {
  console.log(`\n${failures} problem(s).\n`);
  process.exit(1);
}
console.log('\nJob freshness OK — one writer, no second assignment, actions take\n'
  + 'their answer from the endpoint, and a reload cannot leave a stale cache.\n');
