#!/usr/bin/env node
/**
 * check-dead-css.js — does every rule in the Swiss layer actually hit anything?
 *
 * WHY THIS EXISTS
 * ---------------
 * A design layer is written against markup you are holding in your head, and
 * the two drift. Two ways it went wrong here, both invisible:
 *
 *   1. A CLASS THAT DOES NOT EXIST. `.screen-sub` was styled for the booking
 *      detail's subtitle; the subtitle has no such class. The rule was valid
 *      CSS, applied to nothing, and the screen just quietly kept the old look.
 *   2. A SELECTOR THAT IS TOO SPECIFIC. `.pill-stage[data-stage]` coloured
 *      every lifecycle stage — except the customer account's stagePill() never
 *      sets data-stage, so the whole lifecycle rendered in one grey. En route,
 *      at your door and paid looked identical, and nothing anywhere failed.
 *
 * Neither shows up in a screenshot review, because what you see is a plausible
 * screen. So: walk every rule scoped to [data-portal], visit every screen in
 * BOTH portals, and report any selector that never matches an element.
 *
 * BOTH PORTALS, because the layer covers both. It used to be scoped to
 * `[data-portal="account"]` and swept the account alone; the worker portal
 * came across onto the same layer, bringing ~340 lines of new rules with it —
 * a duty switch, job blocks, an earnings hero, a credential, a payout account
 * — and a sweep that only walked the account would have reported every one of
 * them as dead while proving nothing about them.
 *
 * IT CANNOT BE A HARD FAILURE for every miss. Some rules are legitimately
 * state-dependent — an error card, a disabled control, a stage this fixture
 * does not reach. Those are listed under EXPECTED_UNMATCHED with the reason,
 * so an unexplained miss stands out and an explained one does not rot into
 * noise. Adding a selector to that list is a claim you have to justify.
 *
 * Run: node scripts/check-dead-css.js   (needs the account stub on 4601)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const CSS = path.join(__dirname, '..', 'public', 'portal.css');
const BASE = process.env.ACCOUNT_BASE || 'http://localhost:4601/account';
const WORKER = process.env.WORKER_BASE || 'http://localhost:4602/worker/dashboard';
const EXEC = process.env.CHROMIUM || '/opt/pw-browsers/chromium';

/** Every worker screen, plus its sign-in page. */
const WORKER_SCREENS = [
  '#/home', '#/jobs', '#/earnings', '#/account', '#/id',
  '#/chats', '#/chat/job-remote', '#/notifications', '#/payout',
  '#/profile', '#/settings',
  /* ONE JOB, and three of them, because a job screen is three different
     screens depending on where the work has got to. Jobs is a LIST now, so
     everything a job used to render inline — the labelled rows, the stage
     actions, the price form, the message line — lives only here. A sweep that
     walked `#/jobs` and stopped reported all of it as dead CSS, which is how
     this list came to be extended rather than the rules deleted.
       j-remote  assigned, remote: accept and decline
       j-onsite  assigned, on site: the travel buttons
       j-billing in progress: the price form and its running total */
  '#/job/j-remote', '#/job/j-onsite', '#/job/j-billing',
];
const WORKER_PAGES = ['/worker'];

/* Every screen the account can show, including the states the fixture only
   reaches through a code. A rule can only be proven live if something renders
   the markup it targets.

   A ROUTE IS NOT A STATE. Home alone is three different screens depending on
   how many jobs are running — a rail of cards, one job with the ETA as the
   headline, or the idle "what do you need done today?" sheet — and walking the
   route once only ever proves one of them. The first version did exactly that
   and reported the whole idle sheet as dead CSS. `setup` drives the fixture
   into the state the screen needs before it is measured. */
const SCREENS = [
  '#/home', '#/bookings', '#/account', '#/book',
  '#/categories', '#/category/cat-web', '#/search', '#/pro/EBU-WEB001',
  '#/profile', '#/addresses', '#/notifications', '#/security',
  // The account's two doors, and the wallet tab. Settings holds the only
  // switches outside Notifications; Customer care holds the only <details> in
  // the product; EBUPAY is the only screen built from `.pay-step`. None of
  // their markup exists anywhere else, so leaving them out of this sweep
  // reports every rule that styles them as dead.
  '#/settings', '#/care', '#/ebupay',
  /* THE LEDGER AND ONE RECEIPT. `#/ebupay` is the wallet screen and shows the
     newest rows only — every rule for the window chips, the kind segments, the
     search box, the window totals and the whole receipt exists on these two
     screens and nowhere else. Sweeping the wallet and stopping reported all of
     it as dead. */
  '#/wallet-history', '#/wallet-receipt/w1',
  // The three screens BEHIND Settings' rows. Settings is a list of doors now —
  // the switches, the EBUPAY row and the legal documents each live one level
  // down, and nothing that styles them exists anywhere else.
  '#/home-settings', '#/payment-settings', '#/legal',
  /* The money path. `#/pay` is the only screen with `.pay-bal` on it, and the
     keypad is the only thing in the product built from `.pin-*` — leave either
     out and every rule that styles them is reported as dead. */
  '#/pay', '#/payment-pin',
  '#/chats',
  // THE OPEN CONVERSATION, not just the inbox. Sweeping only '#/chats' proves
  // the list and nothing else, so every rule for a message bubble, the thread
  // header and the composer came back as dead CSS — twenty-odd findings for a
  // screen the sweep simply never opened.
  '#/chat/EBU-WEB001',
  '#/alerts',
  '#/booking/EBU-ROAD01',   // en route: ETA, travel line
  '#/booking/EBU-DOOR01',   // arrived: the arrival code
  '#/booking/EBU-BILL01',   // awaiting payment: transfer + card
  '#/booking/EBU-RATE01',   // completed: the rating form
  '#/booking/EBU-WAIT01',   // requested: no worker assigned
  '#/booking/EBU-PAST01',   // closed
  '#/booking/EBU-WEB001',   // remote, in progress
];

/* The four client auth pages. Same design, same scope, different shell — see
   views/partials/auth-shell-head.ejs for why they left the marketing one. */
const AUTH_PAGES = ['/login', '/create-account', '/forgot-password', '/verify-email'];

/* [hash, setup] — setup runs against the stub's control endpoints first. */
const STATES = [
  ['#/home', '/__live/3'],   // several jobs: the hero plus live rows
  ['#/home', '/__live/1'],   // one job: the ETA headline, the pro row, the CTA
  ['#/home', '/__live/0'],   // idle: the search, the category tiles, book again
  ['#/bookings', '/__live/0'],  // Past has content when nothing is live
  /* AT THE DOOR. The hero renders differently per stage and only the FIRST
     live booking is ever the hero, so travelling was the only one a sweep
     ever saw. This is the two minutes that matter most to a client — the
     headline and the arrival-code cue — and it read as dead CSS. */
  /* /__live is STICKY, so this needs its own reset first. Without it these
     three ran with the live count still at 0 from the row above, Home had no
     hero to retype, and the arrival cue stayed invisible — a state set two
     lines earlier quietly deciding the answer here. */
  ['#/home', '/__live/all'],
  ['#/home', '/__stage/arrived'],
  /* THE LIT EBUPAY PROMPT. There are four prompt states and only one of them
     is gold — a balance that will not cover a bill that is waiting. The
     default fixture is the `stranded` one, so every `.hp.is-lit` rule read as
     dead CSS until this drove the other. `/__wallet/pin` gives the wallet a
     PIN, which takes `stranded` off the table and leaves `short` (the fixture
     already owes ₦25,000 against ₦24,500). */
  ['#/home', '/__wallet/pin'],
  ['#/home', '/__stage/reset'],
  /* The verify-email prompt: what every new client sees until they click the
     link in their inbox. The fixture's client is verified, so nothing on any
     swept screen rendered it. */
  ['#/home', '/__unverified/1'],
  ['#/home', '/__unverified/0'],
];

/* Selectors that are allowed to match nothing, each with the state that would
   bring it to life. Anything not on this list and not matched is a finding. */
