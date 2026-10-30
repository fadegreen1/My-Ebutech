/**
 * check-profile-photo.js — the profile photo on the WEB: small when it goes
 * up, quick to look at, and the same profile on both portals.
 *
 * THE COMPLAINT. "It's still giving network error", "it should be fast to
 * upload and fast to view", "compress the uploaded file size to the lowest",
 * "tap the profile picture and it should expand". The app half is
 * ebutech-app/scripts/check-uploads.js; this is the website half.
 *
 * WHAT THIS PROVES, on the customer account (4601) and the worker portal
 * (4602), each driven through its real file input in a real browser:
 *   1. A 4000x3000 photo (a phone camera's) goes up as a JPEG, square, no
 *      more than 640px on a side, and a small fraction of the original's size.
 *      The stub parses the multipart body and reports what it got.
 *   2. The new photo is on screen in the circle without a reload.
 *   3. The profile is the shared one: cover, face, name, seal, figures.
 *   4. Tapping the face opens the viewer (a dialog with the photo in it), and
 *      Escape puts it away.
 *   5. A file the browser cannot open is refused in words, and nothing is sent.
 *
 * Needs the stubs: sh scripts/stubs.sh
 * Run: node scripts/check-profile-photo.js
 */
const { chromium } = require('playwright-core');

const EXEC = process.env.CHROMIUM || '/opt/pw-browsers/chromium';
const SITES = [
  { name: 'customer account', base: 'http://localhost:4601', page: '/account#/account', seal: 'Email verified' },
  {
    name: 'worker portal', base: 'http://localhost:4602', page: '/worker/dashboard#/profile', seal: 'Verified by EBUTECH',
    token: true,
  },
];

let problems = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { problems += 1; console.log(`  FAIL  ${m}`); };

/* The size of a JPEG from its own header (the SOF marker), so the check reads
   the pixels the server would keep rather than trusting a filename. */
function jpegSize(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) return null;
    const m = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

