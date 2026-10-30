#!/usr/bin/env node
/**
 * check-basket-rule.js — RUNS public/basket.js and holds it to the rule.
 *
 * check-client-parity.js reads the source; this one executes it. The
 * difference matters: every rule about how many services a booking may carry
 * is an arithmetic claim, and the only way to know arithmetic is right is to
 * do it. A regex can confirm that `cap()` exists and mentions
 * `maxServicesPerBooking`; it cannot confirm that a Web Development category
 * comes back 1 rather than 5.
 *
 * The file is a plain browser script with no module system, so it is evaluated
 * here against a fake `window` — which is also a small guarantee in itself: it
 * proves the file touches nothing but the one global it hangs off.
 *
 * Run: node scripts/check-basket-rule.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'public/basket.js'), 'utf8');

/* A bare window and nothing else. If basket.js reaches for `document`, a
   timer, `fetch` or anything on the page, this throws — which is the point:
   the rule is arithmetic and must not depend on a DOM. */
const win = {};
vm.runInNewContext(src, { window: win });
const B = win.EBUBasket;

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { failures += 1; console.log(`  FAIL  ${m}`); };
const check = (cond, good, why) => (cond ? ok(good) : bad(why));

console.log('\ncheck-basket-rule — the service cap, executed\n');

check(!!B, 'basket.js exposes EBUBasket against a bare window',
  'nothing was hung off `window`, or the file needs a DOM to evaluate. The '
  + 'rule is arithmetic and must not depend on a page.');
if (!B) { console.log('\n1 problem(s).\n'); process.exit(1); }

/* ── 1. The cap is the category's answer ─────────────────────────────────── */
console.log('1. The cap comes down on the catalogue');
{
  check(B.cap({ maxServicesPerBooking: 1 }) === 1,
    'a category that says one gets one',
    `a category with maxServicesPerBooking 1 came back ${B.cap({ maxServicesPerBooking: 1 })}. `
    + 'This is Web Development: a backend developer is not a frontend '
    + 'developer, and bundling both assigns somebody a job they cannot deliver.');
  check(B.cap({ maxServicesPerBooking: 5 }) === 5,
    'a category that says five gets five',
    'an explicit five was not honoured.');
  check(B.cap(null) === 5 && B.cap({}) === 5 && B.cap(undefined) === 5,
    'and an unstated cap falls back to five, matching the server',
    `an unstated cap came back ${B.cap(null)}. Five is the server's own `
    + 'default, so a page talking to a server that predates the field must '
    + 'refuse exactly what that server would refuse.');
  /* NEVER GUESSED UPWARDS. A nonsense value must not become permission. */
  check(B.cap({ maxServicesPerBooking: 0 }) === 5
    && B.cap({ maxServicesPerBooking: -3 }) === 5
    && B.cap({ maxServicesPerBooking: 'lots' }) === 5,
    'and nonsense falls back rather than becoming permission',
    'a zero, a negative or a non-number did not fall back to the default.');
  check(B.cap({ maxServicesPerBooking: 2.7 }) === 2,
    'a fractional cap floors rather than rounds up',
    `2.7 came back ${B.cap({ maxServicesPerBooking: 2.7 })}. Rounding up allows `
    + 'one more than the catalogue asked for.');
}

/* ── 2. Up to the cap, and no further ───────────────────────────────────── */
console.log('\n2. A booking fills to the cap and then explains itself');
{
  let b = B.empty();
  const add = (id, max) => {
    const r = B.toggle(b, 'elec', { id, name: id }, max);
    b = r.basket;
    return r.refused;
  };
  check(!add('a', 5) && !add('b', 5) && !add('c', 5) && !add('d', 5) && !add('e', 5),
    'five services from one category all go on',
    'a pick inside the cap was refused.');
  check(b.services.length === 5, 'and all five are kept, in order',
    `the basket holds ${b.services.length}. The server keeps every service `
    + 'now; dropping one here books work nobody is told about.');
  check(b.services.map((s) => s.id).join('') === 'abcde',
    'in the order they were ticked',
    `order came out ${b.services.map((s) => s.id).join('')}. The first is the `
    + 'one the booking is named after.');

  const sixth = add('f', 5);
  check(typeof sixth === 'string' && /Remove one/.test(sixth),
    'a sixth is refused with a sentence that has a fix in it',
    'the sixth pick was accepted, or refused without saying what to do. A row '
    + 'that goes quiet is a row somebody taps three times and then decides '
    + 'the site is broken.');
  check(b.services.length === 5, 'and the basket is unchanged by the refusal',
    'a refused pick still changed the basket.');
}

