// The ETA on screen, driven in a real browser.
//
// scripts/check-eta.js proves the ARITHMETIC is honest. This proves the
// SCREENS are — a different question, and the one the last several rounds kept
// catching things in: a send button with no icon, a modal using a class the
// stylesheet does not define, a view key that silently replaced another.
//
// What it holds:
//
//   · The tracker, the account detail and the worker portal all show the line.
//   · The line is the SERVER'S words. If a surface starts composing its own
//     from distanceKm, the day one of them turns 6 km into "12 minutes" is the
//     day a client plans around a number nobody measured.
//   · No coordinate is in any API RESPONSE. Not the DOM — the wire. See
//     watchWire() below for why the first version of this check was worthless.
//   · Tapping "I'm on my way" actually sends a position.
//   · The booking form's "I'm at this address now" is OFF by default, and the
//     booking that leaves carries no coordinates until it is on.
//
// Needs the account stub on 4601 and the worker stub on 4602.

const { chromium } = require('playwright-core');
const http = require('http');

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

const reset = (port) => new Promise((res) => {
  const req = http.request({ port, path: '/__reset', method: 'POST' }, (r) => {
    r.resume(); r.on('end', res);
  });
  req.on('error', res);
  req.end();
});
const getJson = (port, path) => new Promise((res) => {
  http.get({ port, path }, (r) => {
    let b = ''; r.on('data', (c) => { b += c; });
    r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { res({}); } });
  }).on('error', () => res({}));
});

/* The stub's job is 6.2 km / 18 min away. These must appear NOWHERE. */
const FORBIDDEN = ['5.4836', '7.0333', '5.5290', '5.529', '7.0180', '7.018'];

