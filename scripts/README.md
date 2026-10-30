# scripts/

Checks you can run without a database. The repo has no test runner, so these
are plain Node scripts.

## Why these exist

The admin panel once shipped stuck on "Loading dashboard…" forever. A bulk edit
deleted `const NIGERIA_STATES` while leaving `NIGERIA_STATES.map(...)` behind —
which is **valid syntax**, so `node --check` passed, and the file had been
screenshotted in a harness that rendered its HTML and CSS but never executed
its JavaScript. The reference threw at load, killing the script before `boot()`
ran, so nothing ever hid the loading screen and nothing ever redirected.

The lesson is narrow and worth stating plainly: rendering a page is not running
it. Anything that changes a browser bundle needs the bundle **executed**.

## Running them

```bash
node scripts/boot-check.js          # boots the public pages, fails on any page error
node scripts/admin-stub.js &        # serves the admin panel against stub data
node scripts/admin-boot-check.js    # boots it, walks every tab, opens the modals

node scripts/account-stub.js &      # the customer account against stub data
node scripts/check-chat-account.js  # EBUCHAT: phone and desktop, client side
node scripts/worker-stub.js &       # the worker portal against stub data
node scripts/check-chat-worker.js   # EBUCHAT: phone and desktop, worker side

node scripts/check-payments.js      # the payment flow, against stubbed models
node scripts/check-payout-race.js   # a job is paid exactly once, ever
node scripts/check-wallet.js        # EBUPAY: a short balance cannot pay, ever
node scripts/verify-wallet.js       #   …and eight money bugs it must catch
node scripts/check-wallet-limits.js # EBUPAY's limiters, keyed by account not IP
node scripts/verify-wallet-limits.js #  …and five ways that has been wrong
node scripts/check-worker-auth.js   # how many guesses a worker's PIN survives
node scripts/check-token-separation.js # can one kind of token open another door?
node scripts/check-arrival-fraud.js # the arrival code reaches the client and nobody else
node scripts/check-radial-matcher.js # the three rules the radial matcher cannot trade away
node scripts/check-matcher-judgement.js # round two: judgement, and only where it is true
node scripts/check-client-notify.js # every client email goes through one gate
node scripts/check-multi-service.js # a booking holds the whole job, not just the first bit
node scripts/check-booking-extras.js # …and the form can express it (boots app.js itself)
node scripts/check-account-gate.js # the web app renders only for somebody signed in

node scripts/admin-stub.js &        # (also needed by the two below)
node scripts/check-professions-chain.js  # admin → application form → the label a client sees
node scripts/check-responsive.js    # every surface at 360/390/768/1024/1280/1600
node scripts/check-responsive.js admin   # …or just the surfaces whose label matches

node scripts/check-eta.js           # the travel estimate: pure functions, no server
node scripts/check-eta-ui.js        # the ETA on screen (needs 4601 + 4602)

node scripts/check-tab-autohide.js  # the bottom tabs hide on scroll, and come back
node scripts/check-booking-actions.js # code / pay / rate work INSIDE the account
node scripts/sweep-account.js       # walk every screen, press every control
node scripts/check-stalled-network.js # what the account does when the network dies
node scripts/check-type-floors.js   # the type scale's three floors still hold
node scripts/measure-type.js        # every class, with the size it renders at
node scripts/shots.js after         # before/after screenshots of both portals

node scripts/check-swiss.js         # rules 1 and 2 of the account's design, measured
node scripts/check-dead-css.js      # every account rule styles something real
node scripts/check-cat-icons.js     # every category gets its own, correct glyph
node scripts/check-photo-size.js    # no client is sent a 300KB avatar
node scripts/shots-account-sizes.js # 6 screens × 5 real devices, phone → laptop
```

### The account's design has two machine-checkable rules

The customer account runs the same Swiss system as the mobile app, and two of
its four rules are absolute enough to measure:

  1. **No corner radius** — one exception, the client's own profile photo.
  2. **No shadows, no gradient fills** — one exception, the account masthead's
     gold wash.