/* ── 3. One is a different sentence, not the same one with 1 in it ───────── */
console.log('\n3. A cap of one says why, because under Web Development it is real');
{
  let b = B.empty();
  b = B.toggle(b, 'web', { id: 'backend', name: 'Backend' }, 1).basket;
  const second = B.toggle(b, 'web', { id: 'frontend', name: 'Frontend' }, 1).refused;
  check(typeof second === 'string', 'a second service under a cap of one is refused',
    'a cap of one allowed two.');
  check(/different\s+professional/.test(second || ''),
    'and the reason is that they go to different professionals',
    `the sentence was "${second}". "1 service is the most this booking can `
    + 'carry" reads as a limit to work around; under Web Development it '
    + 'really is two pieces of work for two people.');
  check(!/most one booking can carry/.test(second || ''),
    'not the generic line with the number swapped',
    'the generic cap sentence was used for a cap of one.');
}

/* ── 4. One booking, one professional, one category ──────────────────────── */
console.log('\n4. Everything on a booking comes from one category');
{
  let b = B.empty();
  b = B.toggle(b, 'elec', { id: 'rewire', name: 'Rewiring' }, 5).basket;
  const other = B.toggle(b, 'clean', { id: 'deep', name: 'Deep clean' }, 5);
  check(typeof other.refused === 'string',
    'a service from a second category is refused',
    'a booking was allowed to carry two trades. It is assigned to ONE '
    + 'verified professional, and the electrician who can rewire a flat '
    + 'cannot service the AC on the way out.');
  check(/same category/.test(other.refused || '')
    && /book the other\s+separately|separately/.test(other.refused || ''),
    'and told to book the other separately',
    `the sentence was "${other.refused}". It has to carry the fix.`);
  check(other.basket.services.length === 1,
    'and the refusal leaves the first basket alone',
    'the cross-category refusal mutated the basket.');
}

/* ── 5. Removing is always allowed, and an empty basket forgets ──────────── */
console.log('\n5. Taking one out always works, and an emptied basket forgets');
{
  let b = B.empty();
  b = B.toggle(b, 'elec', { id: 'a', name: 'A' }, 1).basket;
  check(B.isFull(b, 1), 'a full basket is full', 'isFull disagreed with the cap.');
  /* THE ONE THAT MATTERS. At a cap of one, the only way to change your mind is
     to untick — so a full basket refusing to remove is a dead end. */
  const off = B.toggle(b, 'elec', { id: 'a', name: 'A' }, 1);
  check(off.refused === null && off.basket.services.length === 0,
    'and the service in it can still be taken out',
    'removing from a full basket was refused. At a cap of one that is a dead '
    + 'end: unticking is the only way to change your mind.');
  check(off.basket.categoryId === '',
    'and an emptied basket forgets its category',
    'the basket stayed locked to a category with nothing in it, so every '
    + 'service on screen would be refused with a sentence about a category '
    + 'the client can no longer see.');
}

/* ── 6. The booking reads as a sentence, the same way everywhere ─────────── */
console.log('\n6. What was booked reads the same on every surface');
{
  check(B.summarise([]) === 'Service request',
    'nothing booked still has a name',
    'an empty list produced no label, which renders as a blank heading.');
  check(B.summarise(['Rewiring']) === 'Rewiring', 'one service is itself', 'one name was altered.');
  check(B.summarise(['Rewiring', 'Sockets']) === 'Rewiring and Sockets',
    'two are joined with "and"',
    `two came out "${B.summarise(['Rewiring', 'Sockets'])}". This is a sentence `
    + 'somebody reads, not a CSV.');
  check(B.summarise(['A', 'B', 'C']) === 'A, B and C',
    'and three take a comma then "and"',
    `three came out "${B.summarise(['A', 'B', 'C'])}".`);
  check(B.summarise(['A', '', null, 'B']) === 'A and B',
    'and a blank in the list is dropped rather than printed',
    'an empty name produced a dangling separator.');
}

if (failures) {
  console.log(`\n${failures} problem(s). Do not ship this.\n`);
  process.exit(1);
}
console.log('\nPASS — the cap is the catalogue\'s, one booking carries one trade,\n'
  + 'a cap of one explains itself, and every refusal has a fix in it.\n');