(async () => {
  await Promise.all([reset(4601), reset(4602)]);
  const errs = [];
  const note = (m) => errs.push(m);
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium',
  });
  const pageErrs = [];
  const watch = (pg, tag) => pg.on('pageerror', (e) => pageErrs.push(tag + ': ' + e.message));

  /**
   * Watch every API response the page receives.
   *
   * THIS, not the DOM, is the boundary that matters — and finding that out is
   * why this function exists. The first version of this check scanned the
   * rendered HTML only. A deliberately leaking stub, putting the client's
   * coordinates on the job payload, sailed straight through it: the portal
   * simply does not render that field, so nothing appeared on screen.
   *
   * Unrendered is not unsent. A coordinate in the JSON is available to any
   * script on the page, anyone with devtools, and anything between here and
   * the phone. So the responses are read, not the page.
   */
  const watchWire = (pg, where) => {
    pg.on('response', async (res) => {
      const url = res.url();
      if (url.indexOf('/api/') === -1) return;
      let body = '';
      try { body = await res.text(); } catch (e) { return; }
      for (const n of FORBIDDEN) {
        if (body.indexOf(n) !== -1) {
          note(`${where}: THE COORDINATE ${n} IS IN THE RESPONSE from ${url.replace(/^https?:\/\/[^/]+/, '')} `
             + '— a client can see where the worker is, or a worker can see where the client lives. '
             + 'It does not matter that nothing renders it.');
          return;
        }
      }
    });
  };

  /** And the rendered page too, for anything composed client-side. */
  const noCoords = async (pg, where) => {
    const html = await pg.content();
    for (const n of FORBIDDEN) {
      if (html.indexOf(n) !== -1) {
        note(`${where}: the coordinate ${n} is rendered into the page`);
      }
    }
  };

  /* ══ THE PUBLIC TRACKER ════════════════════════════════════════════════ */
  let ctx = await browser.newContext(PHONE);
  let pg = await ctx.newPage();
  watch(pg, 'track'); watchWire(pg, 'public tracker');
  await pg.goto('http://localhost:4601/track?code=EBU-ROAD01', { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1400);

  const track = await pg.evaluate(() => ({
    live: (document.querySelector('.track-live') || {}).textContent || '',
    eta: (document.querySelector('.track-eta') || {}).textContent || '',
    etaExists: !!document.querySelector('.track-eta'),
  }));
  if (!track.etaExists) note('the tracker does not show the ETA at all while a worker is en route');
  if (!/18 min/.test(track.eta)) note(`the tracker's ETA line reads "${track.eta}", expected the 18 min estimate`);
  // "set off 09:12" beside it. An estimate with no "as of" goes stale silently:
  // half an hour later "about 6 km away" still reads as now.
  if (!/set off/i.test(track.eta)) note(`the tracker shows an estimate with no time it was made: "${track.eta}"`);
  if (!/on the way/i.test(track.live)) note(`the tracker's live line reads "${track.live}"`);
  await noCoords(pg, 'public tracker');

  let of = await pg.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  if (of) note('tracker: HORIZONTAL OVERFLOW at 390px with the ETA line');
  await ctx.close();

  /* ══ THE CLIENT'S ACCOUNT ══════════════════════════════════════════════ */
  ctx = await browser.newContext(PHONE);
  pg = await ctx.newPage();
  watch(pg, 'account'); watchWire(pg, 'client account');
  await pg.goto('http://localhost:4601/account#/booking/EBU-ROAD01', { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1400);

  const acct = await pg.evaluate(() => {
    const eta = document.querySelector('.tl-eta');
    const now = document.querySelector('.tl-row.is-now');
    return {
      eta: eta ? eta.textContent.trim() : null,
      // It must hang on the CURRENT step. On a finished job "about 6 km away"
      // is a fossil, and on a future step it is a promise.
      onCurrentStep: !!(now && now.querySelector('.tl-eta')),
      currentLabel: now ? now.querySelector('.tl-label').textContent.trim() : '',
      count: document.querySelectorAll('.tl-eta').length,
      // The failure mode of a nested inline element: present, but zero-sized.
      w: eta ? Math.round(eta.getBoundingClientRect().width) : 0,
    };
  });
  if (!acct.eta) note('the account booking detail does not show the ETA');
  else {
    if (!/18 min/.test(acct.eta)) note(`the account ETA reads "${acct.eta}"`);
    if (!acct.onCurrentStep) note('the account ETA is not attached to the current step');
    if (!/on the way/i.test(acct.currentLabel)) note(`the ETA hangs on "${acct.currentLabel}"`);
    if (acct.count !== 1) note(`${acct.count} ETA lines on one timeline, expected 1`);
    if (acct.w < 40) note(`the account ETA renders ${acct.w}px wide — invisible`);
  }
  await noCoords(pg, 'client account');

  /* ── The ETA has to be on the screens people actually open ─────────────────
   *
   * The whole estimate existed, was computed, and was on the wire for months
   * while being rendered in exactly ONE place: the detail screen, two taps in.
   * Home showed a beige card with a service name; the bookings list showed a
   * code and a date. The number a client opens the page for was the one thing
   * neither screen carried, and nothing here noticed, because every assertion
   * above was pointed at the detail view.
   *
   * WHAT IS ASSERTED IS THE PROPERTY, NOT THE MARKUP. The first version of this
   * block matched `.live-tick` nodes and read `.live-eta`'s text as one string,
   * so a redesign that kept the ETA and the progress but drew them differently
   * failed it — a check that fails on a rename is a check that gets deleted.
   * Home and the bookings list now use different components on purpose (Home
   * owns the hero cards, Bookings owns the list), so each is asserted against
   * what it actually renders, and both have to satisfy the same three claims:
   * the figure is on screen, it is legible, and the progress is partial. */

  /* HOME — the live deck. */
  await pg.goto('http://localhost:4601/account#/home', { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1500);
  const home = await pg.evaluate(() => {
    const cards = [...document.querySelectorAll('.live')];
    // The card for the job that is on the way, not merely the first card.
    const card = cards.find((c) => /on the way/i.test(c.textContent || ''));
    if (!card) return { cards: cards.length, card: false };
    const fig = card.querySelector('.live-fig');
    const unit = card.querySelector('.live-unit');
    const fill = card.querySelector('.live-rail .tick-fill');
    const r = fig ? fig.getBoundingClientRect() : null;
    return {
      cards: cards.length,
      card: true,
      fig: fig ? fig.textContent.trim() : null,
      unit: unit ? unit.textContent.trim() : null,
      h: r ? Math.round(r.height) : 0,
      px: fig ? Math.round(parseFloat(getComputedStyle(fig).fontSize)) : 0,
      // The rail is one bar filled to a percentage, not a row of ticks. Read
      // the rendered widths rather than the inline style: a fill that is
      // present but zero-width is the failure this is looking for.
      railW: fill ? Math.round(fill.getBoundingClientRect().width) : -1,
      trackW: fill && fill.parentElement
        ? Math.round(fill.parentElement.getBoundingClientRect().width) : -1,
    };
  });

  if (!home.card) {
    note(`the home screen shows no live card for the job that is on the way `
       + `(${home.cards} live card(s) rendered)`);
  } else {
    if (home.fig !== '18' || !/min away/i.test(home.unit || '')) {
      note(`the home screen's ETA reads ${JSON.stringify(home.fig)} + `
         + `${JSON.stringify(home.unit)}, expected "18" + "min away". `
         + 'The estimate is on the wire; this is the screen it has to reach.');
    }
    if (home.h < 20) note(`the home screen's ETA renders ${home.h}px tall — invisible`);
    if (home.px < 22) note(`the home screen's ETA is set at ${home.px}px, which is not a headline`);
    if (home.railW < 0) note("the home screen's live card draws no progress rail");
    else if (home.railW <= 1) note("the home screen's progress rail shows no progress at all");
    else if (home.railW >= home.trackW) {
      note("the home screen's progress rail is fully lit on a job that is still on the way");
    }
  }

  /* EVERY live job, not the first one.
     Home rendered `liveCard(active[0])` and a client with three jobs running
     saw one. The stub serves three on purpose; if this ever reads 1 again, the
     deck has been collapsed back to a single card. */
  const wired = await getJson(4601, '/api/client/bookings');
  const ACTIVE = ['requested', 'assigned', 'en_route', 'arrived', 'in_progress',
                  'completed', 'awaiting_payment'];
  const liveOnWire = (wired.data || []).filter((b) => ACTIVE.includes(b.stage)).length;
  if (liveOnWire < 2) {
    note(`the fixture only has ${liveOnWire} live booking(s) — it cannot prove that Home `
       + 'shows more than one, which is the bug this exists to catch');
  } else if (home.cards !== liveOnWire) {
    note(`${liveOnWire} bookings are live on the wire but Home drew ${home.cards} live card(s) `
       + '— a client with several jobs running can only see some of them');
  }

  /* BOOKINGS — the list, deliberately NOT a second copy of Home's hero. */
  await pg.goto('http://localhost:4601/account#/bookings', { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1500);
  const list = await pg.evaluate(() => {
    const cards = [...document.querySelectorAll('.bcard')];
    const card = cards.find((c) => /on the way/i.test(c.textContent || ''));
    if (!card) return { cards: cards.length, live: cards.filter((c) => c.classList.contains('bcard-live')).length, card: false };
    const n = card.querySelector('.bcard-fig-n');
    const u = card.querySelector('.bcard-fig-u');
    const fill = card.querySelector('.bcard-rail-fill');
    const r = n ? n.getBoundingClientRect() : null;
    return {
      cards: cards.length,
      live: cards.filter((c) => c.classList.contains('bcard-live')).length,
      card: true,
      hero: !!document.querySelector('.live'),
      fig: n ? n.textContent.trim() : null,
      unit: u ? u.textContent.trim() : null,
      h: r ? Math.round(r.height) : 0,
      railW: fill ? Math.round(fill.getBoundingClientRect().width) : -1,
      trackW: fill && fill.parentElement
        ? Math.round(fill.parentElement.getBoundingClientRect().width) : -1,
    };
  });

  if (!list.card) {
    note(`the bookings list shows no card for the job that is on the way `
       + `(${list.cards} card(s), ${list.live} marked live)`);
  } else {
    if (list.fig !== '18' || !/min/i.test(list.unit || '')) {
      note(`the bookings list's ETA reads ${JSON.stringify(list.fig)} + `
         + `${JSON.stringify(list.unit)}, expected "18" + "min"`);
    }
    if (list.h < 12) note(`the bookings list's ETA renders ${list.h}px tall — invisible`);
    if (list.railW < 0) note('the bookings list draws no progress rail on a live job');
    else if (list.railW <= 1) note("the bookings list's progress rail shows no progress at all");
    else if (list.railW >= list.trackW) {
      note("the bookings list's progress rail is fully lit on a job that is still on the way");
    }
    /* AND IT MUST NOT REPEAT HOME'S HERO. The two screens led with the same
       460px card and the repetition was the first thing called out about the
       redesign. Home owns the hero; this screen owns the list. */
    if (list.hero) {
      note('the bookings list renders Home\'s hero live card as well as the list — '
         + 'the two screens read as the same screen twice');
    }
    if (list.live !== liveOnWire) {
      note(`${liveOnWire} bookings are live on the wire but the list marked ${list.live} as live`);
    }
  }

  /* ── The deck has to be swipeable, and it has to say where you are ────────
   *
   * A carousel whose dots do not move is worse than no carousel: the second
   * and third jobs are reachable, but nothing on screen says so or tells you
   * you got there. The dots and the "n of m" are the entire affordance, so
   * they are driven rather than inspected — scroll the rail the way a thumb
   * would and read what the page says afterwards. */
  if (liveOnWire > 1) {
    await pg.goto('http://localhost:4601/account#/home', { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1500);
    const swipe = await pg.evaluate(async () => {
      const rail = document.querySelector('[data-deck-rail]');
      if (!rail) return { rail: false };
      const before = (document.querySelector('[data-deck-count]') || {}).textContent;
      const item = rail.firstElementChild;
      const step = item ? item.getBoundingClientRect().width + 10 : rail.clientWidth;
      rail.scrollLeft = step;                       // to the second card
      await new Promise((r) => setTimeout(r, 400)); // let the rAF handler run
      const dots = [...document.querySelectorAll('[data-deck-dots] .deck-dot')];
      return {
        rail: true,
        before,
        after: (document.querySelector('[data-deck-count]') || {}).textContent,
        onIndex: dots.findIndex((d) => d.classList.contains('on')),
        dots: dots.length,
        // The rail must actually be scrollable, not just styled as if it were.
        scrollable: rail.scrollWidth > rail.clientWidth + 1,
      };
    });

    if (!swipe.rail) {
      note(`${liveOnWire} jobs are live but Home has no deck rail — the extra cards `
         + 'cannot be reached');
    } else {
      if (!swipe.scrollable) {
        note('the live deck does not scroll — the cards past the first are unreachable');
      }
      if (swipe.onIndex !== 1) {
        note(`after swiping to the second card the lit dot is at index ${swipe.onIndex}, `
           + 'expected 1 — the dots do not follow the rail');
      }
      if (swipe.after === swipe.before || !/^2 of /.test(swipe.after || '')) {
        note(`after swiping, the deck counter reads ${JSON.stringify(swipe.after)} `
           + `(was ${JSON.stringify(swipe.before)}), expected "2 of ${liveOnWire}"`);
      }
    }
  }

  await noCoords(pg, 'client account list');

  /* ── The booking form's opt-in ── */
  await pg.goto('http://localhost:4601/account#/book', { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1500);
  // Pick an ON-SITE service, or the address question (and the toggle with it)
  // is correctly absent — a remote job has no doorstep.
  await pg.selectOption('[data-book="category"]', { label: 'Electrical Services' }).catch(() => {});
  await pg.waitForTimeout(600);
  await pg.selectOption('[data-book="service"]', { index: 1 }).catch(() => {});
  await pg.waitForTimeout(600);

  const toggle = await pg.evaluate(() => {
    const el = document.querySelector('[data-action="at-here"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const hint = el.querySelector('.duty-hint');
    return {
      on: el.classList.contains('is-on'),
      checked: el.getAttribute('aria-checked'),
      type: el.getAttribute('type'),
      inForm: !!el.closest('form'),
      label: el.querySelector('.duty-label').textContent.trim(),
      hint: hint.textContent.trim(),
      // The base .duty-hint is one nowrap line with an ellipsis. This copy is
      // a sentence — truncated it says nothing.
      clipped: hint.scrollWidth > hint.clientWidth + 1,
      h: Math.round(r.height),
    };
  });
  if (!toggle) {
    note('the booking form has no "I\'m at this address now" toggle — '
       + 'so a coordinate is either taken without asking, or never taken');
  } else {
    if (toggle.on || toggle.checked !== 'false') {
      note('"I\'m at this address now" DEFAULTS TO ON — a location must be opted into');
    }
    if (toggle.inForm && toggle.type !== 'button') {
      note(`the toggle is a <button type="${toggle.type}"> inside the booking form — `
         + 'tapping it submits a half-filled booking');
    }
    if (toggle.clipped) note(`the toggle's explanation is truncated: "${toggle.hint}"`);
    if (toggle.h < 40) note(`the toggle is ${toggle.h}px tall — under the 40px tap target`);
    if (!/at this address/i.test(toggle.label)) note(`the toggle reads "${toggle.label}"`);
  }

  /* ══ THE WORKER PORTAL ═════════════════════════════════════════════════ */
  ctx = await browser.newContext({
    ...PHONE,
    permissions: ['geolocation'],
    geolocation: { latitude: 5.5290, longitude: 7.0180 },
  });
  await ctx.addInitScript(() => {
    try { localStorage.setItem('ebutech_worker_token', 'stub-token'); } catch (e) {}
  });
  pg = await ctx.newPage();
  watch(pg, 'worker'); watchWire(pg, 'worker portal');
  await pg.goto('http://localhost:4602/worker/dashboard#/jobs', { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1400);

  // Accept the on-site job, then set off.
  const onsite = await pg.$('[data-action="accept"][data-id="j-onsite"]');
  if (!onsite) note('the worker portal has no on-site job to set off on');
  else {
    await onsite.click();
    await pg.waitForTimeout(900);
    await pg.click('[data-action="on-my-way"][data-id="j-onsite"]');
    // The position lookup is bounded at 5s, plus the round trip.
    await pg.waitForTimeout(2500);

    const sent = await getJson(4602, '/__sent-position');
    if (!sent.sent) {
      note('tapping "I\'m on my way" sent NO POSITION — the client gets '
         + '"on the way" and nothing else, which is the whole feature missing');
    }

    const worker = await pg.evaluate(() => {
      const hints = [...document.querySelectorAll('.hint')].map((h) => h.textContent.trim());
      return {
        seeing: hints.filter((h) => /client is seeing/i.test(h))[0] || '',
        hasArrived: !!document.querySelector('[data-action="arrived"]'),
      };
    });
    if (!worker.hasArrived) note('the worker portal did not advance to en route');
    if (!/18 min/.test(worker.seeing)) {
      note(`the worker is not shown what their client is reading (got "${worker.seeing}") — `
         + 'they should not be surprised by a number at the gate');
    }
    await noCoords(pg, 'worker portal');

    of = await pg.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    if (of) note('worker portal: HORIZONTAL OVERFLOW at 390px with the ETA line');
  }

  await pg.screenshot({ path: require('os').tmpdir() + '/eta-worker.png', fullPage: true });
  await ctx.close();

  /* ══ A WORKER WHO SAID NO ══════════════════════════════════════════════ */
  // The permission is denied. The stage MUST still advance — a worker who set
  // off really did set off, and being blocked from working because a GPS did
  // not answer is a far worse failure than a vague tracker.
  await reset(4602);
  ctx = await browser.newContext({ ...PHONE, permissions: [] });
  await ctx.addInitScript(() => {
    try { localStorage.setItem('ebutech_worker_token', 'stub-token'); } catch (e) {}
    // Deny outright rather than hang, so this measures the refusal path.
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition = (ok, fail) => fail({ code: 1 });
    }
  });
  pg = await ctx.newPage();
  watch(pg, 'worker-denied'); watchWire(pg, 'worker portal (no fix)');
  await pg.goto('http://localhost:4602/worker/dashboard#/jobs', { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1400);
  await pg.click('[data-action="accept"][data-id="j-onsite"]').catch(() => {});
  await pg.waitForTimeout(900);
  await pg.click('[data-action="on-my-way"][data-id="j-onsite"]').catch(() => {});
  await pg.waitForTimeout(2000);

  const denied = await pg.evaluate(() => ({
    advanced: !!document.querySelector('[data-action="arrived"]'),
    seeing: ([...document.querySelectorAll('.hint')]
      .map((h) => h.textContent.trim())
      .filter((h) => /client is seeing/i.test(h))[0]) || '',
  }));
  if (!denied.advanced) {
    note('a worker who declined the location permission COULD NOT SET OFF — '
       + 'the estimate is a nicety, the job is not');
  }
  if (/km|min/i.test(denied.seeing)) {
    note(`with no position, the client is being shown a measurement anyway: "${denied.seeing}"`);
  }
  await ctx.close();
  await browser.close();

  if (pageErrs.length) note('page errors: ' + [...new Set(pageErrs)].slice(0, 3).join(' | '));

  console.log(errs.length ? '\nISSUES:\n - ' + errs.join('\n - ') + '\n'
                          : '\nNO ISSUES — the ETA shows honestly and no coordinate reaches a screen\n');
  process.exit(errs.length ? 1 : 0);
})();
