#!/usr/bin/env node
/**
 * check-web-theme.js — the web account and the worker portal have the app's
 * two themes, and nothing quietly pins them back to one.
 *
 * WHY THIS EXISTS
 * ---------------
 * The app offers Light, Dark and Match my phone (src/useTheme.tsx). The web
 * was dark only, and the reason was mechanical rather than a choice anybody
 * still held: forty rules painted raw white washes, and gold was one token
 * used both as type and as a fill. A light palette over that is a page of
 * white smears with unreadable gold text. Those are tokens now. This check is
 * what keeps them tokens, because each way back is a one-line edit that looks
 * harmless on the dark theme everybody happens to be looking at:
 *
 *   1. EVERY COLOUR TOKEN HAS A LIGHT VALUE. A token defined for dark and not
 *      for light keeps its dark value on a white page.
 *   2. NO RAW WHITE WASH in the design layer. `rgba(255, 255, 255, .05)` is a
 *      hover on dark and nothing at all on light. (The camera scanner's
 *      controls are exempt: they always sit over live video.)
 *   3. A GOLD FILL IS `--gold-fill`. `--gold` is the ink, which is a deep gold
 *      on light; a button filled with it is a brown block.
 *   4. THE SHELLS READ THE CHOICE. Each shell sets data-theme from
 *      ebutech_theme_v1 before first paint, and none forces dark.
 *   5. CONTRAST, both palettes, measured: the body text, the caption, the gold
 *      ink and the label on a gold fill, against WCAG.
 *
 * Run: node scripts/check-web-theme.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(ROOT, 'public/portal.css'), 'utf8');
const problems = [];
const ok = (m) => console.log('  ok    ' + m);
const bad = (m) => { problems.push(m); console.log('  FAIL  ' + m); };

const start = css.indexOf(':root[data-portal] {');
const layer = css.slice(start);
const blockOf = (src, opener) => {
  const i = src.indexOf(opener);
  if (i === -1) return null;
  const j = src.indexOf('{', i);
  let depth = 0;
  for (let k = j; k < src.length; k += 1) {
    if (src[k] === '{') depth += 1;
    else if (src[k] === '}' && (depth -= 1) === 0) return src.slice(j + 1, k);
  }
  return null;
};
const tokensIn = (block) => {
  const out = {};
  (block || '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g, (_, k, v) => { out[k] = v.trim(); });
  return out;
};

console.log('\ncheck-web-theme — two themes on the web, the app\'s');

/* ── 1. Every colour token has a light value ── */
const dark = tokensIn(blockOf(layer, ':root[data-portal] {'));
const lightMedia = tokensIn(blockOf(layer, ':root[data-portal]:not([data-theme="dark"])'));
const lightAttr = tokensIn(blockOf(layer, ':root[data-portal][data-theme="light"]'));
const colourTokens = Object.keys(dark).filter((k) => /^(#|rgba?\()/.test(dark[k]) && !/^--(radius|fs|fw|sp|motion|blur)/.test(k));
const missMedia = colourTokens.filter((k) => !(k in lightMedia));
const missAttr = colourTokens.filter((k) => !(k in lightAttr));
if (!Object.keys(lightMedia).length || !Object.keys(lightAttr).length) {
  bad('a light block is missing: there must be one under prefers-color-scheme: light and one for data-theme="light"');
} else if (missMedia.length || missAttr.length) {
  bad(`colour tokens with no light value: ${[...new Set(missMedia.concat(missAttr))].join(', ')}`);
} else {
  ok(`${colourTokens.length} colour tokens, every one with a light value in both light blocks`);
}
const drift = colourTokens.filter((k) => lightMedia[k] !== lightAttr[k]);
if (drift.length) bad(`the two light blocks disagree on: ${drift.join(', ')}`);
else ok('and the device-chosen light and the chosen-in-Settings light are the same palette');

/* ── 2. No raw white wash in a rule ── */
const rules = layer.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
const washes = [];
rules.replace(/([^{}]+)\{([^{}]*)\}/g, (_, sel, body) => {
  if (/scan-close/.test(sel)) return '';
  body.split(';').forEach((d) => {
    const t = d.trim();
    if (!t || t.startsWith('--')) return;
    if (/rgba\(\s*255\s*,\s*255\s*,\s*255\s*,/.test(t)) washes.push(`${sel.trim().replace(/\s+/g, ' ').slice(-60)} :: ${t.slice(0, 60)}`);
  });
  return '';
});
if (washes.length) bad(`raw white washes (a hover on dark, nothing on light): \n        ${washes.join('\n        ')}`);
else ok('no raw white wash in any rule: every one is a --fill-* token');

/* ── 3. Gold fills are the fill token ── */
const INK_DOTS = ['.stab-dot'];   // a small mark reads as ink, the app's tab dot
const inkFills = [];
rules.replace(/([^{}]+)\{([^{}]*)\}/g, (_, sel, body) => {
  if (/background(-color)?\s*:\s*var\(--gold\)\s*(;|$)/m.test(body)
      && !INK_DOTS.some((d) => sel.includes(d))) inkFills.push(sel.trim().replace(/\s+/g, ' ').slice(-70));
  return '';
});
if (inkFills.length) bad(`filled with the gold INK, which is brown on light: ${inkFills.join(' | ')}`);
else ok('every gold fill is --gold-fill; --gold is type, outlines and the one tab dot');

/* ── 4. The shells read the choice ── */
['views/partials/account-shell-head.ejs', 'views/partials/auth-shell-head.ejs']
  .forEach((f) => {
    const s = fs.readFileSync(path.join(ROOT, f), 'utf8');
    if (/setAttribute\('data-theme',\s*'dark'\)/.test(s)) bad(`${f} forces the dark theme`);
    else if (!/ebutech_theme_v1/.test(s)) bad(`${f} does not read ebutech_theme_v1 before first paint`);
    else ok(`${f} reads the stored choice and forces nothing`);
  });
/* THE WORKER PORTAL IS THE EXCEPTION, ON PURPOSE: dark only, the owner's call
   (the app's DarkOnly). It must force dark and must not offer the picker. */
{
  const w = fs.readFileSync(path.join(ROOT, 'public/worker-dashboard.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'public/worker-dashboard.js'), 'utf8');
  if (!/setAttribute\('data-theme',\s*'dark'\)/.test(w)) bad('public/worker-dashboard.html no longer forces dark: the worker portal is dark only');
  else if (/themePicker\(/.test(js)) bad('the worker portal offers the Appearance picker again; it is dark only');
  else ok('public/worker-dashboard.html is dark only, and the worker portal offers no picker');
}

/* ── 5. Contrast, both palettes ── */
const parse = (v) => {
  v = v.trim();
  let m = v.match(/^#([0-9a-f]{6})$/i);
  if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16), 1];
  m = v.match(/^rgba?\(([^)]+)\)$/);
  if (m) { const p = m[1].split(',').map((x) => parseFloat(x)); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; }
  return null;
};
const over = (fg, bg) => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat(1);
const lum = (c) => {
  const a = c.slice(0, 3).map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
  return 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2];
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const PAIRS = [
  ['--text', '--bg', 7, 'body text'],
  ['--n300', '--bg', 4.5, 'a caption'],
  ['--gold', '--bg', 4.5, 'gold type'],
  ['--on-gold', '--gold-fill', 7, 'the label on a gold button'],
];
[['dark', dark], ['light', lightAttr]].forEach(([name, t]) => {
  PAIRS.forEach(([fg, bg, min, what]) => {
    const B = parse(t[bg] || dark[bg]);
    const F = parse(t[fg] || dark[fg]);
    if (!B || !F) { bad(`${name}: could not read ${fg} or ${bg}`); return; }
    const r = ratio(over(F, B), B);
    if (r < min) bad(`${name}: ${what} (${fg} on ${bg}) is ${r.toFixed(2)}:1, under ${min}:1`);
    else ok(`${name}: ${what} ${r.toFixed(2)}:1`);
  });
});

console.log('');
if (problems.length) { console.log(`${problems.length} problem(s).\n`); process.exit(1); }
console.log('Both themes hold, and nothing pins the web back to one.\n');