`check-swiss.js` walks every rendered element on all 17 account screens and the
4 auth pages and asks the browser what it actually painted. **Computed styles,
not CSS text**, and that is the whole point: `portal.css` is shared with the
worker portal, which is still rounded. Every radius in the shared layer reads a
`--radius-*` token and the account scope sets them all to 0, so the portal
squares in one move — and the failure mode is a component that HARDCODES
`border-radius: 50%` instead. Grepping the account layer cannot see it; it
looks fine on the worker side; and it is the one rounded thing on an account
screen. It found three on its first run (the duty-switch knob, the EBUCHAT
badge, the notification icon), all invisible in review.

Anything genuinely round or shadowed goes in `ROUND_OK` / `GRADIENT_OK` with
the reason it is an exception. Adding to those lists is a claim you have to
justify — that is the value of them.

### Two fixture knobs on the account stub

Both are **sticky server-side**: a check that sets one must put it back, or the
next check measures a fixture nobody chose.

    GET /__live/:n           how many bookings are live (`all` resets)
    GET /__stage/:stage      retype the first live booking (`reset` clears)
    GET /__unverified/:on    the client's email is unconfirmed

`/__stage` exists because Home's hero renders differently per stage and only
the FIRST live booking is ever the hero — so travelling was the only state a
sweep ever saw, and "at your door", the two minutes that matter most to a
client, was unreachable. `/__unverified` is what every new client sees until
they click the link in their inbox.

### The type scale, and why it has a check

The portals were asked to shrink twice. The first pass moved some sizes and
missed others, because there was no scale — 87 literal `px` values across 23
magic numbers, one of them inside a JS template string where no stylesheet pass
would ever see it. That one stayed the largest thing on any screen.

So sizes are tokens on `:root` now, and `check-type-floors.js` holds two lines:
statically, that no `font-size:NNpx` is written in the portal JS; and in a real
browser at 360px and 390px, that the three floors hold — 16px on form inputs
(under it iOS zooms the page on focus), 40px on anything you touch, 9.5px on any
text at all. It prints the measured scale too, so "is it smaller?" is answerable
with numbers rather than an opinion.

Both halves were verified by breaking them on purpose. Re-adding the inline
`font-size:27px` makes it fail, naming the file and line.

`check-responsive.js` needs all three stubs up (4601/4602/4603) and takes a few
minutes — it is thirteen surfaces at six widths. It replaces "it looks fine on
my screen", which is not a claim anyone can make about a product used on a cheap
Android phone, a shop tablet and an office laptop. It found the admin panel
running 130px off the right edge at 1024, a 4px sliver wedged into the phone tab
bar, and a row of tap targets under 40px.

### A second lesson, from the same family

The first EBUCHAT check passed while the send button was **an empty gold
circle**. It asserted `.chat-send` existed — and it did; what was missing was a
CSS rule giving its `<svg>` a size, so the icon collapsed to nothing. Existence
is not the property that matters for an icon.

So the chat checks measure what a person would see rather than what is in the
DOM: the icon has real width and height, the conversation's height matches the
viewport, the newest message is not clipped behind the composer, the composer
moves when the visible area shrinks (a stand-in for the keyboard, which a
headless browser does not have), and the desktop panes are actually beside each
other and wide enough to read in.

### A third lesson: unrendered is not unsent

`check-eta-ui.js` exists to prove that no coordinate reaches a client or a
worker. Its first version scanned the rendered HTML — and when the rule was
deliberately broken (a stub putting the client's coordinates on the job
payload), it **passed**. The portal simply does not render that field, so
nothing appeared on the page.

But it was on the wire. A coordinate in a JSON response is available to any
script on the page, anyone with devtools, and anything between the server and
the phone. So the check now reads every `/api/` **response**, not the DOM.

The general form of this, and the reason it keeps recurring here: *a check that
has never failed proves nothing.* Break the rule on purpose, watch the check
catch it, then put it back. Both ETA checks have been through that.

