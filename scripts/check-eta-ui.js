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

  /* `.tl-note`, not `.tl-eta`. The status timeline was rebuilt as a numbered
     ruled ledger and the live travel line moved UNDER the label rather than
     into the right-hand column — "about 18 min away · set off 09:12" in a
     column of short timestamps wraps to three lines and breaks the ledger.
     Same property, same place on screen, different element. */
  const acct = await pg.evaluate(() => {
    /* THE RING IS THE SCREEN while somebody is on the way (as in the app),
       and the estimate rides under its status line. Same property: the
       figure is on the screen the client opens, once, and legible. */
    const ringEta = document.querySelector('.rd .rd-eta');
    if (document.querySelector('.rd')) {
      return {
        eta: ringEta ? ringEta.textContent.trim() : null,
        onCurrentStep: !!ringEta,
        currentLabel: ((document.querySelector('.rd-status') || {}).textContent || '').trim(),
        count: document.querySelectorAll('.rd-eta').length,
        w: ringEta ? Math.round(ringEta.getBoundingClientRect().width) : 0,
      };
    }
    const now = document.querySelector('.tl-row.is-now');
    const eta = now ? now.querySelector('.tl-note') : null;
    return {
      eta: eta ? eta.textContent.trim() : null,
      // It must hang on the CURRENT step. On a finished job "about 6 km away"
      // is a fossil, and on a future step it is a promise.
      onCurrentStep: !!eta,
      currentLabel: now ? now.querySelector('.tl-label').textContent.trim() : '',
      count: document.querySelectorAll('.tl-note').length,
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
    /* Home is a FEED now, not a map with a bottom sheet. The most urgent job
       is one `.lv` hero and the rest are `.lrow` rows — there is no `.jc`
       rail and no `.sh-pad` sheet, because the map and the sideways swipe
       both went. The claims are unchanged: the ETA reaches the screen, it is
       a headline, and the progress rail is drawn. */
    const hero = document.querySelector('.lv');
    const card = hero && /on the way/i.test(hero.textContent || '') ? hero : null;
    /* NOT THE HERO: MOST URGENT FIRST, the app's order, so a job on the way is
       a row whenever another job is at the door. The minutes ride on that
       row's second line then; the claim is that they reach Home at all. */
    if (!card) {
      const row = [...document.querySelectorAll('.lrow')].find((r) => /on the way/i.test(r.textContent || ''));
      const m = row ? row.querySelector('.lrow-m') : null;
      return {
        cards: document.querySelectorAll('.lv, .lrow').length,
        card: false, row: !!row, rowEta: m ? m.textContent.trim() : null,
        rowW: m ? Math.round(m.getBoundingClientRect().width) : 0,
      };
    }

    const fig = card.querySelector('.lv-fig');
    const unit = card.querySelector('.lv-unit');
    /* THE CLASS IS THE STATE; the colour is presentation.
     *
     * This used to fall back to sniffing for `rgba(255,255,255,0.1…)` — "an
     * unlit tick is the faint white track, anything else is progress". That
     * hardcodes one palette's exact string, and the moment the account moved
     * to the Swiss neutrals (`rgba(237,237,240,0.13)`) the fallback matched
     * nothing, every tick counted as lit, and the check reported a rail that
     * was drawing three of seven perfectly correctly.
     *
     * So the state is read from the class, and what is VERIFIED about the
     * colour is the only thing a reader actually needs: that lit and unlit do
     * not look the same. Which palette they use is not this check's business. */
    const ticks = [...card.querySelectorAll('.tk')];
    const lit = ticks.filter((t) => t.classList.contains('on') || t.classList.contains('now')).length;
    const onBg = ticks.filter((t) => t.classList.contains('on') || t.classList.contains('now'))
      .map((t) => getComputedStyle(t).backgroundColor)[0] || '';
    const offBg = ticks.filter((t) => !t.classList.contains('on') && !t.classList.contains('now'))
      .map((t) => getComputedStyle(t).backgroundColor)[0] || '';
    const r = fig ? fig.getBoundingClientRect() : null;
    return {
      cards: document.querySelectorAll('.lv, .lrow').length,
      card: true,
      fig: fig ? fig.textContent.trim() : null,
      unit: unit ? unit.textContent.trim() : null,
      h: r ? Math.round(r.height) : 0,
      px: fig ? Math.round(parseFloat(getComputedStyle(fig).fontSize)) : 0,
      ticks: ticks.length,
      lit,
      onBg,
      offBg,
      sameColour: !!(onBg && offBg && onBg === offBg),
    };
  });

  if (!home.card && home.row) {
    if (!/18 min away/.test(home.rowEta || '')) {
      note(`the job on the way is a row on Home and its line reads ${JSON.stringify(home.rowEta)}, `
        + 'expected the 18 min estimate. The estimate is on the wire; this is the screen it has to reach.');
    }
    if (home.rowW < 40) note(`the row's ETA renders ${home.rowW}px wide — invisible`);
  } else if (!home.card) {
    note(`the home screen shows no live card for the job that is on the way `
       + `(${home.cards} live card(s) rendered)`);
  } else {
    /* "min" beside the figure since the live-card redesign; the distance
       ("6.2 km away") is the line under it. */
    if (home.fig !== '18' || !/^min\b/i.test(home.unit || '')) {
      note(`the home screen's ETA reads ${JSON.stringify(home.fig)} + `
         + `${JSON.stringify(home.unit)}, expected "18" + "min". `
         + 'The estimate is on the wire; this is the screen it has to reach.');
    }
    if (home.h < 20) note(`the home screen's ETA renders ${home.h}px tall — invisible`);
    if (home.px < 22) note(`the home screen's ETA is set at ${home.px}px, which is not a headline`);
    if (!home.ticks) note("the home screen's card draws no progress rail");
    else if (!home.lit) note("the home screen's progress rail shows no progress at all");
    else if (home.lit >= home.ticks) {
      note("the home screen's progress rail is fully lit on a job that is still on the way");
    }
    if (home.sameColour) {
      note(`the home screen's rail draws lit and unlit steps in the same colour `
         + `(${home.onBg}) — the progress it claims to show is invisible`);
    }
  }

  /* EVERY live job, not the first one.
     Home rendered `liveCard(active[0])` and a client with three jobs running
     saw one. The stub serves three on purpose; if this ever reads 1 again, the
     deck has been collapsed back to a single card. */
  const wired = await getJson(4601, '/api/client/bookings');
  /* TWO COUNTS, because the two screens mean different things by "live" — and
     conflating them is what this check did until a fixture with a bill on it
     arrived and reported Home as broken for behaving exactly as designed.
       · BOOKINGS marks a row live for anything still open, `awaiting_payment`
         included: the job is not finished with you until it is paid.
       · HOME shows only work that is HAPPENING — somebody travelling, at your
         door, or working. A job waiting to be picked up, and a bill waiting to
         be paid, are real but nothing is happening on them, and nine of those
         turn Home into a queue. A bill has its own block on Home anyway.
     Compare each screen against its own definition or the check is asserting
     that one of them should be the other. */
  const ACTIVE = ['requested', 'assigned', 'en_route', 'arrived', 'in_progress',
                  'completed', 'awaiting_payment'];
  const UNDERWAY = ['en_route', 'arrived', 'in_progress'];
  const liveOnWire = (wired.data || []).filter((b) => ACTIVE.includes(b.stage)).length;
  const underwayOnWire = (wired.data || []).filter((b) => UNDERWAY.includes(b.stage)).length;
  if (underwayOnWire < 2) {
    note(`the fixture only has ${underwayOnWire} booking(s) underway — it cannot prove that `
       + 'Home shows more than one, which is the bug this exists to catch');
  } else if (home.cards !== underwayOnWire) {
    note(`${underwayOnWire} bookings are underway but Home drew ${home.cards} live card(s) `
       + '— a client with several jobs running can only see some of them');
  }

  // The stage knob is sticky; put it back before the list reads the stub.
  await pg.goto('http://localhost:4601/__stage/reset', { waitUntil: 'domcontentloaded' });

  /* BOOKINGS — the list, deliberately NOT a second copy of Home's hero. */
  await pg.goto('http://localhost:4601/account#/bookings', { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1500);
  const list = await pg.evaluate(() => {
    /* The redesigned list (NEW-66): one `.bkc` card per active booking, the
       minutes in `.bkc-fig`; a booking where nothing is moving is `.is-still`. */
    const cards = [...document.querySelectorAll('.bkc')];
    // Every card on the Active list is a live booking; `is-still` only stops its motion.
    const live = cards.length;
    const card = cards.find((c) => /on the way/i.test(c.textContent || ''));
    if (!card) return { cards: cards.length, live, card: false };
    const eta = card.querySelector('.bkc-fig');
    const r = eta ? eta.getBoundingClientRect() : null;
    return {
      cards: cards.length,
      live,
      card: true,
      // Home owns the hero; this screen must not draw a second copy of it.
      hero: !!document.querySelector('.sheet') || !!document.querySelector('.jc'),
      eta: eta ? eta.textContent.replace(/\s+/g, ' ').trim() : null,
      h: r ? Math.round(r.height) : 0,
    };
  });

  if (!list.card) {
    note(`the bookings list shows no card for the job that is on the way `
       + `(${list.cards} card(s), ${list.live} marked live)`);
  } else {
    if (!/18 min/.test(list.eta || '')) {
      note(`the bookings list's ETA reads ${JSON.stringify(list.eta)}, expected "18 min away"`);
    }
    if (list.h < 10) note(`the bookings list's ETA renders ${list.h}px tall — invisible`);
    /* AND IT MUST NOT REPEAT HOME'S HERO. The two screens led with the same
       card and the repetition was the first thing called out about the
       redesign. Home owns the hero; this screen owns the list. */
    if (list.hero) {
      note('the bookings list renders Home\'s hero live card as well as the list — '
         + 'the two screens read as the same screen twice');
    }
    if (list.live !== liveOnWire) {
      note(`${liveOnWire} bookings are live on the wire but the list marked ${list.live} as live`);
    }
  }

  /* ── EVERY LIVE JOB HAS TO BE REACHABLE FROM HOME ───────────────────────
   *
   * This used to check a swipeable deck: a rail of cards with dots and an
   * "n of m" counter. That whole mechanism is gone. A rail hides its own
   * length — with three jobs running, two were behind a horizontal gesture
   * nothing announced — so Home now shows the most urgent job as a full hero,
   * the next few as rows, and a link to Bookings for anything past that.
   *
   * The PROPERTY the deck check existed to protect is unchanged and is what
   * is asserted here: a client with several jobs running can reach all of
   * them from this screen. Only the mechanism moved, so only the selectors
   * did. Nothing may be behind a gesture, and nothing may be simply absent.
   */
  if (underwayOnWire > 1) {
    await pg.goto('http://localhost:4601/account#/home', { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1500);
    const reach = await pg.evaluate(() => {
      const hero = document.querySelector('.lv');
      const rows = [...document.querySelectorAll('.lrow')];
      const more = document.querySelector('.more');
      const codes = new Set();
      if (hero) {
        const c = hero.querySelector('[data-booking]');
        if (c) codes.add(c.getAttribute('data-booking'));
      }
      rows.forEach((r) => codes.add(r.getAttribute('data-booking')));
      return {
        hero: !!hero,
        rows: rows.length,
        more: !!more,
        reachable: [...codes].filter(Boolean).length,
        /* Nothing on this screen may scroll sideways. That is the failure the
           rail was: content off the right edge with no affordance saying so. */
        sideways: [...document.querySelectorAll('#view *')].some((el) => {
          const cs = getComputedStyle(el);
          return /auto|scroll/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 1;
        }),
      };
    });

    if (!reach.hero) {
      note('several jobs are live but Home draws no hero — the most urgent one is not led with');
    }
    /* Reachable = the hero plus the rows, or a link to Bookings for the rest.
       Either is fine; silently dropping a job is not. */
    if (reach.reachable < underwayOnWire && !reach.more) {
      note(`${underwayOnWire} jobs are underway but Home reaches ${reach.reachable} of them `
         + 'and offers no link to Bookings — the rest cannot be got to');
    }
    if (reach.sideways) {
      note('something on Home scrolls sideways — content past the right edge with '
         + 'nothing announcing it is the exact failure the swipe rail was');
    }
  }

  await noCoords(pg, 'client account list');

  /* ── The booking form's opt-in ── */
  /* Pick an ON-SITE service, or the address question (and the toggle with
     it) is correctly absent: a remote job has no doorstep. The booking is a
     flow (NEW-58/59): services on the category screen, then Describe, then
     Where, which is where the opt-in lives. */
  await pg.goto('http://localhost:4601/account#/category/cat-elec', { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1500);
  await pg.locator('[data-pick]').first().click().catch(() => {});
  await pg.click('[data-basket-go]').catch(() => {});
  await pg.waitForTimeout(600);
  await pg.fill('#bkMessage', 'Two sockets in the kitchen are dead.').catch(() => {});
  await pg.click('.bf-go').catch(() => {});
  await pg.waitForTimeout(800);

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
  await pg.goto('http://localhost:4602/worker/dashboard#/job/j-onsite', { waitUntil: 'domcontentloaded' });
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
  await pg.goto('http://localhost:4602/worker/dashboard#/job/j-onsite', { waitUntil: 'domcontentloaded' });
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
