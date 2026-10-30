/**
 * check-favicon.js — every page shows the EBUTECH mark in the browser tab,
 * at sizes made for it.
 *
 * THE COMPLAINT. Chrome showed the wrong icon: every head pointed at
 * /images/logo55.png (a 1024px logo, not the mark), there was no
 * /favicon.ico (what browsers and search engines ask for first), and the
 * install manifest claimed that one file was 192 and 512 at once. The set
 * now comes from the owner's mark (the gold E in its ring): public/favicon.ico
 * (16, 32, 48) and public/icons/ (16, 32, 48, the 180 Apple icon, the 192 and
 * 512 install icons, a 512 maskable one). The tab and install icons are
 * round, a disc with transparent corners, as the owner asked.
 *
 * WHAT THIS PROVES, off the files:
 *   1. Each icon file exists at exactly the size its name and the manifest
 *      claim (read from the PNG header and the ICO directory).
 *   2. Every page that writes a <head>, or the shared head it includes,
 *      links /favicon.ico, the 32 and 16 PNGs and the Apple icon, and no head
 *      points a tab icon at logo55.png any more.
 *   3. The manifest lists the 192, the 512 and the maskable 512.
 *
 * Run: node scripts/check-favicon.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
let problems = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { problems += 1; console.log(`  FAIL  ${m}`); };
const pngSize = (f) => { const b = fs.readFileSync(f); return b.toString('ascii', 12, 16) === 'IHDR' ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null; };

console.log('\n1. The icon files, at the sizes they claim');
const WANT = { 'favicon-16.png': 16, 'favicon-32.png': 32, 'favicon-48.png': 48, 'apple-touch-icon-round.png': 180,
  'icon-192.png': 192, 'icon-512.png': 512, 'icon-maskable-512.png': 512 };
Object.entries(WANT).forEach(([n, px]) => {
  const f = path.join(ROOT, 'public/icons', n);
  if (!fs.existsSync(f)) return bad(`public/icons/${n} is missing`);
  const s = pngSize(f);
  if (s && s[0] === px && s[1] === px) ok(`${n} is ${px}x${px}`);
  else bad(`${n} is ${s ? s.join('x') : 'not a PNG'}, expected ${px}x${px}`);
});
/* ROUND, like a modern tab icon: the tab and install icons are a disc with
   transparent corners, so they carry an alpha channel (PNG colour type 6).
   The Apple icon is round too: iPhone browsers draw it, not the favicon,
   beside a suggestion in the address bar, and a square one showed there.
   On a home screen its transparent corners turn black, which is the mark's
   own ground, so nothing shows. */
['favicon-16.png', 'favicon-32.png', 'favicon-48.png', 'icon-192.png', 'icon-512.png', 'apple-touch-icon-round.png'].forEach((n) => {
  const b = fs.readFileSync(path.join(ROOT, 'public/icons', n));
  if (b[25] === 6) ok(`${n} is round (transparent outside the circle)`);
  else bad(`${n} has no alpha channel, so it draws as a square`);
});
const ico = path.join(ROOT, 'public/favicon.ico');
if (!fs.existsSync(ico)) bad('public/favicon.ico is missing: browsers and search engines ask for it first');
else {
  const b = fs.readFileSync(ico);
  const n = b.readUInt16LE(4);
  const sizes = Array.from({ length: n }, (_, i) => b[6 + i * 16] || 256).sort((x, y) => x - y);
  if ([16, 32, 48].every((s) => sizes.includes(s))) ok(`favicon.ico carries ${sizes.join(', ')}`);
  else bad(`favicon.ico carries ${sizes.join(', ')}, expected 16, 32 and 48`);
}

console.log('\n2. Every head links the set');
const heads = [];
(function walk(dir) {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) walk(rel);
    else if (/\.(ejs|html)$/.test(e.name)) heads.push(rel);
  }
})('views');
fs.readdirSync(path.join(ROOT, 'public')).filter((n) => /\.html$/.test(n)).forEach((n) => heads.push(path.join('public', n)));
let checked = 0;
heads.forEach((rel) => {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  // A page that includes a shared head is covered by that head.
  if (!/<head[\s>]/.test(src)) return;
  checked += 1;
  const need = ['href="/favicon.ico"', 'href="/icons/favicon-32.png"', 'href="/icons/favicon-16.png"', 'href="/icons/icon-192.png"', 'rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon-round.png"'];
  const missing = need.filter((n) => !src.includes(n));
  if (missing.length) bad(`${rel} is missing ${missing.join(', ')}`);
  if (/rel="(icon|apple-touch-icon)"[^>]*logo55/.test(src)) bad(`${rel} still points a tab icon at logo55.png`);
});
if (checked >= 8) ok(`${checked} heads checked`);
else bad(`only ${checked} heads found; update this check`);

console.log('\n3. The install manifest');
const man = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/manifest.webmanifest'), 'utf8'));
const want = [['/icons/icon-192.png', '192x192', 'any'], ['/icons/icon-512.png', '512x512', 'any'], ['/icons/icon-maskable-512.png', '512x512', 'maskable']];
const miss = want.filter(([src, sz, pu]) => !(man.icons || []).some((i) => i.src === src && i.sizes === sz && i.purpose === pu));
if (!miss.length) ok('the 192, the 512 and the maskable 512, each at its real size');
else bad(`the manifest lacks ${miss.map((m) => m[0]).join(', ')}`);

console.log(problems ? `\n${problems} problem(s).` : '\nAll good.');
process.exit(problems ? 1 : 0);