### sweep-account.js: the one that finds what nobody wrote a check for

Every other script here holds ONE property somebody already thought of.
`sweep-account.js` does the opposite — it walks all 15 account screens, presses
every control, and reports anything that looks wrong: a link that leaves the
account, a control that does nothing, a JS error, a wrong tab lit, a 360px
overflow, a tap target under 40px.

It exists because a user found a bug no check covered: the "Book a service"
button in the empty past-bookings state was the one such button in the whole
account that was a hard `<a href>` to the public marketing site, so pressing it
threw them out of their signed-in account.

Its first run found three more exits and, once triaged, four real bugs — the
biggest being that the account could not show an arrival code, take a payment
or accept a rating at all. **Triage is the job.** Check each hit before
believing it, and check each one before dismissing it — that list is where the
5-second dead toggle was hiding.

#### Then it cried wolf, which is its own failure

A later run reported **23 dead controls. Twenty-two of them worked.** The check
watched only the URL, the first 200 characters of `#view` text, and open
dialogs, so it could not see:

| what really happened | why it looked dead |
|---|---|
| a new tab opened (`target="_blank"`) | nothing on *this* page moved |
| `tel:` handed off to the dialler | nothing happens in a browser, correctly |
| the avatar opened a file picker | not a DOM change |
| the theme toggle set `data-theme` on `<html>` | outside `#view` |
| a segment chip changed the service list | the first 200 characters matched |
| "Show my code" fetched and rendered the code | it rendered 300 characters down |
| a rating star lit up | a class change carries no text |
| an already-selected filter was pressed | a no-op is the correct behaviour |
| a `required` field blocked the submit | the browser refused, on purpose |

The 23rd was real, and it was in this directory, not the app: the stub had no
`POST /api/client/addresses`, so Express answered with its default 404 page and
the button genuinely did nothing. **A stub that does not implement an endpoint
the page calls is not neutral — it manufactures a failure and pins it on the
code under test.** The stub now covers every endpoint `account-page.js` calls.

Two things came out of fixing it. The sweep compares the *markup*, not its
length — pressing the 2nd rating star added ` is-on` to two buttons (+12) and
dropped `disabled=""` from the submit button (−12), so the length was identical
and a working control read as dead; a length is a hash with a one-in-a-few
collision rate. And it settles `tel:` and `target="_blank"` links from the
markup rather than by clicking and waiting for a tab, because the event-based
version passed and failed on alternate runs of the same unchanged code. **A
flaky check is worse than a missing one: it teaches everybody to re-run until
it goes green.**

The app got a real fix out of it too. The rating stars had no accessible
selected state at all — just a colour — so they now sit in a `radiogroup` with
`aria-checked`. The check and the screen-reader user wanted the same thing.

Verified by breaking it three ways: the original `<a href>` ejection fires
LEAVES THE ACCOUNT, a star handler that ignores which star was pressed fires
DEAD CONTROL on all five, and an emptied `tel:` fires HANDOFF LINK GOES
NOWHERE. Two consecutive runs on unchanged code agree.

### The money one: check-payout-race.js

`runPayouts` created the `Payout` and *then* marked its jobs settled. Two runs
overlapping — an admin double-clicking, or a proxy retrying a slow request —
both read the same unsettled jobs and both paid for them. The check runs the
real controller against an in-memory stand-in with two runs genuinely
interleaved (every fake database call yields to the event loop first), and
measures it in dollars: two concurrent runs queued **$153.44** where one run
queues **$76.72**.

It **executes** the controller rather than reading it, and that is the point (see
below for what that caught).
The first cut of the fix called `counts.get(...)` in a function where `counts`
does not exist. `node --check` said "valid", because scope is not syntax — and
that is a `ReferenceError` on the first payout run of the month, in the one code
path that moves money. Verified by seven deliberate breaks: the scope error, the
create-then-claim order, keeping the figure computed on what was *read* rather
than *won*, not releasing the claim when the write fails, making `paid` and
`cancelled` non-terminal, dropping the no-op guard on a retried PATCH, and
unscoping the cancel release.