(async () => {
  const browser = await chromium.launch({ executablePath: EXEC });
  for (const site of SITES) {
    console.log(`\n${site.name}`);
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    if (site.token) await ctx.addInitScript(() => localStorage.setItem('ebutech_worker_token', 'stub-token'));
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.request.get(`${site.base}/__profile/photo/0`).catch(() => null);
    await page.goto(site.base + site.page);
    await page.waitForTimeout(1500);

    // 3. The shared profile.
    const shape = await page.evaluate(() => ({
      cover: !!document.querySelector('.ph .ph-cover'),
      face: !!document.querySelector('.ph .ph-face'),
      name: (document.querySelector('.ph .ph-name') || {}).textContent || '',
      seal: (document.querySelector('.ph .ph-seal') || { getAttribute: () => '' }).getAttribute('aria-label'),
      figures: document.querySelectorAll('.ph .ph-fig').length,
    }));
    if (shape.cover && shape.face && shape.name.trim() && shape.figures === 3) ok('the shared profile: cover, face, name, three figures');
    else bad(`the profile is not the shared one: ${JSON.stringify(shape)}`);
    if (shape.seal === site.seal) ok(`the seal reads "${site.seal}"`);
    else bad(`the seal reads "${shape.seal}", expected "${site.seal}"`);

    // 1. A phone-sized photo, made in the page, through the real file input.
    const big = await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 4000; c.height = 3000;
      const g = c.getContext('2d');
      // Shapes, gradients and grain, so it compresses like a photograph
      // rather than a flat fill (fine noise averages to grey when shrunk).
      let seed = 7;
      const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      const sky = g.createLinearGradient(0, 0, 4000, 3000);
      sky.addColorStop(0, '#3a6ea5'); sky.addColorStop(1, '#f2b880');
      g.fillStyle = sky; g.fillRect(0, 0, 4000, 3000);
      for (let k = 0; k < 900; k += 1) {
        g.fillStyle = `hsl(${Math.floor(rnd() * 360)},${30 + Math.floor(rnd() * 50)}%,${20 + Math.floor(rnd() * 60)}%)`;
        g.beginPath();
        g.arc(rnd() * 4000, rnd() * 3000, 10 + rnd() * 220, 0, Math.PI * 2);
        g.fill();
      }
      const img = g.getImageData(0, 0, 4000, 3000);
      for (let i = 0; i < img.data.length; i += 4) {
        const n = (rnd() - 0.5) * 24;
        img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
      }
      g.putImageData(img, 0, 0);
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
      const buf = new Uint8Array(await blob.arrayBuffer());
      let s = ''; for (let i = 0; i < buf.length; i += 1) s += String.fromCharCode(buf[i]);
      return btoa(s);
    });
    const original = Buffer.from(big, 'base64');
    // What the stub last saw, so only a NEW upload counts (it keeps the one
    // from the previous run until something replaces it).
    const prior = JSON.stringify((await (await page.request.get(`${site.base}/__profile/last-upload`)).json()).data);
    await page.setInputFiles('#photoInput', { name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer: original });
    let got = null;
    for (let t = 0; t < 30 && !got; t += 1) {
      await page.waitForTimeout(300);
      const r = await page.request.get(`${site.base}/__profile/last-upload`);
      const d = (await r.json()).data;
      if (d && d.size && JSON.stringify(d) !== prior) got = d;
    }
    if (!got) {
      bad('nothing reached the server');
    } else {
      const sent = Buffer.from(got.head, 'base64');
      const dim = jpegSize(sent);
      if (got.mimetype === 'image/jpeg') ok('it goes up as a JPEG'); else bad(`it went up as ${got.mimetype}`);
      if (dim && dim.w === dim.h && dim.w <= 640) ok(`square and small: ${dim.w}x${dim.h} (was 4000x3000)`);
      else bad(`not a square of 640 or less: ${JSON.stringify(dim)}`);
      const pct = (got.size / original.length) * 100;
      if (pct < 10) ok(`${Math.round(got.size / 1024)}KB, ${pct.toFixed(1)}% of the ${Math.round(original.length / 1024)}KB original`);
      else bad(`${got.size} bytes is ${pct.toFixed(1)}% of the original; it was not compressed`);
    }

    // 2. On screen in the circle.
    await page.waitForTimeout(600);
    const shown = await page.evaluate(() => {
      const img = document.querySelector('.ph .ph-face img');
      return img ? img.getAttribute('src') : null;
    });
    if (shown) ok('the new photo is in the circle without a reload'); else bad('the circle has no photo after the upload');

    // 4. Tap it: the viewer opens; Escape puts it away.
    await page.click('.ph .ph-face');
    await page.waitForTimeout(500);
    const open = await page.evaluate(() => {
      const v = document.querySelector('.pv[role="dialog"]');
      return v ? { img: !!v.querySelector('.pv-img'), change: !!v.querySelector('.pv-change') } : null;
    });
    if (open && open.img) ok('tapping the face opens it full size'); else bad('tapping the face did not open the viewer');
    if (open && open.change) ok('the viewer offers "Change photo"'); else bad('no "Change photo" in the viewer');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(700);
    if (await page.$('.pv')) bad('Escape left the viewer open'); else ok('Escape puts it away');

    // 5. Not an image: refused in words, nothing sent.
    await page.request.get(`${site.base}/__profile/photo/0`).catch(() => null);
    const before = (await (await page.request.get(`${site.base}/__profile/last-upload`)).json()).data;
    await page.setInputFiles('#photoInput', { name: 'photo.heic', mimeType: 'image/heic', buffer: Buffer.from('not an image') });
    await page.waitForTimeout(1200);
    const toast = await page.evaluate(() => Array.from(document.querySelectorAll('.toast')).map((t) => t.textContent).join(' | '));
    const after = (await (await page.request.get(`${site.base}/__profile/last-upload`)).json()).data;
    if (/could not be opened/i.test(toast)) ok('an unreadable file is refused in words'); else bad(`no message for an unreadable file (toasts: "${toast}")`);
    if (JSON.stringify(after) === JSON.stringify(before)) ok('and nothing is sent'); else bad('an unreadable file was sent anyway');

    if (errors.length) bad(`page errors: ${errors.join(' | ')}`);
    await ctx.close();
  }
  await browser.close();
  console.log(problems ? `\n${problems} problem(s).` : '\nAll good.');
  process.exit(problems ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
