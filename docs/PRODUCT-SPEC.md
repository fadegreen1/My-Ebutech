# EBUTECH — Product Specification (Full App + Web App)

> Living document. Captures how the EBUTECH platform works end to end so both
> the **web app** (this Node/Express + EJS site) and the future **native app**
> (App Store / Play Store) are built from one shared understanding.
>
> Mental model: **EBUTECH is to services what Bolt is to rides.** Bolt orders a
> driver; EBUTECH books a verified worker for a job. The lifecycle mechanics are
> deliberately similar (request → assign → en route → arrive → do the work →
> pay → rate → payout).

## Build status (web app)

- ✅ **Phase 0 — Worker auth & portal.** Secret Worker Number + PIN (set via an
  emailed link, never emailed directly), worker JWT session, worker web portal
  (`/worker` → login/setup + dashboard). Login provisioned automatically when an
  admin adds a worker; admin can re-send the link.
- ✅ **Phase 1 — Job lifecycle.** `stage` state machine on each job
  (requested→assigned→en_route→arrived→in_progress→completed…) with worker
  actions (On my way / Arrived / Validate / Job done) and timestamps. Admin
  assignment sets `assigned`; the public tracker shows the live stage.
- ✅ **Phase 2 — Arrival validation.** One-time 6-digit code emailed to the
  client on "Arrived"; worker must enter it to start work (clock starts at
  validation).
- ✅ **Phase 4 — Ratings + smart ranking.** After completion the client is
  emailed a "rate your professional" link; the tracker shows a rating form
  (stars + completed/satisfied + red flags: payment-diversion / impolite +
  comment). Ratings update the worker's running average; red flags increment
  fraud counters and log a warning. The admin worker list / assignment picker
  now sorts best-rated first (smart ranking). One review per job.
- ✅ **Phase 3 — Payments (Paystack).** Foundation built behind a graceful
  fallback (no keys → jobs stop at "completed", no payment step). On "Job done"
  a per-job payment is created: a checkout link (card/transfer) plus, where the
  Dedicated Virtual Account feature is enabled, a bank **account number** — both
  settling to the **EBUTECH company account** (never the worker). Client is
  emailed the amount + account/link with a strong "never pay a worker directly"
  disclosure; the `/track` page shows a pay screen. A **signature-verified
  webhook** (`/api/payments/webhook`) confirms payment → job 'paid' → receipt +
  rating request fire. Admin can re-request payment for a job. Keys go in Render
  later: `PAYSTACK_SECRET_KEY`, `PAYSTACK_PUBLIC_KEY`, `PAYSTACK_PREFERRED_BANK`,
  and the webhook URL in the Paystack dashboard.
- ✅ **Phase 5 — Payout engine.** Confidential earnings engine
  (utils/payoutEngine.js, server-side only): a worker's pay is a base share of
  the revenue they generated, adjusted by a bounded performance multiplier
  (rating, arrival speed, regional scarcity, transparency/fraud flags). Paid,
  unsettled jobs are the eligible pool; admin previews then runs a payout
  (main-admin only), which creates Payout records, marks jobs settled (no
  double-pay), and emails workers "$X is being processed". Admin marks a payout
  paid → worker gets a "payout sent" email. Workers see an Earnings card on
  their dashboard: estimated next payout + processing status + lifetime stats +
  payout history — all in USD, with NGN internals and the formula weights never
  exposed. Tunable via PAYOUT_BASE_SHARE / PAYOUT_USD_RATE.
- ✅ **Phase 6 (web) — SMS + QR arrival.** SMS via Termii (utils/sms.js, graceful
  fallback): the client gets the **arrival code** and the **payment details
  (account number + amount)** by SMS as well as email. The arrival email now
  includes a **scannable QR** (signed image link, only in the client's private
  email); the worker portal can **scan it with the camera** (native
  BarcodeDetector on Android/Chrome) or type the 6-digit code as before. Keys:
  TERMII_API_KEY / TERMII_SENDER_ID / TERMII_CHANNEL.
- ✅ **Phase 6b — Push notifications + app-driven actions.** Built to serve the
  mobile apps (see `docs/BACKEND-REQUESTS.md` for the full contracts):
  - **Push** via Expo (`utils/push.js`, graceful fallback, no API key needed).
    Devices register against the worker's account (`POST /api/worker/devices`)
    or, since clients have no accounts, against the **booking**
    (`POST /api/contact/track/:code/devices`, capped at 3, cleared on close).
    Fires on: job assigned, accepted, en route, arrived, payment requested,
    payment confirmed, payout processing/paid, job cancelled. Dead tokens are
    pruned from Expo's `DeviceNotRegistered` receipts.
    **Bodies are generic by design** — no client name/phone/address, no worker
    name; notifications render on locked screens in public.
  - **Where a notification LEADS is decided by its `type`, not by its shape.**
    The app's `src/pushRoutes.ts` and both portals' `P.notifRoute` hold the same
    table: `job_message` opens the CONVERSATION (not the job), a payout opens
    Earnings (it carries a `payoutId` and no job at all), a top-up opens EBUPAY.
    `job_message` and `payment_confirmed` are sent to BOTH audiences with a
    different id each way, which is why the id on the payload is what says which
    side a notification is for. Contract: `docs/BACKEND-REQUESTS.md` NEW-33.
  - **Tapping a notification marks it read** —
    `POST /api/{worker,client}/notifications/read { ids?, jobId?/code?, types? }`,
    answering with the count that is left. Listing the feed marks everything
    read, which is right for the feed and useless for a push: somebody who reads
    the message from their lock screen never opens the feed. It clears by
    BOOKING rather than by row, because three messages about one job are three
    rows and reading the thread deals with all three.
  - **Client arrival code in-app** — `POST /api/contact/track/:code/arrival-code
    { email }`. Deliberately **not** on the public tracker: the assigned worker
    is given `trackingCode`, so a tracker field would let a worker fetch the
    code and validate their own arrival with no client present. This route
    requires the signed-in account that owns the booking, or the booking's
    email. **Never the phone**: the worker is shown it (NEW-64).
  - **Worker accept / decline** — `PATCH /api/worker/jobs/:id/accept` (records
    `stageTimes.acceptedAt`; stage stays `assigned`) and `.../decline`, which
    clears the assignment, returns the job to `requested`, records `declinedBy[]`
    on the job and increments the worker's `jobsDeclined` ranking signal.
  - **Client cancel** — `POST /api/contact/track/:code/cancel`, allowed before
    work starts, identity-checked for the same reason as the arrival code
    (owning account or email, never the phone).
  - **The booking section** (NEW-66): the list is glass Active/Past, active
    bookings as cards (bead, chip, the number that matters now, the thread),
    past bookings as a monthly history; a booking opens on the bead and chip,
    a Now card, the professional, and a Details card, with the bill as a
    receipt card on Payment. Same parts as Home, on both surfaces.
  - **Who owns a booking** — one rule, `utils/bookingScope.js`: the booking's
    `clientAccount`, or the account's VERIFIED email, or its VERIFIED phone. An
    unverified address owns nothing. A changed phone loses its verified mark,
    and a password or PIN change ends every other session (NEW-64).
  - **Worker photo** — `Worker.photoUrl`, surfaced on the tracker's
    `assignedWorker` next to `rating` and `verificationCode` (https URLs only).
  - **Booking recovery** — `POST /api/contact/my-bookings { email }` always
    answers `202` and emails the list; it never returns bookings in the body, so
    it can't be used to enumerate customers by guessing addresses.
