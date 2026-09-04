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
    'js', '(hp.browse ? homeBrowse() : \'\') +', 'homeBrowse() +'],
  ['the preference never written',
    'js', 'window.localStorage.setItem(HOME_PREF_KEY, JSON.stringify(next));', 'void next;'],
  ['a preference defaulting to off',
    'js', "var out = { owed: true, again: true, browse: true };",
    "var out = { owed: true, again: true, browse: false };"],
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
  /* The previews gone, leaving three bare names to match against a screen you
     cannot see from here. */
  ['Homepage settings losing its previews',
    'js', "          homePreview(p.key) +\n", ""],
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
  ['the top bar returning to the account',
    'css', '[data-portal] body[data-view="ebupay"] .topbar,\n[data-portal] body[data-view="account"] .topbar {',
    '[data-portal] body[data-view="ebupay"] .topbar {'],

  // Marketing prose creeping back onto a screen for an unbuilt feature.
  ['EBUPAY growing copy again',
    'js', "'<h1 class=\"mast-title is-caps is-pay\">EBUPAY</h1>' +",
    "'<h1 class=\"mast-title is-caps is-pay\">EBUPAY</h1>' +\n      '<p class=\"hint\">Top up once and pay for services straight from your EBUTECH balance, with no account number to copy and no waiting for a transfer to land.</p>' +"],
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