### A fourth: an assertion can be true for the wrong reason

`check-tab-autohide.js` passed on its first run, and two of its assertions were
worthless. Deleting the rule each was meant to protect changed nothing:

- The "a twitch must not hide the bar" test nudged 6px **from the top of the
  page** — inside the always-show top zone. The bar stayed for a reason that
  had nothing to do with the threshold, and the test passed with the threshold
  set to zero.
- The "desktop rail never hides" test dragged 500px, but a desktop screen only
  scrolls ~220 — so it landed at the bottom, where the always-show-at-the-end
  rule keeps the bar visible. It passed with the desktop guard deleted.

Both were green, both proved nothing. The fix is to check *where the test
actually ended up*, not just what it asserted at the end — so both now assert
they finished outside the always-show zones before trusting the result.

The lesson generalises past this file: when several rules can produce the same
observable, a passing assertion tells you only that *one* of them held.

The same investigation found something worth saying out loud rather than
quietly leaving as apparent coverage. `autoHideTabs()` resets on `hashchange`,
and **that reset cannot be observed doing anything** — every view change
re-renders at the top of an unscrollable screen, so the top-zone rule and the
short-page rule each already show the bar. Deleting the reset changes no test
and no behaviour.

It is kept as a backstop for the day a screen restores its scroll position, and
both the code comment and the check say so. What neither does is *imply it was
verified*: a green assertion that can never go red is worse than no assertion,
because it reads as coverage. Where a test checks a property that several
mechanisms happen to guarantee, say which it is.

Chromium is needed for all of these except `check-eta.js`. In this environment
it is at `/opt/pw-browsers/chromium`; elsewhere set `CHROMIUM_PATH`.

They stub the API deliberately — the point is to exercise the client code, not
the server, and requiring a database would mean nobody runs them.

### check-worker-auth.js: how many guesses does a PIN survive?

Worker Number + PIN. The Worker Number is 8 characters of `crypto.randomInt`
from a 31-letter alphabet — 8.5e11, not enumerable. The PIN is
`[A-Za-z0-9]{4,12}`, and because it is *called* a PIN a worker picks four
digits: **ten thousand**.

The only thing in front of that was the route's per-IP limiter — 15 tries per 15
minutes, so 1,440 a day from one address and the whole space in under a day from
ten. And the IP limit is the wrong lever to tighten: Nigerian carriers put many
real workers behind one NAT address, so a lower cap locks out workers before it
inconveniences anybody with a proxy list. The lock had to go on the **account**.

Two layers now, because neither covers the other:

- the account lock, persisted on the Worker document, survives restarts and
  spans instances — the real defence;
- an in-memory counter keyed on whatever Worker Number was *typed*, real or not,
  so an unknown number that gets hammered is answered exactly like a real one.
  Without it "too many attempts" appears only for accounts that exist, and the
  lockout becomes the enumeration oracle rule 7 forbids. Deliberately not in the
  database: an attacker choosing random Worker Numbers would write a row a guess.

The checks that matter most are the ones about *sameness*. A real Worker Number
and a made-up one must answer with the same status, the same words, and **in the
same time** — bcrypt at cost 12 is ~100ms, and the old
`!worker || … || await correctPin()` short-circuited, so an unknown number
returned instantly. With the timing test re-broken on purpose it reads
**315ms vs 0ms**: that gap tells anyone with a stopwatch which Worker Numbers
are real, without knowing a single PIN. `Worker.burnPinComparison()` spends the
round anyway.

Verified by five deliberate breaks: no account lock at all, a lock that opens
for the correct PIN, the timing short-circuit, tracking failures only for
accounts that exist, and a fixed penalty that never grows.

Two things it drove into the design that are easy to get wrong:

- **The lock must refuse the correct PIN too.** A lock that opens for the right
  guess is not a lock; it is exactly what the guesser is searching for.
