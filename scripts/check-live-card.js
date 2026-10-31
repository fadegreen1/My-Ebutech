/**
 * check-live-card.js — Home's live card shows ONE thing and ONE button per
 * stage (NEW-63, the app's src/components/LiveCard.tsx).
 *
 * The owner approved a card that changes with the job; the old one carried a
 * tag, the booking code, ticks, "Step 4 of 7", Track and a second Book on
 * every stage. This drives the account stub through all six stages with one
 * live booking and asserts what each stage draws, and that the clutter does
 * not come back. Needs the account stub on 4601 (sh scripts/stubs.sh).
 *
 * Run: node scripts/check-live-card.js
 */
const { chromium } = require('playwright');

const ORIGIN = 'http://localhost:4601';
let problems = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { problems += 1; console.log(`  FAIL  ${m}`); };

const STAGES = [
  ['requested', '.lv-radar', 'See who is near', 'the search, rings out of a bead'],
  ['assigned', '.lv-pro', 'View booking', 'the professional, with call and chat'],
  ['en_route', '.lv-fig', 'Track live', 'the minutes, large'],
  ['arrived', '.lv-halo', 'Show arrival code', 'the key bead'],
  ['in_progress', '.lv-timer', null, 'a work timer, and no minutes away'],
  ['awaiting_payment', '.lv-owed', 'Pay now', 'the amount'],
];

(async () => {
  const b = await chromium.launch();
  const pg = await (await b.newContext({ viewport: { width: 390, height: 900 } })).newPage();
  const errs = [];
  pg.on('pageerror', (e) => errs.push(e.message));
  const knob = (u) => pg.evaluate((x) => fetch(x), u);
  await pg.goto(`${ORIGIN}/account#/home`, { waitUntil: 'domcontentloaded' });
  await knob('/__live/1');

  console.log('\n1. Each stage draws its one thing and its one button');
  for (const [stage, sel, label, what] of STAGES) {
    await knob('/__stage/' + stage);
    await pg.reload({ waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1300);
    const r = await pg.evaluate((s) => {
      const card = document.querySelector('.lv');
      if (!card) return null;
      const t = card.textContent || '';
      return {
        has: !!card.querySelector(s),
        buttons: [...card.querySelectorAll('.lv-go')].map((x) => x.textContent.trim()),
        code: /EBU-[A-Z0-9]+/.test(t),
        step: /Step \d+ of \d+/.test(t),
        book: !!card.querySelector('[data-go="book"]'),
        away: /min away/.test(t),
        stops: card.querySelectorAll('.lv-stops .tk').length,
      };
    }, sel);
    if (!r) { bad(`${stage}: no live card on Home`); continue; }
    if (!r.has) bad(`${stage}: the card does not draw ${what} (${sel})`);
    const want = label ? [label] : [];
    if (JSON.stringify(r.buttons) !== JSON.stringify(want)) {
      bad(`${stage}: buttons ${JSON.stringify(r.buttons)}, expected ${JSON.stringify(want)}`);
    }
    if (r.code || r.step || r.book) bad(`${stage}: the booking code, "Step n of m" or a second Book is back on the card`);
    if (stage === 'in_progress' && r.away) bad('in_progress: the card still says "min away"');
    if (!r.stops) bad(`${stage}: no liquid thread`);
    if (r.has && JSON.stringify(r.buttons) === JSON.stringify(want) && !r.code && !r.step && !r.book) ok(`${stage}: ${what}${label ? `, "${label}"` : ''}`);
  }

  console.log('\n2. The timer counts');
  await knob('/__stage/in_progress');
  await pg.reload({ waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1200);
  const t1 = await pg.textContent('.lv-timer').catch(() => null);
  await pg.waitForTimeout(2100);
  const t2 = await pg.textContent('.lv-timer').catch(() => null);
  if (t1 && t2 && t1 !== t2 && /^\d\d:\d\d:\d\d$/.test(t2.trim())) ok(`it moves (${t1.trim()} then ${t2.trim()})`);
  else bad(`the timer did not move (${t1} then ${t2})`);

  console.log('\n3. Live bookings off means no card, and a bill stays a row');
  await knob('/__stage/awaiting_payment');
  await pg.evaluate(() => { try { localStorage.setItem('ebutech.homePrefs', JSON.stringify({ live: false, owed: true, again: true })); } catch (e) {} });
  await pg.goto(`${ORIGIN}/account#/home-settings`, { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(900);
  const live = await pg.$('input[data-home-pref="live"]');
  if (live && await live.isChecked()) await live.click();
  await pg.goto(`${ORIGIN}/account#/home`, { waitUntil: 'domcontentloaded' });
  await pg.reload({ waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1200);
  const off = await pg.evaluate(() => ({ card: !!document.querySelector('.lv'), row: !!document.querySelector('.row.is-owed') }));
  if (!off.card && off.row) ok('no card; the bill is in its band');
  else bad(`with Live bookings off: card ${off.card}, bill row ${off.row}`);
  await pg.goto(`${ORIGIN}/account#/home-settings`, { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(700);
  const live2 = await pg.$('input[data-home-pref="live"]');
  if (live2 && !(await live2.isChecked())) await live2.click();

  await knob('/__stage/reset');
  await knob('/__live/all');
  if (errs.length) bad('the page threw: ' + errs.join(' | '));
  await b.close();
  console.log(problems ? `\n${problems} problem(s).` : '\nThe live card: one thing, one button, every stage.');
  process.exit(problems ? 1 : 0);
})();
