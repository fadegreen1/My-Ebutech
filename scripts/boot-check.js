// Boots every public page whose JS I edited, in a real browser, and fails on
// any uncaught error. This is the check that would have caught the admin panel
// bug — `node --check` cannot, because a deleted-but-still-referenced variable
// is valid syntax.
const express = require('express');
const path = require('path');
const { chromium } = require('playwright-core');
const ROOT = require('path').resolve(__dirname, '..');

const app = express();
app.use(express.json());
app.set('view engine', 'ejs');
app.set('views', path.join(ROOT, 'views'));
app.use(express.static(path.join(ROOT, 'public')));

const ok = (data, extra) => Object.assign({ status: 'success', data }, extra || {});
const CAT = '507f1f77bcf86cd799439011';
app.get('/api/services/tree', (q, r) => r.json(ok([
  { _id: CAT, name: 'Web Development', segments: [], deliveryMode: 'remote', isRemote: true,
    services: [{ _id: 's1', name: 'Website build', isRemote: true }],
    groups: [{ _id: CAT, name: 'General Services', services: [{ _id: 's1', name: 'Website build' }] }] },
])));
app.get('/api/services/active-states', (q, r) => r.json(ok({ active: ['Imo'], all: ['Imo', 'Lagos'] })));
app.get('/api/professions', (q, r) => r.json(ok([
  { _id: 'p1', name: 'Frontend Developer' }, { _id: 'p2', name: 'Electrical Engineer' },
])));
app.get('/api/testimonials', (q, r) => r.json(ok([])));
app.get('/api/site-content', (q, r) => r.json(ok({})));
app.all(/^\/api\/.*/, (q, r) => r.json(ok([], { total: 0 })));

/* This harness builds its OWN express app, so it does NOT get app.js's
   res.locals middleware. Anything the shared partials read has to be supplied
   here or every page 500s on a ReferenceError — which is what happened when the
   footer's scroll banner started choosing its destination from `LINKS`. Take
   the real object rather than a literal, so a link added to siteConfig is
   covered here without anybody remembering to come back. */
const siteConfig = require(path.join(ROOT, 'utils', 'siteConfig'));
const render = (view, locals) => (q, r) => r.render(view, Object.assign({
  title: 'T', desc: 'D', active: '', mode: 'personal', segment: 'general',
  LINKS: siteConfig.LINKS,
  currentPath: q.path,
  siteOrigin: 'https://example.test',
  socialProfiles: siteConfig.SOCIAL_PROFILES,
  isClientAuthed: false,
  clientName: '',
  heroVer: '1',
}, locals || {}));
app.get('/book-a-service', render('pages/book-a-service'));
app.get('/apply', render('pages/apply'));
app.get('/track', render('pages/track'));
app.get('/', render('pages/home'));

const PAGES = ['/', '/book-a-service', '/apply', '/track'];

const srv = app.listen(4604, async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium' });
  const problems = [];
  for (const p of PAGES) {
    const pg = await b.newPage({ viewport: { width: 420, height: 900 } });
    const errs = [];
    pg.on('pageerror', e => errs.push(e.message));
    pg.on('console', m => {
      const t = m.text();
      // unpkg (icons) and fonts are blocked by this sandbox's proxy.
      if (m.type() === 'error' && !/ERR_TUNNEL|unpkg|fonts\.|favicon/.test(t)) errs.push(t);
    });
    try {
      await pg.goto('http://localhost:4604' + p, { waitUntil: 'networkidle', timeout: 20000 });
      await pg.waitForTimeout(900);
    } catch (e) { errs.push('navigation: ' + e.message); }
    console.log((errs.length ? '  FAIL  ' : '  ok    ') + p);
    errs.forEach(e => { console.log('          ' + e); problems.push(p + ': ' + e); });
    await pg.close();
  }
  await b.close(); srv.close();
  console.log(problems.length ? `\n${problems.length} page error(s)\n` : '\nAll pages boot clean.\n');
  process.exit(problems.length ? 1 : 0);
});