- **The emailed reset link clears it.** Otherwise someone guessing at a worker's
  PIN locks that worker out of their own account *and* out of the way back in —
  the attacker's failures become the victim's problem.

### check-token-separation.js: one secret, six kinds of token

Every JWT here is signed with the same `JWT_SECRET`, and there are six kinds:
a client session, a worker session, a 180-day `worker_access` grant that only
un-hides the worker section in the app, an emailed `email_verify` link, an
OAuth `google_oauth_state`, and an admin session carrying a `sid`.

One secret means every one of them carries a **valid signature at every door**.
`jwt.verify` will happily hand a middleware the payload of an email link. The
only thing between them is whether each middleware checks the claim saying what
the token is *for*. The emailed ones matter most: a link sits in an inbox, in a
browser history, and in whatever logged the URL on the way.

This was **audited and found sound** — nothing was fixed. It has a check anyway,
because it is a property that breaks silently the day somebody adds a seventh
token kind, and nothing about the code would look wrong.

Two things it does deliberately:

- **Every id resolves.** Today a client token also fails at the worker door for
  a second, accidental reason: `Worker.findById(<a client id>)` finds nothing,
  because the collections happen not to share ids. That is luck, not a decision,
  and it would not save `worker_access` (a real *worker* id) at the worker door
  or `email_verify` (a real *client* id) at the client door. The stand-in
  returns an active account for any id, so the only thing left under test is the
  `kind` check.
- **A crash is not a refusal.** Each middleware wraps its body in a catch-all
  that turns any internal error into a 401. When the admin door's session guard
  was deleted on purpose, the next line threw, the catch-all answered 401, and
  the first version of this check read it as a correct refusal — right for the
  wrong reason, the same trap as `check-tab-autohide.js` above. The logger now
  records internal errors and a refusal only counts if the middleware *decided*
  to say no. With that in place the break is caught on all six wrong tokens
  instead of only by the static tripwire.

Verified by four deliberate breaks: dropping the `kind` check in `protectClient`
(the emailed verification link becomes a full session) and in `protectWorker`
(the 180-day grant becomes a six-month login with no PIN ever entered), dropping
the admin's live-session requirement, and minting an unlabelled token.

### check-arrival-fraud.js: rule 4, run rather than read

The assigned worker is given the booking's `trackingCode`. So **anything gated
only by the tracking code is also available to the worker** — and if a worker
can reach the client's arrival code, they can validate their own arrival with
nobody there. That is the gate in front of "work started", "job done" and a
payment request.

Also audited and found sound; also given a check, because the leak is one
refactor away. `loadOwnedJob` selects `+arrival.codeHash +arrival.code` **on
purpose** — the plaintext code is sitting on the very document the worker's view
is built from. It stays off the wire only because `jobView` lists its fields
instead of spreading them. `check-eta.js` already guards that same function
against leaking coordinates; this guards it against leaking the code, and adds
the public tracker, which rule 4 names by hand.

It walks the real lifecycle: assigned → on my way → arrived → validate →
complete, trying to jump every fence on the way. Verified by five breaks —
putting `arrival` on the worker's view, putting the code on the tracker,
dropping the `in_progress` requirement from "job done", never enforcing the
five-guess limit, and letting a worker re-mark "arrived" from `arrived`. That
last one is the subtle bypass: re-arriving mints a fresh code and sets
`attempts` back to 0, so the counter reads **5 → 0** and a guesser has unlimited
tries, five at a time.

One note on stubs, learned here. The email stub is a `Proxy`, not a list. Listing
the functions meant three rounds of whack-a-mole, and each miss was worse than an
error: the controller wraps every send in its own `.catch()`, so a missing
function was swallowed, the stage never advanced, and the run read as "the guard
correctly refused" rather than "your stub is incomplete". **A stub with a hole
does not fail — it lies.** (The name that broke the grep was
`sendClientRatingRequest`, which has no `Email` suffix.)

### check-radial-matcher.js: three rules that cannot be traded away

The radial matcher lets a client pick who comes to their house. Three of its
rules read as fussy right up until one of them is broken, so this file exists to
break them on purpose:

