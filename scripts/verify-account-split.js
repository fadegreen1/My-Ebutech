// verify-account-split.js — does check-account-split.js actually catch anything?
//
// A check that has never failed proves nothing: it might be asserting on a
// selector that stopped matching two refactors ago and passing on an empty
// set. This breaks the account eight different ways, one at a time, and
// requires the check to fail on each. Every file is restored afterwards,
// including if this script throws.
//
// THE STUB IS RESTARTED between faults, because two of them are in files the
// stub serves and one is in the stub itself.
//
// Run: node scripts/verify-account-split.js
//   (slow — each fault drives a real browser through five screens)

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const F = {
  js: 'public/account-page.js',
  css: 'public/portal.css',
  ejs: 'views/pages/account.ejs',
};

/* [name, file, find, replace] — `find` must appear exactly once, or the fault
   was never injected and a "caught" result would be meaningless. */
const FAULTS = [
  ['a Home switch that changes nothing',
    'js', "(hp.live ? homeLive(live) : '') +", 'homeLive(live) +'],
  ['the preference never written',
    'js', 'window.localStorage.setItem(HOME_PREF_KEY, JSON.stringify(next));', 'void next;'],
  ['a preference defaulting to off',
    'js', "var out = { owed: true, again: true, live: true };",
    "var out = { owed: true, again: true, live: false };"],
  ['a moved row left behind on the account',
    'js', "h += group('App', [",
    "h += group('Help', [rowBtn('i-chat', 'Chat on WhatsApp', '', 'data-invite')]);\n    h += group('App', ["],
  ['the old "Terms and legal" wording',
    'js', "rowBtn('i-doc', 'Terms and legal notices', '', 'data-go=\"legal\"')",
    "rowBtn('i-doc', 'Terms and legal', '', 'data-go=\"legal\"')"],

  /* SETTINGS HOLDING ITS OWN CONTENTS AGAIN — the failure this restructure
     fixed. A list of doors becomes a page of everything the moment one door's
     contents are inlined back into it. */
  ['the Home switches back inline on Settings',
    'js', "return subHead('Settings') + group('', [",
    "return subHead('Settings') + viewHomeSettings() + group('', ["],
  ['the legal documents back open on Settings',
    'js', "rowBtn('i-doc', 'Terms and legal notices', '', 'data-go=\"legal\"'),",
    "rowBtn('i-doc', 'Terms and legal notices', '', 'data-go=\"legal\"'),\n    ]) + group('Legal', ((state.config||{}).legal||[]).map(function (d) { return rowExt('i-doc', d.title, '', d.url); })) + group('', ["],
  /* The Settings row drawn as a sun again. */
  ['the Settings row losing its gear',
    'js', "rowBtn('i-gear', 'Settings', '', 'data-go=\"settings\"')",
    "rowBtn('i-cog', 'Settings', '', 'data-go=\"settings\"')"],
  /* THE PREVIEW BOXES COMING BACK. Three abstract boxes of rectangles that
     had to be decoded before they explained anything — a reader who has to
     work out what a picture means is worse off than one reading three plain
     words. */
  ['the abstract preview boxes returning',
    'js', "'<div class=\"group\"><div class=\"group-body\">' +\n      HOME_PREF_LABELS.map",
    "'<div class=\"group\"><div class=\"group-body\">' +\n      '<div class=\"pv\"></div>' +\n      HOME_PREF_LABELS.map"],
  /* The category grid switchable again — it is the product's front door. */
  ['the category grid made switchable again',
    'js', "      homeBrowse() +\n      homePlace(c);",
    "      (hp.live ? homeBrowse() : '') +\n      homePlace(c);"],
  ['the tabs in the wrong order',
    'ejs', '<button class="tab" role="tab" data-view="ebupay" aria-selected="false">',
    '<button class="tab" role="tab" data-view="zzz" aria-selected="false">'],
  ['a tab whose view does not exist',
    'js', 'settings: viewSettings, care: viewCare, ebupay: viewEbupay,',
    'settings: viewSettings, care: viewCare,'],
  ['an FAQ answer that cannot be opened',
    'css', '[data-portal] .faq-q {\n  display: flex;',
    '[data-portal] .faq-q {\n  pointer-events: none;\n  display: flex;'],

  /* THE ONE THAT WAS ACTUALLY SHIPPED. `em` in `font-size` resolves against
     the PARENT, so this reads as "74% of 40px" and renders about 10px. It is
     invisible in review and looks, on a phone, like a heading that failed to
     load — which is how it was reported. Only a measurement catches it. */
  ['an all-caps title sized in `em` against its parent',
    'css', 'font-size: calc(var(--fs-display) * .95);', 'font-size: .74em;'],

  // The shell cannot tell which screen it is on, so no per-view rule applies.
  ['the body no longer carrying the current view',
    'js', 'document.body.dataset.view = state.view;', 'void state.view;'],

  // The top bar comes back on a screen that asked for none of it.
  /* THE BAR BACK ON THE ACCOUNT. EBUPAY, the account and the keypad each drop
     the shared top bar; putting the account's selector back is the regression.
     Anchored on the `> *` rule rather than on the block above it, because that
     block grew a third selector when the keypad became a full screen and this
     fault silently stopped applying — which is exactly the failure this file
     exists to catch, caught on itself. */
  ['the top bar returning to the account',
    'css', '[data-portal] body[data-view="ebupay"] .topbar > *,\n[data-portal] body[data-view="account"] .topbar > *,',
    '[data-portal] body[data-view="ebupay"] .topbar > *,'],

  /* THE WALLET SHOWING A NUMBER IT INVENTED. A balance that renders zero while
     the real one is still in flight has told somebody their money is gone. */
  ['the balance falling back to a locally invented zero',
    'js', "'<div class=\"wal-amount\">' + esc(naira(w.balance)) + '</div>' +",
    "'<div class=\"wal-amount\">' + esc(naira(0)) + '</div>' +"],
  /* The wallet never fetched, so the screen renders its loading state forever
     — which is what happens if the view is dropped from enterView(). */
  ['the wallet never loaded on arrival',
    'js', "    if (view === 'ebupay') {\n      Promise.all([loadWallet(), loadWalletEntries()]).then(render);\n    }",
    "    if (view === 'never-ebupay') {\n      Promise.all([loadWallet(), loadWalletEntries()]).then(render);\n    }"],
  /* The PIN prompt gone from a wallet that cannot pay for anything yet. */
  ['no PIN prompt on a wallet with no PIN',
    'js', "    if (!w.hasPin) {\n      h += '<button class=\"row row-prompt\" data-pin-set>' +",
    "    if (false) {\n      h += '<button class=\"row row-prompt\" data-pin-set>' +"],

  /* ── PAYING FROM THE BALANCE ────────────────────────────────────────────
     The flow where a mistake costs real money, so every one of its rules gets
     a fault. */

  /* THE COSTLY ONE. Offer to pay a bill the balance cannot cover and the
     client taps, types a PIN, and is refused — after being told they could.
     The server would still refuse it, so no money is lost; what is lost is
     any reason to trust the screen. */
  /* Anchored on `ebupayCovers`, which is the ONE place the comparison lives —
     the rail draws from it and payDetails decides the gold from it. The anchor
     was `var enough = balance >= amount;` inside the rail, and extracting the
     shared function left it matching nothing: the fault stopped being injected
     and the line read as a pass until this verifier said "0 occurrences". */
  ['a Pay button offered on a balance that cannot cover the bill',
    'js', 'return (Number(w.balance) || 0) >= amount;', 'return true;'],

  /* The fastest rail buried under the slowest. A balance is four digits; a
     transfer is a banking app and a minute. */
  ['EBUPAY pushed below the account number',
    'js', 'return ebupayRail(p, code) + out;', 'return out + ebupayRail(p, code);'],

  /* The rail never drawn at all, because the wallet is never fetched on the
     one screen that needs it. Invisible in review — the markup is all still
     there, `state.wallet` is simply always null. */
  ['the wallet never loaded on an unpaid booking',
    'js', "        if (st && st !== 'none' && st !== 'paid') return loadWallet();",
    '        return null;'],

  /* "Pay a job" back to being a shortcut into the whole bookings list. */
  ['Pay a job pointing at every booking again',
    'js', '<button class="wal-act" data-go="pay">', '<button class="wal-act" data-go="bookings">'],

  /* The screen listing everything instead of what is owed — which also means
     a job stays on it after it has been paid. */
  ['Pay a job listing bookings that owe nothing',
    'js', "var owed = all.filter(function (b) { return b.stage === 'awaiting_payment'; });\n\n    var h = subHead('Pay a job'",
    "var owed = all.slice();\n\n    var h = subHead('Pay a job'"],

  /* A WRONG PIN THAT THROWS YOU OFF THE KEYPAD. The one failure whose fix is
     to type different digits, and the only one that should keep you there. */
  ['a wrong PIN throwing you off the keypad',
    'js', "        if (e.code === 'PIN_WRONG' || e.code === 'PIN_LOCKED') {", '        if (false) {'],

  /* THE CLIENT NAMING ITS OWN PRICE. The server reads the amount off the job
     and ignores the body, but a request that carries one is the shape of the
     bug — and the next person to write a handler may not ignore it. */
  ['the client sending its own amount with a payment',
    'js', "api('POST', CLIENT + '/wallet/pay', { code: code, pin: entered })",
    "api('POST', CLIENT + '/wallet/pay', { code: code, pin: entered, amount: 1 })"],

  /* THE RAIL THAT ALWAYS WORKS, removed. Without the amount field there is no
     card top-up — which is the exact state Add money was in when it answered
     "Something went wrong. Please try again later." on a business Paystack had
     not approved for dedicated accounts. */
  ['the card rail losing its amount field',
    'js', "      input: true,\n      inputMode: 'numeric',", '      input: false,'],

  /* TWO GOLD BUTTONS ON A PAYMENT SCREEN. Both rails were full-width gold,
     eight inches apart — two equally loud answers to "how do I pay", and gold
     in this system means LIVE or OWED rather than "a button". Caught by
     MEASURING what paints, so a `.btn-quiet` that stops being quiet in the
     stylesheet fails too. */
  ['the gateway button keeping the gold beside EBUPAY',
    'js', "'<a class=\"btn' + (walletLeads ? ' btn-quiet' : '') +", "'<a class=\"btn' + (false ? ' btn-quiet' : '') +"],
  /* And the class NAMED right while painting wrong. `[data-portal] .btn-quiet`
     is what makes it transparent on this surface; without it the base rule
     leaves a filled --surface button, which is a second solid block beside the
     gold one. Only a measurement catches this — the markup is unchanged. */
  ['btn-quiet losing its quiet in the stylesheet',
    'css', '[data-portal] .btn-quiet {\n  background: none;',
    '[data-portal] .btn-quiet {\n  background: var(--gold);'],

  /* A WALLET WITH NO PIN SENT TO A PAD THAT WILL BE REFUSED. Four digits, a
     round trip, and a sentence of directions — for a state the screen already
     knew about before it opened. */
  ['no PIN, and the pad opened to spend anyway',
    'js', '    if (!w.hasPin) return startPin(code);', '    if (false) return startPin(code);'],

  /* And the server's 428 read out verbatim on the booking. Its message is
     DIRECTIONS ("Account, then Settings, then Payment settings") — the right
     answer for an API, the wrong one for somebody with a finger on a keypad. */
  ['the server\'s directions read out instead of becoming the create flow',
    'js', "        if (e.code === 'PIN_REQUIRED') {", '        if (false) {'],

  /* An empty amount closing the Add money sheet for good. sheet() removes its
     own markup before it resolves, so there is nothing left to correct. */
  ['an empty amount closing the sheet with nowhere to go back to',
    'js', "      toast('Enter an amount to add by card.', 'error');\n      return fundSheet();",
    "      toast('Enter an amount to add by card.', 'error');\n      return null;"],

  /* ── Forgetting the PIN ─────────────────────────────────────────────── */

  /* The row missing altogether, so a forgotten PIN is a wallet nobody can
     spend from and no way back on the screen that owns the PIN. */
  ['no way back from a forgotten PIN',
    'js', '        (hasPin\n          ? \'<button class="row" data-pin-forgot>\'',
    '        (false\n          ? \'<button class="row" data-pin-forgot>\''],

  /* NOT DISABLED WHILE IT FLIES. One tap becomes two requests, the second
     retires the first link, and the email somebody is about to open is dead
     before they open it — with nothing anywhere saying so. */
  ['the forgot row firing twice for one tap',
    'js', '      if (forgotEl.disabled) return;\n      forgotEl.disabled = true;',
    '      if (forgotEl.disabled) return;'],

  /* The pad not setting itself up from the emailed token, so somebody arriving
     from their inbox is asked for the current PIN — the one they are here
     because they do not know. */
  ['the emailed link opening an ordinary PIN change',
    'js', '    if (state.param && pin.resetToken !== state.param) setupResetPin(state.param);',
    '    if (false) setupResetPin(state.param);'],

  /* A dead link leaving somebody on the keypad, typing into a pad that can
     never succeed. */
  ['a dead reset link leaving you on the keypad',
    'js', "      if (e.code === 'RESET_LINK_DEAD') {", '      if (false) {'],

  /* ── The EBUPAY prompt, and the browse tiles ────────────────────────── */

  /* No prompt at all: a client holding money they cannot spend, and nothing on
     the screen that owns their attention saying so. */
  ['Home saying nothing about a balance nobody can spend',
    'js', "    var id = walletState(w, owedTotal, !!promptStore().seenWallet);\n    if (!id) return null;",
    '    var id = null;\n    if (!id) return null;'],

  /* THE NAG. Closing it does nothing, so it is back on the next visit — which
     is the difference between a prompt and an advert. */
  ['closing the prompt not being remembered',
    'js', "      if (Date.now() - (seen.at || 0) < PROMPT_SNOOZE_MS) return null;",
    '      if (false) return null;'],

  /* Offered to somebody who has never booked: selling a wallet to solve a
     problem they do not have yet. */
  ['the prompt offered before the first booking',
    'js', '    if (!bookings) return null;', '    if (false) return null;'],

  /* A balance that cannot be spent going unmentioned while a lesser state is
     shown instead. */
  ['a stranded balance losing its priority',
    'js', "    if (balance > 0 && !w.hasPin) return 'stranded';",
    "    if (false) return 'stranded';"],

  /* The close inside the row that navigates, so half the taps meant to dismiss
     the card open EBUPAY instead. */
  ['the close swallowed by the row it sits in',
    'js', "      '<button class=\"hp-x\" data-prompt-x=\"' + esc(p.id) + '\" aria-label=\"Dismiss\">' +",
    "      '<button class=\"hp-x\" data-go=\"' + esc(p.copy.view) + '\" aria-label=\"Dismiss\">' +"],

  /* The spent token left in the address, so a refresh replays a dead link and
     shows an error for something that worked perfectly. */
  ['the spent token left in the address bar',
    'js', "         normally again from Payment settings. */\n      if (pin.resetToken) { pin.resetToken = null; go('payment-settings'); return; }",
    "         normally again from Payment settings. */\n      if (pin.resetToken) { return; }"],
];

