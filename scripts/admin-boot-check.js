const { chromium } = require('playwright-core');

/* ── Every icon name has a drawing behind it ───────────────────────────────
   The icons are inline now rather than fetched from a CDN, which means a name
   with no entry in ICON_PATHS renders as NOTHING — an empty button, not a
   broken-image glyph. That is harder to notice, so it is checked statically.
   It has already happened once: an inventory grep for [a-z-]+ silently skipped
   the digit in "trash-2" and the catalogue's delete button came out blank. */
function checkIconNames() {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin-dashboard.js'), 'utf8');

  const mapBlock = src.slice(src.indexOf('const ICON_PATHS'), src.indexOf('function icon('));
  const defined = new Set([...mapBlock.matchAll(/'([a-z0-9-]+)':/g)].map((m) => m[1]));

  const used = new Set([...src.matchAll(/\bicon\(\s*'([a-z0-9-]+)'/g)].map((m) => m[1]));
  const missing = [...used].filter((n) => !defined.has(n));
  const unused = [...defined].filter((n) => !used.has(n));

  const out = [];
  if (missing.length) out.push('icon() called with names that draw nothing: ' + missing.join(', '));
  if (unused.length) out.push('ICON_PATHS entries nothing uses: ' + unused.join(', '));
  return out;
}

const HERE = require('os').tmpdir();
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium' });
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(() => { try { localStorage.setItem('ebutech_admin_token', 'stub'); } catch (e) {} });
  const pg = await ctx.newPage();
  const errs = [];
  pg.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  // The Lucide icons come from unpkg, which this sandbox's proxy blocks. Not a
  // bug in the page — filter it so real errors are not buried.
  pg.on('response', r => {
    if (r.status() >= 400) errs.push('HTTP ' + r.status() + ' ' + r.url());
  });
  pg.on('requestfailed', r => {
    const why = (r.failure() || {}).errorText || '';
    if (!/ERR_TUNNEL|unpkg/.test(r.url() + why)) errs.push('REQUEST FAILED ' + r.url() + ' ' + why);
  });
  pg.on('console', m => {
    const t = m.text();
    if (m.type() === 'error' && !/ERR_TUNNEL|unpkg/.test(t)) errs.push('CONSOLE: ' + t);
  });

  await pg.goto('http://localhost:4603/admin/dashboard', { waitUntil: 'networkidle' });
  await pg.waitForTimeout(1500);

  const st = await pg.evaluate(() => ({
    loadingVisible: (document.getElementById('loadingScreen') || {}).style?.display !== 'none',
    dashVisible: (document.getElementById('adminWrap') || {}).style?.display === 'flex',
    url: location.pathname,
  }));

  if (st.loadingVisible) errs.push('STILL ON "Loading dashboard…" — the script died before boot()');
  if (!st.dashVisible) errs.push('dashboard never became visible');
  if (st.url !== '/admin/dashboard') errs.push('redirected away to ' + st.url);

  // Walk every tab — a broken renderer only shows up when its tab is opened.
  for (const tab of ['overview','requests','workers','applications','reports','testimonials','services','settings']) {
    const el = await pg.$(`[data-tab="${tab}"]`);
    if (!el) { errs.push('missing tab: ' + tab); continue; }
    await el.click();
    await pg.waitForTimeout(450);
  }

  // The two modals I changed must open without throwing.
  await pg.click('[data-tab="services"]');
  await pg.waitForTimeout(500);
  await pg.evaluate(() => window.openCategoryModal && window.openCategoryModal(null));
  await pg.waitForTimeout(300);
  const catOpen = await pg.evaluate(() => document.getElementById('categoryModal')?.classList.contains('open'));
  if (!catOpen) errs.push('category modal did not open');
  const hasProfInput = await pg.locator('#catProfInput').count();
  if (!hasProfInput) errs.push('category modal is missing the professions field');

  // Type a profession and confirm the tag commits.
  await pg.fill('#catProfInput', 'Full Stack Developer');
  await pg.press('#catProfInput', 'Enter');
  await pg.waitForTimeout(200);
  const tagCount = await pg.locator('#catProfList .tag').count();
  if (tagCount !== 1) errs.push('tag input did not commit on Enter (got ' + tagCount + ')');

  await pg.evaluate(() => document.getElementById('categoryModal').classList.remove('open'));
  await pg.click('[data-tab="workers"]');
  await pg.waitForTimeout(500);
  await pg.evaluate(() => document.getElementById('addWorkerBtn')?.click());
  await pg.waitForTimeout(300);
  const profOpts = await pg.evaluate(() =>
    [...document.querySelectorAll('#wProfession option')].map(o => o.textContent.trim()));
  if (!profOpts.includes('Frontend Developer')) {
    errs.push('worker profession select did not load from the API: ' + profOpts.join(', '));
  }

  // The Professions screen, which the Services tab now also owns.
  await pg.click('[data-tab="services"]').catch(() => {});
  // Wait for the panel to actually BE on screen. A hidden tab panel reports
  // every child as 0x0, which makes the blank-icon check below flag all of
  // them — a false alarm that says nothing about the icons.
  await pg.waitForSelector('#tab-services.active', { timeout: 5000 }).catch(() => {});
  await pg.waitForTimeout(900);
  const profRows = await pg.$$eval('#professionsWrap tbody tr', (els) => els.length);
  if (!profRows) errs.push('the Professions screen rendered no rows');
  // Buttons with no glyph in them — the failure mode of inline icons.
  const blankBtns = await pg.$$eval('#tab-services button', (els) => els.filter((b) => {
    if (b.textContent.trim()) return false;                 // it has a label
    if (!b.getBoundingClientRect().width) return false;      // not on screen at all
    const svg = b.querySelector('svg');
    return !svg || svg.getBoundingClientRect().width < 6;
  }).length);
  if (blankBtns) errs.push(blankBtns + ' button(s) on the Services tab have no icon and no label');

  errs.push(...checkIconNames());

  await pg.screenshot({ path: HERE + '/admin-booted.png' });
  await b.close();
  console.log('state:', JSON.stringify(st));
  console.log(errs.length ? 'ISSUES:\n - ' + errs.join('\n - ') : 'NO ISSUES — dashboard boots');
  process.exit(errs.length ? 1 : 0);
})();
