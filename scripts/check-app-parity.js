#!/usr/bin/env node
/**
 * check-app-parity.js — the website's shell follows the app's navigation.
 *
 * THE BUG THIS EXISTS FOR. `portal-chrome.js` used to decide which screens keep
 * a bar by an argument written in a comment: "a PLACE you navigate from keeps
 * the bar, a TASK you complete and leave sheds it." It sounded right. It put
 * Browse, a category, search, a professional, a booking and the wallet history
 * in the `full` column — and the app PUSHES every one of them, so it has
 * neither bar on any of them.
 *
 * The result was one product behaving two ways. Tapping Electrical in the app
 * gave a full screen of services; tapping it in the browser left a wordmark, a
 * Book a service button, a bell and five tabs wrapped around a list somebody
 * had gone there to read. It was found from a phone, with a screenshot, after
 * shipping — because a comment arguing for a decision is very good at hiding
 * one.
 *
 * SO THE APP IS THE SOURCE OF TRUTH, and it is read rather than restated. In
 * expo-router a file inside `app/(client)/(tabs)/` is a tab destination and
 * keeps the bottom bar; anything else in the group is pushed over the whole
 * navigator and keeps neither bar. That is a fact about the filesystem, not an
 * opinion, so this walks the folders.
 *
 * WHAT IT CANNOT CHECK, said plainly: the two products name their screens
 * differently in a handful of places, and NAMES is the map below. A wrong entry
 * there is a hole this check cannot see. Keep it small and keep it honest.
 *
 * Run: node scripts/check-app-parity.js
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, '..', 'ebutech-app');

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { failures += 1; console.log(`  FAIL  ${m}`); };
const check = (cond, good, why) => (cond ? ok(good) : bad(why));

console.log('\ncheck-app-parity — the website\'s shell follows the app\'s navigation\n');

if (!fs.existsSync(APP)) {
  console.log('  --    the app repo is not beside this one, so parity was not checked.');
  console.log('        Clone fadegreen1/ebutech-app next to this repo to run it.\n');
  process.exit(0);
}

/** Every route file in a group, split into tab destinations and pushed ones. */
function routes(group) {
  const dir = path.join(APP, 'app', group);
  const tabs = new Set();
  const pushed = new Set();
  (function walk(rel) {
    const abs = path.join(dir, rel);
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { walk(r); continue; }
      if (!e.name.endsWith('.tsx') || e.name === '_layout.tsx') continue;
      const name = r.replace(/\.tsx$/, '');
      if (name.startsWith('(tabs)/')) tabs.add(name.slice('(tabs)/'.length));
      else pushed.add(name);
    }
  }(''));
  return { tabs, pushed };
}

/* THE NAME MAP, and it is the whole weak point of this check.
   Left: the website's view name (the `#/…` hash). Right: the app's route.
   Only screens whose names differ need an entry; everything else matches. */
const NAMES = {
  account: {
    bookings: 'jobs',               // the app calls the tab Bookings, the file jobs
    home: 'index',
    book: 'request',                // "Book a service" is `request.tsx`
    alerts: 'alerts/index',
    care: 'customer-care',
    security: 'settings',           // sign-in and security lives under settings
    booking: 'booking/[code]',
    category: 'category/[id]',
    pro: 'pro/[code]',
    chat: 'chat/[code]',
    'wallet-receipt': 'wallet-receipt/[id]',
    // The shop. The web's names are the screens' names; the app's are files.
    shop: 'shop/index',
    store: 'shop/index',            // EBUTECH STORE: the app's route kept its name
    product: 'shop/[slug]',
    cart: 'shop/basket',
    checkout: 'shop/checkout',
    order: 'order/[number]',
    // A booking's journey on its own page, and paying by transfer in the app.
    status: 'status/[code]',
    transfer: 'transfer/[ref]',
    support: 'support/index',
    'support-topic': 'support/topic/[key]',
    'support-chat': 'support/chat/[id]',
    'wallet-history': 'wallet-history',
  },
  worker: {
    home: 'index',
    job: 'job/[id]',
    jobstatus: 'status/[id]',
    jobclient: 'client/[id]',
    bill: 'bill/[id]',
    payouts: 'payouts',
    chat: 'chat/[id]',
    notifications: 'alerts/index',
    id: 'id-card',
    account: 'profile',             // an old path kept alive; resolves to profile
    payreq: 'pay-request/[id]',     // asking the client for money mid-job
    adjust: 'adjust-price/[id]',    // the capped price adjustment
    support: 'support/index',
    'support-topic': 'support/topic/[key]',
    'support-chat': 'support/chat/[id]',
  },
};

/* SCREENS THE WEBSITE HAS AND THE APP DOES NOT. A short list on purpose: each
   one is a place the two products genuinely diverge, and the reason is written
   down so "the app does not have it" cannot become a shrug. They still have to
   be `off` — they are all deep — the check simply cannot ask the app about
   them. */