const EXPECTED_UNMATCHED = new Map([
  /* The booking section (NEW-66): press, hover and keyboard focus on the
     glass control and the cards, and the states no fixture holds still long
     enough to sweep. */
  ['[data-portal] .gseg-btn:active', 'press state'],
  ['[data-portal] .gseg-btn:focus-visible', 'keyboard focus'],
  ['[data-portal] .gseg-btn.stab:hover', 'hover state'],
  ['[data-portal] .gseg-btn.stab.is-on:hover', 'hover state'],
  ['[data-portal] .bkc:active', 'press state'],
  ['[data-portal] .bkc:focus-visible', 'keyboard focus'],
  ['[data-portal] .bkp:hover', 'hover state'],
  ['[data-portal] .bkp:active', 'press state'],
  ['[data-portal] .bk-now:active', 'press state'],
  ['[data-portal] .lv-thread.is-settled .lv-fill::after', 'a finished booking (its shimmer switched off)'],
  ['[data-portal] .lv-thread.is-settled .tk.now::after', 'a finished booking (its beat switched off)'],
  ['[data-portal] .lv-thread.is-still .lv-fill::after', 'a booking where nothing moves (paused shimmer)'],
  ['[data-portal] .lv-thread.is-still .tk.now::after', 'a booking where nothing moves (paused beat)'],
  ['[data-portal] .bkp .bead-glyph.is-icon', 'a past booking in a category with no drawn glyph'],
  ['[data-portal] .bkp .bead-glyph.is-icon svg', 'a past booking in a category with no drawn glyph'],
  ['[data-portal] .bkp-w.is-gone', 'a cancelled booking in the history'],
  ['[data-portal] .bk-eta', 'a booking on the way, opened from the radial with "See what you booked"'],
  ['[data-portal] .btn:hover', 'hover state'],
  ['[data-portal] .jd-actions .btn-quiet:hover', 'hover state'],
  ['[data-portal] .pin-screen.is-waiting .pin-key:hover', 'hover state'],

  /* THE REFUSAL, PROVEN SOMEWHERE ELSE. Nothing on a working stub refuses, so
     this state is unreachable by a sweep that walks every screen once. Driving
     it here — aborting the request mid-walk — got `is-done` proven and left
     this one flapping between runs: a failed request in the middle of a long
     walk perturbs enough of the page that the button is not reliably still
     there to land on.
     `check-motion-web.js` drives it on its own, in a clean page, and asserts
     the button ends up carrying `is-failed`, saying "Try again", and still
     pressable. That is a stronger guarantee than a selector turning up during
     a sweep, which is the justification this list asks for. */
  ['[data-portal] .btn.is-failed', 'driven and asserted by check-motion-web.js'],

  ['[data-portal] .tab[aria-selected="true"]', 'set at runtime by render()'],
  ['[data-portal] body.tabs-hidden .tabs', 'only while scrolled down'],
  // The store's floating My orders drops to the edge when the bar slides away.
  ['[data-portal] body.tabs-hidden .sp-dock', 'only while scrolled down'],
  ['[data-portal] .jc-rail-x::-webkit-scrollbar', 'pseudo-element'],
  // The EBUPAY history's window chips scroll horizontally for the same reason
  // the job-category rail does, and hide their bar the same way.
  ['[data-portal] .wal-chips::-webkit-scrollbar', 'pseudo-element'],
  ['[data-portal] .wal-chip:hover', 'hover state'],
  ['[data-portal] .sec-more:hover', 'hover state'],
  // querySelector cannot return a pseudo-element, so these can never match
  // however real they are. Both are the ambient washes behind the account.
  ['[data-portal] body::before', 'pseudo-element'],
  ['[data-portal] body::after', 'pseudo-element'],
  ['[data-portal] .sheet::before', 'pseudo-element'],
  ['[data-portal] .sheet > *', 'child combinator on a rendered parent'],
  ['[data-portal] .isearch:hover', 'hover state'],
  ['[data-portal] .cat:hover', 'hover state'],
  ['[data-portal] .row-b:hover', 'hover state'],
  ['[data-portal] .jc:hover', 'hover state'],
  // Shown only to a client whose email is not confirmed; the fixture's is.
  ['[data-portal] .vchip-off', 'unverified email only'],
  ['[data-portal] .ph .vchip', 'unverified email only (the chip sits in the profile)'],
  /* The profile (EbuPortal.profileHero). Its photo, its upload ring and its
     seal note are states, not screens: a photo once one is set, the ring
     while one is sending, the note while the seal is pressed.
     scripts/check-profile-photo.js drives the photo and the viewer in a real
     browser on both portals; the rest are pointer states. */
  ['[data-portal] .ph-face img', 'a profile with a photo (check-profile-photo.js)'],
  ['[data-portal] .ph-face.is-sending img', 'while a photo uploads'],
  ['[data-portal] .ph-ring', 'while a photo uploads'],
  ['[data-portal] .ph-ring circle', 'while a photo uploads'],
  ['[data-portal] .ph-seal-note', 'while the seal is pressed'],
  ['[data-portal] .ph-face:active', 'pressed state'],
  ['[data-portal] .ph-cam:active', 'pressed state'],
  /* A professional nobody has rated yet ("No ratings"). The account's
     "Member since" figure used to match it on every sweep; that moved into
     the profile's own figures. */
  ['[data-portal] .stat-v.stat-sm', 'an unrated professional only'],
  /* SAVED ADDRESSES (NEW-50). The sheet opens on Add, the hold on a long
     press, and an empty list only for a client with none: all driven and
     asserted by check-addresses-web.js. The mark's fill is a pseudo-element. */
  ['[data-portal] .ad-sheet-wrap', 'opened by Add (check-addresses-web.js)'],
  ['[data-portal] .ad-sheet-wrap.is-out', 'while the sheet closes'],
  ['[data-portal] .ad-shade', 'opened by Add (check-addresses-web.js)'],
  ['[data-portal] .ad-sheet', 'opened by Add (check-addresses-web.js)'],
  ['[data-portal] .ad-sheet-wrap.is-out .ad-sheet', 'while the sheet closes'],
  ['[data-portal] .ad-grab', 'inside the add sheet (check-addresses-web.js)'],
  ['[data-portal] .ad-sheet-title', 'inside the add sheet (check-addresses-web.js)'],
  ['[data-portal] .ad-chips', 'inside the add sheet (check-addresses-web.js)'],
  ['[data-portal] .ad-chip', 'inside the add sheet (check-addresses-web.js)'],
  ['[data-portal] .ad-chip svg', 'inside the add sheet (check-addresses-web.js)'],
  ['[data-portal] .ad-chip.is-on', 'a label chosen in the add sheet (check-addresses-web.js)'],
  ['[data-portal] .ad-chip:active', 'pressed state'],
  /* THE BOOKING FLOW (NEW-58): pressed, hover and focus states, and the
     moments the sweep does not stop on. */
  ['[data-portal] .bf-pane.is-fwd', 'a step arriving from the right'],
  ['[data-portal] .bf-pane.is-back', 'a step arriving from the left (Back)'],
  ['[data-portal] .bf-note', 'booking the same professional again (data-rebook)'],
  ['[data-portal] .bf-note > svg', 'booking the same professional again (data-rebook)'],
  ['[data-portal] .bf-note b', 'booking the same professional again (data-rebook)'],
  ['[data-portal] .bf-note .icon-btn', 'booking the same professional again (data-rebook)'],
  ['[data-portal] .bf-hint', 'an address that could not be saved to the account'],
  ['[data-portal] .bf-facts', 'Where, when the chosen address does not name its state (check-account-booking.js)'],
  ['[data-portal] .bf-describe.is-bad', 'Continue refused on Describe (check-account-booking.js)'],
  ['[data-portal] .bf-for:active', 'pressed state'],
  ['[data-portal] .bf-upload:active', 'pressed state'],
  ['[data-portal] .bf-upload:hover .bf-upload-arrow', 'hover state'],
  ['[data-portal] .bf-add:hover', 'hover state'],
  ['[data-portal] .bf-add:active', 'pressed state'],
  ['[data-portal] .bf-fact:active', 'pressed state'],
  ['[data-portal] .bf-who:active', 'pressed state'],
  ['[data-portal] .bf-name:active', 'pressed state'],
  ['[data-portal] .bf-tile:active', 'pressed state'],
  ['[data-portal] .bf-sheet-row:hover', 'hover state'],
  // The live card (NEW-63): each stage draws different parts, and the
  // fixture's card is the one at the door. Reach them with /__live/1 and
  // /__stage/<stage>; check-live-card renders all six.
  ['[data-portal] .lv-chip.is-quiet', 'a card in Payment due (/__stage/awaiting_payment)'],
  ['[data-portal] .lv-chip.is-quiet i', 'a card in Payment due (/__stage/awaiting_payment)'],
  ['[data-portal] .lv-fill::after', 'the thread shimmer, a pseudo-element'],
  ['[data-portal] .lv-stops .tk.now::after', 'the current stop beating, a pseudo-element'],
  ['[data-portal] .lv-timer', 'a card in progress with a start time (/__stage/in_progress)'],
  ['[data-portal] .lv-owed', 'a card in Payment due with an amount (/__stage/awaiting_payment)'],
  ['[data-portal] .lv-go:active', 'pressed state'],
  ['[data-portal] .lv-go.is-ghost', 'a card in Assigned (/__stage/assigned)'],
  ['[data-portal] .lv-radar', 'a card still finding its professional (/__stage/requested)'],
  ['[data-portal] .lv-radar > span:not(.bead)', 'a card still finding its professional (/__stage/requested)'],
  ['[data-portal] .lv-radar > span:nth-child(2)', 'a card still finding its professional (/__stage/requested)'],
  ['[data-portal] .lv-radar > span:nth-child(3)', 'a card still finding its professional (/__stage/requested)'],
  ['[data-portal] .lv-halo::before', 'the door bead breathing, a pseudo-element'],
  ['[data-portal] .lv-road::before', 'the road track on the way, a pseudo-element'],
  ['[data-portal] .lv *::before', 'reduced motion stops the card\'s pseudo-elements'],
  ['[data-portal] .lv *::after', 'reduced motion stops the card\'s pseudo-elements'],
  // Home's search row: Book beside the field, as on the app.
  ['[data-portal] .home-book:active', 'pressed state'],
  ['[data-portal] .home-book:focus-visible', 'keyboard focus'],
  // NEW-62, the liquid beads on Home's Browse.
  ['[data-portal] .cat:focus-visible', 'keyboard focus'],
  ['[data-portal] .cat:focus-visible .bead', 'keyboard focus'],
  ['[data-portal] .cat:active .bead', 'pressed state'],
  ['[data-portal] .cat-card:hover', 'hover state (All services)'],
  ['[data-portal] .bead::after', 'the glass highlight, a pseudo-element'],
  ['[data-portal] .bead.play .bead-wave', 'a press on a Browse tile (.play)'],
  ['[data-portal] .bead.play .bead-glyph', 'a press on a Browse tile (.play)'],
  ['[data-portal] .bead.play .b-glow', 'a press on Electrical (.play)'],
  ['[data-portal] .bead.play .b-flake', 'a press on AC (.play)'],
  ['[data-portal] .bead.play .b-rays', 'a press on Solar (.play)'],
  ['[data-portal] .bead.play .b-tick', 'a press on Security (.play)'],
  ['[data-portal] .b-spark', 'a Cleaning category in the first seven tiles'],
  ['[data-portal] .b-spark.b-s2', 'a Cleaning category in the first seven tiles'],
  ['[data-portal] .b-spark.b-s3', 'a Cleaning category in the first seven tiles'],
  ['[data-portal] .b-roller', 'an Interior or painting category in the first seven tiles'],
  ['[data-portal] .b-paint', 'an Interior or painting category in the first seven tiles'],
  ['[data-portal] .b-pulse', 'a Security category in the first seven tiles'],
  ['[data-portal] .b-tick', 'a Security category in the first seven tiles'],
  ['[data-portal] .bf-sheet-row[disabled]', 'a state EBUTECH is not in yet'],
  ['[data-portal] .bf-describe:focus-within', 'while the description is being typed'],
  ['[data-portal] .bf-loc:focus-within', 'while the address is being typed'],
  ['[data-portal] .bf-describe textarea::placeholder', 'pseudo-element'],
  ['[data-portal] .bf-loc textarea::placeholder', 'pseudo-element'],
  ['[data-portal] .ad-line', 'inside the add sheet (check-addresses-web.js)'],
  ['[data-portal] .ad-default', 'inside the add sheet (check-addresses-web.js)'],
  ['[data-portal] .ad-err', 'a refused address in the add sheet (check-addresses-web.js)'],
  // "(optional)" beside a label: its one user now is the add sheet.
  ['[data-portal] .auth-optional', 'inside the add sheet (check-addresses-web.js)'],
  ['[data-portal] .ad-card.is-held', 'while a card is held (check-addresses-web.js)'],
  ['[data-portal] .ad-card:active', 'pressed state'],
  ['[data-portal] .ad-add:active', 'pressed state'],
  ['[data-portal] .ad-add[disabled]', 'ten addresses saved'],
  ['[data-portal] .ad-empty', 'a client with no addresses'],
  ['[data-portal] .ad-empty-well', 'a client with no addresses'],
  ['[data-portal] .ad-empty-well svg', 'a client with no addresses'],
  ['[data-portal] .smark::before', 'pseudo-element'],
  ['[data-portal] .smark::after', 'pseudo-element'],
  ['[data-portal] .smark.is-on::before', 'pseudo-element'],
  ['[data-portal] .smark.is-on::after', 'pseudo-element'],
  /* HOME'S STORE ROW. One wide card only when exactly one product is ready
     to show off; the fixture has two. */
  ['[data-portal] .hs-row.is-one', 'exactly one product ready to show'],
  ['[data-portal] .hs-tile.is-wide', 'exactly one product ready to show'],
  ['[data-portal] .hs-tile.is-wide .hs-img', 'exactly one product ready to show'],
  ['[data-portal] .hs-tile.is-wide .hs-b', 'exactly one product ready to show'],
  ['[data-portal] .hs-go svg', 'exactly one product ready to show'],
  ['[data-portal] .hs-all::before', 'pseudo-element'],
  ['[data-portal] .hs-all:active', 'pressed state'],
  ['[data-portal] .hs-tile:active', 'pressed state'],
  /* THE OFFER CARD, while it closes or is pressed; check-promo-web.js
     drives it open and closed. A low-stock line only with under five left
     and no previous price. */
  ['[data-portal] .of-wrap.is-out .of-sheet', 'while the offer closes (check-promo-web.js)'],
  ['[data-portal] .of-close:active', 'pressed state'],
  ['[data-portal] .of-go:active', 'pressed state'],
  ['[data-portal] .of-low', 'an offer with under five left and no previous price'],

  /* ── Added with the Swiss layer ──────────────────────────────────────────
     Everything below is a state a passive sweep cannot enter, a pseudo-element
     querySelector can never return, or a deliberate guard. Anything NOT here
     and unmatched is still a finding — that is the whole value of the list, so
     each line owes a reason you could argue with. */

  // Pointer and keyboard states. Nothing is hovered, focused or pressed
  // during a sweep, and simulating all three on every control would be a
  // browser-behaviour test, not a dead-CSS one.
  ['[data-portal] :focus-visible', 'keyboard focus only'],
  ['[data-portal] .pin-key:active', 'active state'],
  /* The only one here that is not a pointer state: `.pin-busy` exists between
     the fourth digit and the server's answer, which against a local stub is a
     handful of milliseconds. Catching it would mean racing the response, and a
     sweep that has to win a race is a sweep that fails at random. */
  ['[data-portal] .pin-busy', 'in flight between the last digit and the answer'],
  ['[data-portal] .icon-btn:hover', 'hover state'],
  ['[data-portal] .icon-btn:active', 'active state'],
  ['[data-portal] .btn:active', 'active state'],
  ['[data-portal] .btn-quiet:hover', 'hover state'],
  ['[data-portal] .row:hover', 'hover state'],
  ['[data-portal] .row:active', 'active state'],
  ['[data-portal] .svc-row:active', 'active state'],
  /* THE AUTH PAGES (NEW-55). Pointer and focus states, and three states a
     passive sweep never reaches; scripts/check-auth-web.js drives each one
     (a refusal outlines its field, the 8-character rule lights, the eye is
     switched on). The verify card is revealed only after /auth/me answers
     for a signed-in, unverified client, which check-auth-web also walks. */
  ['[data-portal] .auth-box:focus-within', 'focus state'],
  ['[data-portal] .auth-box:focus-within > .auth-ic', 'focus state'],
  ['[data-portal] .auth-field > .auth-input:focus', 'focus state'],
  ['[data-portal] .auth-aside:hover', 'hover state'],
  ['[data-portal] .auth-switch a:hover', 'hover state'],
  ['[data-portal] .auth-fine a:hover', 'hover state'],
  ['[data-portal] .auth-submit:active', 'active state'],
  ['[data-portal] .auth-google:active', 'active state'],
  ['[data-portal] .auth-code::placeholder', 'pseudo-element'],
  ['[data-portal] .auth-box.is-bad', 'a refused field (check-auth-web)'],
  ['[data-portal] .auth-field > .auth-input.is-bad', 'a refused one-time code (check-auth-web)'],
  ['[data-portal] .auth-rule.is-ok', 'the 8-character rule met (check-auth-web)'],
  ['[data-portal] .auth-pw-toggle.is-on .auth-eye-show', 'the eye switched on (check-auth-web)'],
  ['[data-portal] .auth-pw-toggle.is-on .auth-eye-hide', 'the eye switched on (check-auth-web)'],
  ['[data-portal] .auth-step', 'the verify card, revealed for an unverified client (check-auth-web)'],
  ['[data-portal] .auth-lead strong', 'the address on the verify card (check-auth-web)'],
  ['[data-portal] .pick-row:active', 'active state'],
  ['[data-portal] .bsk-clear:active', 'active state'],
  ['[data-portal] .bsk-go:active', 'active state'],
  /* The bar's rise is a class on the render that first draws it; by the
     time a sweep reads the page the next pick has drawn it settled. */
  ['[data-portal] .bsk.is-rise', 'the first frame the bar is drawn'],
  ['[data-portal] .bsk-badge.is-bump', 'the render that changed the count; a refused tap redraws it settled'],
  ['[data-portal] .smark.is-still::after', 'pseudo-element'],
  ['[data-portal] .smark.is-on.is-still::before', 'pseudo-element'],
  ['[data-portal] .row-b:hover', 'hover state'],
  ['[data-portal] .chat-row:hover', 'hover state'],
  ['[data-portal] .lrow:hover', 'hover state'],
  ['[data-portal] .sp-card:hover', 'hover state'],
  ['[data-portal] .sp-entry:hover', 'hover state'],
  /* The offer sheet LEAVING: a class it carries for 200ms after an answer. */
  ['[data-portal] .of-wrap.is-out', 'the offer sheet on its way out, for a moment'],
  /* The transfer page's countdown under five minutes: a real clock state. */
  ['[data-portal] .tr-timer.is-low', 'an account with under five minutes left'],
  ['[data-portal] .sp-orow:hover', 'hover state'],
  ['[data-portal] .sp-gallery::-webkit-scrollbar', 'pseudo-element'],
  ['[data-portal] .sp-opt.is-on .sp-radio::after', 'pseudo-element'],
  ['[data-portal] .sp-skel', 'the catalogue loading, for a moment'],
  ['[data-portal] .sp-skel-hero', 'a product loading, for a moment'],
  /* After a payment from EBUPAY, or one that failed: drawn by payOrderWithPin
     on the order it lands on, which a sweep reaches only by paying. */
  ['[data-portal] .sp-notice', 'after a payment lands on the order'],
  ['[data-portal] .sp-notice svg', 'after a payment lands on the order'],
  ['[data-portal] .sp-notice.is-ok', 'after a payment lands on the order'],
  ['[data-portal] .sp-notice.is-ok svg', 'after a payment lands on the order'],
  ['[data-portal] .sp-notice.is-bad', 'after a payment fails'],
  ['[data-portal] .sp-notice.is-bad svg', 'after a payment fails'],
  // A product withdrawn while it sat in somebody's basket.
  ['[data-portal] .sp-line.is-dead', 'a basket line for a product taken off sale'],
  ['[data-portal] .sp-problem', 'a basket line the server refuses'],
  ['[data-portal] .sp-err', 'a quote or an order the server refuses'],
  /* An order's journey: the sweep's orders are shipped and unpaid, so the
     delivered and cancelled cards, and a step opened by a tap, are states it
     does not reach. The app repo's check-order-journey.js executes the
     website's orderJourney for both. */
  ['[data-portal] .oj-hero.is-good .oj-hero-mark', 'a delivered order (stub /__shop/delivered)'],
  ['[data-portal] .oj-hero.is-ended .oj-hero-mark', 'a cancelled order'],
  ['[data-portal] .oj-row.is-open .oj-chev', 'after a tap on a step'],
  ['[data-portal] .oj-spine::before', 'pseudo-element'],
  ['[data-portal] .oj-row.is-last .oj-spine::before', 'pseudo-element'],
  ['[data-portal] .prompt:hover', 'hover state'],
  ['[data-portal] .chat-input:focus', 'focus state'],
  ['[data-portal] .tab:hover', 'hover state'],
  ['[data-portal] .rail-toggle:hover', 'hover state'],
  ['[data-portal] ::placeholder', 'pseudo-element'],
  ['[data-portal] .dot::after', 'pseudo-element'],
  ['[data-portal] .tab[aria-selected="true"]::before', 'pseudo-element'],
  ['[data-portal] .group-body .row + .row::before', 'pseudo-element'],
  // EBUCHAT's search box. The field itself and its clear button ARE swept —
  // #/chats is visited with a query typed into it — but a focus ring and two
  // pseudo-elements are things querySelector cannot return.
  ['[data-portal] .chat-search-in:focus', 'focus state'],
  ['[data-portal] .chat-search-in::placeholder', 'pseudo-element'],
  ['[data-portal] .chat-search-in::-webkit-search-cancel-button', 'pseudo-element'],
  ['[data-portal] .chat-search-x:hover', 'hover state'],
  /* The press. A passive sweep clicks nothing, so :active is as unreachable as
     :hover — and it is the one state that matters most on a phone, where there
     is no hover to tell you a row is a control. */
  ['[data-portal] .chat-row:active', 'press state'],
  ['[data-portal] .notif-main:active', 'press state'],
  // The EBUPAY prompt's close button. The button itself IS swept on #/home;
  // this is its pointer state, which a passive sweep never enters.
  ['[data-portal] .hp-x:hover', 'hover state'],
  // The booking code's copy button. The button itself IS swept; these two are
  // a pointer and a keyboard state, which a passive sweep never enters.
  ['[data-portal] .code-copy:hover', 'hover state'],
  ['[data-portal] .code-copy:focus-visible', 'focus state'],
  // Customer care's questions ARE swept, and one is opened during the sweep
  // so `.faq[open]` is proven. These two only suppress the browser's own
  // disclosure triangle, and querySelector cannot return a pseudo-element.
  ['[data-portal] .faq-q::-webkit-details-marker', 'pseudo-element'],
  ['[data-portal] .faq-q::marker', 'pseudo-element'],
  // EBUTECH Support: its search box's placeholder, the answer card's own
  // disclosure triangle, and a chip's pointer state.
  ['[data-portal] .spt-search input::placeholder', 'pseudo-element'],
  ['[data-portal] .spt-card summary::-webkit-details-marker', 'pseudo-element'],
  ['[data-portal] .spt-chip:hover', 'hover state'],
  // The gold mark inside each category tile in the Browse preview. The tile
  // itself IS swept on #/home-settings; querySelector cannot return the ::after
  // that draws the mark in it.
  ['[data-portal] .pv-tile::after', 'pseudo-element'],
  // The wallet balance before its first response — a few hundred milliseconds
  // on the very first open, and gone by the time a sweep could photograph it.
  ['[data-portal] .wal-amount.is-loading', 'only before the first response lands'],
  ['[data-portal] .wal-act:not(.is-primary):hover', 'hover state'],
  // The bare back arrow's pointer state.
  ['[data-portal] .detail-head .icon-btn:hover', 'hover state'],

  // Transient or failure states the fixture never reaches.
  ['[data-portal] .btn.is-busy', 'only while a request is in flight'],
  ['[data-portal] .btn[disabled]', 'only while a request is in flight'],
  // The duty switch on the booking form starts OFF, and a passive sweep never
  // flips it. `.duty-knob` itself is proven; only the ON state is unreachable.
  ['[data-portal] .duty.is-on .duty-knob', 'the address toggle starts off'],
  ['[data-portal] .skeleton', 'only before the first response lands'],
  ['[data-portal] .skeleton-card', 'only before the first response lands'],
  ['[data-portal] .field-error', 'only after a failed validation'],
  ['[data-portal] .msg-failed', 'only when a send fails'],
  ['[data-portal] .msg-retry', 'only when a send fails'],
  ['[data-portal] .avatar.is-pending', 'only before a worker is assigned'],
  ['[data-portal] .rw-ava.is-pending', 'only before a worker is assigned'],
  ['[data-portal] .chat-row.is-open', 'two-pane desktop only; this sweep is 390px'],
  ['[data-portal] .chat-closed-bar', 'only on a finished job'],
  // EBUCHAT 2026: states a passive sweep never reaches.
  ['[data-portal] .chat-pending', 'only after a photo is picked with the +'],
  ['[data-portal] .chat-pending img', 'only after a photo is picked with the +'],
  ['[data-portal] .chat-pending-b', 'only after a photo is picked with the +'],
  ['[data-portal] .chat-pending-b b', 'only after a photo is picked with the +'],
  ['[data-portal] .chat-pending-b span', 'only after a photo is picked with the +'],
  ['[data-portal] .chat-pending-x', 'only after a photo is picked with the +'],
  ['[data-portal] .chat-pending-x svg', 'only after a photo is picked with the +'],
  ['[data-portal] .chat-attach:focus-within', 'keyboard focus on the +'],
  ['[data-portal] .chat-empty', 'only when a filter or a search matches nothing'],
  ['[data-portal] .chat-preview svg', 'only when the last message was a photo with no caption'],
  ['[data-portal] .sp-img img.is-whole', 'only when a photo framed on the product fails to load (spImgFail)'],
  ['[data-portal] .sp-orow.is-cancelled .sp-orow-s', 'a cancelled order in the history (the stub\'s /__shop/many)'],
  ['[data-portal] .sp-orow.is-cancelled .sp-orow-t', 'a cancelled order in the history (the stub\'s /__shop/many)'],
  ['[data-portal] .sp-orow.is-delivered .sp-orow-s', 'a delivered order in the history (the stub\'s /__shop/many)'],

  // Variants no current screen uses, kept because the vocabulary is shared
  // with the app and the next screen to need one should not reinvent it.
  ['[data-portal] .eyebrow.is-sm', 'used by the owed row only, which needs an unpaid job'],
  ['[data-portal] .pill.is-accent', 'alias of .tag.is-accent, which is live'],
  ['[data-portal] .tag.is-outline', 'third tag tone, unused so far'],
  ['[data-portal] .btn-auto', 'set inline on the bookings empty state'],
  ['[data-portal] .card-gold + .card', 'needs two adjacent cards, one gold'],
  ['[data-portal] .tk.now', 'the ticks mark done, not current'],
  ['[data-portal] .more', 'needs more than four live jobs'],
  ['[data-portal] .more svg', 'needs more than four live jobs'],

  /* Guards, not styles. The map, the sheet and the swipe rail are gone from
     the markup; these rules exist so a browser holding a CACHED copy of the
     old account-page.js cannot paint half of the deleted design over the new
     one. A blank screen is recoverable; a hybrid of two design systems is
     not. They are expected to match nothing — that is the point. */
  ['[data-portal] .mapg', 'guard against a cached old script'],
  ['[data-portal] .mapchrome', 'guard against a cached old script'],
  ['[data-portal] .grab', 'guard against a cached old script'],
  ['[data-portal] .deck-dots', 'guard against a cached old script'],
  ['[data-portal] .jc-rail-x', 'guard against a cached old script'],
  ['[data-portal] .sheet', 'guard against a cached old script'],
  ['[data-portal] .tl-dot', 'guard against a cached old script'],
  ['[data-portal] .tl-line', 'guard against a cached old script'],

  // Desktop-only, and this sweep runs at 390px on purpose — mobile matters
  // most, and shots-account-sizes.js is what covers the rail.
  [':root[data-portal][data-rail="mini"] .tab', 'desktop rail, collapsed'],

  // The auth pages: pointer/keyboard states and pseudo-elements, same as
  // above, plus the one card that is only on screen while /auth/me resolves.
  ['[data-portal] .auth-back:hover', 'hover state'],
  ['[data-portal] .auth-label-link:hover', 'hover state'],
  ['[data-portal] .auth-input:focus', 'focus state'],
  ['[data-portal] .auth-input::placeholder', 'pseudo-element'],
  ['[data-portal] .auth-pw-toggle:hover', 'hover state'],
  ['[data-portal] .auth-google:hover', 'hover state'],
  ['[data-portal] .auth-or::before', 'pseudo-element'],
  ['[data-portal] .auth-or::after', 'pseudo-element'],
  ['[data-portal] .auth-submit:disabled', 'only while a request is in flight'],
  ['[data-portal] .auth-loading', 'only while /auth/me is resolving'],
  ['[data-portal] .auth-spinner', 'only while /auth/me is resolving'],
  ['[data-portal] .field:focus', 'focus state'],
  ['[data-portal] select:focus', 'focus state'],
  ['[data-portal] textarea:focus', 'focus state'],
  ['[data-portal] .field::placeholder', 'pseudo-element'],
  ['[data-portal] .srch-in::placeholder', 'pseudo-element'],
  // The value column on a settings row. Deliberately unused today — the
  // counts came off those rows because the stats strip above already gives
  // them — and kept for a row whose figure is NOT already on the screen.
  ['[data-portal] .row-value', 'no settings row carries a value today'],

  /* ── THE WORKER PORTAL ────────────────────────────────────────────────
     Its screens have more states behind an action than the account's do,
     because a job lifecycle IS a sequence of states, and the fixture parks
     every job at the start of it. */

  // Hover and disabled.
  ['[data-portal] .btn-ghost:hover', 'hover state'],
  ['[data-portal] .duty:hover', 'hover state'],
  ['[data-portal] .duty:disabled', 'only while the availability change is in flight'],
  ['[data-portal] .job-row .val a:hover', 'hover state'],
  ['[data-portal] .notif-x:hover', 'hover state'],
  ['[data-portal] .lv-cue.is-static:hover', 'hover state'],

  // Guards against a cached old script, exactly as the account has: a stale
  // bundle must not paint half the deleted design over the new one.
  ['[data-portal] .tile-icon', 'guard against a cached old script'],
  ['[data-portal] .idcard-logo', 'guard against a cached old script'],

  // Later in the lifecycle than the fixture goes. Every job in the stub is
  // `assigned`, so nothing is travelling, at a door, being worked on, or
  // finished — and the controls for those stages do not exist yet.
  ['[data-portal] .mast-live', 'needs a job actually moving, not merely assigned'],
  ['[data-portal] .lv-cue.is-static', 'the lead job is unanswered, so the cue is suppressed'],
  ['[data-portal] .hint-ok', 'after accepting, arriving or validating'],
  ['[data-portal] .hint-error', 'after a failed action'],
  ['[data-portal] .inline-form', 'the code and amount boxes, at arrived / in progress'],
  ['[data-portal] .inline-form .field', 'the code and amount boxes, at arrived / in progress'],
  ['[data-portal] .inline-form .btn', 'the code and amount boxes, at arrived / in progress'],
  ['[data-portal] .btn-block', 'the payout form, which needs the form open'],

  // Money the fixture has none of.
  ['[data-portal] .earn-processing', 'needs a payout in flight'],
  ['[data-portal] .payout-row', 'needs at least one payout'],
  ['[data-portal] .payout-amt', 'needs at least one payout'],
  ['[data-portal] .payout-row.is-done .payout-amt', 'needs a payout already paid'],
  ['[data-portal] .payout-figure', 'the old home payout figure; kept as a cached-script guard'],
  ['[data-portal] .row-prompt', 'only when the payout account is NOT set up'],

  // Behind a real interaction.
  ['[data-portal] .scan-frame', 'only while the camera is open'],
  ['[data-portal] .scan-tip', 'only while the camera is open'],
  ['[data-portal] .scan-close', 'only while the camera is open'],
  ['[data-portal] .sheet-head', 'only while a confirm sheet is open'],
  ['[data-portal] .sheet-title', 'only while a confirm sheet is open'],
  ['[data-portal] .sheet-actions', 'only while a confirm sheet is open'],
  ['[data-portal] .sheet-actions .btn', 'only while a confirm sheet is open'],
  ['[data-portal] .notif.is-unread', 'the feed is marked read by the request that lists it'],
  ['[data-portal] .idcard-photo img', 'only once the worker has uploaded a photo'],
  ['[data-portal] .py-confirm', 'only after a resolve returns a name to confirm'],
  ['[data-portal] .py-confirm-label', 'only after a resolve returns a name to confirm'],
  ['[data-portal] .py-confirm-name', 'only after a resolve returns a name to confirm'],
  ['[data-portal] .py-confirm-warn', 'only after a resolve returns a name to confirm'],
  ['[data-portal] .py-confirm-ok', 'only after a resolve returns a name to confirm'],
  ['[data-portal] .py-err', 'only after a failed resolve'],
  ['[data-portal] textarea::placeholder', 'pseudo-element'],
]);