- **The email on `POST /track/:code/choose` is required, and the phone is not
  accepted in its place.** Rule 4 again: the assigned worker holds the tracking
  code, so a code-only caller might be the worker — and they are also shown the
  client's phone number, because they need it to ring them. Both halves of that
  sentence are asserted, because the second is the one somebody "fixes" while
  making the endpoint match `cancel`.
- **The eligibility rule is on both doors.** The candidate query refuses a
  worker mid-journey to another address, and so does the admin's manual
  assignment. A rule enforced on only the endpoint clients use is a rule the
  screen EBUTECH actually dispatches from walks around, and then the client
  waiting for a professional who never came is told the system said they were
  free.
- **Major profession first, sub only when the major pass returns nobody.**
  Flattened into one ranked list — which is what a tidy-up would do — somebody's
  second trade outranks somebody's first, and a client booking an electrical
  fault meets the carpenter who once did some wiring while an electrician sits
  free.

Verified the way the rest of this directory is: by deliberate breaks, each of
which must produce the sentence that names what broke. Removing the required
email, accepting the phone, merging the two passes, spreading the worker record
into a candidate view (which puts a stranger's phone number on a payload anyone
holding a booking code can open), deleting the admin guard, dropping the
claim-then-send mark on `candidates_ready` (three polls, three buzzes), and
sweeping for a worker the matcher would itself refuse.

`Worker.find` in the harness evaluates the filter the matcher actually built,
rather than returning a canned list. That is what makes "the major pass ran
first" a property of the code instead of a property of the stub.

### check-client-notify.js: email had no policy, and push always had one

`utils/push.js` has always mapped each type to a preference key and refused to
send when the client switched it off. Email had nothing — a controller imported
a helper and called it — so a client who had deliberately muted job updates
still received all seven emails a booking sends. **The switch was there, they
used it, and it did nothing.** That is a trust problem before it is a cost one.

The check guards the gate that closes it: that no file in `controllers/` names a
client email helper, that an event missing from the table sends nothing *and
says so*, that the five remaining emails are still emails (money, the door, or
the way back in — a later tidy-up has to argue with this file before cutting
one), that the preference is read, that security mail is exempt **in the table**
rather than by bypassing it, and that a runaway loop hits a ceiling loudly.

Three bugs it caught, two of them in the gate I was writing to fix the first:

- the rating request fired from `paymentController` **and**
  `workerJobController`, so a client who completed and then paid was asked
  twice;
- the gate claimed the `once` mark and the ceiling slot **before** reading the
  preference, so a muted client's suppressed email was recorded as *sent* —
  somebody who muted job updates, missed their booking confirmation and then
  switched the setting back on would never have received it;
- `check-arrival-fraud.js` then failed, and not spuriously: the arrival email
  goes through the gate now, the gate is deliberately not awaited, and it does
  two database round trips before the mail call. Asserting on the same tick read
  an empty list and called it "the code was never emailed". That check now
  drains the fire-and-forget work and drives the real gate rather than stubbing
  it out, because "the code reaches the client and nobody else" is now a
  property of the gate as much as of the controller.

### check-multi-service.js: two thirds of a request was being thrown away

The app let a client tick up to three services under one category.
`ContactInquiry.specificService` is singular. So **two of the three were
silently discarded** — the admin never saw them, the worker never saw them, and
the client was at home expecting three jobs doing. A homeowner asking for
switches, sockets and a rewire is describing one visit from one electrician; the
form was right and the server was dropping the rest.

The check guards the whole path: that several services survive in the order
chosen, that `specificService` stays the FIRST of them (around thirty readers
depend on it), that the cap is the CATEGORY's rather than a constant, that Web
Development is the one that caps at one and no trade category does, that a
booking cannot be half-remote, and that all eight surfaces show the scope.

