// check-wallet-admin-ui.js — the EBUPAY desk, in a browser.
//
// check-wallet-desk.js proves the ENGINE behind a refund: it happens once, it
// only happens against money that actually moved, and no admin path writes a
// balance. This is the screen on top of it, and a screen has its own ways of
// being wrong that the engine cannot catch:
//
//  · OFFERING A REFUND THAT CANNOT HAPPEN. The engine refuses a refund on a
//    payment that never posted, and on one already refunded — but a button
//    that always fails is a screen that teaches people to ignore it, and the
//    one time it matters they will.
//  · LETTING A SUB-ADMIN ISSUE ONE. The route is main-admin only; a control a
//    sub-admin can press and be refused by is the panel lying about what it
//    can do.
//  · SAYING NOTHING WHEN THE LEDGER AND THE BALANCE DISAGREE. `balanceKobo` is
//    a cache the ledger re-derives, and check-wallet.js fails on drift — but a
//    nightly script is not where somebody handling a live complaint finds out
//    that nothing on the screen can be trusted.
//
// Runs against scripts/admin-stub.js on 4603 (sh scripts/stubs.sh).
//
// Run: node scripts/check-wallet-admin-ui.js

'use strict';

const { chromium } = require('playwright-core');

const BASE = 'http://localhost:4603';
const EXEC = process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium';

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { failures += 1; console.log(`  FAIL  ${m}`); };
const check = (cond, good, why) => (cond ? ok(good) : bad(why));