/** Split a rule's selector list and keep only the account-scoped parts. */
function scopedSelectors(cssText) {
  const out = new Set();
  // Strip comments first, then walk rule heads. A real parser is overkill for
  // one stylesheet we control, but comments contain braces and selectors.
  const src = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /([^{}]+)\{[^{}]*\}/g;
  let m;
  while ((m = re.exec(src))) {
    const head = m[1].trim();
    if (!head || head.startsWith('@')) continue;
    head.split(',').forEach((sel) => {
      const s = sel.trim().replace(/\s+/g, ' ');
      if (s.includes('[data-portal]')) out.add(s);
    });
  }
  return [...out];
}

(async () => {
  const selectors = scopedSelectors(fs.readFileSync(CSS, 'utf8'));
  if (!selectors.length) {
    console.error('check-dead-css: found no [data-portal] selectors — is portal.css intact?');
    process.exit(1);
  }

  const browser = await chromium.launch({ executablePath: EXEC });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  });
  const page = await ctx.newPage();
  const pageErrs = [];
  page.on('pageerror', (e) => pageErrs.push(e.message));

  const matched = new Set();
  const invalid = [];

  /** `where` is an account hash (`#/home`) or a whole path (`/login`). */
  const visit = async (where, extra) => {
    const url = where.startsWith('#') ? BASE + where
      : BASE.replace(/\/account$/, '') + where;
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1400);
    if (extra) await extra();
    const hits = await page.evaluate((sels) => {
      const hit = [];
      const bad = [];
      sels.forEach((s) => {
        try {
          if (document.querySelector(s)) hit.push(s);
        } catch (e) {
          bad.push(s + ' — ' + e.message);
        }
      });
      return { hit, bad };
    }, selectors);
    hits.hit.forEach((s) => matched.add(s));
    hits.bad.forEach((s) => { if (!invalid.includes(s)) invalid.push(s); });
  };

  for (const hash of SCREENS) await visit(hash);

  /* THE AUTH PAGES ARE IN THIS SCOPE TOO. /login and its three siblings moved
     off the marketing shell onto the account's, so they carry
     `data-portal="account"` and every `.auth-*` rule is an account rule. A
     sweep that only walks `#/` hashes reports the whole sign-in design as
     dead CSS — forty-six findings for four pages it never opened. */
  for (const page_ of AUTH_PAGES) await visit(page_);

  // The same routes again, in the states the default fixture never reaches.
  for (const [hash, setup] of STATES) {
    await page.goto(BASE.replace(/\/account$/, '') + setup, { waitUntil: 'domcontentloaded' });
    await visit(hash);
  }

  /* ── THE SHOP ───────────────────────────────────────────────────────────
     Six screens and the states only a basket, an unpaid order, a closed shop
     or a sold-out product produce. The basket comes from the account's copy
     (`/__shop/elsewhere` leaves one "on another device"), which is also how
     the sync that merges it is exercised. Each setup is a real navigation, so
     the page reloads and starts the shop afresh. */
  const stub = (k) => page.goto(BASE.replace(/\/account$/, '') + '/__shop/' + k, { waitUntil: 'domcontentloaded' });
  await stub('reset');
  await stub('pending');
  await stub('elsewhere');
  for (const h of ['#/store', '#/product/ebutech-solar-panel', '#/product/ebutech-solar-tank',
    '#/cart', '#/orders', '#/order/EBS-7QK2MD', '#/order/EBS-WAITPY']) await visit(h);
  // A checkout pressed with a field left empty: the errors under the fields.
  await visit('#/checkout', async () => {
    await page.fill('#coName', '').catch(() => {});
    await page.click('[data-sp-place]').catch(() => {});
    await page.waitForTimeout(300);
  });
  await stub('closed');
  await visit('#/store');
  // Nothing on sale: Home's Shop row draws a bag instead of a photograph.
  await stub('empty');
  await visit('#/home');
  await stub('reset');
  await stub('closed');
  await stub('open');
  await stub('soldout');
  await visit('#/store');
  await stub('reset');

  /* ── CHOOSING SERVICES (the app's category screen) ──────────────────────
     A passive sweep picks nothing, and everything here is a picked state: the
     filled marks, the bar rising, the badge springing, the rows that step
     back at the cap, the notice, and the shake of a refused tap. Then the
     booking form's own list and, handed over from the category screen, its
     chips. */
  // Electrical as long as the live one, so the cap can be reached.
  await page.goto(BASE.replace(/\/account$/, '') + '/__catalog/full', { waitUntil: 'domcontentloaded' });
  await visit('#/category/cat-elec', async () => {
    const rows = page.locator('[data-pick]');
    for (let i = 0; i < 6; i += 1) { await rows.nth(i).click().catch(() => {}); await page.waitForTimeout(60); }
  });
  await visit('#/search', async () => {
    await page.fill('#srchQ', 'wir').catch(() => {});
    await page.waitForTimeout(300);
    await page.locator('[data-pick]').first().click().catch(() => {});
    await page.waitForTimeout(200);
  });
  /* THE BOOKING FLOW'S OTHER STEPS (NEW-58). The page is read once at the
     end of each visit, so each step is its own visit, driven there by hash
     on the same document (the flow's answers live in page state):
     Describe with a description and a photo; Where; Add address refused
     with a custom name and a building chosen; and the state sheet. */
  /* Services are chosen on the category screen (NEW-59): pick one there and
     Continue into Describe. */
  await visit('#/category/cat-elec', async () => {
    await page.click('[data-basket-clear]').catch(() => {});
    await page.locator('[data-pick]').first().click().catch(() => {});
    await page.click('[data-basket-go]').catch(() => {});
    await page.waitForTimeout(400);
    await page.fill('#bkMessage', 'The ceiling fan grinds and stops.').catch(() => {});
    await page.setInputFiles('#bkPhotos', { name: 'fan.png', mimeType: 'image/png',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') }).catch(() => {});
    await page.waitForTimeout(400);
  });
  await visit('#/book/where');
  await visit('#/book/place', async () => {
    await page.click('.bf-go').catch(() => {});                     // refused: the errors
    await page.waitForTimeout(300);
    await page.click('[data-bk-name=""]').catch(() => {});          // Other: its own name
    await page.click('[data-bk-type]').catch(() => {});
    await page.waitForTimeout(300);
  });
  await visit('#/book/place', async () => {
    await page.fill('#bkDraftAddress', 'Behind the market').catch(() => {});   // no state in it
    await page.click('[data-bk-sheet="draftState"]').catch(() => {});
    await page.waitForTimeout(400);
  });
  await visit('#/category/cat-plumb', async () => {
    await page.click('[data-basket-clear]').catch(() => {});
    await page.locator('[data-pick]').first().click().catch(() => {});
    await page.click('[data-basket-go]').catch(() => {});
    await page.waitForTimeout(500);
  });
  await page.goto(BASE.replace(/\/account$/, '') + '/__catalog/short', { waitUntil: 'domcontentloaded' });

  /* ── PAY BY TRANSFER, in every state the page has ───────────────────────
     A transfer is created through the stub's own API (as the account would),
     then walked through Paystack's outcomes with /__transfer/<state>. */
  const knob = (path) => page.goto(BASE.replace(/\/account$/, '') + path, { waitUntil: 'domcontentloaded' });
  await knob('/__transfer/reset');
  await stub('pending');
  const tref = await page.evaluate(async (origin) => {
    const r = await fetch(origin + '/api/client/transfers', { method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ purpose: 'order', order: 'EBS-WAITPY' }) });
    const d = await r.json();
    return d && d.data && d.data.reference;
  }, BASE.replace(/\/account$/, ''));
  if (tref) {
    await visit('#/transfer/' + tref);                                    // waiting, account on screen
    for (const st of ['confirming', 'over', 'failed', 'expired']) {
      await knob('/__transfer/' + st);
      await visit('#/transfer/' + tref);
    }
  }
  await knob('/__transfer/reset');
  await stub('reset');

  /* ── PAYSTACK SWITCHED OFF: bank transfers to EBUTECH, by hand ──────────
     The booking's Payment tab before and after a payment is started, the
     payment page through Pending, Processing and Paid, and the payment
     history. Every knob is put back. */
  const paymentTab = async () => { await page.click('text=Payment').catch(() => {}); await page.waitForTimeout(400); };
  await knob('/__payments/manual');
  await visit('#/booking/EBU-BILL01', paymentTab);                         // "Pay by bank transfer"
  const mref = await page.evaluate(async (origin) => {
    const r = await fetch(origin + '/api/client/transfers', { method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ purpose: 'job', code: 'EBU-BILL01' }) });
    const d = await r.json();
    return d && d.data && d.data.reference;
  }, BASE.replace(/\/account$/, ''));
  if (mref) {
    await visit('#/transfer/' + mref);                                     // Pending: account, description, name
    await page.evaluate(async ([origin, ref]) => {
      await fetch(origin + '/api/client/transfers/' + ref + '/sent', { method: 'POST', credentials: 'same-origin' });
    }, [BASE.replace(/\/account$/, ''), mref]);
    await visit('#/transfer/' + mref);                                     // Processing
    await visit('#/booking/EBU-BILL01', paymentTab);                       // "Processing" on the booking
    await visit('#/payments');                                             // the history
    await knob('/__manual/missing');
    await visit('#/booking/EBU-BILL01', paymentTab);                       // "Not received yet"
    await knob('/__manual/hold');
    await visit('#/transfer/' + mref);                                     // Held: Contact, the reference
    await knob('/__manual/confirm');
    await visit('#/transfer/' + mref);                                     // Paid
  }
  /* The public shop for a guest (/shop, app.js): its top bar's Sign in and
     Create account. */
  await visit('/store');
  /* The name step (#/pay-name), refusing one word: its error line. */
  await visit('#/pay-name/EBU-BILL01', async () => {
    await page.fill('#pnName', 'Ada').catch(() => {});
    await page.click('#payNameForm button[type="submit"]').catch(() => {});
    await page.waitForTimeout(300);
  });
  await knob('/__payments/paystack');
  await knob('/__transfer/reset');

  /* ── AN OFFER ON HOME, drawn over it a beat after it settles ───────────
     Needs a quiet Home (no job moving, a wallet with nothing to ask) and a
     product on offer. Every knob is put back. */
  await knob('/__live/0');
  await knob('/__wallet/pin');
  await knob('/__wallet/rich');
  await stub('promo');
  await visit('#/home', async () => {
    await page.evaluate(() => { try { localStorage.removeItem('ebutech_promo_v1'); } catch (e) {} });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3400);
  });
  await knob('/__live/all');
  await knob('/__wallet/reset');
  await stub('reset');

  /* ── States behind a TAP, not behind a fixture ──────────────────────────
     Some markup only exists after somebody presses something, and no amount
     of stub state will produce it. `visit` takes an `extra` callback for
     exactly this — press the thing, then measure. */

  /* THE STATUS PAGE. A booking's whole journey is a page of its own now
     (#/status/<code>); sampled on a moving job, where the lit row pulses,
     and on a finished one. */
  await visit('#/status/EBU-ROAD01');
  await visit('#/status/EBU-BILL01');

  // The chat header's "who is this" panel: the professional's rating and how
  // many jobs they have finished. Closed until the header is tapped.
  await visit('#/chat/EBU-WEB001', async () => {
    const btn = await page.$('[data-chat-who]');
    if (btn) { await btn.click(); await page.waitForTimeout(400); }
  });

  // Search with something typed in it. The results are painted in place
  // rather than re-rendered, so they exist only after a real keystroke.
  await visit('#/search', async () => {
    const box = await page.$('#srchQ');
    if (box) { await box.type('clean'); await page.waitForTimeout(400); }
  });

  /* THE HISTORY'S WINDOW TOTALS. They exist only for a window the server
     summarises — a month or a year — and the screen opens on "All", which
     deliberately has no floor and therefore no totals. So a passive sweep of
     #/wallet-history never renders the totals block at all, and every rule
     that styles it comes back as dead. */
  await visit('#/wallet-history', async () => {
    const chip = await page.$('[data-wal-period="month"]');
    if (chip) { await chip.click(); await page.waitForTimeout(500); }
  });

  /* A REFUSED PAYMENT'S RECEIPT. `we4` is the only row in the fixture that
     never posted, and its struck-through figure and its "why it was refused"
     paragraph exist on no other screen. */
  await visit('#/wallet-receipt/we4');

  /* EBUCHAT's inbox with something typed into its search. The clear button
     only exists once there is a query to clear, so a passive sweep of #/chats
     never sees it — and neither does anything else. */
  await visit('#/chats', async () => {
    const box = await page.$('#chatQ');
    if (box) { await box.type('chidi'); await page.waitForTimeout(400); }
  });

  /* ── EBUTECH SUPPORT ────────────────────────────────────────────────────
     Home is swept as a route; everything else is behind a tap or a message.
     A topic with one answer opened; Home with a search typed (the "Ask
     EBUTECH" row exists only then); each demo conversation with its first
     answer card opened; and a message held in flight so the "Sending…" bubble
     and the assistant's typing dots are on screen together. A card number in
     that message brings the redaction line back with the answer. */
  await page.evaluate((o) => fetch(o + '/__support/reset', { method: 'POST' }), BASE.replace(/\/account$/, ''));
  await visit('#/support-topic/orders', async () => {
    const q = await page.$('.faq-q');
    if (q) { await q.click(); await page.waitForTimeout(300); }
  });
  await visit('#/support', async () => {
    const box = await page.$('#supQ');
    if (box) { await box.type('when will my order arrive'); await page.waitForTimeout(400); }
  });
  const supIds = await page.evaluate(async (o) => {
    const r = await fetch(o + '/api/client/support/conversations', { credentials: 'same-origin' });
    const d = await r.json();
    return ((d && d.data && d.data.conversations) || []).map((c) => c.id);
  }, BASE.replace(/\/account$/, ''));
  for (const sid of supIds) {
    await visit('#/support-chat/' + sid, async () => {
      const card = await page.$('.spt-card summary');
      if (card) { await card.click(); await page.waitForTimeout(300); }
    });
  }
  await page.route('**/api/client/support/conversations**', async (route) => {
    /* Caught: the sweep may have moved to the next page before the delay
       ends, and a route continued twice threw out of the whole run. */
    try {
      if (route.request().method() !== 'POST') return await route.continue();
      await new Promise((res) => setTimeout(res, 1500));
      return await route.continue();
    } catch (e) { /* navigated away from it */ }
  });
  await visit('#/support-chat/new', async () => {
    await page.fill('#supBox', 'My card is 4111 1111 1111 1111, how do I add money to EBUPAY?');
    await page.click('.spt-send').catch(() => {});
    await page.waitForTimeout(500);
  });
  await page.unroute('**/api/client/support/conversations**');
  // Back on the new thread once the reply lands: the redaction line. Then a
  // second question, measured while the assistant is still typing, and a
  // "Thanks", whose answer offers no chip, so the "Talk to a person" button
  // under the thread is back.
  await page.waitForTimeout(2600);
  const supNew = await page.evaluate(() => location.hash);
  await visit(supNew);
  await visit(supNew, async () => {
    await page.fill('#supBox', 'How long does delivery take?');
    await page.click('.spt-send').catch(() => {});
    await page.waitForTimeout(250);
  });
  await page.waitForTimeout(2000);
  await visit(supNew, async () => {
    await page.fill('#supBox', 'Thanks');
    await page.click('.spt-send').catch(() => {});
    await page.waitForTimeout(3000);
  });
  await page.evaluate((o) => fetch(o + '/__support/reset', { method: 'POST' }), BASE.replace(/\/account$/, ''));

  /* ── THE BUTTON SEQUENCE, BOTH ENDINGS ────────────────────────────────
   *
   * `idle → working → done` and `idle → working → failed` are states a sweep
   * that only walks and clicks never reaches: the happy path lands on `done`
   * for a moment and then the view changes, and nothing on a working stub ever
   * refuses. So both are driven on purpose here.
   *
   * These could have gone in EXPECTED_UNMATCHED instead, and that would have
   * been the wrong trade: adding a selector to that list is a claim that the
   * rule is unreachable, and this one is reachable — it is on the control
   * somebody presses to save their own name. An exemption would have meant
   * `.btn.is-failed` could be deleted, or misspelt, and nothing would say so.
   */
  await visit('#/profile', async () => {
    const save = await page.$('form button[type="submit"]');
    if (!save) return;
    await save.click();
    // `done` is a moment: catch it before the view moves on.
    await page.waitForTimeout(120);
  });

  /* THE REFUSAL. The stub answers everything, so the failure is made by
     failing the request itself rather than by finding an input the server
     dislikes — what is under test is the button's state, not the server's
     validation. */
  await page.route('**/api/client/me', (route) => route.abort());
  await visit('#/profile', async () => {
    /* A RELOAD, not just the hash. `visit` navigates with page.goto, and a
       goto that differs from the current URL only by its hash is a
       same-document navigation — no reload — so this second pass inherited
       whatever the first one left behind, including a form the success path
       had already navigated away from. The refusal then had no button to land
       on, and `.btn.is-failed` was reported dead while working perfectly in
       isolation. */
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1400);
    const save = await page.$('form button[type="submit"]');
    if (!save) return;
    await save.click();
    await page.waitForTimeout(600);
  });
  await page.unroute('**/api/client/me');

  /* THE TWO EBUPAY SHEETS. Adding money and setting a PIN are sheets rather
     than screens — one account number and three fields are not worth a route
     and a back stack — so a sweep that only walks hashes never sees either,
     and reports every rule that styles them as dead. */
  const openThenClose = async (opener) => {
    const el = await page.$(opener);
    if (el) { await el.click(); await page.waitForTimeout(600); }
  };
  /* CLOSED AGAIN AFTERWARDS. `visit` navigates by hash, which does not reload
     the page — so a sheet left open stays open, its backdrop swallows every
     later click, and the next visit times out on an element it can see
     perfectly well. */
  const closeSheet = async () => {
    const x = await page.$('.sheet-backdrop [data-x]');
    if (x) { await x.click(); await page.waitForTimeout(400); }
  };
  await visit('#/ebupay', () => openThenClose('[data-fund]'));
  await closeSheet();

  /* ── THE KEYPAD, DRIVEN ────────────────────────────────────────────────
   *
   * The PIN used to be a sheet, opened here with the same helper as Add money.
   * It is a full SCREEN now, so that click navigated away instead of opening
   * anything and every `.pin-*` rule came back dead — which is how this was
   * found rather than by anybody reading the file.
   *
   * And half of those rules are STATES, not markup: a filled dot exists only
   * once a digit is in, and the wrong-PIN styling only after two entries
   * disagree. So the sweep types: four digits to get past "Choose a PIN",
   * four different ones to fail the confirm, and samples with the error up. */
  const pressPin = async (keys) => {
    for (const k of keys) {
      // eslint-disable-next-line no-await-in-loop
      const b = await page.$(`[data-pin-key="${k}"]`);
      // eslint-disable-next-line no-await-in-loop
      if (b) { await b.click(); await page.waitForTimeout(60); }
    }
  };

  /* TWO VISITS, because the two states cannot both be on screen at once:
     `pinPress` clears the error on every key, so a lit dot and the wrong-PIN
     styling are mutually exclusive at sample time. `visit` accumulates into
     the same matched set, so one screen sampled twice covers both. */
  await visit('#/payment-pin', async () => {
    await pressPin(['1']);                    // a dot lit → .pin-dot.is-on
    await page.waitForTimeout(150);
  });
  /* THE WALLET DECIDES HOW MANY STEPS THE PAD HAS, so the fixture is pinned
     before the sequence rather than assumed. A wallet with a PIN opens on
     "Enter your current PIN" and the flow is three steps; without one it is
     two. This sequence needs the mismatch to land on the LAST pair, so it
     pins the two-step flow — and it has to, now that a cold open reads the
     wallet instead of defaulting to "Choose a PIN". */
  await page.goto(BASE.replace(/\/account$/, '') + '/__wallet/nopin',
    { waitUntil: 'domcontentloaded' });
  await visit('#/payment-pin', async () => {
    /* A REAL RELOAD FIRST. `visit` navigates by hash, and a hash that has not
       changed is not a navigation at all — the keypad's `pin` object survives,
       so the digit left in it from the visit above shifted this whole sequence
       by one and the last press landed AFTER the mismatch, clearing the very
       error this visit exists to sample. */
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1400);
    await pressPin(['1', '2', '3', '4']);     // → "Type it again"
    await page.waitForTimeout(200);
    await pressPin(['9', '9', '9', '9']);     // mismatch → .pin-dots.is-wrong
    await page.waitForTimeout(400);
  });
  await page.goto(BASE.replace(/\/account$/, '') + '/__wallet/pin',
    { waitUntil: 'domcontentloaded' });

  /* THE KEYPAD BEFORE IT KNOWS WHAT IT IS ASKING FOR. A cold open on
     `#/payment-pin` renders the waiting pad while the wallet answers, and it
     is gone a few hundred milliseconds later — so it has to be sampled inside
     that window rather than after the usual settle. The route is intercepted
     and held instead of raced: a `waitForTimeout(120)` here would pass on this
     machine and fail on a fast one, or the reverse. */
  {
    let release;
    const held = new Promise((r) => { release = r; });
    await page.route('**/api/client/wallet', async (route) => {
      await held;
      /* The reload below cancels whichever wallet request was in flight at the
         time, and a cancelled route is already handled by the time this
         resumes — continuing it then throws and takes the process with it. */
      try { await route.continue(); } catch (e) { /* navigated away from it */ }
    });
    /* A REAL RELOAD, not a hash navigation. `page.goto` to a URL that differs
       only in its fragment is a same-document navigation, so the keypad's
       `pin` object survives from the visits above — `pin.step` is already set,
       `resumePin()` never runs, and the waiting state never renders. Holding
       the wallet across the whole call is then what leaves it on screen at
       sample time. */
    await visit('#/payment-pin', async () => {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.pin-screen.is-waiting', { timeout: 5000 });
    });
    release();
    await page.unroute('**/api/client/wallet');
    await page.waitForTimeout(400);
  }

  /* THE COMPLETION SCREEN, which plays once per booking per browser and is
     therefore invisible to a second sweep unless the record is cleared. Both
     halves are sampled: the paid-and-unrated booking that draws it with a
     rating ask, which is every rule in the block. */
  await page.evaluate(() => {
    try { localStorage.removeItem('ebutech_job_done_seen_v1'); } catch (e) { /* private mode */ }
  });
  await visit('#/booking/EBU-PAID01');

  /* An OPEN FAQ answer. Customer care's questions are <details>, so half the
     rules that style them — the full-strength question, the rotated chevron,
     the answer itself — exist only once one is opened. A passive sweep sees
     nineteen closed summaries and reports the open state as dead. */
  await visit('#/care', async () => {
    const q = await page.$('.faq > .faq-q');
    if (q) { await q.click(); await page.waitForTimeout(300); }
  });

  /* And the Past tab, which is a click rather than a route: it is where the
     date group headers live, and they exist nowhere else. */
  await page.goto(BASE + '#/bookings', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1400);
  await visit('#/bookings', async () => {
    const past = await page.$('[data-seg="past"]');
    if (past) { await past.click(); await page.waitForTimeout(500); }
  });

  /* ── The worker portal ──────────────────────────────────────────────────
     A separate context, because every screen needs a seeded session token —
     without one they are all the same sign-in page and the sweep proves
     nothing about any of them. */
  const wctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  });
  await wctx.addInitScript(() => {
    try { localStorage.setItem('ebutech_worker_token', 'stub-token'); } catch (e) { /* private mode */ }
  });
  const wpage = await wctx.newPage();
  wpage.on('pageerror', (e) => pageErrs.push('worker: ' + e.message));

  const wvisit = async (where, extra) => {
    const url = where.startsWith('#') ? WORKER + where
      : WORKER.replace(/\/worker\/dashboard$/, '') + where;
    await wpage.goto(url, { waitUntil: 'domcontentloaded' });
    await wpage.waitForTimeout(1400);
    if (extra) await extra();
    const hits = await wpage.evaluate((sels) => {
      const hit = [];
      const bad = [];
      sels.forEach((sel) => {
        try { if (document.querySelector(sel)) hit.push(sel); }
        catch (e) { bad.push(sel + ' — ' + e.message); }
      });
      return { hit, bad };
    }, selectors);
    hits.hit.forEach((sel) => matched.add(sel));
    hits.bad.forEach((sel) => { if (!invalid.includes(sel)) invalid.push(sel); });
  };

  for (const hash of WORKER_SCREENS) await wvisit(hash);
  for (const page_ of WORKER_PAGES) await wvisit(page_);

  // The worker's half of the same thing: the search clear button exists only
  // once something has been typed.
  await wvisit('#/chats', async () => {
    const box = await wpage.$('#chatQ');
    if (box) { await box.type('ada'); await wpage.waitForTimeout(400); }
  });

  /* The two other sign-in modes, each a click away and each carrying markup
     that exists nowhere else. */
  await wvisit('/worker', async () => {
    const link = await wpage.$('#needPinLink');
    if (link) { await link.click(); await wpage.waitForTimeout(300); }
  });

  /* THE PAYOUT ACCOUNT IN ITS OTHER TWO STATES. A ROUTE IS NOT A STATE here
     either: `#/payout` is three different screens — an intro for a worker who
     has never set one up, the account card once they have, and a notice when
     payouts are on hold — and walking the route once only ever proves one. */
  const wOrigin = WORKER.replace(/\/worker\/dashboard$/, '');
  for (const [knob, click] of [['none', null], ['hold', null], ['none', 'open']]) {
    await wpage.goto(`${wOrigin}/__payout/${knob}`, { waitUntil: 'domcontentloaded' });
    await wvisit('#/payout', click === 'open' ? async () => {
      // The form itself, which is behind a tap and carries the bank select,
      // the account-number field and the confirm-the-name step.
      const btn = await wpage.$('[data-payout-open]');
      if (btn) { await btn.click(); await wpage.waitForTimeout(500); }
    } : undefined);
  }

  /* PUT IT BACK. The knob is sticky server-side, so a run that ends mid-state
     leaves the stub lying to every later check and screenshot. */
  try {
    await wpage.goto(`${wOrigin}/__payout/set`, { waitUntil: 'domcontentloaded' });
  } catch (e) { /* the stub is already gone; nothing to reset */ }

  await wctx.close();

  /* PUT THE FIXTURE BACK. /__live/n is sticky server-side, so a run that ends
     mid-state leaves the stub lying to every later check and screenshot — the
     bookings list came out empty for a run that had nothing to do with this
     one. Reset before closing, and on the failure path too. */
  try {
    await page.goto(BASE.replace(/\/account$/, '') + '/__live/all',
      { waitUntil: 'domcontentloaded' });
  } catch (e) { /* the stub is already gone; nothing to reset */ }

  await browser.close();

  const dead = selectors.filter((s) => !matched.has(s) && !EXPECTED_UNMATCHED.has(s));
  const explained = selectors.filter((s) => !matched.has(s) && EXPECTED_UNMATCHED.has(s));

  console.log(`\n  ${selectors.length} [data-portal] selectors across both portals, `
    + `${matched.size} matched,\n  ${explained.length} expected-unmatched\n`);

  if (invalid.length) {
    console.log('  SELECTORS THE BROWSER REJECTED:');
    invalid.forEach((s) => console.log('    ' + s));
    console.log('');
  }
  if (dead.length) {
    console.log('  RULES THAT STYLE NOTHING — the markup they target does not exist,');
    console.log('  or the selector is narrower than the markup:');
    dead.forEach((s) => console.log('    ' + s));
    console.log('');
  }
  if (pageErrs.length) {
    console.log('  PAGE ERRORS while walking the screens:');
    [...new Set(pageErrs)].forEach((e) => console.log('    ' + e.slice(0, 160)));
    console.log('');
  }

  const bad = dead.length + invalid.length + pageErrs.length;
  console.log('  ' + (bad ? `${bad} problem(s)` : 'every rule in the Swiss layer styles something real, in both portals') + '\n');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
