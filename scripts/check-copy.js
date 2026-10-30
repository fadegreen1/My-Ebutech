// check-copy.js — the words a client actually reads, on the website side.
//
// The app has the same check (`ebutech-app/scripts/check-copy.js`) and the same
// two rules, because the client account is one product across two surfaces and
// a rule that holds on one of them is a rule that has been half applied.
//
//   1. NO EM DASH in anything shown on screen. It is the tell of text nobody
//      wrote — every model reaches for it, and a product whose copy reads that
//      way reads like a product nobody made. A full stop, a comma or a colon
//      says the same thing in a human voice.
//   2. NOTHING LONGER THAN A LINE. The account is used on a phone with one
//      thumb. A feature explained in forty words is a feature nobody read
//      about; the long version belongs on a help page.
//
// COMMENTS ARE EXEMPT, deliberately. The reasoning in this file and in
// account-page.js is written for whoever picks the project up cold, and the
// constraint there is being unambiguous rather than being brief.
//
// SCOPE: the client account SPA (`public/account-page.js`) and the client
// account's own EJS. The marketing pages are long-form on purpose and are a
// different job with a different voice.
//
// Run: node scripts/check-copy.js [--list]

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const LIST = process.argv.includes('--list');

/** The longest a sentence on screen may be, in words. */
const MAX_WORDS = 22;

const TARGETS = [
  'public/account-page.js',
  'public/worker-login.js',
  'public/worker-dashboard.js',
];

/* Comments blanked, line numbers preserved. */
function codeOf(src) {
  let out = '';
  let i = 0;
  let mode = 'code';
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (mode === 'code') {
      if (c === '/' && n === '/') { mode = 'line'; out += '  '; i += 2; continue; }
      if (c === '/' && n === '*') { mode = 'block'; out += '  '; i += 2; continue; }
      out += c; i += 1; continue;
    }
    if (mode === 'line') {
      if (c === '\n') { mode = 'code'; out += '\n'; i += 1; continue; }
      out += ' '; i += 1; continue;
    }
    if (c === '*' && n === '/') { mode = 'code'; out += '  '; i += 2; continue; }
    out += c === '\n' ? '\n' : ' ';
    i += 1;
  }
  return out;
}

/* Every string literal with real words in it. The account SPA builds its markup
   by concatenating strings, so a screen's copy IS its string literals — there
   is no JSX text to read separately.
 *
 * A SCANNER, NOT A REGEX, and that is the second attempt. `/'([^']+)'/g` looks
 * right and desynchronises on the first apostrophe inside a DOUBLE-quoted
 * string — `"don't"` starts a bogus match that swallows everything up to the
 * next quote, and every real literal after it in the file goes unread. The
 * check then reported two problems in a file with fifteen. A scanner that
 * knows which quote it is inside cannot be fooled that way. */
function literals(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c !== "'" && c !== '"' && c !== '`') { i += 1; continue; }
    const quote = c;
    const start = i;
    let j = i + 1;
    let body = '';
    while (j < src.length) {
      if (src[j] === '\\') { body += src[j + 1] || ''; j += 2; continue; }
      if (src[j] === quote) break;
      // A newline ends an unterminated single/double quoted string: this is a
      // scanner, not a parser, and a stray quote must not run to the far end
      // of the file.
      if (src[j] === '\n' && quote !== '`') break;
      body += src[j];
      j += 1;
    }
    if (src[j] === quote && body.length >= 6) out.push([body, start]);
    i = j + 1;
  }
  return out;
}

const findings = { dash: [], long: [] };

for (const relPath of TARGETS) {
  const file = path.join(ROOT, relPath);
  if (!fs.existsSync(file)) continue;
  const src = codeOf(fs.readFileSync(file, 'utf8'));
  const lineOf = (idx) => src.slice(0, idx).split('\n').length;

  for (const [body, at] of literals(src)) {
    const m = { 1: body, index: at };
    /* TAGS STRIPPED, NOT SKIPPED. This screen builds its markup by
       concatenation, so most copy arrives INSIDE a fragment —
       `'<p class="hint">Card, transfer, USSD or bank — '` is one literal, and
       skipping anything containing a `<` skipped almost all of the copy on the
       site while reporting a clean run. Strip the tags and read what is left. */
    const raw = m[1].replace(/\\'/g, "'").replace(/<[^>]*>/g, ' ');
    // Selectors, urls, class names, a lone attribute value: not copy.
    if (/^[#./]|\bhttps?:|^[a-z-]+$|^[A-Z_]+$/.test(raw.trim())) continue;
    /* THE EM DASH IS TESTED BEFORE THE PROSE FILTERS, and the lone-dash
       exemption that used to sit here is gone.

       It read "a lone dash is a placeholder, not prose: it is what a value
       column shows when there is no value". That was a reasonable position and
       it is no longer the product's: a dash in a figure slot reads as a number
       that FAILED, not as one that is absent, and it is the same mark the
       house style refuses everywhere else. What replaced them says something
       true instead — "New" for a professional with no reviews yet, "Not
       issued" for a credential that has not been, an ellipsis for a figure
       still loading, and nothing at all where a receipt has no line.

       Between the exemption and the two-word filter below, every `'—'` in the
       worker portal was invisible to this check. */
    if (raw.includes('—')) {
      findings.dash.push({
        file: relPath, line: lineOf(m.index), text: raw.replace(/\s+/g, ' ').trim(),
      });
    }
    // Needs at least two real words to be a sentence somebody reads.
    if (!/[a-z]{3}\s+[a-z]{2}/i.test(raw)) continue;
    /* AND IT MUST NOT BE CODE. The literal regex happily spans a fragment of
       JavaScript when a quote closes further down the line, and a run of
       `var x = a || b;` then reports as a twenty-four-word sentence. Nothing a
       person reads on a screen carries a semicolon or an equals sign. */
    if (/[;=]/.test(raw)) continue;

    const text = raw.replace(/\s+/g, ' ').trim();

    for (const sentence of text.split(/(?<=[.!?])\s+/)) {
      const words = sentence.trim().split(/\s+/).filter(Boolean).length;
      if (words > MAX_WORDS) {
        findings.long.push({ file: relPath, line: lineOf(m.index), words, text: sentence.trim() });
      }
    }
  }
}

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { console.log(`  FAIL  ${m}`); failures += 1; };

console.log('\n1. No em dash in anything on screen');
if (findings.dash.length === 0) ok('none');
else {
  bad(`${findings.dash.length} em dash(es) in screen copy`);
  for (const d of findings.dash) console.log(`        ${d.file}:${d.line}  ${d.text.slice(0, 100)}`);
}

console.log(`\n2. No sentence longer than ${MAX_WORDS} words`);
if (findings.long.length === 0) ok('none');
else {
  bad(`${findings.long.length} sentence(s) over ${MAX_WORDS} words`);
  for (const d of findings.long) {
    console.log(`        ${d.file}:${d.line}  (${d.words}w) ${d.text.slice(0, 110)}`);
  }
}

if (LIST) console.log(JSON.stringify(findings, null, 2));

console.log(
  failures === 0
    ? '\nCopy OK — no em dashes on screen, and nothing that needs a second breath.\n'
    : `\n${failures} problem(s).\n`,
);
process.exit(failures === 0 ? 0 : 1);
