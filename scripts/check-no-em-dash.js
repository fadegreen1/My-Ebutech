// check-no-em-dash.js — no em dash anywhere a person reads, across the whole site.
//
// The owner asked for this more than once: an em dash reads as generic,
// machine-written copy. check-copy.js already held the client account to it;
// this holds EVERYTHING else a person sees to the same rule: the marketing and
// legal pages (views/), the admin dashboard, the worker portal, the tracker,
// emails, SMS, push titles and every message a controller sends back.
//
// COMMENTS ARE EXEMPT (they are written for the next engineer). So are
// scripts/, docs/ and design/, which nobody outside the project reads.
// `&mdash;`, `&#8212;` and the `—` escape count as em dashes too.
//
// Use a full stop, a comma or a colon. A lone dash standing for "no value" in
// a table becomes a hyphen.
//
// Run: node scripts/check-no-em-dash.js [root]   (root defaults to the repo)

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = process.argv[2] ? path.resolve(process.argv[2]) : path.join(__dirname, '..');
const SKIP = new Set(['node_modules', '.git', 'logs', 'uploads', 'secure-uploads', 'docs', 'design', 'scripts']);
const DASH = /—|&mdash;|&#8212;|\\u2014/g;

/* JS comments as [start, end) ranges. A scanner that knows which quote it is
   inside, so `"don't"` or a `//` in a URL string cannot desynchronise it. */
function jsComments(src, off = 0) {
  const out = [];
  let i = 0;
  let q = null;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (q === null) {
      if (c === '/' && n === '/') {
        const e = src.indexOf('\n', i);
        const end = e < 0 ? src.length : e;
        out.push([off + i, off + end]); i = end; continue;
      }
      if (c === '/' && n === '*') {
        const e = src.indexOf('*/', i + 2);
        const end = e < 0 ? src.length : e + 2;
        out.push([off + i, off + end]); i = end; continue;
      }
      if (c === '"' || c === "'" || c === '`') q = c;
      i += 1; continue;
    }
    if (c === '\\') { i += 2; continue; }
    if (c === q || (q !== '`' && c === '\n')) q = null;
    i += 1;
  }
  return out;
}

/* HTML and EJS: <!-- -->, <%# %>, and JS/CSS comments inside <script>,
   <style> and <% %> blocks. */
function markupComments(src) {
  const out = [];
  let m;
  const plain = /<!--[\s\S]*?-->|<%#[\s\S]*?%>/g;
  while ((m = plain.exec(src))) out.push([m.index, m.index + m[0].length]);
  const blocks = /<script\b[^>]*>([\s\S]*?)<\/script>|<%(?!#)[-=_]?([\s\S]*?)[-_]?%>|<style\b[^>]*>([\s\S]*?)<\/style>/g;
  while ((m = blocks.exec(src))) {
    const body = m[1] ?? m[2] ?? m[3];
    const off = m.index + m[0].indexOf(body);
    if (m[3] !== undefined) {
      const css = /\/\*[\s\S]*?\*\//g;
      let k;
      while ((k = css.exec(body))) out.push([off + k.index, off + k.index + k[0].length]);
    } else {
      out.push(...jsComments(body, off));
    }
  }
  return out;
}

const files = [];
(function walk(dir) {
  for (const name of fs.readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p);
    else if (/\.(js|html|ejs|txt|json)$/.test(name)) files.push(p);
  }
})(ROOT);

const found = [];
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  DASH.lastIndex = 0;
  if (!DASH.test(src)) continue;
  const comments = /\.js$/.test(f) ? jsComments(src) : markupComments(src);
  DASH.lastIndex = 0;
  let m;
  while ((m = DASH.exec(src))) {
    const at = m.index;
    if (comments.some(([a, b]) => at >= a && at < b)) continue;
    const line = src.slice(0, at).split('\n').length;
    const near = src.slice(Math.max(0, at - 40), at + 40).replace(/\s+/g, ' ').trim();
    found.push(`${path.relative(ROOT, f)}:${line}  ${near}`);
  }
}

if (found.length) {
  console.log(`\n${found.length} em dash(es) a person can read:\n`);
  for (const x of found.slice(0, 60)) console.log(`  ${x}`);
  if (found.length > 60) console.log(`  ...and ${found.length - 60} more`);
  console.log('\nUse a full stop, a comma or a colon. A lone "no value" dash becomes a hyphen.');
  process.exit(1);
}
console.log(`No em dashes on the site: ${files.length} files read, comments exempt.`);
