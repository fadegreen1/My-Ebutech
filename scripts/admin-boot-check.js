const { chromium } = require('playwright-core');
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

  await pg.screenshot({ path: HERE + '/admin-booted.png' });
  await b.close();
  console.log('state:', JSON.stringify(st));
  console.log(errs.length ? 'ISSUES:\n - ' + errs.join('\n - ') : 'NO ISSUES — dashboard boots');
})();
