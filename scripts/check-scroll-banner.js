/**
 * check-scroll-banner.js — the "Book a Service" pill that slides in on
 * scroll stays off the pages people read.
 *
 * The owner asked for it off the legal pages, Payment Safety and the Help
 * Center: someone reading the terms is not looking to book, and the pill
 * slid over the text. footer.ejs leaves it out for those `active` keys; the
 * pages people browse keep it.
 *
 * Renders the real templates (no server). Run: node scripts/check-scroll-banner.js
 */
const ejs = require('ejs');
const path = require('path');
const sc = require('../utils/siteConfig');

const ROOT = path.resolve(__dirname, '..');
let problems = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { problems += 1; console.log(`  FAIL  ${m}`); };
const base = { desc: '', mode: 'personal', LINKS: sc.LINKS, siteOrigin: 'https://example.test', currentPath: '/', shareTags: () => '',
  socialProfiles: [], heroVer: '', inApp: false, isClientAuthed: false, shareImage: '/x.jpg' };
const render = (view, active) => ejs.renderFile(path.join(ROOT, 'views/pages', view + '.ejs'), Object.assign({ title: active, active }, base));

(async () => {
  for (const k of ['terms', 'privacy', 'payment-safety', 'refund-policy', 'community-standards', 'worker-agreement']) {
    const h = await render(k, k);
    if (!/id="scrollBanner"/.test(h)) ok(`/${k} has no Book a Service pill`);
    else bad(`/${k} still draws the Book a Service pill`);
  }
  // The Help Center needs its own data to render; its key is checked off the footer.
  const foot = require('fs').readFileSync(path.join(ROOT, 'views/partials/footer.ejs'), 'utf8');
  if (/_bannerOff = \[[^\]]*'support'/.test(foot)) ok('/support (the Help Center) is on the list');
  else bad('/support is not on the list');
  for (const k of ['about', 'residential']) {
    const h = await render(k, k);
    if (/id="scrollBanner"/.test(h)) ok(`/${k} keeps the pill`);
    else bad(`/${k} lost the pill`);
  }
  console.log(problems ? `\n${problems} problem(s).` : '\nAll good.');
  process.exit(problems ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
