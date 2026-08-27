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
   * while being rendered in exactly ONE place: this detail screen, two taps in.
   * Home showed a beige card with a service name; the bookings list showed a
   * code and a date. The number a client opens the page for was the one thing
   * neither screen carried, and nothing here noticed, because every assertion
   * above was pointed at the detail view.
   *
   * So: Home and the bookings list must show it too. */
  for (const [hash, where] of [['#/home', 'the home screen'], ['#/bookings', 'the bookings list']]) {
    // eslint-disable-next-line no-await-in-loop
    await pg.goto('http://localhost:4601/account' + hash, { waitUntil: 'domcontentloaded' });
    // eslint-disable-next-line no-await-in-loop
    await pg.waitForTimeout(1400);
    // eslint-disable-next-line no-await-in-loop
    const seen = await pg.evaluate(() => {
      const card = document.querySelector('.live');
      const eta = card && card.querySelector('.live-eta');
      const r = eta ? eta.getBoundingClientRect() : null;
      return {
        card: !!card,
        text: eta ? eta.textContent.replace(/\s+/g, ' ').trim() : null,
        // Rendered, not merely present: the failure mode of a hero number is a
        // node with the right text and no size.
        h: r ? Math.round(r.height) : 0,
        // And it must be the biggest thing on the card, or it is not a hero.
        px: eta ? Math.round(parseFloat(getComputedStyle(eta).fontSize)) : 0,
        ticks: card ? card.querySelectorAll('.live-tick').length : 0,
        lit: card ? card.querySelectorAll('.live-tick.is-done, .live-tick.is-now').length : 0,
      };
    });
    if (!seen.card) { note(`${where} shows no live card for a job that is on the way`); continue; }
    if (!seen.text || !/18 min/.test(seen.text)) {
      note(`${where} does not show the ETA — it reads ${JSON.stringify(seen.text)}. `
         + 'The estimate is on the wire; this is the screen it has to reach.');
    }
    if (seen.h < 20) note(`${where}'s ETA renders ${seen.h}px tall — invisible`);
    if (seen.px < 22) note(`${where}'s ETA is set at ${seen.px}px, which is not a headline`);
    if (!seen.ticks) note(`${where}'s live card draws no progress rail`);
    if (seen.ticks && !seen.lit) note(`${where}'s progress rail shows no progress at all`);
    if (seen.lit >= seen.ticks && seen.ticks) {
      note(`${where}'s progress rail is fully lit on a job that is still on the way`);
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
