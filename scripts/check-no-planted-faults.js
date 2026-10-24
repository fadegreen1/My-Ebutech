/**
 * check-no-planted-faults.js — no fault a verify script plants is left in
 * the code.
 *
 * WHY THIS EXISTS. Every scripts/verify-*.js breaks the code on purpose, one
 * fault at a time, runs its check, and puts the line back. Kill one mid-run
 * (a timeout, a closed terminal) and the fault stays in the working tree,
 * where it looks like any other edit. One was committed this way:
 * `OBJECT_ID_RE = /^.+$/` in portal-chrome.js, which let a crafted
 * notification put "../../settings" into the worker portal's address. Two
 * more (the apply form's file reset, the focused shell at every width) sat
 * in the tree after a timed-out suite run.
 *
 * WHAT THIS PROVES: for every { rel, from, to } fault in scripts/verify-*.js,
 *   - a fault that REPLACES a line: its `to` is not in the file while its
 *     `from` is missing;
 *   - a fault that DELETES a line (`to: ''`): its `from` is not missing from
 *     the working tree when the last commit still has it.
 * A deletion whose `from` is missing from the commit too is an anchor the
 * code has moved past (the verify script reports it as never injected); it
 * is counted, not failed.
 *
 * Run it before every commit, and never while a verify script is running.
 * Run: node scripts/check-no-planted-faults.js
 */
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const ROOT = path.resolve(__dirname, '..');
let problems = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { problems += 1; console.log(`  FAIL  ${m}`); };
const tree = (rel) => { try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch { return null; } };
const head = (rel) => { try { return cp.execFileSync('git', ['-C', ROOT, 'show', `HEAD:${rel}`], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };

const LIT = String.raw`(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|` + '`(?:[^`\\\\]|\\\\.)*`)';
const FAULT = new RegExp(String.raw`\{[^{}]*?\b(?:rel|file):\s*${LIT}[^{}]*?\bfrom:\s*${LIT}[^{}]*?\bto:\s*${LIT}[^{}]*?\}`, 'g');

let scanned = 0;
let stale = 0;
for (const f of fs.readdirSync(__dirname).filter((x) => /^verify-.*\.js$/.test(x))) {
  const src = fs.readFileSync(path.join(__dirname, f), 'utf8');
  for (const m of src.matchAll(FAULT)) {
    let o;
    try { o = (0, eval)(`(${m[0]})`); } catch { continue; }
    const rel = o.rel || o.file;
    if (typeof rel !== 'string' || typeof o.from !== 'string' || typeof o.to !== 'string' || !o.from) continue;
    const now = tree(rel);
    if (now == null) continue;
    scanned += 1;
    if (now.includes(o.from)) continue;
    if (o.to !== '') {
      if (now.includes(o.to)) bad(`${rel}: "${o.what || f}" is still planted (from ${f})`);
      else stale += 1;
      continue;
    }
    const was = head(rel);
    if (was != null && was.includes(o.from)) bad(`${rel}: "${o.what || f}" deleted a line the last commit has (from ${f})`);
    else stale += 1;
  }
}
if (scanned >= 20) ok(`${scanned} planted faults looked for, none left in the code (${stale} anchors the code has moved past)`);
else bad(`only ${scanned} faults could be read from scripts/verify-*.js; update this check`);

console.log(problems ? `\n${problems} problem(s).` : '\nAll good.');
process.exit(problems ? 1 : 0);