- ✅ **Phase 6c — Legal, client accounts, receipts.**
  - **Legal suite** (`/terms`, `/privacy`, `/refund-policy`, `/payment-safety`,
    `/community-standards`) — a privacy policy URL is a hard store-submission
    requirement and the NDPA applies to the data we hold. Terms/Privacy now
    cover the app, device tokens, Paystack, and account deletion.
    `GET /api/legal` serves the document list so the app never hardcodes URLs.
  - **Client accounts** (`/api/client/*`) — **optional**: booking still works
    fully signed-out. Identity is the phone number, verified by a 6-digit SMS
    code (no passwords). Sign-in **claims existing bookings** by matching the
    last 10 digits of the verified number, so history survives a reinstall or a
    new phone. Adds saved addresses and account-wide push (`notifyBooking` now
    reaches every device of the matching account, not just the booking's).
    `DELETE /api/client/me` is required by Apple; it soft-deletes so retained
    job/payment records aren't orphaned.
    (Identity has since moved to email + password or Google, NEW-11.) **Sign-up
    asks for the real name** (two names, "Use your real name, as your bank
    shows it."), on the app and the website, because a bank transfer to
    EBUTECH is matched to the name on the account (NEW-42, NEW-43). The
    register endpoint stays lenient so older app builds still work.
  - **Receipts** — `GET /api/payments/:code/receipt` plus a printable
    `/receipt?code=…` page. `receiptNumber` is issued once at confirmation.
- ✅ **Phase 6d — One source of truth for every URL.** `utils/siteConfig.js` now
  holds the canonical origin plus every public path, and three consumers read
  from it: emails (`baseUrl`), the website/SEO (`SITE_ORIGIN`), and the mobile
  app (`GET /api/app-config`). Change a path there and every client is correct
  on its next launch — no app release.
  This replaced a real failure: an app build hardcoded a link to
  `<render-subdomain>/careers`, and both the domain and that page were gone, but
  only an app-store release could have fixed it. `baseUrl` also stopped
  mirroring the request Host, which had meant signing in via the old Render
  subdomain produced emails full of Render links. Legacy paths (`/careers`,
  `/jobs`, `/support`, `/book`, the old `*.html` portals…) now 301.
  Portals moved to clean URLs: `/admin`, `/admin/dashboard`,
  `/admin/reset-password`, `/worker`, `/worker/dashboard`.
- ✅ **The price is itemised, and the worker types two figures of it.** A
  client asked to pay ₦56,000 with no breakdown has to take the number on
  trust, and the one question they always have — *what am I paying for?* — had
  no answer on the screen. It has three lines now:

  | | |
  |---|---|
  | Service fee | the professional's labour and their travel |
  | Materials | small parts they supplied, with their names |
  | Equipment | big items (a panel, a tank, a generator), with their names |
  | Platform | what EBUTECH charges for running the job |

  The worker types the first two when they finish. **Everything else is worked
  out server-side** in `utils/platformFee.js`: **1% of service fee + materials
  + equipment, never more than ₦1,000** (the owner's rule, November 2026; it
  replaced stepped bands on the service fee alone). Equipment (a solar panel,
  a tank, a generator) is its own line beside materials (hinges, bolts), each
  with its names; the client sees one row named for what is there ("Material
  used", "Equipment used", "Materials & equipment used") that opens the full
  list.

  **`platformFee` and `total` are never read from a request body.** A worker
  who can set the platform fee can set it to zero, and a total that arrives
  pre-added is a total nobody has checked against its parts — and it is the
  figure a client is charged.

  **Still ONE payment to EBUTECH** (rule 3). The split is a description of that
  payment, never three, and it is what lets the payout engine tell which part
  was ever the worker's. `utils/platformFee.js` is public by design and shares
  nothing with the confidential `utils/payoutEngine.js`; workers still see USD
  totals on their own earnings screens.

  The bands are served on `GET /api/app-config`, so both clients show the total
  adding up as a worker types — a preview, never the charge. A build already on
  a phone that still sends one figure is read as a service fee with no
  materials rather than refused, because refusing it would strand a worker
  mid-job with no way to bill.

- ✅ **Both signed-in portals are designed surfaces, dark only.** `/account`
  is the client's home in the product and `/worker/dashboard` is the worker's,
  and neither is a settings page. Both force `data-theme="dark"` plus a
  `data-portal` value before first paint and neither has a theme toggle — the
  design does not survive a light ground, and a switch that quietly downgrades
  it is worse than no switch.

  The worker portal kept a toggle for a while, defended on the grounds that a
  worker is outdoors at night. That is an argument FOR this ground rather than
  for a switch, and it is gone. `data-portal` is now an **opt-in, not a name**:
  the Swiss layer is scoped to `[data-portal]`, and the value (`"account"` or
  `"worker"`) exists only so a rule can address one portal on the rare occasion
  it has to.
- ✅ **The website and the app are ONE design, on both sides.** The customer
  account, the four client auth pages, the worker portal and the worker
  sign-in page all run the Swiss system from the app's
  `src/components/swiss.tsx`, ported into the layer at the foot of
  `portal.css`: **a six-step radius scale** (`--radius-xs 4` through
  `--radius-lg 20` and `--radius-pill`, matching the app's `src/theme.ts`
  number for number — the curve rises with the box, and a full-bleed band
  stays square because it has no corner of its own; see NEW-31 in
  BACKEND-REQUESTS.md), **no shadows and no card fills** (a hairline, a 2px rule, or air; where something must be the
  loudest thing on the screen it gets a faint gold ground **between two gold
  rules**, which marks without enclosing — **on the client side only**: on the
  worker panel that construction had reached six screens at once and stopped
  marking anything, so there the accent is ink, and `check-worker-panel.js`
  measures it as a computed style across every worker screen), **weight carries the hierarchy**
  (800 names a thing, 600 labels it, 400 is prose), and **the accent is rare** —
  gold marks what is live and what is owed, and nothing else.

  This replaced a glossy layer that was a faithful port of the app's OLD
  language, since deleted there. The rule that matters going forward: **the
  app is the source of the design, and the website follows it.** Someone who
  books on the phone and pays on a laptop must not feel they have moved
  between two products.

  **And neither must a worker and the client they are serving.** The worker
  portal came across second, after the app's worker side did, and the two
  moves were the same move for the same reason: a professional standing in
  somebody's doorway with the EBUTECH portal open, and the client three feet
  away with the EBUTECH app open, were looking at two different companies.
  Widening the scope from `[data-portal="account"]` to `[data-portal]`, rather
  than copying the layer, is what stops them coming apart again — there is one
  design, and both portals are inside it.

  Two structural consequences, both of which outlive the styling:

  **Home is a feed, not a map.** It opened on a stylised city with a sheet
  pinned over it — Bolt's home, because Bolt's question is "where are you
  going". Ours is "what do you need done", and the answer is not a place.
  Worse, the map could never plot anybody: no coordinate is on the wire in
  either direction, so every road on it was decoration pretending to be
  information on the one screen whose job is to say truthfully where somebody
  is. A route strip still appears while a professional is genuinely
  travelling, carrying the real measured distance.

  **The status record is a ledger, not a dot rail.** A numbered, ruled record
  with an index column and right-aligned timestamps — closer to a bill of
  lading than a progress bar, which is honest, because a booking IS a record
  of what was agreed and what has happened since. The current entry is the
  only lit row and the only one carrying a note saying **what is now yours to
  do**: "Work complete" tells somebody where the job got to, not that the ball
  is in their court, and that gap is where a booking sits untouched for three
  days.

  Two product facts came out of this pass and both outlive the styling:

  **A client has SEVERAL live jobs, not one.** An electrician on the road, a
  cleaner already working, a remote developer mid-build — all at the same time,
  all already on the wire from `GET /api/client/bookings`. Every screen that
  said "the active booking" was showing the first one and hiding the rest. Home
  leads with the most urgent job in full and lists the next few as rows;
  Bookings lists them all. (It used to be a sideways snap rail, which hid its
  own length behind a gesture nothing announced.) Anything reading `active[0]`
  anywhere, in either client, is wrong.
  The lead job is a card that shows one thing and one button per stage,
  from Finding your professional to Pay now, with a liquid thread for
  progress; waiting bookings (requested, assigned) are on Home again, below
  anything moving (BACKEND-REQUESTS NEW-63).

  **Home and Bookings answer different questions.** Home is "what is happening
  right now" and owns the live cards; Bookings is "show me my jobs" and owns
  the list. They led with the identical hero card before, which read as one
  screen shown twice.
- ⏳ **Next:** Tracking/ETA (Phase 7 — needs a maps/routing provider decision),
  then the client-side app screens on this same API.

### Deferred / documented follow-ups
- **Payout admin UI** (do later). The payout endpoints are live and working
  (`GET /api/admin/payouts/preview?days=14`, `POST /api/admin/payouts/run`,
  `GET /api/admin/payouts`, `PATCH /api/admin/payouts/:id {status}`); what's
  missing is a **Payouts tab in the admin dashboard** to drive them visually:
  a "Preview payout run" button (shows per-worker USD table from the preview
  endpoint), a "Run payout" confirm, a payouts list with a "Mark paid" action,
  and a period selector (last 2 weeks / month). All main-admin only. Backend
  needs no changes — this is purely admin-dashboard.html + admin-dashboard.js.
  When it is built: the status control must offer only the transitions the API
  allows (pending → processing/paid/cancelled, processing → paid/cancelled) and
  must not offer anything on a payout that is already paid or cancelled — both
  are terminal and the API answers 409. See §7, "Paying a job exactly once".
- **In-app worker notification feed** (with the native app). On the web, the
  client's "in-app" equivalent is the `/track` page; workers get email (+ SMS
  in Phase 6). A persistent notification bell/feed for workers is best built
  alongside the native app, where push notifications also live.
- ↪ Follow-ups: admin dashboard "Send login link" button (endpoint exists) +
  show review/flags on the admin job detail; auto-provision worker on
  application approval; SMS + scannable QR for the arrival code (email done);
  move the rating trigger to fire after payment once Phase 3 lands.

---

## 1. Actors

- **Client** — books a service (home, business, or institution).
- **Worker** — a vetted professional who fulfils jobs. Only workers whose CV /
  application has been **approved** get worker access.
- Booking (app and web) is a flow: what, describe, where. A signed-in client's
  name, email and phone come from the account and are not editable mid-booking;
  a new address is a name, a location and a kind of building, its state read
  off the words. BACKEND-REQUESTS NEW-58.
- **Admin / Agent** — reviews applications, assigns workers, oversees jobs,
  handles payouts. An admin can turn on two-step verification (TOTP, Google
  Authenticator or similar, with one-use backup codes); with it on, neither a
  password nor a reset link alone opens a session. BACKEND-REQUESTS NEW-56.

---

## 2. End-to-end job lifecycle

Each booking (a "job") moves through an explicit state machine. Timestamps are
recorded at every transition so we can measure response time, arrival time, and
job duration.

| # | State | Trigger | Who | Notifications |
|---|-------|---------|-----|---------------|
| 1 | `pending` | Client submits booking | Client | Client: "request received, assigning a worker". Admin: "new service request". **(already built)** |
| 2 | `assigned` | **The client picks one of two professionals the search found**, or an admin assigns by hand | Client or Admin | Client: "worker assigned, on his way" (email + in-app). Worker: "you've been assigned a job near you" (email + in-app). Identical either way — a client-chosen job must not be a quieter version of a dispatched one. |
| 3 | `en_route` | Worker taps **On my way** | Worker | Client: "your professional is on the way (~ETA)". Must be done fast or the job is reassigned to another worker. |
| 4 | `arrived` | Worker taps **I've arrived** | Worker | Client receives a **one-time arrival code / QR**. Worker is immediately shown the field to enter it. |
| 5 | `in_progress` | Worker enters the client's code and it validates | Worker + Client confirm | Client sees a green **"Validated"** check. **This is when the job clock starts** (see §4). |
| 6 | `completed` | Worker taps **Job completed** + enters the agreed amount | Worker | Triggers the payment request flow (§5). |
| 7 | `awaiting_payment` | Payment request created | System | Client: SMS + email + in-app checkout with the **EBUTECH account** and amount. |
| 8 | `paid` | Paystack confirms payment | System (webhook) | Client: "thank you for choosing EBUTECH". Rating prompt appears (§6). |
| 9 | `closed` | Client submits rating (or auto-closes) | Client | Worker: "congratulations, your pay will be processed" (§7). |
| — | `cancelled` | Client/admin cancels, or worker fails to respond in time | any | Reassign or close. |

### 2a. Remote jobs — the same lifecycle, minus the journey

Not everything EBUTECH sells needs someone at a door. Web development, app
development, design and consulting are delivered online, and asking a developer
to tap **I've arrived** before writing code tells a user the software was not
built for them.

A booking is stamped `isRemote` when it is created, resolved from the
catalogue (§10a). Remote jobs skip states 3 and 4 entirely:

```
on site   assigned → en_route → arrived → in_progress → completed → …
remote    assigned →                      in_progress → completed → …
```

| # | State | Trigger | Notifications |
|---|-------|---------|---------------|
| 2 | `assigned` | Admin assigns a worker | As on site. |
| — | *(accepted)* | Worker taps **Accept job** | The client is sent their **start code** here — there is no arrival step to hang it off. Client: "your professional is ready to start". |
| 5 | `in_progress` | Worker enters the client's start code | Client: "work has started". Remotely they can see nothing, so this is the one moment worth telling them about. |
| 6 | `completed` | Worker taps **Job completed** + amount | Identical to on site. |

`en_route` and `arrived` are **refused server-side** on a remote job (409), not
merely hidden in the UI — an older app build must not be able to push a job into
a state its client is never shown a tracker for.

The client and the worker talk through the **job thread** (§8a) and the client
can call the worker directly; the worker's phone is on the tracker as soon as
they are assigned.

---

### 2b. Who reaches state 2 — the matcher

Between states 1 and 2 the booking is *searching*, and that is now a real state
with rules rather than a queue an admin works through.

- **Two candidates at most**, drawn by the booking's category. **Major
  profession first; sub-professions only when the major pass finds nobody** —
  so somebody's second trade never outranks somebody's first.
- **A worker holding a job they have not yet started is not eligible.** The line
  is where the arrival code draws it (§4): eligible again at `in_progress`.
  Enforced on the candidate query *and* on the admin's manual assignment.
- **Never offered:** off duty, deactivated, never set a PIN, or already declined
  this booking. The ring assigns the moment a face is dragged into the middle,
  so there is no human on the phone to check.
- **A decline returns the booking to state 1** and removes that worker from its
  candidate list permanently.
- **The search runs from both ends.** The client's phone polls while the ring is
  on screen; a worker being activated, re-activated or coming back on duty
  re-searches every open booking they could cover and pushes to the ones that
  now have somebody. A sleeping phone cannot know a new professional exists.

Staff assignment is unchanged and remains the fallback whenever the search finds
nobody. Contract and rationale: `docs/BACKEND-REQUESTS.md`, "the radial becomes
the matcher"; enforced by `scripts/check-radial-matcher.js`.

## 3. Worker onboarding & authentication

- A worker cannot self-serve into the worker area. The public site has a
  "Become a Worker" application (**already built**). Approval is manual by admin.
- **On approval**, the system provisions a worker login and emails the worker a
  **secret worker profile link** plus:
  - a **Worker Number** (special ID), and
  - a **PIN** they set / receive.
- **Web app:** the secret link opens the worker login; the worker signs in with
  Worker Number + PIN → gets a worker session (JWT). No public "worker login"
  button is advertised on the marketing site.
- **Native app:** there is a Worker section, but it is **only visible to
  approved workers** (gated by their approved email / phone). Others never see it.
- Security: PIN is bcrypt-hashed, rate-limited, lockout on repeated failures,
  device/session handling like the admin auth already has.

---

## 4. Arrival validation (anti-fraud) + when the job "starts"

Purpose: prove to the client that the person at their door is a real
EBUTECH-dispatched worker (protects clients from impostors).

Flow:
1. Worker taps **I've arrived** → an input field for the code appears on the
   worker's screen, and a **one-time code (and QR)** is sent to the client
   (in-app + as a fallback the client can read it out).
2. The worker **scans the client's QR** or **types the code** into their profile.
3. On match, the client sees a green **"Validated"** state.

**Decision — when does work officially start? → RECOMMENDATION: at code
validation (state `in_progress`), not at "I've arrived".**
Reasoning: "I've arrived" is worker-asserted and unverified; the validated code
is a **mutually confirmed** event (client + worker both present, identity
proven). Starting the clock there gives an accurate, tamper-resistant job
duration and cleanly ties "work started" to proof of a legitimate on-site
worker. So: arrival is a claim; **validation is the start.**

### 4a. The same code, on a job with no door

A remote job has no arrival to prove, so it is worth being precise about what
the code was ever actually protecting. It was never the travel — it was
**consent**: the worker holds the booking's tracking code, but never the
client's code, so they cannot start (and therefore cannot bill for) a job the
client has not agreed to begin.

That property is unchanged remotely. The code is issued when the worker
**accepts** instead of when they arrive, is delivered by the same SMS, email and
push, and gates the same transition into `in_progress`. It is called a **start
code** rather than an arrival code, carries no QR (there is nobody to scan it),
and the client fetches it through the same identity-checked endpoint.

Rule 4 in `CLAUDE.md` therefore holds verbatim for remote jobs: the code must
never appear on `GET /api/contact/track/:code`, because the assigned worker can
already read that.

---

## 5. Payments (Paystack) — money ALWAYS to EBUTECH, never the worker

- On **Job completed**, the worker submits the agreed amount.
- The system creates a payment request and notifies the client via **email +
  SMS + in-app**:
  - **SMS:** the EBUTECH account number + the exact amount.
  - **Email:** disclosure — pay only the amount shown, only to the EBUTECH
    account, **never** to the worker or anyone else.
  - **In-app:** a normal Paystack checkout (card, bank transfer, etc.).
- Funds settle to **EBUTECH**, which then pays workers separately via the payout
  engine (§7). This is a marketplace/aggregator model — critical that client
  money never routes to a worker directly.
- Implementation notes: use Paystack Payment Requests / a dedicated EBUTECH
  settlement account; verify completion via **Paystack webhook** (not just the
  client's browser), then transition the job to `paid`.

### 5a. What EBUTECH says a job will cost — price bands — **BUILT**

A booking used to go out with no figure on it, so the client decided blind and
the first conversation on the doorstep was about money.

**"Full building wiring" in a two-bedroom flat is an afternoon; in a secondary
school it is a fortnight.** Same words, different job — so a price against the
service alone is wrong for nearly everybody who reads it. The grid is keyed on
**service × property type** (`models/ServicePrice.js`), admin-managed, and
starts empty: a made-up band quotes a client a number EBUTECH never agreed to.

- An unpriced cell **never borrows a number** — not from another building type,
  not from the remote cell. "We will confirm on site" is the honest answer.
- Remote work (web development) has **no property type**; `null` is a real cell,
  not a wildcard.
- The booking **snapshots** what it was quoted, so repricing the catalogue next
  month cannot rewrite what somebody agreed to today.
- The band is also the only figure on a job that nobody standing in the building
  has an interest in, which makes it the right thing to measure an on-site
  request against (§5b).

### 5b. Money asked for DURING a job — **BUILT**

A worker who arrives at a solar job and finds no inverter on the wall needs
₦180,000 of hardware before anything can start. They cannot buy a client's
battery out of their own pocket, and the only route open to them was to ring
the client and ask for a transfer — the one act every client is warned never to
perform, and indistinguishable from the fraud the arrival code exists to catch.

Four purposes — **materials**, **workmanship**, **extra work agreed on site**,
**balance not collected** — raised by the worker, **paid by the client to
EBUTECH**. Materials carries a required **itemised list**: "Pay ₦180,000" is a
demand; a list of parts is something a client can check and recognise on a
receipt.

**An admin is not a gate on every request.** The figure was agreed between the
client and the worker in person, on arrival, which is how these jobs actually
happen. The controls are that the client sees exactly what and why, pays it
themselves, and that every request is a permanent record. An admin stands in
the middle for exactly two cases: **far outside EBUTECH's own band** for the
job, and **a job already paid and closed**, where there is no live negotiation
left to protect the client.

A **capped adjustment** (₦10,000, once per job, reason required) covers the
stale-band case — "this job is smaller than the trip to it" — and **nobody
travels until the client accepts it**.

### 5c. Refunds — **MANUAL, PERMANENTLY**

A client can report `overpaid`, `charged_for_work_not_done`, `asked_for_cash`,
`work_quality`, `damage`, `conduct` or `other` against their booking, which
opens a case an admin answers.

**There is no automatic refund rail in this product and there is not going to
be one.** "I was overcharged" is a claim about what happened in a building, and
software cannot adjudicate it: the figure might be right and the memory wrong,
the materials might genuinely have cost it, or somebody might have collected
cash on top — which is a conduct matter, not a refund. A one-click refund is
how a wrong one gets issued at speed, and a refund wrongly issued cannot be
taken back.

So **deciding a refund and sending one are two separate acts**:
`decision.outcome = 'refund'` records what was agreed and emails the client;
`decision.refundSent` is ticked once the transfer has actually left Paystack.
Collapsing the two would make the record claim money has moved when nobody has
sent anything.

---

## 6. Ratings & smart worker ranking

- After payment, the client gets a **rate-the-worker** prompt (Bolt-style):
  - Did he complete the job? Are you satisfied? What went wrong?
  - **Red-flag questions:** did he ask you to pay into his personal account?
    was he impolite? — these feed anti-fraud.
- Ratings aggregate into a **worker score**.
- **Smart ranking:** higher-scored workers are recommended first — they appear
  at the top of the admin's assignment list and get more jobs.

---

## 7. Worker payout engine (INTERNAL — company confidential)

- **No work → no pay.** Only completed, paid jobs count.
- Payouts run on a period (e.g. **bi-weekly** or monthly).
- The payout amount is **not** simply the revenue the worker generated. A
  server-side engine computes it from multiple signals:
  - jobs completed in the period,
  - rating,
  - arrival speed,
  - completion speed,
  - reviews / red flags,
  - **regional worker scarcity** (states with fewer workers can pay more),
  - transparency / anti-fraud (did they try to divert payment?).
- **Confidential:** the exact weights/formula live **server-side only**, never
  in any client bundle or API response. Workers only ever see the **basics**:
  respond speed, arrival speed, transparency. The internal multipliers stay
  secret.
- **Display like X (Twitter) monetization:** show the payout in **USD**, e.g.
  a worker who generated ₦500k in 2 weeks might see *"Payout $150 🎉 is being
  processed and will arrive in 2 business days."* (Naira-generated ≠ payout;
  the engine decides the figure.)
- Workers get a **history**: past jobs, past payouts, and total value generated
  for EBUTECH this month / year.

Design: a pluggable `computePayout(worker, period)` function with the signal
weights in server config (env or a secured settings collection), so the formula
can be tuned without exposing it.

### Paying a job exactly once

A job may only ever be settled into **one** payout. Three rules hold that, and
each of them was written after finding the way around it:

1. **A payout run claims before it writes.** `runPayouts` mints the payout id
   first, `updateMany`s the jobs onto it filtered on their still being
   unsettled, reads back what it actually won, and recomputes the figure on
   exactly that set before creating the `Payout`. The old order — create, then
   mark settled — is a read-then-write race: two runs both read the same
   unsettled jobs and both pay for them. An admin double-clicking "Run payouts",
   or one slow request retried by a proxy, was enough.
2. **`paid` and `cancelled` are terminal.** Cancelling a payout releases its
   jobs back into the eligible pool, so cancelling a *paid* one queued the
   worker for money already sent. Going the other way is no better: a cancelled
   payout's jobs may already sit in a newer payout, so marking it paid pays for
   them twice. `PATCH /api/admin/payouts/:id` answers **409** for both.
3. **Cancelling releases only what that payout still holds.** The release is
   filtered on `earnings.settledPayoutId` matching the payout being cancelled,
   not just on its `jobIds`. Without that, cleaning up a duplicate left behind
   by the old race would free jobs the surviving payout still lists.

If the write fails after the claim, the claim is released — jobs stuck claimed
by a payout that does not exist are never eligible again and never get paid,
which is the one failure mode nobody would notice.

Held by `scripts/check-payout-race.js`, which runs the real controller against
an in-memory stand-in with two concurrent runs genuinely interleaved.

---

## 8. Notifications layer (unified)

Three channels, used together at key moments:
- **Email** — disclosures, confirmations, assignment, payout notices.
- **SMS** — arrival code + payment (account number + amount). Provider TBD
  (Termii / Africa's Talking / Twilio — pick one with good Nigeria delivery).
- **In-app** — a Notification feed for both clients and workers (native + web).

Plus **client lifecycle marketing emails**: weekly "new service added / hire a
chef" style nudges to the newsletter list (the `Subscriber` model already exists).

---

## 8b. EBUCHAT — client ↔ worker messaging

A booking is a conversation before it is a visit: what the fault actually is,
which gate to use, whether Monday works. EBUCHAT is where that happens, and on
a remote job (web development and anything else marked remote) it is most of
the job.

**Scope.** One thread per booking, between the client and the worker assigned
to it. Not a support channel, not a group, not a place to reach EBUTECH — those
are different products and should not be bolted onto this one.

**Shape.** An inbox (one row per booking, most recent first, unread badged) and
a full-height conversation. It is deliberately *not* a widget tucked inside a
job card: a conversation you read on a phone needs the screen, and it was
crowding out the stage buttons the worker actually opens that card for.

**One surface, four clients.** Website account, website worker portal, and both
sides of the app render the same conversation from the same two endpoints
(`/messages`, `/conversations`). On the website they share one set of CSS rules.
Adding a client must not mean inventing a fifth way to draw a message.

**Finding a conversation.** The inbox filters as you type — the other person's
name, their profession, the service, the category, the booking code — over what
is already loaded, so it is instant and works with no signal. It searches
*threads that exist*; it is **not a directory**, and a client cannot use it to
look up professionals they have never booked. That would be an oracle for who
works for EBUTECH (rule 7) and a channel for arranging the next job — and its
payment — off the platform (rule 3).

**A thread closes four hours after the job is completed.** One rule, one
function: `threadOpen()` in `controllers/jobMessageController.js`. A job thread
exists to get one job done; left open indefinitely it becomes a private line
between two people who met through EBUTECH, which is how the next job gets
arranged off-platform and how a payment gets asked for directly. Four hours is
long enough to say "you left the cupboard door open", short enough that the
thread does not become a relationship EBUTECH cannot see the far end of. Both
clients show a countdown before it happens, and a shut thread says *why* —
cancelled, closed, or the window spent are three different sentences. The rule
**fails open**: an unreadable `completedAt` leaves the thread available.

*Known limitation, deliberately kept rather than hidden:* the clock starts at
completion, which is also when the client is first shown the bill. A client who
pays five hours later loses the thread first. The one-line alternative — anchor
on `paidAt` — is recorded in the controller.

**Management can read every conversation, from the database.** A MongoDB view
called `conversations` (`scripts/create-conversation-view.js`) — one row per
conversation, newest activity first, the whole thread inline. A view **cannot
be written to**, so reading can never become editing. It is deliberately not a
screen in the admin portal: a list of everyone's private messages behind a tab
in a dashboard that stays logged in becomes something people read casually.
Two gaps remain and are stated in the script: database access is
all-or-nothing (the fix is a read-only user granted `find` on the view alone),
and nobody is logged reading it, which under the NDPA is the part that is hard
to answer for.

**Rules that come from the rest of the product:**
- The thread is a **record**. A closed job keeps its conversation, read-only,
  and says so — it is what settles a dispute about what was agreed.
- A message is stored before the composer is cleared. Losing what someone wrote
  because the network blinked is the one failure a chat cannot have.
- Polling, not sockets, for now: 12s while the conversation is open, paused
  while someone is typing. Realtime belongs with Phase B live tracking, on the
  same channel, rather than as a second piece of infrastructure now.
- Notifications about a message follow §8 and rule 5 — a generic line plus
  `{ type, jobId | code }`, never the message body or a person's name, because
  it renders on a locked screen in public.
- Phone contact stays available alongside it. Chat is the record; a call is
  still faster when someone is standing at the wrong gate.

---

## 9. Live tracking / ETA — **Phase A is BUILT**

Goal: reassure the client where the worker is / when they'll arrive.

### Phase A — shipped

When the worker taps **"On my way"**, their position is captured **once** and
the distance and ETA to the client's address are worked out server-side. The
client sees *"About 18 min away · set off 09:12"* on the tracker, in their
account, in the app and in the en-route email.

Captured once, not streamed. A moving pin costs battery, data and a realtime
channel to answer a question that one fix answers. The estimate is re-measured
by `PATCH /api/worker/jobs/:id/position` when the **worker foregrounds the job
screen** — never on a timer, because an estimate only needs to be fresh when
somebody is looking at it.

**Three rules hold this feature up.**

**1. Never turn a straight line into a time.** 6 km straight-line is not 12
minutes in Lagos — it might be 9 km of road and forty. A minutes figure appears
*only* when a routing provider measured real roads in real traffic. Otherwise
the client is told a distance, honestly hedged: *"about 6 km away"*. A
fabricated arrival time is worse than none: the client plans around it, and the
worker gets blamed for it.

**2. No coordinate ever leaves the server.** Not the worker's, not the client's.
Both are `select: false` on the model; only `distanceKm`, `etaMinutes`, `source`
and a ready-made `line` are sent. A client who can watch where a worker is has
something the worker never agreed to; a worker who can read a client's home
coordinates from a tracking code has something the arrival code exists to
prevent. Same rule, pointing both ways.

**3. A coordinate is only stored if the client meant to give it.** The client's
position is attached to a booking only when they tick *"I'm at this address
now"* — default off. A phone's fix is not the job's address: someone books their
mother's flat from their office. The wire keys are named `atAddressLat` /
`atAddressLng` so the precondition is legible at the call site, and the older
unqualified `latitude` / `longitude` are ignored.

**It degrades in three steps, and every one of them ships.** With
`GOOGLE_MAPS_API_KEY` set → *"About 18 min away"*. Without it, or when the
provider does not answer → *"About 6 km away"*. With no coordinates at either
end → *"On the way"* plus the set-off time, which is true and useful. Most
bookings will sit at that last level for a while, and that is fine.

Nothing here can block a job: a worker tapping "On my way" reaches `en_route`
whether or not a third party answers, because the job really did start.

### Phase B — still ahead

True **live GPS map** like Bolt: the worker app streams location over a realtime
channel (WebSocket / Pusher / Firebase) and the client watches a moving pin.
Needs background-location permission and a maps SDK; best suited to the native
app, not the browser.

If it is ever worth building, `PATCH /jobs/:id/position` is where it starts — a
pull that becomes a push. It is not something a map replaces, and the two rules
above do not relax for it: a live pin is exactly the thing rule 2 refuses, so
Phase B needs the worker's explicit, per-job consent before it can ship.

---

## 9b. The EBUTECH shop (products EBUTECH makes) — **BUILT**

EBUTECH makes products as well as sending people to fix things. The first is
the **solar tank**, a portable 5-in-1 solar generator. The shop sits beside
the services marketplace in both clients (app: `shop/`, `orders`,
`order/[number]`; web account: `#/shop`, `#/product/:slug`, `#/cart`,
`#/checkout`, `#/orders`, `#/order/:number`) and shares its design and its
money rule. It does not share the job lifecycle: nobody is assigned, there is
no arrival code, and an order's states mean nothing on a booking.

- **Catalogue.** `Product` rows, edited by the main admin (dashboard → Shop):
  name, tagline, description, highlights, specification table, up to eight
  photographs, price, an optional previous price shown struck through, a
  delivery fee and promise, warranty, stock (or none, for made to order), a
  per-order cap, and on/off. A product cannot be switched on without a price.
  A fresh deploy seeds one switched-off, unpriced draft ("EBUTECH Solar
  Tank") and invents nothing on it.
- **Pricing is the server's** (`utils/shopPricing.js`). A basket is ids and
  quantities; the server returns lines, ONE delivery per order at the highest
  fee among its products, and the total. Both clients show that quote.
- **Stock cannot oversell.** Placing an order reserves its units with a
  conditional decrement; an unpaid order gives them back after two hours
  (`SHOP_HOLD_MIN`). Buyers see "In stock", "Only N left" (under five) or
  "Out of stock", never the count.
- **Money goes to EBUTECH.** Paystack hosted checkout (reference `EBUS-…`,
  recognised first by the webhook so it can never settle a booking) or the
  client's EBUPAY balance with their PIN (`SHOP:<number>`, debited once). One
  function settles an order whichever rail paid; a payment for the wrong
  amount is refused and flagged for a person. Opening an unpaid order asks
  Paystack directly, so a late webhook never leaves a paid order unpaid.
- **Lifecycle:** pending payment → paid → being packed → on its way →
  delivered, or cancelled. Clients cancel only while unpaid; staff move paid
  orders along; only the main admin cancels a paid one, and the refund is
  manual, as for jobs.
- **The switch.** Ordering is OFF until the main admin turns it on in the
  dashboard, after one real test-mode payment has gone end to end. While off,
  the shop and basket work and checkout says "Ordering opens soon".
- **Notifications** (rule 5): "Your EBUTECH order has been paid / is on its
  way / has been delivered", data `{ type: 'shop_order', number }`, landing on
  the order. A receipt email goes out when an order is paid, and the office
  is emailed a parcel to pack. Every order move records who made it.
- **Offers on Home.** The admin can put a product on offer (Hot, Trending or
  New, plus one line). Home shows it now and then as a card the client can
  close, put off, or hide for a week; how often is decided on the device, and
  only something on sale, in stock, while ordering is open is ever offered
  (`GET /api/shop/promo`). The Shop itself has a row on Home above Browse,
  always drawn.


**Open to everyone, buying needs an account** (NEW-43). Anybody can browse the
shop at `/shop` without signing in: every product, its specs, a basket kept in
the browser. Checking out asks them to sign in or create an account and brings
them back to the checkout with the basket intact. The main website has Shop in
its menu and a small shop card that shows the products one after another in a
random order (name, price, See specs), once per visit and never over a form.

**Showcased products (NEW-50).** Home's store row and the offer card show a
product only when it has a photo, a name, a price and stock: the owner's
"70% complete" (utils/shopShowcase.js). The store lists everything; the
admin list says what a hidden product still needs.

**In search (NEW-53).** Every listed product has a public address,
`/store/<slug>`, indexed with schema.org Product data (price in naira, stock,
delivery, brand) so it can appear as a rich result; `/store` lists them all;
the sitemap carries each one. Signed-in copies stay out of the index.

## 9c. Paying by transfer inside the app (no payment links) — **BUILT, in pilot**

Nobody is sent to a payment link to pay EBUTECH, because a link is what a
scammer copies into an email. For a top-up, a shop order or a booking's bill,
the server asks Paystack for a **one-off account number for exactly that
payment** and both clients draw it on a page of their own (app
`transfer/[ref]`, web `#/transfer/<ref>`): bank, number to copy, name,
amount, a countdown, and "I have sent it". The card remains on Paystack's
card page, for everybody.

**A pilot, switched in Render.** EBUPAY and Pay with Transfer are offered only
to `EBUPAY_ALLOWED_EMAILS` (the owner first), and transfers also wait for
Paystack to activate the channel (`PAYSTACK_TRANSFER_ENABLED`). Both clients
read `client.features` and fail closed; the server refuses anyway.

**Only Paystack's verified word moves money, once.** Each attempt is a
`PaymentAttempt` with nine states (initiating, pending, processing, paid,
review_required, rejected, expired, refund_pending, refunded), every move a
conditional update. A countdown, a button or the page itself is never proof of
payment. Paystack refuses and refunds a wrong amount (`bank.transfer.rejected`),
the excess of a repeat transfer and a late transfer, so nobody is promised
that such money becomes EBUPAY money; anything verified that does not fit the
bill exactly, on card or transfer, is **held for EBUTECH staff**, who credit it
to EBUPAY or refund it through Paystack. Nothing refunds on its own.

**Kept before it is acknowledged.** Every signed Paystack event is stored, then
answered 200, then processed with retries; a minute sweep catches what the
webhook and the page missed. The operating manual is
`docs/PAYMENTS-RUNBOOK.md`; the contract is `docs/BACKEND-REQUESTS.md` NEW-41.

## 9d. Paystack switched off: bank transfers confirmed by hand — **BUILT**

Until Paystack is verified (test keys only), the main admin can switch
Paystack OFF. Every bill (a booking, a shop order, a mid-job payment request,
an extra charge) is then paid by **bank transfer to EBUTECH's own company
account**, and EBUTECH staff confirm each transfer by hand. Switching it back
ON returns everything to Paystack. Webhooks for money already on its way are
still processed either way.

**The company account** is entered in Admin, Payment settings (bank chosen
from a list, the 10-digit number, the name). It must be EBUTECH's: the typed
name, and the bank's own record of it when Paystack can ask, must say EBUTECH.
It is saved only after the main admin enters the code emailed to the company
mailbox, on its own page (`/admin/payment-account/verify`). It is shown to
clients only while Paystack is off.

**What clients are asked**: the exact amount, in one transfer, writing the
booking code (or order number, or the request's reference) as the
description, **from a bank account in their own name** (the name on their
EBUTECH profile, fixed when the payment starts; for a guest, the booking's
name). "I've sent it" tells staff to look. Each payment shows **Pending,
Processing, Paid**, and the account has a Payments history.

**It is a flow, in few words** (the owner asked for this more than once): the
bill shows one button; a missing profile name is one question on its own page;
the payment page is "Send ₦X", one line naming the account it must come from,
one card with the account and the description, and "I've sent it"; after that
the same page shows where it is (Pending, Processing, Paid) and Done. No
paragraphs, no how-to lists, no small print.

**What staff check**: the exact amount, from that name, under a bank
reference never used before. The server refuses anything else: money that
arrived but does not match is held for review, never applied, and returned
from the bank. A bill is paid once whoever else is paying it. Card, Pay with
Transfer and EBUPAY top-ups pause; an EBUPAY balance can still be spent.

## 9e. The profile and the verified mark — **BUILT**

Every EBUTECH user, client or worker, has the same profile on the app and the
website: a cover, the photo centred over its edge, the name with a gold seal,
then three figures (client: bookings, store orders, joined; worker: rating,
jobs done, joined). Tapping the photo opens it full size; the camera badge or
"Change photo" in the viewer replaces it. Contract: BACKEND-REQUESTS NEW-49.

- **The photo is small before it leaves.** Both clients send a 640px JPEG at
  60% (the website crops a centred square first): tens of KB from a 4 to 12MB
  camera photo. The server keeps 640px and serves two sizes: a 160px face crop
  for circles and a 1080px uncropped copy for the viewer.
- **The seal means one thing per side.** On a client it is the EMAIL: shown
  only when `emailVerifiedAt` is set, and offered as "Verify your email" until
  then. On a worker it is EBUTECH's vetting; the worker's email row says
  "Verified" separately.
- **The mark follows the address, not the account.** Verification proves one
  inbox, so: changing the email clears it and mails the new address; a magic
  link only verifies the address it was mailed to; Google sign-in only
  verifies the address Google proved; an admin changing a worker's email
  clears the worker's mark. `scripts/check-profile-verify.js` holds all four.

**Back on the web account (NEW-51).** Back walks the browser's history when
the page has some (the depth is stored on each history entry, so a refresh
keeps it) and otherwise replaces the screen with its parent, up the tree to
a tab: an order's parent is My orders, My orders' is Account. Never a push,
so Back cannot cycle. A guest's parents end in the store. Leaving for a
Paystack card page first turns the checkout entry into the order.

## 10. Architecture — one backend, two clients

**Key principle: build the business logic ONCE, in the backend API, and let both
clients consume it.**

- **Backend (this repo):** Express + MongoDB. This is the shared brain — data
  models, job state machine, worker auth, arrival validation, Paystack, ratings,
  payout engine, notifications. Everything below depends on it.
- **Web app (this repo's EJS site):** the client-facing site + a **worker web
  portal** (reached via the secret link) + the in-browser client checkout.
- **Native app (future, separate project):** React Native or Flutter (decision
  pending), talking to the **same** backend API. Downloaded from App Store /
  Play Store. The worker section is gated to approved workers.

So "build the full app" is mostly: build the shared API + web portal now; add
the native client later against the same endpoints. Avoid duplicating logic in
the client.

### 10a. The client surface is ONE design, in two runtimes

The website account and the mobile app are not two products that happen to look
alike — they are the same screens, in the same order, with the same words. When
one moves, the other moves in the same session.

**Five tabs, one order: Home · Chat · Bookings · EBUPAY · Account.** Chat is
second because a reply waiting for you is the most time-sensitive thing in the
product; money and identity end the row.

**The account is three screens, split by what a row IS:**

| | holds | the test |
|---|---|---|
| **Account** | personal details · addresses · booking history · notifications (the feed) · Settings · Customer care · invite | a fact about the PERSON |
| **Settings** | a list of five doors and nothing else: sign-in and security · notification settings · homepage settings · payment settings · terms and legal notices | a LEVER: changing it changes what the product does |
| **Customer care** | the FAQ · WhatsApp · email support · safety | a LIFELINE: something is wrong |

That is the line every app people already use draws, which is why somebody can
find a setting in one they have never opened before.

**A booking is the ring, then three tabs, on both surfaces.** From `requested`
to `in_progress` (except `arrived`, where the arrival code is) the booking is
the radial: the search, the two faces to hold and slide, then the professional
in the hub. Past it, under the masthead, the screen is split by what a block is
for: **Job** (the price change, the route, the arrival code, the status record,
the professional and the chat, the rating), **Payment** (the estimate, what was
asked for during the job, the breakdown and the ways to pay) and **Help** (what
was reported, "Something went wrong", customer care). Payment opens first while
money is owed and carries the one gold dot. The action bar (Pay, Book them
again, View receipt, Cancel) is under every tab.

**Two themes, on both surfaces.** Light, Dark and Match my phone (the
default), chosen under Settings → Appearance in the app and on the web alike,
from the same palette (`src/tokens.ts` in the app, the `[data-portal]` tokens
in `portal.css`). Gold is the ink of type and marks and, separately, the fill
of buttons and tags; on light the ink is a deep gold, because the real gold on
white is 1.6:1.

**No long horizontal lines, on either surface.** Content is separated by space
and grouping: a surface level, a corner, the soft gold ground behind the one
thing that is live. The app's `scripts/check-lines.js` and this repo's
`scripts/check-no-lines.js` fail on a line coming back.

**The interface follows the task, on both surfaces.** Navigation and controls
are on screen when they help and gone when they do not, and **nothing is hidden
for the look of it**. A screen is either a PLACE you navigate from, which keeps
the bar, or a TASK you complete and leave, which sheds it: a booking, a
professional and a category are places even though they are deep; a form, a
conversation, the PIN keypad and settings are tasks. On a desktop a task keeps
the rail, because nothing is competing for the space there. Two things a screen
that sheds the bar MUST have, and both are invisible when they are missing: its
own way back, and its own safe-area padding for it — the top bar was providing
both, and a screen with neither is a trap that looks completely normal in a
screenshot.

The website holds this in one table (`CHROME` in `portal-chrome.js`), the app in
its route structure plus `src/escapeLock.ts`; both sides have a check that
fails on the other's mistake. Two rules ride with it: **an exit that would lie
is not on screen** (the ways out of a payment or a booking go away while the
request is in flight, because leaving cancels nothing and only stops the person
finding out), and **nothing slides over a screen a wrong tap damages** (the
in-app banner stays off the PIN keypad; the notification is in the feed either
way).

**Motion has a hierarchy, and it is the same on both.** Four steps, and the
size of the move picks one: tap 90ms (an icon, a dot), control 180ms (one
control changing what it is), surface 260ms (something with an edge moving),
screen 320ms (a whole view). `src/motion.ts` in the app and `--motion-*` in
`portal.css` carry the same numbers, the way the radius scale already does, and
a check reads one out of the other and fails if they drift. Leaving is faster
than arriving. Reduced motion is answered on both surfaces, and an ambient
loop STOPS rather than speeding up.

**A button says how it went, on both.** `idle → working → done` and
`idle → working → failed`; a refusal takes the label with it and stays
pressable, because it is the way to try again. Before this, both surfaces
spun a control and put the answer somewhere else — a toast on the website, a
banner in the app — so the thing you pressed went back to looking exactly as it
had.

**Settings holds doors, never their contents.** It shipped once with the Home
switches, two explanatory paragraphs and every legal document open on it at
once — the account's own failure repeated one level down. Each subject is now a
screen behind its own row, on both surfaces. The rule generalises: if a settings
row's contents are longer than its label, they belong behind it.

**What Home shows is the client's choice** — payment due, book again, browse —
held per device (`ebutech_home_prefs_v1`, same key on both surfaces), all
defaulting ON. A live job and the way to book one are deliberately not
switchable: hiding a professional who is on their way to your house is not a
preference anybody means to express. It becomes an account field the moment it
needs to follow somebody between the two; the contract for that is drafted in
`docs/BACKEND-REQUESTS.md` (NEW-27).

**The FAQ states this document's rules to clients in writing** — the four-hour
chat window (§8b), that the arrival code is the client's and never the worker's
(§4), that the platform fee is 1% of the bill and never more than ₦1,000
(§5), that EBUTECH collects every payment and pays the professional afterwards
(§5, §7). Those answers are duplicated in two client files by necessity. **A
change to any of those rules is a change to this spec, to both client files,
and to `docs/BACKEND-REQUESTS.md` — in one commit.**

**EBUPAY is a real prepaid balance.** A client puts money in by transferring to
a Paystack dedicated virtual account that belongs to their wallet, **or** by a
hosted checkout for a stated amount; a signed webhook credits what arrived; they
pay for any job from the balance, PIN-gated. Rule 3 is untouched — every naira
in a wallet is already in the EBUTECH Paystack account, so paying a job from it
settles an EBUTECH invoice against EBUTECH-held funds and moves nothing outward.
The payout engine still pays workers afterwards.

**A REFUND IS NEVER AUTOMATIC.** A member of EBUTECH staff reads the case and
decides, in the admin panel, and there is deliberately no other path: not a
stage change, not a cancellation, not a rating. If a refund could fire without
a person, "the client says the work was bad" becomes a way to have a job done
and keep the money. It is distinct from the automatic REVERSAL (failsafe 4),
which unwinds a debit whose job then failed to settle — that one bought
nothing, so nothing was decided. A refund carries the admin who authorised it
and the reason they gave; a payment can be refunded **once, for all time**
(`RFD:<reference>` is the idempotency key, the same mechanism a replayed
webhook loses to), and refunding a payment that never posted is refused because
it would mint money out of a failure. No admin path writes a balance directly:
every movement appends to the ledger first.

**A client can audit their own balance.** The whole ledger, not the newest few:
filtered by window (Lagos windows, not UTC ones), by kind and by status,
searchable by reference, paged by cursor rather than offset — `skip` on a
ledger still being written to skips rows, and a transaction that appears on no
page is money that went missing as far as the person reading it is concerned.
Every row opens a receipt carrying the reference, the bank reference, the
balance either side, and the reason a payment was refused or a refund given. A
balance nobody can audit is a balance people stop trusting.

**Both funding rails exist because the first one cannot be relied on.** A
dedicated virtual account needs a Paystack feature that is an approval rather
than a switch; the checkout needs nothing but the keys. A wallet with only the
first is a wallet nobody on an unapproved business can put money into, which is
not a wallet.

**Paying starts on the booking, not in the wallet.** "Pay a job" lists what is
owed and each row opens its booking — the screen that carries the price
breakdown, so nobody pays a figure without seeing what is behind it, and the one
place a payment is initiated on either surface. Same on the app and the website,
screen for screen.

**EBUPAY is mentioned once, or not at all.** Home shows at most one card about
the wallet, chosen from five states the server's wallet already describes:
money in with no PIN (the urgent one, and the one nothing said before), a bill
the balance cannot cover, never funded, funded and now empty, or nothing to say.
Never before the client's first booking, snoozed a fortnight when closed,
retired after the third close, and gone on its own once its state stops being
true. A bill waiting right now is exempt from the snooze, because that is the
screen doing its job rather than selling anything. The same decision runs on
both surfaces; the contract is in `docs/BACKEND-REQUESTS.md`.

**A PIN that cannot be recovered is a wallet that can be locked shut.** Four
digits chosen once and asked for rarely is a thing people forget, so Payment
settings emails a one-time link to the address on the account: 30 minutes, one
use, one wallet, and dead the moment any route sets a PIN. The database holds
only its hash, and the token travels in the URL fragment so it never reaches a
server log. That is the same bar the account itself sits behind, which is the
point — a security question or a "confirm your card" beside it would only give
an attacker a choice of doors.

**Money landing is a notification, and which kind depends on where you are.**
The app draws it as an in-app banner when it is open and lets the OS deliver it
when it is not — the split the rest of the industry uses, and the reason a
foreground push must not also raise a system banner. Rule 5 still governs the
words: no amount, no account number, no names.

**The money rules live in one file, `utils/wallet.js`, and nothing else in the
codebase may move a balance.** A debit is one atomic conditional update with the
balance test in the FILTER; every movement claims a uniquely-indexed reference
before it touches money; the amount is recomputed from the job and never read
from the request; a debit that fails to settle its job is compensated back. The
ledger is append-only and re-derives the cached balance, so drift is provable
rather than discovered from a client. Contract and failsafes:
`docs/BACKEND-REQUESTS.md` NEW-30.

Withdrawal is deliberately **not** built: paying money out to a client is a
different regulatory posture from collecting it and needs bank verification, a
limit, an audit trail and almost certainly a manual review step.

**A screen may take the chrome away, and three do.** On the website the shared
top bar — wordmark, "Book a service", bell — is dropped in part on EBUCHAT (the
wordmark only; the title below already says EBU) and entirely on EBUPAY and the
account. The app has no equivalent bar, so only the website carries the rule.

---

## 11. Phased build plan

0. **Worker auth & profile portal** (no external keys) — provision login on
   approval, secret link, Worker Number + PIN, worker session, gated worker area.
1. **Job lifecycle state machine** — expand statuses (assigned → en_route →
   arrived → in_progress → completed → awaiting_payment → paid → closed) with
   worker-side actions + timestamps.
2. **Arrival validation** — one-time code / QR, validate → start job clock.
3. **Payments (Paystack)** — completion → payment request → webhook → paid.
   Money to EBUTECH only.
4. **Ratings + smart ranking** — post-payment survey, worker score, ranked
   assignment.
5. **Payout engine** — internal formula, USD display, worker payout history.
6. **Notifications** — unify email + SMS + in-app feeds.
7. **Tracking / ETA** — Phase A now, Phase B with native app.
8. **Client lifecycle emails** — weekly service nudges to subscribers.
9. **Native app** — new client on the same API.

---

## 12. Open decisions (needed before the relevant phase)

- **Paystack:** business account confirmed? single settlement account vs
  per-job dedicated virtual accounts? live vs test keys for now.
- **SMS provider:** Termii / Africa's Talking / Twilio (Nigeria delivery + cost).
- **Native framework:** React Native vs Flutter.
- **Payout cadence:** bi-weekly vs monthly; and the (confidential) signal
  weights for `computePayout`.
- **Maps/routing provider** for ETA (Google vs Mapbox) when we reach Phase 7.

---

_Last updated by the current build session. Keep this in sync as decisions land._