const WEB_ONLY = {
  account: {
    profile: 'the app edits personal details inside the Account TAB; the '
      + 'browser gives them their own screen, because a phone-sized sheet of '
      + 'fields inside a scrolling hub is worse on a desktop than a page',
  },
  worker: {},
};

const chromeSrc = fs.readFileSync(path.join(ROOT, 'public', 'portal-chrome.js'), 'utf8');
const table = chromeSrc.slice(chromeSrc.indexOf('var CHROME = {'), chromeSrc.indexOf('function chrome('));

/** Just one portal's block of the table. */
function blockFor(portal) {
  const start = table.indexOf(`${portal}: {`);
  return table.slice(start, table.indexOf('},', start));
}

/* A KEY, NOT A SUBSTRING OF ONE. Without the boundary, `pay` matches inside
   `ebupay: 'min'`, and the check reports a wrong answer for a screen that was
   set correctly — which is the sort of false alarm that gets a check switched
   off rather than fixed. */
function keyRe(view) {
  const safe = view.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[{,\\s])['"]?${safe}['"]?\\s*:\\s*'(full|min|off)'`, 'm');
}

/** What the website says a view shows: 'full' | 'min' | 'off'. */
function webMode(portal, view) {
  const m = blockFor(portal).match(keyRe(view));
  return m ? m[2] : 'full';
}

for (const [portal, group, views] of [
  ['account', '(client)', Object.keys(NAMES.account)],
  ['worker', '(worker)', Object.keys(NAMES.worker)],
]) {
  const { tabs, pushed } = routes(group);
  const wrong = [];
  const unmapped = [];

  /* Every view the website has a shell answer for, checked against the app. */
  const named = NAMES[portal];
  /* THIS PORTAL'S BLOCK ONLY. Scanning the whole table put every client view
     into the worker's pass and vice versa, so the check reported a wall of
     screens "the app does not have" that simply belonged to the other half. */
  /* AND EVERY SCREEN THE PAGE ACTUALLY HAS. Reading only the names above and
     the table meant a screen missing from BOTH was never looked at: that is
     how #/store, renamed from #/shop, fell through to a full shell (the
     wordmark, the bell and the tabs around the store) with this check green. */
  const spa = fs.readFileSync(path.join(ROOT, 'public', portal === 'account' ? 'account-page.js' : 'worker-dashboard.js'), 'utf8');
  const viewsSrc = spa.slice(spa.indexOf('var VIEWS = {'), spa.indexOf('};', spa.indexOf('var VIEWS = {')));
  const spaViews = [...viewsSrc.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/['"]?([a-z][a-z-]*)['"]?\s*:\s*view[A-Z]/g)].map((m) => m[1]);
  const webViews = [...new Set([
    ...Object.keys(named),
    ...spaViews,
    ...[...blockFor(portal).matchAll(/['"]?([a-z-]+)['"]?\s*:\s*'(?:full|min|off)'/g)]
      .map((m) => m[1]),
  ])];

  for (const view of webViews) {
    const route = named[view] || view;
    const isTab = tabs.has(route);
    const isPushed = pushed.has(route) || pushed.has(`${route}/index`);
    if (!isTab && !isPushed) {
      if (WEB_ONLY[portal][view]) {
        /* No app counterpart, so the app cannot answer for it — but it is deep,
           so it still owes the same `off`. */
        if (webMode(portal, view) !== 'off') {
          wrong.push(`${view}: the website's own deep screen, and it keeps a bar`);
        }
        continue;
      }
      unmapped.push(`${view} → ${route}`);
      continue;
    }

    const want = isTab ? ['full', 'min'] : ['off'];
    const got = webMode(portal, view);
    if (!want.includes(got)) {
      wrong.push(`${view}: the app ${isTab ? 'keeps the bar (a tab)' : 'PUSHES it (no bars)'}, `
        + `the website says "${got}"`);
    }
  }

  check(!wrong.length,
    `${portal}: ${webViews.length - unmapped.length} screens, each showing what the app shows`,
    `${portal} disagrees with the app on ${wrong.length}:\n        ${wrong.join('\n        ')}\n        `
    + 'A screen the app pushes has neither bar. The website has to match, or the '
    + 'same person doing the same thing meets two different products.');

  check(!unmapped.length,
    `and every one of them resolves to a real route in the app`,
    `${portal} names screens the app does not have: ${unmapped.join(', ')}. Either `
    + 'the app route was renamed, or NAMES at the top of this file is stale — and a '
    + 'stale entry there is a screen this check silently stops covering.');
}

console.log(
  failures
    ? `\n${failures} problem${failures === 1 ? '' : 's'}. The browser and the phone are `
      + 'showing different chrome for the same screen.\n'
    : '\nApp parity OK — every screen shows the same shell in the browser as it\n'
      + 'does on the phone.\n',
);
process.exit(failures ? 1 : 0);
