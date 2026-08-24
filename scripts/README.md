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
```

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

Both need Chromium. In this environment it is at `/opt/pw-browsers/chromium`;
elsewhere set `CHROMIUM_PATH`.

They stub the API deliberately — the point is to exercise the client code, not
the server, and requiring a database would mean nobody runs them.