const original = {};
for (const [k, rel] of Object.entries(F)) {
  original[k] = fs.readFileSync(path.join(ROOT, rel), 'utf8');
}
const restore = () => {
  for (const [k, rel] of Object.entries(F)) {
    fs.writeFileSync(path.join(ROOT, rel), original[k]);
  }
};

const restart = () => {
  // In a FILE, never inline: stubs.sh matches its own process list, so a
  // compound command carrying a stub's filename kills the caller.
  execFileSync('sh', [path.join(__dirname, 'stubs.sh')], { stdio: 'pipe' });
};

function checkPasses() {
  try {
    execFileSync('node', [path.join(__dirname, 'check-account-split.js')], { stdio: 'pipe' });
    return true;
  } catch { return false; }
}

let missed = 0;
try {
  restart();
  if (!checkPasses()) {
    console.log('  FAIL  the check does not pass on the real files — fix that first\n');
    process.exit(1);
  }
  console.log('  ok    the check passes on the real files\n');

  for (const [name, key, find, replace] of FAULTS) {
    const rel = F[key];
    const body = original[key];
    const hits = body.split(find).length - 1;
    if (hits !== 1) {
      console.log(`  FAIL  "${name}": the anchor appears ${hits} times in ${rel}, expected 1`);
      missed += 1;
      continue;
    }
    fs.writeFileSync(path.join(ROOT, rel), body.replace(find, replace));
    restart();
    const caught = !checkPasses();
    fs.writeFileSync(path.join(ROOT, rel), body);
    console.log(caught ? `  ok    caught: ${name}` : `  FAIL  MISSED: ${name}`);
    if (!caught) missed += 1;
  }
} finally {
  restore();
  try { restart(); } catch { /* the caller can bring them up again */ }
}

console.log(
  missed === 0
    ? `\nAll ${FAULTS.length} faults caught. The check is doing its job.\n`
    : `\n${missed} fault(s) went unnoticed — the check is weaker than it reads.\n`,
);
process.exit(missed === 0 ? 0 : 1);
