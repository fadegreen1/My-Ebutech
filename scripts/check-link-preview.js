#!/usr/bin/env node
/**
 * check-link-preview.js — every page somebody can share shows the EBUTECH card.
 *
 * Pages outside the marketing shell (sign-in, the account, the worker and
 * admin portals) carried no Open Graph tags, so a link pasted into WhatsApp,
 * X or Slack previewed as a bare favicon. Every page now prints the same block
 * from siteConfig.shareTags. This starts the REAL app on a spare port, fetches
 * each page and requires exactly one og:image, the shared card, and a large
 * Twitter card. A redirect is followed to where it lands, which is what a
 * crawler does.
 *
 * It also caught /support answering 301 to /contact: an old redirect,
 * registered first, hid the Help Center completely.
 *
 * Run: node scripts/check-link-preview.js   (no database needed)
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
const path = require('path');
const app = require(path.join(__dirname, '..', 'app'));
const { SHARE_IMAGE, SHARE_IMAGE_STORE, LINKS } = require(path.join(__dirname, '..', 'utils', 'siteConfig'));

const PORT = Number(process.env.PREVIEW_PORT || 4690);
const PAGES = ['/home', '/about', '/services', '/contact', LINKS.support, LINKS.shop, '/shop', '/track',
  '/join-workforce', '/terms', '/privacy', '/login', '/create-account', '/forgot-password',
  '/verify-email', '/account', '/worker', '/worker/dashboard', '/admin', '/admin/dashboard',
  '/admin/reset-password', '/this-page-does-not-exist'];

const srv = app.listen(PORT, async () => {
  const bad = [];
  for (const p of PAGES) {
    try {
      const r = await fetch(`http://localhost:${PORT}${p}`);
      const html = await r.text();
      const imgs = [...html.matchAll(/property="og:image" content="([^"]+)"/g)].map((m) => m[1]);
      // EBUTECH STORE has its own card; /shop is its old address and lands there.
      const want = (p === LINKS.shop || p === '/shop') ? SHARE_IMAGE_STORE.path : SHARE_IMAGE.path;
      const ok = imgs.length === 1 && imgs[0].endsWith(want)
        && /name="twitter:card" content="summary_large_image"/.test(html)
        && /property="og:title" content="[^"]+"/.test(html);
      const where = r.url.replace(`http://localhost:${PORT}`, '');
      console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${p}${where !== p ? ` → ${where}` : ''}  (${imgs.length} og:image)`);
      if (!ok) bad.push(p);
    } catch (e) {
      console.log(`  FAIL  ${p}  ${e.message}`);
      bad.push(p);
    }
  }
  srv.close();
  if (bad.length) { console.log(`\n${bad.length} page(s) without the EBUTECH card: ${bad.join(', ')}`); process.exit(1); }
  console.log(`\nAll ${PAGES.length} pages carry their EBUTECH card (${SHARE_IMAGE.path}; the store ${SHARE_IMAGE_STORE.path}).`);
  process.exit(0);
});
