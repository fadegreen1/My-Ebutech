#!/usr/bin/env node
/**
 * check-money-glyphs.js — does the Naira sign come from OUR font?
 *
 * WHY THIS EXISTS
 * ---------------
 * The account's fonts were self-hosted as Google's `latin` subset only. That
 * subset does not contain U+20A6 ₦, so every price in a Nigerian marketplace
 * drew its currency symbol from whatever fallback the device had — a
 * different typeface, weight and width from the digits beside it, and at 12px
 * the crossbars line up with the tops of the digits closely enough that
 * "₦18,000" reads as struck through. Nothing failed, nothing logged, and the
 * CSS was valid — the only way to catch it is to measure the glyph.
 *
 * Names are the same problem with worse consequences: Igbo and Yoruba letters
 * (ọ ụ ẹ ị ṣ ń) live in U+1E00-1EFF, also outside `latin`. A professional
 * called Ọlaide would have had one letter of their name in another font.
 *
 * HOW IT MEASURES
 * ---------------
 * `document.fonts.check()` is useless here — it answers "would this family be
 * used", not "did it load and does it have this glyph", and it returns true
 * for a font whose file failed to download. So this measures ADVANCE WIDTHS
 * on a canvas instead:
 *
 *   width(char, "Family, monospace")  vs  width(char, "monospace")
 *
 * If the two are identical the character fell through to the fallback, because
 * the fallback IS the monospace face. If they differ, the glyph came from the
 * webfont. A control character (A) proves the font loaded at all, so a missing
 * glyph can never be misreported as a missing font.
 *
 * Run: node scripts/check-money-glyphs.js   (needs the account stub on 4601)
 */
const { chromium } = require('playwright-core');

const URL = process.env.ACCOUNT_URL || 'http://localhost:4601/account#/bookings';
const EXEC = process.env.CHROMIUM || '/opt/pw-browsers/chromium';

/* Every character the product actually renders that lives outside Google's
   `latin` subset, plus a control that is inside it. */
const PROBES = [
  { ch: 'A', why: 'control: the font loaded at all' },
  { ch: '₦', why: 'Naira sign, on every price' },
  { ch: 'ọ', why: 'o-dot-below, Igbo/Yoruba names' },
  { ch: 'ụ', why: 'u-dot-below, Igbo/Yoruba names' },
  { ch: 'ẹ', why: 'e-dot-below, Yoruba names' },
  { ch: 'ị', why: 'i-dot-below, Igbo names' },
  { ch: 'ṣ', why: 's-dot-below, Yoruba names' },
  { ch: 'ń', why: 'n-acute, Igbo names' },
];

/* THE STACKS AS THE PRODUCT DECLARES THEM, not the bare families. What matters
   to a client is whether the letter in their name is drawn by one of our two
   fonts, and IBM Plex Sans ships no ṣ in any subset — Archivo does, which is
   why it is Plex's first fallback in portal.css. Measuring the bare family
   would report a failure the design already answers. */
const STACKS = [
  { label: 'display (Archivo)', families: ['Archivo'] },
  { label: 'copy (Plex→Archivo)', families: ['IBM Plex Sans', 'Archivo'] },
];

(async () => {
  const browser = await chromium.launch({ executablePath: EXEC });
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const netFailures = [];
  page.on('requestfailed', (r) => {
    if (/\.woff2?$/.test(r.url())) netFailures.push(r.url() + ' — ' + (r.failure() || {}).errorText);
  });
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);

  const results = await page.evaluate(async (input) => {
    /* FORCE THE LOAD FIRST. A face with a unicode-range is only fetched when a
       character in that range is actually painted, so measuring straight away
       reports "fell back" for a file that is simply not needed yet — which is
       a different thing from a file that does not exist. document.fonts.load()
       requests exactly the faces these characters need; only then is a
       fallback a real fallback. */
    const probeText = input.probes.map((p) => p.ch).join('');
    const all = [];
    input.stacks.forEach((s) => s.families.forEach((f) => {
      if (all.indexOf(f) === -1) all.push(f);
    }));
    await Promise.all(all.map(
      (f) => document.fonts.load('32px "' + f + '"', probeText).catch(() => {})));
    await document.fonts.ready;

    const cv = document.createElement('canvas').getContext('2d');
    const width = (ch, stack) => { cv.font = '32px ' + stack; return cv.measureText(ch).width; };
    const quoted = (fams) => fams.map((f) => '"' + f + '"').join(', ');

    const out = [];
    input.stacks.forEach((s) => {
      input.probes.forEach((p) => {
        const mono = width(p.ch, 'monospace');
        const w = width(p.ch, quoted(s.families) + ', monospace');
        // Which family in the stack actually supplied it — measured the same
        // way, one family at a time, so the report names a font rather than
        // guessing from the declaration order.
        let from = null;
        for (let i = 0; i < s.families.length; i++) {
          if (Math.abs(width(p.ch, '"' + s.families[i] + '", monospace') - mono) > 0.01) {
            from = s.families[i];
            break;
          }
        }
        out.push({
          stack: s.label, ch: p.ch, why: p.why, from,
          fromWebfont: Math.abs(w - mono) > 0.01,
        });
      });
    });
    return out;
  }, { stacks: STACKS, probes: PROBES });

  let bad = 0;
  console.log('\n  Glyph source — is the character drawn by one of our fonts?\n');
  results.forEach((r) => {
    const ok = r.fromWebfont;
    if (!ok) bad++;
    console.log('  ' + (ok ? 'ok  ' : 'FAIL') + '  ' + r.stack.padEnd(20) +
      'U+' + r.ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0') +
      ' ' + r.ch + '  ' + (r.from || 'SYSTEM FALLBACK').padEnd(16) + r.why);
  });

  if (netFailures.length) {
    bad += netFailures.length;
    console.log('\n  Font requests that failed:');
    netFailures.forEach((f) => console.log('    ' + f));
  }

  console.log('\n  ' + (bad ? bad + ' problem(s)' : 'all glyphs come from the webfont') + '\n');
  await browser.close();
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
