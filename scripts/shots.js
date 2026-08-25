// Before/after screenshots of the portals, side by side.
//
// Written for "make it smaller", which is a request you cannot answer with an
// opinion. Run it, stash the change, run it again with the other tag, and the
// difference is a picture instead of an argument:
//
//   node scripts/shots.js after
//   git stash && node scripts/shots.js before && git stash pop
//
// Shots land in /tmp/shots. Needs the account stub on 4601 and the worker stub
// on 4602.

const { chromium } = require('playwright-core');
const os = require('os');
const tag = process.argv[2] || 'after';
const S = [
  ['account-home','http://localhost:4601/account#/home',null],
  ['account-settings','http://localhost:4601/account#/account',null],
  ['worker-home','http://localhost:4602/worker/dashboard#/home','t'],
  ['worker-jobs','http://localhost:4602/worker/dashboard#/jobs','t'],
];
(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  for (const [name, url, tok] of S) {
    const ctx = await b.newContext({ viewport:{width:390,height:844}, isMobile:true, hasTouch:true, deviceScaleFactor:2 });
    if (tok) await ctx.addInitScript(() => { try { localStorage.setItem('ebutech_worker_token','stub'); } catch(e){} });
    const pg = await ctx.newPage();
    await pg.goto(url, { waitUntil:'domcontentloaded' }); await pg.waitForTimeout(1400);
    await pg.screenshot({ path: `/tmp/shots/${tag}-${name}.png`, fullPage: true });
    await ctx.close();
  }
  await b.close();
  console.log('shots →', tag);
})();