One lesson worth recording, because it is the one this directory keeps
relearning. Writing this I left a helper out of `middleware/validators.js`.
Every file passed `node --check`. The app would not boot — a ReferenceError at
module scope is not a syntax error. `node --check` tells you a file parses, not
that it runs, which is the same thing the admin-panel story at the top of this
file says about rendering a page. The check now requires the module and boots
`app.js`, and removing the helper again fails it by name.

`check-booking-extras.js` is the other half, in a real browser, because the cap
is interaction rather than markup: ticking past the ceiling has to disable the
rest instead of accepting a tick that gets thrown away, and switching to Web
Development has to make the block disappear rather than offer something that
will be refused on submit.

### check-account-gate.js: the web app was being served to strangers

`/account` is the signed-in web app and it had **no server-side auth check**.
The HTML rendered, the shell painted, and `account-page.js` then called
`/api/client/auth/me` and redirected to sign-in when that failed — so anybody
who opened the link saw the inside of the app for as long as that round trip
took. On a throttled connection it never redirected at all.

The lesson is the one worth keeping: **a client-side check cannot hide content
that has already been sent.** The gate had to move in front of `res.render`.

The check talks real HTTP against a booted `app.js`, because what is being
tested is what comes back over the wire — and its sharpest assertion is not the
status code but that the response carries **no markup**. Removing the gate
measures the leak at 14,921 bytes. It also holds the four ways a cookie can be
wrong (absent, forged, expired, wrong secret), that a WORKER token cannot open
the client account, that a real client still gets in — a gate that locks out
the customers is a worse outage than the leak — and that sign-in, sign-up and
password recovery stay open, because gating password recovery behind sign-in is
a locked door with the key inside.

### The ETA had to be on the screens people open

`check-eta-ui.js` proves the travel estimate is shown honestly and that no
coordinate reaches a screen. Every one of its assertions pointed at the booking
**detail** view — and so the estimate was computed, put on the wire, and
rendered in exactly one place, two taps in, for months. Home showed a beige card
with a service name on it. The bookings list showed a code and a date. The
number a client opens the page for was the one thing neither screen carried, and
nothing here noticed, because nothing here looked.

It now checks Home and the bookings list too: the live card exists, its ETA
reads the same words the tracker uses, it renders at a headline size rather than
merely being present in the DOM, and the progress rail shows partial progress on
a job that is still on the way (a fully-lit rail on a moving job is its own
lie). Verified by breaking both halves — removing the ETA from the headline, and
setting `--fs-live` to body size.

The general lesson is the one this directory keeps relearning in new costume:
**a check tells you about the screen you pointed it at.** Being right about the
detail view said nothing about the two screens in front of it.

### check-stalled-network.js: localhost never stalls

A client reported that tapping a pending or finished booking "just keeps
loading". It could not be reproduced here, and not one check in this directory
caught it, for a single reason: **localhost never stalls.**

`fetch()` has no timeout of its own. On a connection that goes away mid-request
— a lift, a train, a phone handing over between masts, which is most of a day on
Nigerian mobile — the promise never settles. Not rejected, not resolved. So
`.then()` never ran, `.catch()` never ran, no error was ever stored, and the
screen sat on its loading skeleton forever with nothing on it to press.

That is a different failure from a request that *fails*. A failure has a message
and a Try again button; this had neither, because as far as the page was
concerned the request was still in flight — and always would be. Every stage of
the booking lifecycle was driven through the detail screen looking for a render
that threw, and all twenty combinations were fine. The screen was never the
problem. The request was, and it was still open.

Every request now has a 20-second deadline — generous enough that a
slow-but-alive connection still succeeds, short enough that a dead one becomes a
sentence and a button. The check drives three connections: one that never
answers, one that fails outright, and one that answers slowly. The third matters
as much as the first: a deadline tight enough to fire on a merely slow phone
turns a working product into a broken one on exactly the handsets this is built
for.

Verified by putting the deadline back to effectively infinite and watching the
first case go red with the user's own words in the failure message.

**The general lesson, and it is the sharpest one in this file:** a check that
only ever runs against a healthy local server is not testing the product people
use. It is testing the best day the product will ever have.