async function openDesk(page) {
  await page.goto(`${BASE}/admin/dashboard`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(700);
  await page.evaluate(() => window.switchTab('ebupay'));
  await page.waitForTimeout(600);
}

(async () => {
  const browser = await chromium.launch({ executablePath: EXEC, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(() => {
    try { sessionStorage.setItem('ebutech_admin_token', 'stub-token'); } catch (e) { /* private mode */ }
  });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  console.log('\ncheck-wallet-admin-ui — the EBUPAY desk\n');

  try {
    /* ══ 1. The desk exists and finds a person ═════════════════════════════ */
    console.log('1. A client can be found, and their money is on the row');
    await page.request.post(`${BASE}/__wallet/agree`);
    await openDesk(page);

    const rows = await page.$$eval('#walletsTableWrap tbody tr', (tr) => tr.length);
    check(rows > 0,
      `the desk lists wallets (${rows})`,
      'the wallet list is empty. EBUPAY holds real client money and this is the '
      + 'only screen anybody can answer a question about it from.');

    const listText = await page.innerText('#walletsTableWrap');
    check(/₦/.test(listText),
      'and each row carries the balance',
      'no figure on the list — the desk cannot answer "how much do they have"');

    await page.fill('#walletSearchInput', 'uche');
    await page.waitForTimeout(600);
    const searched = await page.innerText('#walletsTableWrap');
    check(/Uche/.test(searched) && !/Ada Okafor/.test(searched),
      'searching narrows to the person asked about',
      'the search did not narrow the list');

    /* ══ 2. Opening one shows its ledger ═══════════════════════════════════ */
    console.log('\n2. A wallet opens onto its own ledger');
    await page.fill('#walletSearchInput', '');
    await page.waitForTimeout(600);
    await page.evaluate(() => window.openWallet('c1'));
    await page.waitForTimeout(700);

    const detail = await page.innerText('#walletDetailBody');
    check(/EBU-BILL01/.test(detail) && /JOB:/.test(detail),
      'the ledger is on screen, with its references',
      'the ledger did not render, or carries no reference to quote back');
    check(/insufficient_funds|Refused|failed/i.test(detail),
      'including the payment that was refused',
      'a refused payment is not shown. A client who tried to pay and could not '
      + 'is exactly what support is being asked about.');

    /* ══ 3. The cache is shown against the ledger ══════════════════════════ */
    console.log('\n3. A balance that disagrees with its ledger says so, loudly');
    check(/the ledger agrees/i.test(detail),
      'when they agree, it says so quietly',
      'the reconciliation line is missing entirely');

    await page.request.post(`${BASE}/__wallet/drift`);
    await page.evaluate(() => window.openWallet('c1'));
    await page.waitForTimeout(700);
    const drifted = await page.innerText('#walletDetailBody');
    await page.request.post(`${BASE}/__wallet/agree`);
    check(/do not act on this wallet/i.test(drifted),
      'and when they do not, it says not to act on the wallet',
      'a wallet whose balance and ledger disagree renders exactly like a healthy '
      + 'one. That is the state where every figure on the screen is unreliable.');

    /* ══ 4. Refund is offered only where one can happen ════════════════════ */
    console.log('\n4. Refund is offered on exactly the rows it can work on');
    const offers = await page.evaluate(() => {
      const out = {};
      document.querySelectorAll('#walletDetailBody tbody tr').forEach((tr) => {
        const ref = (tr.children[5] && tr.children[5].innerText) || '';
        const act = (tr.children[6] && tr.children[6].innerText) || '';
        const key = ref.split('\n')[0].trim();
        out[key] = act.trim().toLowerCase();
      });
      return out;
    });
    check((offers['JOB:EBU-BILL01'] || '') === 'refund',
      'a posted payment can be refunded',
      `a payment that moved money offers "${offers['JOB:EBU-BILL01']}" instead of Refund`);
    check((offers['JOB:EBU-DONE01'] || '') === 'refunded',
      'a payment already refunded says so, and offers nothing',
      `an already-refunded payment offers "${offers['JOB:EBU-DONE01']}" — pressing it `
      + 'would be a second refund attempt on money already given back');
    check(!(offers['JOB:EBU-RATE01:failed'] || '').includes('refund'),
      'a REFUSED payment offers nothing, because it never took any money',
      'a refused payment offers a refund. Refunding a payment that never moved '
      + 'money is minting money out of a failure.');
    check(!(offers['RFD:JOB:EBU-DONE01'] || '').includes('refund'),
      'and a refund itself cannot be refunded',
      'the refund row offers a refund of the refund');

    /* ══ 5. The decision is on the record ══════════════════════════════════ */
    console.log('\n5. A refund carries who did it and why');
    check(/Work was not completed as agreed/.test(drifted),
      'the reason is on the ledger row',
      'a refund shows no reason. A ledger row that answers "how much" and not '
      + '"why" is the row an audit stops at.');
    check(/by Ada/.test(drifted),
      'and so is the member of staff who authorised it',
      'no admin is named against the refund');

    /* ══ 6. Only a main admin can issue one ════════════════════════════════ */
    console.log('\n6. Issuing money is a main admin\'s job');
    const guarded = await page.evaluate(() => {
      const b = Array.prototype.filter.call(
        document.querySelectorAll('#walletDetailBody button'),
        (x) => x.textContent.trim() === 'Refund',
      )[0];
      return { found: !!b, html: b ? b.outerHTML : '' };
    });
    check(guarded.found, 'the refund control is on the row', 'no refund control at all');
    /* The panel is signed in as a MAIN admin here, so the control is live —
       what is asserted is that it is wired to the role at all. The gate itself
       is the route's `restrictTo('admin')`, which is the one that counts. */
    check(/startRefund\(/.test(guarded.html),
      'and it goes through the guarded handler rather than posting directly',
      'the refund button does not call startRefund, so the requireAdmin guard '
      + 'and the two prompts are bypassed');

    /* ══ 7. Nothing threw ══════════════════════════════════════════════════ */
    console.log('\n7. Nothing threw');
    check(!pageErrors.length, 'no page errors', `page threw: ${pageErrors.join(' | ')}`);
  } finally {
    await ctx.close();
    await browser.close();
  }

  if (failures) {
    console.log(`\n${failures} problem(s).\n`);
    process.exit(1);
  }
  console.log('\nEBUPAY desk UI OK — a client can be found and their ledger read,\n'
    + 'a drifted balance says not to act on it, and a refund is offered on\n'
    + 'exactly the rows where one can actually happen.\n');
})().catch((e) => { console.error(e); process.exit(1); });
