// The account is three screens now, and this drives all three for real.
//
// `/account` carried fourteen rows in one column. It was split by what a row
// IS — Account (facts about you), Settings (levers), Customer care (lifelines)
// — plus a fifth tab, EBUPAY. Five things about that arrangement are invisible
// until somebody opens the page, and every one of them breaks silently:
//
//   1. A HOME SWITCH THAT CHANGES NOTHING. Settings renders three switches for
//      what Home shows. If Home does not READ one, the switch moves, persists,
//      and does absolutely nothing — the worst failure here, because it looks
//      like it worked. This is the one check that can prove the whole loop:
//      flip it, go to Home, and look. The app's equivalent can only assert on
//      source (`scripts/check-account-shape.js` there); a browser can watch it
//      happen.
//
//   2. A ROW THAT MOVED AND STAYED. Ten rows moved off the account. Left
//      behind as well as added, the split has not happened — the account is
//      still long and the same row now exists twice.
//
//   3. A TAB WITH NO VIEW. `data-view="ebupay"` with no `ebupay` in VIEWS is a
//      tab that renders an empty screen and lights nothing.
//
//   4. AN FAQ THAT WILL NOT OPEN. The questions are <details>, so if the
//      summary is ever wrapped in something that swallows the click, nineteen
//      answers become unreachable with no error anywhere.
//
//   5. A WALLET SHOWING A FIGURE. There is no balance on the server. A ₦0.00
//      on the EBUPAY tab reads as money somebody has lost.
//
// Run: node scripts/check-account-split.js         (needs the stub on 4601)

const { chromium } = require('playwright-core');

const BASE = 'http://localhost:4601/account';
const EXEC = '/opt/pw-browsers/chromium';

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { console.log(`  FAIL  ${m}`); failures += 1; };
const check = (cond, good, ill) => (cond ? ok(good) : bad(ill));

/** Every row label on the current screen, flattened. */
const labels = (pg) => pg.$$eval('.row-label', (els) =>
  els.map((e) => e.textContent.trim()));

