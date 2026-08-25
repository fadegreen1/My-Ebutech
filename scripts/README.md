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

node scripts/admin-stub.js &        # (also needed by the two below)
node scripts/check-professions-chain.js  # admin → application form → the label a client sees
node scripts/check-responsive.js    # every surface at 360/390/768/1024/1280/1600
node scripts/check-responsive.js admin   # …or just the surfaces whose label matches

node scripts/check-eta.js           # the travel estimate: pure functions, no server
node scripts/check-eta-ui.js        # the ETA on screen (needs 4601 + 4602)

node scripts/check-type-floors.js   # the type scale's three floors still hold
node scripts/measure-type.js        # every class, with the size it renders at
node scripts/shots.js after         # before/after screenshots of both portals
```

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

Chromium is needed for all of these except `check-eta.js`. In this environment
it is at `/opt/pw-browsers/chromium`; elsewhere set `CHROMIUM_PATH`.

They stub the API deliberately — the point is to exercise the client code, not
the server, and requiring a database would mean nobody runs them.
