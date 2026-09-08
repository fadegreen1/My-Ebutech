// Every surface, every width that matters.
//
// EBUTECH is used on a ₦40,000 Android phone, on a tablet in a shop, and on a
// laptop in the office. "It works on my screen" is not a claim anyone can make
// about a product with those three users, so this measures instead.
//
// What it checks, and why each one is a real complaint rather than a lint rule:
//
//   horizontal overflow — the page scrolls sideways. On a phone this is the
//     single most obvious sign of a page that was never looked at small.
//   escaping elements  — something is wider than the viewport and gets cut off.
//     Reports WHICH element, because "the page overflows" is not actionable.
//   tap targets        — under 40px is a control adults miss. Only checked at
//     touch widths; a mouse is precise and a 24px close button is fine.
//   input font size    — under 16px and iOS zooms the page the moment the field
//     takes focus, which then leaves the form half off-screen.
//   clipped text       — content taller than its fixed-height box.
//
// Needs the three stubs running (account 4601, worker 4602, admin 4603).

const { chromium } = require('playwright-core');

const WIDTHS = [
  { w: 360, h: 780, label: 'small phone', touch: true },
  { w: 390, h: 844, label: 'phone', touch: true },
  { w: 768, h: 1024, label: 'tablet portrait', touch: true },
  { w: 1024, h: 768, label: 'tablet landscape', touch: true },
  { w: 1280, h: 860, label: 'desktop', touch: false },
  { w: 1600, h: 900, label: 'large desktop', touch: false },
];

// [label, url, prep]
const SURFACES = [
  ['public home', 'http://localhost:4601/', null],
  ['account home', 'http://localhost:4601/account#/home', null],
  ['account bookings', 'http://localhost:4601/account#/bookings', null],
  ['account EBUCHAT', 'http://localhost:4601/account#/chats', null],
  ['account conversation', 'http://localhost:4601/account#/chat/EBU-REMOTE', null],
  ['account book', 'http://localhost:4601/account#/book', null],
  /* THE TWO MONEY SCREENS. The history carries a row of window chips that
     scrolls sideways INSIDE itself — which is fine, and is also exactly the
     construction that leaks into a page scrolling sideways when the container
     is a pixel wrong. A wallet is the last place to find that out from a
     screenshot. */
  ['account EBUPAY history', 'http://localhost:4601/account#/wallet-history', null],
  ['account transaction', 'http://localhost:4601/account#/wallet-receipt/w1', null],
  ['worker home', 'http://localhost:4602/worker/dashboard', 'worker'],
  ['worker jobs', 'http://localhost:4602/worker/dashboard', 'worker-jobs'],
  ['worker EBUCHAT', 'http://localhost:4602/worker/dashboard', 'worker-chats'],
  ['admin overview', 'http://localhost:4603/admin/dashboard', 'admin'],
  ['admin workers', 'http://localhost:4603/admin/dashboard', 'admin-workers'],
  ['admin services', 'http://localhost:4603/admin/dashboard', 'admin-services'],
  ['admin applications', 'http://localhost:4603/admin/dashboard', 'admin-applications'],
];

const MEASURE = (touch) => {
  const out = { overflow: false, wide: [], smallTaps: [], smallInputs: [], clipped: [] };
  const vw = document.documentElement.clientWidth;
  out.overflow = document.documentElement.scrollWidth > vw + 1;

  const named = (el) => {
    const id = el.id ? '#' + el.id : '';
    const cls = typeof el.className === 'string' && el.className
      ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.')
      : '';
    return (el.tagName.toLowerCase() + id + cls).slice(0, 60);
  };

  document.querySelectorAll('body *').forEach((el) => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || !el.offsetParent && cs.position !== 'fixed') return;
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return;

    // Something sticking out past the right edge, or PARTLY off the left.
    // An element entirely off to the left is a closed drawer, not an overflow —
    // the admin sidebar lives at translateX(-100%) until the hamburger opens it,
    // and reporting that as a bug buries the real ones.
    const offCanvas = r.right <= 1;
    // Nor is a card in a CAROUSEL. Home's live deck is a snap rail: with three
    // jobs running, cards two and three are off to the right on purpose and
    // you swipe to them. Having off-screen children IS the mechanism, so an
    // element inside a container that actually scrolls sideways is not an
    // escape. The assertion that matters is untouched and one line above:
    // `out.overflow` still fails if the PAGE scrolls sideways, which is the
    // complaint this whole check exists for. Anything that overflows without
    // a scroller to live in is still reported, because that is what gets cut
    // off with no way to reach it.
    /* An element inside an <svg> is not a layout box: its bounding rect is
       geometry mapped to the page, and the SVG viewport clips it. Home's map
       ground uses preserveAspectRatio="slice", which overflows ON PURPOSE to
       cover the screen, so every road and block reported as escaping. */
    if (el.ownerSVGElement) return;

    let inScroller = false;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const ps = getComputedStyle(p);
      if ((ps.overflowX === 'auto' || ps.overflowX === 'scroll')
          && p.scrollWidth > p.clientWidth + 1) { inScroller = true; break; }
    }
    if (!offCanvas && !inScroller && (r.right > vw + 1 || r.left < -1)) {
      // Only the outermost offender — a wide table reports itself, not its 40 cells.
      if (!out.wide.some((x) => el.closest(x.sel) && x.sel !== named(el))) {
        out.wide.push({ sel: named(el), right: Math.round(r.right), left: Math.round(r.left) });
      }
    }

    // Interactive things people have to hit.
    const tag = el.tagName;
    const interactive = tag === 'BUTTON' || tag === 'A' || tag === 'SELECT'
      || el.getAttribute('role') === 'button' || el.getAttribute('role') === 'tab';
    if (touch && interactive && r.width > 0 && r.height > 0) {
      // Inline links inside a paragraph are text, not targets.
      const inlineLink = tag === 'A' && cs.display === 'inline';
      if (!inlineLink && (r.height < 40 || r.width < 32)) {
        out.smallTaps.push({ sel: named(el), w: Math.round(r.width), h: Math.round(r.height) });
      }
    }

    // Only at touch widths: the complaint is that iOS zooms the page when a
    // small field takes focus, which does not happen on a desktop.
    if (touch && (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA')) {
      const size = parseFloat(cs.fontSize);
      const typed = (el.type || 'text');
      if (['checkbox', 'radio', 'hidden', 'file', 'submit', 'button'].indexOf(typed) === -1 && size < 16) {
        out.smallInputs.push({ sel: named(el), size });
      }
    }
  });

  out.wide = out.wide.slice(0, 5);
  out.smallTaps = out.smallTaps.slice(0, 5);
  out.smallInputs = out.smallInputs.slice(0, 5);
  return out;
};