(async () => {
  const br = await chromium.launch({ executablePath: EXEC });
  const ctx = await br.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  });
  const pg = await ctx.newPage();
  const jsErrs = [];
  pg.on('pageerror', (e) => jsErrs.push(e.message));

  const go = async (hash) => {
    await pg.goto(BASE + hash, { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1300);
  };

  /* ── 1. The account is short, and the split happened ─────────────────── */
  console.log('\n1. The account screen');
  await go('#/account');
  {
    const rows = await labels(pg);
    const groups = await pg.$$eval('.group-title', (els) =>
      els.map((e) => e.textContent.trim()));

    check(groups.slice(0, 2).join(' · ') === 'Me · App',
      'the first two groups are Me · App',
      `groups are "${groups.join(' · ')}", expected to start "Me · App"`);

    /* "My orders" where "Booking history" was, as in the app: that row only
       opened the Bookings tab, which is in the bar on every screen. */
    for (const want of ['Personal details', 'Saved addresses', 'My orders',
      'Notifications', 'Settings', 'Customer care', 'Invite a friend']) {
      check(rows.includes(want), `"${want}" is here`, `"${want}" is missing from the account`);
    }

    /* THIS IS THE WEBSITE. The account is a page on it, not an app embedded in
       it, so a row offering to take somebody back to the website took them
       from where they were to where they already were. */
    check(!rows.includes('Back to the website'),
      'no "Back to the website" row',
      '"Back to the website" is back — the account IS the website');

    /* The Settings row is drawn with a GEAR. `i-cog` in this sprite is a
       circle with eight straight rays, which is a sun; it is also the glyph
       for the Mechanical & Hydraulics category, so its shape is spoken for. */
    const gear = await pg.evaluate(() => {
      const row = [...document.querySelectorAll('.row')]
        .find((r) => (r.querySelector('.row-label') || {}).textContent === 'Settings');
      const use = row && row.querySelector('use');
      return use ? use.getAttribute('href') : null;
    });
    check(gear === '#i-gear', 'the Settings row is drawn with a gear',
      `the Settings row draws "${gear}" — a settings row has to look like settings`);

    /* MOVED, and gone. Each of these is now on Settings or Customer care;
       finding one here as well means the same row exists in two places. */
    for (const gone of ['Sign-in and security', 'Chat on WhatsApp', 'Email support',
      'Safety', 'Notification settings']) {
      check(!rows.includes(gone), `"${gone}" has moved off the account`,
        `"${gone}" is still on the account as well as where it moved to`);
    }

    check(rows.length <= 9, `${rows.length} rows`,
      `${rows.length} rows on the account — the split was supposed to leave it short`);
  }

  /* ── 1b. The EBUPAY prompt on Home ───────────────────────────────────────
   *
   * Every rule in this feature is a rule about ABSENCE — not shown before the
   * first booking, not shown again after it is closed, gone on its own when
   * the state stops being true — and absence is what a person cannot see by
   * opening the page. The app's own copy of the decision is proven in
   * `ebutech-app/scripts/check-prompt.js`; what is proven HERE is that this
   * surface reaches the same answer, draws it, and forgets it when closed. */
  console.log('\n1b. The EBUPAY prompt on Home');
  {
    // The fixture holds money and has no PIN: the one state that outranks
    // everything else, because none of that money can be spent.
    await pg.evaluate(() => fetch('/__wallet/reset', { method: 'POST' }));
    await go('#/home');
    await pg.reload({ waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1400);

    const title = await pg.$eval('.hp-title', (e) => e.textContent.trim()).catch(() => '');
    check(/payment PIN/i.test(title),
      `a wallet holding money with no PIN says so ("${title}")`,
      `Home says "${title}" about a balance nobody can spend`);

    const cards = await pg.$$eval('.hp', (e) => e.length);
    check(cards === 1, 'one card, not two', `${cards} EBUPAY prompts on one screen`);

    /* CLOSING IT MEANS CLOSING IT. The close is its own target, outside the
       button that navigates — a close inside a clickable row fires the row
       half the time — so this also proves the two do not overlap. */
    await pg.click('[data-prompt-x]');
    await pg.waitForTimeout(400);
    const after = await pg.$$eval('.hp', (e) => e.length);
    check(after === 0, 'closing it takes it off the screen',
      'the card was still there after being closed');
    const url = await pg.evaluate(() => location.hash);
    check(!/ebupay|payment-pin/.test(url),
      'and closing it does not navigate',
      `closing the card went to "${url}" — the close is firing the row under it`);

    // And it stays closed across a reload, which is the difference between a
    // dismissal and a thing that forgets by the next morning.
    await pg.reload({ waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1400);
    const afterReload = await pg.$$eval('.hp', (e) => e.length);
    check(afterReload === 0, 'and it stays closed after a reload',
      'the prompt came back on reload — the dismissal is not being stored');

    // Put the browser back for the sections after this one.
    await pg.evaluate(() => {
      try { window.localStorage.removeItem('ebutech_ebupay_prompts_v1'); } catch (e) { /* fine */ }
    });
  }

  /* ── 2. Settings is a LIST OF DOORS, not a page of contents ──────────
   *
   * It previously held the doors and their contents at once: three switches,
   * two explanatory paragraphs and every legal document, stacked down one
   * scroll. Nothing was findable because everything was already there — the
   * same failure the account itself had, one level down. Every settings screen
   * anybody already uses is a short column of labelled rows.
   */
  console.log('\n2. Settings is a list of doors');
  await go('#/settings');
  {
    const rows = await labels(pg);
    const want = ['Sign-in and security', 'Notification settings', 'Homepage settings',
      'Payment settings', 'Terms and legal notices'];
    check(rows.join('|') === want.join('|'),
      `five rows, and only five: ${want.join(' · ')}`,
      `Settings reads "${rows.join(' · ')}"`);

    /* NOTHING IS OPEN HERE. No switch, no legal document, no paragraph — each
       belongs to the screen behind its own row. */
    const open = await pg.evaluate(() => ({
      switches: document.querySelectorAll('#view input[type="checkbox"]').length,
      links: document.querySelectorAll('#view a.row').length,
      /* The Appearance control (Phone · Light · Dark, and one line on what
         the choice does) is a control, the app's own Settings has it, and it
         is not counted: what this guards is rows turning into paragraphs. */
      words: (() => {
        const v = document.querySelector('#view').cloneNode(true);
        v.querySelectorAll('.theme-pick').forEach((e) => e.remove());
        document.body.appendChild(v);
        v.style.position = 'absolute'; v.style.left = '-9999px';
        const n = (v.innerText.match(/\S+/g) || []).length;
        v.remove();
        return n;
      })(),
    }));
    check(open.switches === 0, 'no switch is exposed on Settings',
      `${open.switches} switches are open on Settings — they belong behind Homepage settings`);
    check(open.links === 0, 'no legal document is exposed on Settings',
      `${open.links} documents are listed on Settings — they belong behind their own row`);
    check(open.words <= 20, `${open.words} words on the whole screen`,
      `${open.words} words on Settings — a list you scan has turned into a page you read`);
  }

  console.log('\n2b. Homepage settings, and whether its switches reach Home');
  await go('#/home-settings');
  {
    const rows = await labels(pg);
    for (const want of ['Live bookings', 'Payment due', 'Book again']) {
      check(rows.includes(want), `"${want}" is here`,
        `"${want}" is missing from Homepage settings`);
    }
    /* THE CATEGORY GRID IS NOT SWITCHABLE. It is how somebody who does not
       know what to search for gets started — the product's front door rather
       than a section competing for space. */
    check(!rows.includes('Browse services'),
      'the category grid is not offered as a switch',
      'Browse services is switchable again');

    const switches = await pg.$$eval('input[data-home-pref]', (els) =>
      els.map((e) => e.dataset.homePref + ':' + (e.checked ? 'on' : 'off')));
    check(switches.join(',') === 'live:on,owed:on,again:on',
      'all three switches default on',
      `switches read "${switches.join(',')}", expected all three on by default`);

    /* NO PREVIEW THUMBNAILS. Each switch briefly carried a miniature of the
       Home section it controls — an icon block, a gold eyebrow and grey bars.
       The intent was choosing by looking; what it produced was three abstract
       boxes of rectangles that had to be decoded before they explained
       anything, and a reader who has to work out what a picture means is worse
       off than one reading three plain words. */
    const previews = await pg.$$eval('.pv', (e) => e.length);
    check(previews === 0, 'no abstract preview boxes',
      `${previews} preview boxes are back — they had to be decoded to be read`);
  }

  console.log('\n2c. Payment settings and Legal are behind their own rows');
  {
    /* WITH A PIN ALREADY SET. The fixture starts without one, and the "forgot
       it" row is deliberately absent until one exists — a row offering to
       email a "change your PIN" link to somebody who has never made one does
       nothing. So the state has to be chosen here rather than inherited. */
    await pg.evaluate(() => fetch('/__wallet/pin', { method: 'POST' }));
    await go('#/payment-settings');
    await pg.reload({ waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1300);
    const pay = await labels(pg);
    /* THE PIN, NOT A DOOR TO THE WALLET. EBUPAY is already a tab, permanently
       in the bar, so a row pushing to it was a second way to reach somewhere
       one tap away and left this screen with nothing of its own. Two rows now:
       set or change it, and the way back when it has been forgotten. */
    check(pay.length === 2 && /payment PIN/i.test(pay[0]) && /forgot/i.test(pay[1]),
      `Payment settings is the PIN and the way back ("${pay.join('" · "')}")`,
      `Payment settings reads "${pay.join(' · ')}"`);
    const payWords = await pg.evaluate(() =>
      (document.querySelector('#view').innerText.match(/\S+/g) || []).length);
    check(payWords <= 45, `${payWords} words`,
      `${payWords} words on Payment settings`);

    await go('#/legal');
    const docs = await pg.$$eval('#view a.row', (e) => e.length);
    check(docs >= 2, `${docs} legal documents, on their own screen`,
      `${docs} documents on #/legal — they were open on Settings before`);
  }

  /* ── 2d. Forgetting the payment PIN ──────────────────────────────────────
   *
   * The whole journey, driven: ask for a link, open the link, set a PIN, and
   * separately open a DEAD link. Three things here are invisible from source
   * and each one strands somebody:
   *
   *   · The row must not fire twice for one tap. Each request retires the last
   *     link, so a double-fire kills the link it just sent.
   *   · Opening the emailed link cold must land on the keypad set up as a
   *     RESET — no "current PIN" step, because not knowing it is the point.
   *   · A dead link must take somebody OFF the keypad. Leaving them typing
   *     into a pad that can never succeed is the cruellest version of it, and
   *     nothing on screen would say so.
   */
  console.log('\n2d. Forgetting the payment PIN');
  {
    await pg.evaluate(() => fetch('/__wallet/pin', { method: 'POST' }));
    await go('#/payment-settings');
    await pg.reload({ waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1300);

    // Count the requests the row actually makes.
    const asks = [];
    const onReq = (r) => { if (/wallet\/pin\/forgot/.test(r.url())) asks.push(r.url()); };
    pg.on('request', onReq);
    /* BOTH CLICKS IN ONE EVALUATE, synchronously. Two separate `pg.click`
       calls are two round trips with actionability checks between them, and on
       a local stub the first request finishes in that gap — so the button is
       enabled again by the second click and the check measures nothing. A real
       double-tap is two clicks inside the same tick, which is this. */
    await pg.evaluate(() => {
      const b = document.querySelector('[data-pin-forgot]');
      b.click();
      b.click();
    });
    await pg.waitForTimeout(900);
    pg.off('request', onReq);

    check(asks.length === 1,
      'one tap is one email, even double-tapped',
      `the row fired ${asks.length} requests — each one retires the last link, so the one `
      + 'already in the inbox is dead before it is opened');

    const said = await pg.evaluate(() => document.body.innerText);
    check(/emailed you a link/i.test(said),
      'and it says so, in the words the server chose',
      'nothing on screen says an email went out');

    /* THE LINK, OPENED COLD. A reload, because this is somebody arriving from
       a mail app with no state at all — the case the pad has to set itself up
       for on its own. */
    await pg.goto(`${BASE}#/payment-pin/STUBTOKEN`, { waitUntil: 'domcontentloaded' });
    await pg.reload({ waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1300);

    const title = await pg.$eval('.pin-title', (e) => e.textContent.trim()).catch(() => '');
    check(/new PIN/i.test(title),
      `the emailed link opens the keypad as a reset ("${title}")`,
      `the link opened on "${title}" — it must not ask for the current PIN, because not `
      + 'knowing it is the reason somebody is here');
    const keys = await pg.$$eval('[data-pin-key]', (e) => e.length);
    check(keys === 11, `with the full keypad (${keys} keys)`, `${keys} keys on the pad`);

    // Type it twice and land back on Payment settings with a PIN.
    for (const d of ['7', '2', '8', '4', '7', '2', '8', '4']) {
      // eslint-disable-next-line no-await-in-loop
      await pg.click(`[data-pin-key="${d}"]`);
    }
    await pg.waitForTimeout(1200);
    const landed = await pg.evaluate(() => location.hash);
    check(/payment-settings/.test(landed),
      'setting the new PIN lands back on Payment settings',
      `after the reset the page is at "${landed}"`);
    check(!/STUBTOKEN/.test(landed),
      'and the spent token is gone from the address',
      'the spent token is still in the URL — a refresh replays a dead link and shows an error '
      + 'for something that worked');

    /* THE DEAD LINK. Same URL, and the stub has now spent it. */
    await pg.goto(`${BASE}#/payment-pin/STUBTOKEN`, { waitUntil: 'domcontentloaded' });
    await pg.reload({ waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1300);
    for (const d of ['7', '2', '8', '4', '7', '2', '8', '4']) {
      // eslint-disable-next-line no-await-in-loop
      await pg.click(`[data-pin-key="${d}"]`);
    }
    await pg.waitForTimeout(1200);
    const afterDead = await pg.evaluate(() => location.hash);
    check(/payment-settings/.test(afterDead),
      'a dead link takes somebody off the keypad rather than leaving them typing',
      `a spent link left the page at "${afterDead}" — the pad can never succeed from there`);
    const stillSignedIn = await pg.evaluate(() => !/\/login/.test(location.pathname));
    check(stillSignedIn,
      'and it does not sign them out of the account they need to ask for a new one',
      'a dead reset link signed the client out');

    /* PUT THE FIXTURE BACK. This section is the only one that gives the wallet
       a PIN, and section 4 is written against a wallet WITHOUT one — it checks
       that a wallet nobody can pay from says so. Leaving the PIN behind makes
       that assertion fail for a reason that has nothing to do with it. */
    await pg.evaluate(() => fetch('/__wallet/reset', { method: 'POST' }));
  }

  /* THE LOOP. Turn Browse off, walk to Home, and look for the category grid.
     Nothing about this is provable from source: the switch could persist
     perfectly and Home could ignore it. */
  {
    await go('#/home');
    const before = await pg.$$eval('[class*="lv-"]', (e) => e.length);
    check(before > 0, `Home shows the live-job block to begin with (${before} parts)`,
      'Home shows no live job at all — this check cannot prove anything');

    await go('#/home-settings');
    await pg.click('input[data-home-pref="live"]');
    await pg.waitForTimeout(200);

    await go('#/home');
    const after = await pg.$$eval('[class*="lv-"]', (e) => e.length);
    check(after === 0, 'switching Live bookings off removes it from Home',
      `Live bookings is off and Home still paints ${after} parts of it — the switch does nothing`);

    /* AND THE CATEGORY GRID DID NOT MOVE. Measured HERE, with the switch off,
       not after it is restored: a grid wrongly gated on this preference looks
       perfectly normal once the switch is back on, so checking at the end
       proves nothing. The grid is not switchable at all — it is the product's
       front door — so nothing anybody does on that screen may take it away. */
    const gridWhileOff = await pg.$$eval('.cats .cat', (e) => e.length);
    check(gridWhileOff > 0, `the category grid is untouched by it (${gridWhileOff} tiles)`,
      'turning Live bookings off also removed the category grid — the grid is not switchable');

    // And it SURVIVES a reload, which is the difference between a preference
    // and a thing that resets the moment somebody closes the tab.
    await go('#/home');
    const afterReload = await pg.$$eval('[class*="lv-"]', (e) => e.length);
    check(afterReload === 0, 'and it survives a reload',
      'the preference was forgotten on reload — it is not being stored');

    await go('#/home-settings');
    await pg.click('input[data-home-pref="live"]');
    await pg.waitForTimeout(200);
    await go('#/home');
    const restored = await pg.$$eval('[class*="lv-"]', (e) => e.length);
    check(restored === before, 'switching it back on brings it back',
      `switched back on and Home paints ${restored} parts, expected ${before}`);

  }

  /* ── 3. Customer care ───────────────────────────────────────────────── */
  console.log('\n3. Customer care');
  await go('#/care');
  {
    const rows = await labels(pg);
    for (const want of ['Chat on WhatsApp', 'Email support', 'Safety']) {
      check(rows.includes(want), `"${want}" is here`, `"${want}" is missing from Customer care`);
    }

    const qs = await pg.$$eval('.faq', (e) => e.length);
    check(qs >= 15, `${qs} questions`, `only ${qs} questions — the FAQ is not rendering`);

    /* THE HUMANS ABOVE THE QUESTIONS. Somebody with a real problem should not
       scroll past nineteen questions that are not theirs to find the way out. */
    const talkFirst = await pg.evaluate(() => {
      const talk = document.querySelector('.group-title');
      const faq = document.querySelector('.faq');
      if (!talk || !faq) return null;
      return talk.compareDocumentPosition(faq) & Node.DOCUMENT_POSITION_FOLLOWING ? true : false;
    });
    check(talkFirst === true, '"Talk to us" comes before the questions',
      'the FAQ is above the ways to reach a person');

    // An answer is hidden until its question is opened, and opening it works.
    const shut = await pg.$eval('.faq', (e) => e.open);
    check(shut === false, 'answers start closed', 'an answer is open before anybody asked');
    await pg.click('.faq > .faq-q');
    await pg.waitForTimeout(250);
    const opened = await pg.$eval('.faq', (e) => e.open && e.innerText.trim().length > 80);
    check(opened, 'tapping a question reveals its answer',
      'tapping a question did not open it — nineteen answers are unreachable');
  }

  /* ── 4. EBUPAY, the wallet ───────────────────────────────────────────
   *
   * It was a placeholder saying COMING SOON. It is a real wallet now, and the
   * things that can go wrong are different: a balance that renders as zero
   * while it loads, a PIN prompt that does not appear on a wallet without one,
   * an activity list that hides a failed attempt.
   */
  console.log('\n4. EBUPAY');
  await go('#/ebupay');
  {
    const text = await pg.evaluate(() => document.querySelector('#view').innerText);

    /* THE BALANCE IS THE SCREEN. Somebody opened this to see one number. */
    const amount = await pg.$eval('.wal-amount', (e) => e.textContent.trim()).catch(() => null);
    check(/₦/.test(amount || ''), `the balance is shown (${amount})`,
      'no balance on the EBUPAY screen');
    /* AND IT IS THE SERVER'S FIGURE, not a zero this screen invented while it
       waited. A wallet that flashes ₦0.00 has told somebody their money is
       gone, for one frame. */
    check(!/^₦\s*0(\.00)?$/.test(amount || ''), 'and it is not a placeholder zero',
      'the balance rendered as ₦0 against a funded wallet');

    const size = await pg.$eval('.wal-amount', (e) => parseFloat(getComputedStyle(e).fontSize))
      .catch(() => 0);
    check(size >= 36, `it is set large enough to be the point of the screen (${Math.round(size)}px)`,
      `the balance renders at ${Math.round(size)}px — it is the reason somebody opened this`);

    const acts = await pg.$$eval('.wal-act', (els) => els.map((e) => e.innerText.trim()));
    check(acts.length === 2, `two actions under the thumb: ${acts.join(' · ')}`,
      `${acts.length} actions on the wallet, expected 2`);

    check(/activity/i.test(text), 'the ledger is on the screen',
      'no activity list — a balance with no history cannot answer "where did it go"');
    const rows = await pg.$$eval('.wal-row', (e) => e.length);
    check(rows >= 3, `${rows} movements listed`, `${rows} movements listed, expected the fixture's 3`);

    /* A WALLET WITH NO PIN SAYS SO. Without a PIN nothing can be paid from
       the balance, and a client discovering that at the moment they try to pay
       has been let down by this screen. */
    const prompt = await pg.$('[data-pin-set]');
    check(Boolean(prompt), 'a wallet with no PIN prompts for one',
      'no PIN prompt on a wallet that cannot pay for anything yet');

    const lit = await pg.$$eval('.tab[aria-selected="true"] span', (e) =>
      e.map((x) => x.textContent.trim())[0]);
    check(lit === 'EBUPAY', 'the EBUPAY tab lights itself',
      `the lit tab on #/ebupay is "${lit}"`);
  }

  /* ── 4b. Adding money: BOTH rails, and the one that has to work alone ───
   *
   * This was reported from the live site as "the add money endpoint doesn't
   * work, it says something wrong try again later" — and the cause was that a
   * dedicated virtual account needs a Paystack feature that is an APPROVAL
   * rather than a switch. The route treated it as guaranteed, so on a business
   * without it the whole sheet died. Both rails are checked here, and the
   * second one is checked with the first one TURNED OFF, which is the state
   * the live business was actually in.
   */
  console.log('\n4b. Adding money');
  {
    await go('#/ebupay');
    await pg.click('[data-fund]');
    await pg.waitForTimeout(700);
    const acct = await pg.$eval('.wal-acct-no', (e) => e.textContent.replace(/\s+/g, ''))
      .catch(() => null);
    check(/^\d{10}$/.test(acct || ''), `a 10-digit account number to transfer to (${acct})`,
      'no account number in the Add money sheet — there is nothing to transfer to');

    /* THE TRANSFER RAIL STILL HAS NO AMOUNT ATTACHED — the client sends what
       they like and the webhook credits what arrived. The field below it
       belongs to the CARD rail, which is a checkout and cannot exist without
       a figure. Two rails, one of them amountless, in one sheet. */
    const amountField = await pg.$('.sheet input[data-in]');
    check(Boolean(amountField), 'and an amount field for the card rail',
      'no amount field — the card rail cannot start a checkout without one');
    const mode = amountField && await amountField.getAttribute('inputmode');
    check(mode === 'numeric', 'which opens a numeric keypad',
      `the amount field asks for inputmode="${mode}" — a naira figure wants digits`);

    await pg.click('.sheet [data-x]');
    await pg.waitForTimeout(300);
  }

  console.log('\n4c. …and the card rail works with no transfer account at all');
  {
    // The live state: Paystack has not approved dedicated accounts for this
    // business. Add money must still be a working feature.
    await pg.goto('http://localhost:4601/__wallet/notransfer');
    await go('#/ebupay');
    await pg.click('[data-fund]');
    await pg.waitForTimeout(700);

    const acct = await pg.$('.wal-acct-no');
    check(!acct, 'no account number is invented when Paystack has not issued one',
      'an account number appeared for a business with no dedicated accounts');
    const said = await pg.$eval('.sheet', (e) => e.innerText);
    check(/card/i.test(said) && !/something went wrong/i.test(said),
      'the sheet says so plainly and points at the card rail',
      `the sheet reads "${said.replace(/\s+/g, ' ').slice(0, 90)}"`);

    /* AN EMPTY AMOUNT PUTS THE SHEET BACK. sheet() removes its own markup
       before it resolves, so a bare toast leaves somebody who tapped Add by
       card with nothing typed staring at the wallet, having to find the button
       again to correct one thing. */
    await pg.click('.sheet [data-ok]');
    await pg.waitForTimeout(900);
    check(Boolean(await pg.$('.sheet input[data-in]')),
      'an empty amount reopens the sheet rather than dumping you on the wallet',
      'tapping Add by card with nothing typed closed the sheet and left it closed');

    /* THE MAIN BUTTON IS THE IN-APP TRANSFER: an amount, then an account
       number on a page of its own, never a link. */
    await pg.fill('.sheet input[data-in]', '5000');
    await pg.click('.sheet [data-ok]');
    await pg.waitForTimeout(1200);
    const trHash = await pg.evaluate(() => location.hash);
    check(/^#\/transfer\/EBUT-[A-Z0-9]{12}$/.test(trHash) && Boolean(await pg.$('.tr-number')),
      'Add by bank transfer opens the transfer page with an account number to copy',
      `Add by bank transfer went to ${trHash} with no account number on it`);

    // And the card is still there, as the alternative: it leaves for the gateway.
    await go('#/ebupay');
    await pg.click('[data-fund]');
    await pg.waitForTimeout(700);
    await pg.fill('.sheet input[data-in]', '5000');
    await pg.click('.sheet [data-alt]');
    await pg.waitForTimeout(900);
    check(/__checkout/.test(pg.url()), `Add by card leaves for the gateway (${pg.url().split('/').pop()})`,
      `Add by card went nowhere — still on ${pg.url()}`);

    await pg.goto('http://localhost:4601/__wallet/transfer');
  }

  /* ── 4d. Paying a job from the balance ────────────────────────────────
   *
   * The whole point of the wallet, and the one flow where a mistake costs real
   * money. Four things here are invisible from source:
   *
   *   · "Pay a job" used to be a shortcut into Bookings — every job ever, most
   *     of them paid. It is its own screen of what is OWED now.
   *   · The EBUPAY rail must appear on the booking, ABOVE the account number,
   *     and only when the balance covers the bill.
   *   · A wrong PIN must leave somebody ON the keypad; anything else must take
   *     them off it.
   *   · Paying must actually settle: balance down, ledger row, booking paid.
   */
  console.log('\n4d. Paying a job from the balance');
  {
    await pg.goto('http://localhost:4601/__wallet/reset');
    /* CLICKED, not typed into the address bar. "Pay a job" used to be a
       shortcut into Bookings — the whole list, every job ever, most of them
       paid and closed — and navigating straight to #/pay would prove the
       screen exists while leaving the button pointing anywhere at all. */
    await go('#/ebupay');
    await pg.click('.wal-act[data-go]');
    await pg.waitForTimeout(900);
    check(/#\/pay$/.test(pg.url()), 'the Pay a job action reaches its own screen',
      `"Pay a job" went to ${pg.url().split('#').pop()} — the owed jobs are on #/pay`);
    const owed = await pg.$$eval('#view .row[data-booking]', (els) => els.length);
    check(owed >= 1, `${owed} booking waiting on payment`,
      'the Pay a job screen lists nothing — it is filtering for the wrong stage');
    const bal = await pg.$eval('.pay-bal .val', (e) => e.textContent.trim()).catch(() => '');
    check(/₦/.test(bal), `the balance is on it (${bal})`, 'no balance on the Pay a job screen');

    /* SHORT. The fixture's ₦24,500 does not cover a ₦25,000 bill, and the
       booking must NOT offer a Pay button it knows will be refused. */
    await go('#/booking/EBU-BILL01');
    const shortRail = await pg.$('.pay-rail.is-short');
    const payBtn = await pg.$('[data-pay-wallet]');
    check(Boolean(shortRail) && !payBtn,
      'a balance short of the bill offers Add money, not Pay',
      payBtn ? 'a wallet ₦500 short still offers to pay the job' : 'no EBUPAY block at all on an unpaid booking');

    /* COVERED. Same screen, funded wallet: now it leads, and it leads ABOVE
       the account number — a balance is four digits and done, a transfer is a
       banking app and a minute. */
    await pg.goto('http://localhost:4601/__wallet/rich');
    await pg.goto('http://localhost:4601/__wallet/pin');
    await go('#/booking/EBU-BILL01');
    /* AND THE TRANSFER IS THE IN-APP ONE, in the bar: an account number for
       exactly this bill on its own page (#/transfer), never a link. Quiet
       there while EBUPAY covers the bill (one gold button), and the booking's
       own account number is not drawn beside it, so one bill never shows two
       numbers to send money to. */
    const pay = await pg.evaluate(() => {
      const bar = document.querySelector('.bk-bar [data-pay-transfer]');
      return {
        rail: !!document.querySelector('[data-pay-wallet]'),
        acct: !!document.querySelector('.pay-acct'),
        bar: !!bar,
        quiet: bar ? bar.classList.contains('btn-quiet') : null,
      };
    });
    check(pay.rail && pay.bar && pay.quiet && !pay.acct,
      'a funded wallet leads; the in-app transfer waits, quiet, in the bar; one account number at most',
      !pay.rail ? 'the EBUPAY rail is missing'
        : !pay.bar ? 'no "Pay by transfer" in the bar for a signed-in client'
          : !pay.quiet ? 'the transfer is gold while EBUPAY covers the bill: two gold buttons'
            : 'the booking\'s own account number is drawn beside the in-app transfer');

    /* ONE GOLD BUTTON ON A SCREEN. Both rails were full-width gold, eight
       inches apart — two equally loud answers to "how do I pay", and gold in
       this system means LIVE or OWED rather than "a button". Measured, because
       a class name proves nothing about what actually paints: `.btn-quiet`
       could be dropped from the stylesheet and this would still read right in
       the source. */
    const golds = await pg.evaluate(() => {
      /* THE BLOCK IS FOUND BY ITS RAILS, not by the word "Payment". Matching on
         the text picked the booking's HEADER card, because the stage pill on an
         unpaid job reads "Payment due" — so this counted the buttons in a card
         that has none and reported zero. */
      const rail = document.querySelector('#view [data-pay-wallet], #view .pay-rail, #view .pay-acct');
      const block = (rail && rail.closest('.card')) || document.getElementById('view');
      if (!block) return -1;
      /* FILLED vs OUTLINED, which is the whole distinction: the primary is a
         solid gold ground and every quieter button is transparent. Comparing
         against the --gold hex would also pass on a button someone filled with
         a different colour, which is not the property being defended. */
      return [...block.querySelectorAll('.btn, [data-pay-wallet]')]
        .filter((b) => {
          const bg = getComputedStyle(b).backgroundColor.replace(/\s+/g, '');
          return bg !== 'rgba(0,0,0,0)' && bg !== 'transparent';
        }).length;
    });
    check(golds === 1, `one gold button on the payment block (${golds})`,
      `${golds} gold buttons on the payment block — gold means LIVE or OWED, not "a button"`);

    /* A WRONG PIN STAYS ON THE KEYPAD. */
    await pg.click('[data-pay-wallet]');
    await pg.waitForTimeout(500);
    check(Boolean(await pg.$('.pin-screen')), 'tapping it opens the full-screen keypad',
      'no keypad — the payment cannot be confirmed');
    const said = await pg.$eval('.pin-sub', (e) => e.textContent);
    check(/₦/.test(said) && /EBU-BILL01/.test(said),
      `the keypad says what is being paid (${said})`,
      `the keypad says "${said}" — it must name the amount and the job`);

    for (const k of ['9', '9', '9', '9']) await pg.click(`[data-pin-key="${k}"]`);
    await pg.waitForTimeout(700);
    /* AND IT DOES NOT SIGN YOU OUT. This is the bug this section found: the
       server answered 401 for a wrong PIN, and a 401 on this API means "your
       session has expired" to the client, so mistyping four digits threw the
       client to /login and lost the booking they were paying for. */
    check(!/\/login/.test(pg.url()), 'a wrong PIN does not sign you out',
      `a wrong PIN sent the client to ${pg.url()} — it was read as an expired session`);
    check(Boolean(await pg.$('.pin-screen')), 'a wrong PIN leaves you on the keypad',
      'a wrong PIN threw you off the keypad — the fix is to type different digits');
    const err = await pg.$eval('.pin-error', (e) => e.textContent.trim()).catch(() => '');
    check(/not right/i.test(err), `and says so (${err})`, `the wrong-PIN error reads "${err}"`);

    /* THE RIGHT ONE PAYS, and everything downstream of it moves.
       WATCH WHAT IS SENT. The amount is the SERVER'S to read off the job
       (walletController failsafe 3) — a client that could name its own figure
       could name a smaller one, and a request body carrying `amount` is the
       shape of that bug however carefully the server ignores it today. */
    let payBody = null;
    pg.on('request', (r) => {
      if (/\/wallet\/pay$/.test(r.url()) && r.method() === 'POST') {
        try { payBody = JSON.parse(r.postData() || '{}'); } catch { payBody = {}; }
      }
    });
    for (const k of ['1', '2', '3', '4']) await pg.click(`[data-pin-key="${k}"]`);
    await pg.waitForTimeout(1600);
    check(payBody && !('amount' in payBody),
      `the payment names the job and the PIN, never a figure (${Object.keys(payBody || {}).join(', ')})`,
      payBody ? 'the client sent its own amount with the payment' : 'no payment request was made at all');
    check(!(await pg.$('.pin-screen')), 'the right PIN leaves the keypad',
      'still on the keypad after a successful payment');
    const after = await pg.evaluate(() => document.querySelector('#view').innerText);
    check(/paid/i.test(after) && !/Bank transfer to/i.test(after),
      'and the booking now reads as paid, with the rails gone',
      'the booking still asks for money after it was paid');

    await go('#/ebupay');
    const spent = await pg.$eval('.wal-amount', (e) => e.textContent.trim());
    check(!/90,000/.test(spent), `the balance came down (${spent})`,
      `the balance is still ${spent} after paying ₦25,000`);
    const ledger = await pg.evaluate(() => document.querySelector('#view').innerText);
    check(/EBU-BILL01/.test(ledger), 'and the ledger carries the payment',
      'nothing in the activity list mentions the job that was just paid');

    await go('#/pay');
    const left = await pg.$$eval('#view .row[data-booking]', (els) => els.length);
    check(left === owed - 1, `Pay a job is down to ${left}`,
      `Pay a job still lists ${left} of ${owed} — a paid job is still asking to be paid`);

    /* ── AND A WALLET WITH NO PIN, REACHED WITH A THUMB ALREADY ON THE PAD ──
     *
     * `startPayPin` checks `hasPin` first, but it cannot guarantee it: the
     * wallet it read may be stale, or the PIN may exist on another device. The
     * server's 428 for that carries DIRECTIONS — "Account, then Settings, then
     * Payment settings" — which is right for an API and wrong for somebody
     * standing at the door. The screen has to become the create flow in place.
     */
    await pg.goto('http://localhost:4601/__wallet/reset');
    await pg.goto('http://localhost:4601/__wallet/rich');

    /* FIRST, THE ORDINARY PATH: no PIN yet, so tapping Pay must open the
       CREATE pad rather than a pay pad that is going to be refused. */
    await pg.goto('http://localhost:4601/__wallet/nopin');
    await go('#/booking/EBU-BILL01');
    const rail = await pg.$('[data-pay-wallet]');
    if (rail) {
      await rail.click();
      await pg.waitForTimeout(600);
      const t = await pg.$eval('.pin-title', (e) => e.textContent.trim()).catch(() => '');
      check(/choose a pin/i.test(t),
        'a wallet with no PIN opens the create pad, not a pay pad that will be refused',
        `tapping Pay on a wallet with no PIN opened "${t}"`);
    } else {
      bad('the EBUPAY rail vanished before the no-PIN case could be driven');
    }

    /* THEN THE DISAGREEMENT, which is what the 428 handler is actually for:
       the page holds a wallet saying a PIN exists and the server says it does
       not. Without `/__wallet/stale` that branch is unreachable — the
       client-side check above catches every case a knob can otherwise make. */
    await pg.goto('http://localhost:4601/__wallet/stale');
    await pg.goto(BASE + '#/booking/EBU-BILL01', { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1500);
    if (await pg.$('[data-pay-wallet]')) {
      await pg.click('[data-pay-wallet]');
      await pg.waitForTimeout(600);
      for (const k of ['1', '2', '3', '4']) await pg.click(`[data-pin-key="${k}"]`);
      await pg.waitForTimeout(1000);
      const still = Boolean(await pg.$('.pin-screen'));
      const title = still ? await pg.$eval('.pin-title', (e) => e.textContent.trim()) : '';
      check(still && /choose a pin/i.test(title),
        'a server that refuses for want of a PIN turns the pad into the create flow, in place',
        still
          ? `the pad says "${title}" — it should have become "Choose a PIN"`
          : 'it left the keypad and read the server\'s directions out on the booking');
    } else {
      bad('the EBUPAY rail vanished before the stale-wallet case could be driven');
    }

    await pg.goto('http://localhost:4601/__wallet/reset');
  }

  /* ── 5. Five tabs, in the brief's order, each reaching its view ──────── */
  console.log('\n5. The tab bar');
  {
    // BACK ON THE ACCOUNT FIRST. The section above ends on a stub knob, which
    // is a JSON page with no tab bar on it — and every assertion here would
    // then read "" and fail for the wrong reason.
    await go('#/ebupay');
    const tabs = await pg.$$eval('.tab', (els) => els.map((e) => ({
      view: e.dataset.view,
      label: (e.querySelector('span') || {}).textContent || '',
    })));
    check(tabs.map((t) => t.view).join(',') === 'home,chats,bookings,ebupay,account',
      'five tabs, in order: Home · Chat · Bookings · EBUPAY · Account',
      `tab order is ${tabs.map((t) => t.view).join(' · ')}`);
    check(tabs.map((t) => t.label.trim()).join(',') === 'Home,Chat,Bookings,EBUPAY,Account',
      'each one is labelled as the brief named it',
      `labels are ${tabs.map((t) => t.label.trim()).join(' · ')}`);

    /* A tab whose view is missing from VIEWS renders an EMPTY screen, which is
       what this catches. The bar is low on purpose: EBUPAY is deliberately
       seven words, and how much each screen should say is section 4's job,
       not this one's. */
    for (const t of tabs) {
      await go('#/' + t.view);
      const n = await pg.evaluate(() => document.querySelector('#view').innerText.trim().length);
      check(n > 20, `"${t.view}" renders a screen`,
        `"${t.view}" renders ${n} characters — the view is missing from VIEWS`);
    }
  }

  /* ── 6. The top bar, and how big a title actually renders ────────────
   *
   * MEASURED, not asserted about the stylesheet. Both of these were reported
   * from a real phone rather than found in review, and neither is visible in
   * the source: `.mast-title.is-caps` was set to .74em on an optical argument
   * that turned out to be wrong by eye, and the top bar is a shared element
   * three screens do not want. A rule that stops applying — a renamed view, a
   * `body[data-view]` that stops being set — leaves both looking exactly as
   * they did before it was fixed. */
  console.log('\n6. The top bar, and the size a title renders at');
  {
    const barOn = async (hash) => {
      await go(hash);
      return pg.evaluate(() => {
        const vis = (el) => !!el && getComputedStyle(el).display !== 'none' && el.offsetHeight > 0;
        const bar = document.querySelector('.topbar');
        return {
          view: document.body.dataset.view || null,
          brand: vis(document.querySelector('.topbar-brand')),
          book: vis(document.querySelector('.topbar [data-go="book"]')),
          bell: vis(document.getElementById('bellBtn')),
          barH: bar ? Math.round(bar.getBoundingClientRect().height) : -1,
        };
      });
    };

    const home = await barOn('#/home');
    check(home.view === 'home', 'the body carries the current view',
      `body[data-view] is "${home.view}" on #/home — the shell cannot tell which screen it is on`);
    check(home.brand && home.book && home.bell,
      'Home keeps the whole bar',
      'Home has lost part of the top bar, which was not the ask');

    const chats = await barOn('#/chats');
    check(!chats.brand, 'EBUCHAT drops the EBUTECH wordmark',
      'the EBUTECH wordmark is still above EBUCHAT');
    check(chats.book && chats.bell, 'and keeps Book a service and the bell',
      'EBUCHAT lost the bar controls, which were meant to stay');

    for (const hash of ['#/ebupay', '#/account']) {
      const s = await barOn(hash);
      check(!s.brand && !s.book && !s.bell, `${hash} has no bar furniture at all`,
        `${hash} still shows${s.brand ? ' the wordmark' : ''}`
        + `${s.book ? ' Book a service' : ''}${s.bell ? ' the bell' : ''}`);
      /* The ELEMENT stays — it carries env(safe-area-inset-top), which is what
         holds content out of a notch — but it must not still be 56px of
         chrome with nothing in it. */
      check(s.barH <= 8, `${hash} collapses the empty bar (${s.barH}px)`,
        `${hash} leaves ${s.barH}px of empty top bar`);
    }

    /* THE SIZE, in pixels, against a title on another screen. A ratio rather
       than an absolute: the display token can move, and what matters is that
       EBUCHAT is not visibly the runt beside "Bookings". */
    await go('#/bookings');
    const plain = await pg.$eval('.mast-title', (e) => parseFloat(getComputedStyle(e).fontSize));
    await go('#/chats');
    const caps = await pg.$eval('.mast-title', (e) => parseFloat(getComputedStyle(e).fontSize));
    check(caps / plain >= 0.9,
      `EBUCHAT renders at ${Math.round(caps)}px against Bookings' ${Math.round(plain)}px`,
      `EBUCHAT renders at ${Math.round(caps)}px against Bookings' ${Math.round(plain)}px `
      + '— it reads as a heading that failed to load, not as an optical correction');

    /* EBUPAY HAS NO SCREEN TITLE, and that is right: the balance IS the
       screen, so a heading above it would be a second thing competing with
       the one number somebody opened the tab for. It is therefore set AT
       display size — the size a screen title would have been.
       
       THIS USED TO DEMAND STRICTLY LARGER, and the balance was 58px against a
       40px title. That was asked to come down, and it should: nothing on this
       screen is competing with it, so the extra 18px was loudness rather than
       hierarchy. The app's balance is a flat 40 and this now matches it, which
       is the point — one client, two devices, one wallet. */
    await go('#/ebupay');
    const pay = await pg.$eval('.wal-amount', (e) => parseFloat(getComputedStyle(e).fontSize));
    check(pay >= plain, `the balance renders at ${Math.round(pay)}px, at display size`,
      `the balance renders at ${Math.round(pay)}px against a ${Math.round(plain)}px screen `
      + 'title — it is the reason somebody opened the tab, and it has fallen below '
      + 'the size a heading would have been');
  }

  /* Any JS error at all invalidates everything above: a screen that threw
     halfway through can still satisfy a selector count. */
  console.log('\n7. Nothing threw');
  check(jsErrs.length === 0, 'no page errors',
    `page errors: ${jsErrs.slice(0, 3).join(' | ')}`);

  await br.close();

  console.log(
    failures === 0
      ? '\nAccount split OK — three screens, ten rows moved and none left behind,\n'
        + 'the Home switches genuinely change Home and survive a reload, the FAQ\n'
        + 'opens, EBUPAY is honest, and all five tabs reach a real view.\n'
      : `\n${failures} problem(s).\n`,
  );
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
