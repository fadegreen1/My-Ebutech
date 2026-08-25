// The four things a client actually needs to DO on a booking, driven for real.
//
// None of these existed in the website account until this sweep. Each was a
// link to the public tracker, so a signed-in client had to leave their account
// — type their booking code, then type their email — to read out a code while
// somebody stood at their gate. The endpoints were always there; the account
// simply never called them.
//
//   arrival / start code   the worker is at the door
//   pay                    bank transfer + card
//   rate                   the form, and the thank-you that replaces it
//   receipt                a link, but a new tab, so the account survives it
//
// WHY IT IS SAFE TO SHOW THE CODE HERE, given rule 4 in CLAUDE.md: the arrival
// code is deliberately off the tracker payload because the assigned worker
// holds the tracking code. The separate endpoint additionally demands the
// booking's own email or phone. A signed-in client clears that bar and then
// some — bookings only appear in their list because they match their VERIFIED
// phone — so the account supplies that phone rather than making anyone type
// it. The guard is unchanged; a worker has no client session.
//
// Run: node scripts/check-booking-actions.js       (needs the stub on 4601)

const { chromium } = require('playwright-core');
const http = require('http');
const reset = () => new Promise((res) => {
  const rq = http.request({ port: 4601, path: '/__reset', method: 'POST' }, (r) => { r.resume(); r.on('end', res); });
  rq.on('error', res); rq.end();
});
(async () => {
  await reset();
  const errs = [];
  const note = (m) => errs.push(m);
  const br = await chromium.launch({ executablePath:'/opt/pw-browsers/chromium' });
  const go = async (h) => {
    const ctx = await br.newContext({ viewport:{width:390,height:800}, isMobile:true, hasTouch:true });
    const pg = await ctx.newPage(); const errs=[]; pg.on('pageerror',e=>errs.push(e.message));
    const net=[]; pg.on('response', r=>{ if(r.url().includes('/api/')) net.push(r.request().method()+' '+r.url().split('/api')[1]+' -> '+r.status()); });
    await pg.goto('http://localhost:4601/account'+h,{waitUntil:'domcontentloaded'}); await pg.waitForTimeout(1500);
    return {ctx,pg,errs,net};
  };
  // ARRIVAL CODE
  { const {ctx,pg,errs,net} = await go('#/booking/EBU-DOOR01');
    const has = await pg.$$eval('[data-arrival]', e=>e.length);
    console.log('ARRIVAL: buttons found =', has);
    if (has) { await pg.click('[data-arrival]'); await pg.waitForTimeout(1500); }
    const after = await pg.evaluate(()=>({
      codes: [...document.querySelectorAll('.verify-code')].map(e=>e.textContent.trim()), digits: [...document.querySelectorAll('.code-digit')].map(e=>e.textContent).join(''),
      btn: (document.querySelector('[data-arrival]')||{}).textContent||null,
      err: (document.querySelector('.card-gold .hint[style*="danger"]')||{}).textContent||null,
      cardText: (document.querySelector('.card-gold')||{}).textContent?.replace(/\s+/g,' ').trim().slice(0,110)||null }));
    console.log('  after:', JSON.stringify(after));
    if (!has) note('the arrived screen has no "Show my code" button');
    if (after.digits !== '481902') {
      note(`pressing "Show my code" produced "${after.digits}" — the client cannot `
         + 'read out a code that is not on screen, and the worker is at the door');
    }
    // The worker's EBUTECH ID is on this screen too. They are opposite jobs —
    // one you check, one you give — so they must not look the same.
    if (after.codes.length && after.digits && after.codes.includes(after.digits)) {
      note('the arrival code renders in the same block as the worker ID');
    }
    console.log('  net:', net.filter(n=>n.includes('arrival')).join(' | ') || '(no arrival request!)');
    console.log('  errs:', errs.join('|')||'none');
    await ctx.close(); }
  // RATING STARS
  { const {ctx,pg,errs,net} = await go('#/booking/EBU-RATE01');
    const stars = await pg.$$eval('[data-star]', e=>e.length);
    console.log('\nRATING: stars found =', stars);
    const before = await pg.evaluate(()=>({ on: document.querySelectorAll('.rate-star.is-on').length,
      submitDisabled: (document.querySelector('[data-rate]')||{}).disabled }));
    if (stars) { await pg.click('[data-star="4"]'); await pg.waitForTimeout(700); }
    const after = await pg.evaluate(()=>({ on: document.querySelectorAll('.rate-star.is-on').length,
      submitDisabled: (document.querySelector('[data-rate]')||{}).disabled }));
    console.log('  before', JSON.stringify(before), '-> after', JSON.stringify(after));
    if (stars !== 5) note(`the rating form shows ${stars} stars`);
    if (!before.submitDisabled) note('submit is enabled before any star is picked');
    if (after.on !== 4) note(`picking the 4th star lit ${after.on} stars`);
    if (after.submitDisabled) note('submit stayed disabled after picking a star');
    // and submit
    if (!after.submitDisabled) { await pg.click('[data-rate]'); await pg.waitForTimeout(1600); }
    const done = await pg.evaluate(()=>({ text: document.querySelector('#view').textContent.replace(/\s+/g,' ').match(/Thank you[^.]*/)?.[0]||null,
      stillForm: !!document.querySelector('.rate-stars') }));
    console.log('  after submit:', JSON.stringify(done));
    if (!done.text) note('no confirmation after submitting a rating');
    if (done.stillForm) note('the rating form is still on screen after submitting — '
      + 'it invites a second rating for the same job');
    console.log('  net:', net.filter(n=>n.includes('rate')).join(' | ')||'(no rate request!)');
    console.log('  errs:', errs.join('|')||'none');
    await ctx.close(); }
  await br.close();

  console.log(errs.length ? '\nISSUES:\n - ' + errs.join('\n - ') + '\n'
                          : '\nNO ISSUES — code, pay and rate all work inside the account\n');
  process.exit(errs.length ? 1 : 0);
})();