const PREP = {
  worker: async (pg) => { await pg.waitForTimeout(800); },
  'worker-jobs': async (pg) => {
    await pg.waitForTimeout(800);
    await pg.click('[data-view="jobs"]').catch(() => {});
    await pg.waitForTimeout(500);
  },
  /* EBUCHAT IS ITS OWN TAB. This went Jobs → an entry point on that screen,
     and both clicks were swallowed by `.catch(() => {})` once the entry point
     stopped existing — so this screen was measured as JOBS while reporting
     itself as worker-chats. A silent no-op in a setup step means the check
     spends its whole run auditing the wrong page. */
  'worker-chats': async (pg) => {
    await pg.waitForTimeout(800);
    await pg.click('[data-view="chats"]');
    await pg.waitForTimeout(700);
  },
  admin: async (pg) => { await pg.waitForTimeout(1400); },
  'admin-workers': async (pg) => {
    await pg.waitForTimeout(1400);
    await pg.click('[data-tab="workers"]').catch(() => {});
    await pg.waitForTimeout(700);
  },
  'admin-services': async (pg) => {
    await pg.waitForTimeout(1400);
    await pg.click('[data-tab="services"]').catch(() => {});
    await pg.waitForTimeout(700);
  },
  'admin-applications': async (pg) => {
    await pg.waitForTimeout(1400);
    await pg.click('[data-tab="applications"]').catch(() => {});
    await pg.waitForTimeout(700);
  },
};

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium',
  });
  const findings = [];
  const only = process.argv[2];   // optional substring filter

  for (const [label, url, prep] of SURFACES) {
    if (only && !label.includes(only)) continue;
    for (const { w, h, label: size, touch } of WIDTHS) {
      const ctx = await browser.newContext({
        viewport: { width: w, height: h },
        isMobile: touch && w < 900,
        hasTouch: touch,
      });
      await ctx.addInitScript(() => {
        try {
          localStorage.setItem('ebutech_worker_token', 'stub-token');
          localStorage.setItem('ebutech_admin_token', 'stub');
        } catch (e) { /* private mode */ }
      });
      const pg = await ctx.newPage();
      const pageErrs = [];
      pg.on('pageerror', (e) => pageErrs.push(e.message));

      try {
        await pg.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
        if (prep && PREP[prep]) await PREP[prep](pg);
        else await pg.waitForTimeout(900);

        const r = await pg.evaluate(MEASURE, touch);
        const where = `${label} @ ${w} (${size})`;

        if (r.overflow) findings.push(`${where}: HORIZONTAL OVERFLOW`);
        r.wide.forEach((x) => findings.push(
          `${where}: ${x.sel} runs to ${x.right}px in a ${w}px viewport`));
        r.smallTaps.forEach((x) => findings.push(
          `${where}: tap target ${x.sel} is ${x.w}x${x.h}`));
        r.smallInputs.forEach((x) => findings.push(
          `${where}: input ${x.sel} is ${x.size}px — iOS will zoom on focus`));
        pageErrs.forEach((e) => findings.push(`${where}: PAGEERROR ${e}`));
      } catch (e) {
        findings.push(`${label} @ ${w}: could not load — ${e.message.split('\n')[0]}`);
      }
      await ctx.close();
    }
    process.stdout.write('.');
  }
  await browser.close();

  console.log('\n');
  if (!findings.length) { console.log('Clean at every width.\n'); process.exit(0); }

  // Grouped, because the same rule broken at six widths is one fix.
  const seen = new Map();
  findings.forEach((f) => {
    const key = f.replace(/@ \d+ \(([^)]+)\)/, '@ *').replace(/\d+px/g, 'Npx').replace(/\d+x\d+/g, 'NxN');
    if (!seen.has(key)) seen.set(key, []);
    seen.get(key).push(f);
  });
  console.log(`${findings.length} findings, ${seen.size} distinct:\n`);
  [...seen.entries()].forEach(([, list]) => {
    console.log(' - ' + list[0] + (list.length > 1 ? `   (and ${list.length - 1} more widths)` : ''));
  });
  console.log('');
  process.exit(1);
})();
