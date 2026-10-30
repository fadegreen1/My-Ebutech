# CLAUDE.md — read this first, every session

You are working on the **EBUTECH backend** — the Node/Express + MongoDB API and
website that powers everything: the public site, the admin dashboard, the worker
portal, and the **mobile app** (separate repo `fadegreen1/ebutech-app`, a pure
client on top of this API).

This file loads automatically. Treat it as standing orders.

## Orient yourself first
1. `README.md` — current state, setup, the URL rule
2. `docs/PRODUCT-SPEC.md` — how the whole system works (the blueprint)
3. `docs/BACKEND-REQUESTS.md` — live API contracts + the app ↔ backend handoff

**The live branch is `claude/ebutech-website-overhaul-b3kenx`, not `main`.**
`main` is a stale marketing-site build. Render deploys from the feature branch.

## Standing rules

### 1. Never hardcode a URL. Ever.
Every path and origin lives in **`utils/siteConfig.js`**. Emails use
`baseUrl(req)`; the app reads `GET /api/app-config`; SEO uses `SITE_ORIGIN` —
all three resolve through that one file.

This rule exists because it was broken before: an app build hardcoded a link to
a page and domain that no longer exist, and only an app-store release could have
fixed it. If you add a linkable destination, add it to `siteConfig.LINKS` and
nowhere else. If you rename a path, add a 301 for the old one — links already
loose in the world must never dead-end.

### 2. Update the docs in the same commit as the change
Sessions start cold. These files are the only memory this project has:

- `README.md` — current state, endpoints, the URL rule
- `docs/PRODUCT-SPEC.md` — the blueprint
- `docs/BACKEND-REQUESTS.md` — API contracts the app session reads

When you add or change an endpoint, a field, a URL, or a behaviour the app can
see, write it into `docs/BACKEND-REQUESTS.md` **as part of the same commit**.
The app session cannot see this conversation — that file is how it finds out.
An undocumented change is a change the other half of the product will get wrong.

### 3. Money always goes to EBUTECH, never to a worker
Paystack collects to EBUTECH; the payout engine pays workers afterwards. The
payout formula in `utils/payoutEngine.js` is **company-confidential** — never
expose weights, NGN internals, or the signal breakdown to a worker. Workers see
USD totals only.

### 4. The arrival code is an anti-fraud mechanism — treat it as one
The assigned worker is given the booking's `trackingCode`. So anything gated
only by the tracking code is also available to the worker. The client's arrival
code, and cancellation, therefore additionally require the booking's
email/phone. **Never put the arrival code on `GET /api/contact/track/:code`** —
a worker could then validate their own arrival with no client present, which is
exactly the fraud the mechanism exists to prevent.

### 5. Notifications render on locked screens in public
Push titles/bodies carry **no client name, phone or address, and no worker
name** — just a generic line plus `{ type, jobId | code }`. Detail is fetched
over the API after the user taps in.

### 6. Integrations degrade, never crash
Cloudinary, Paystack, Termii and Expo push are each gated on env keys and are
best-effort. A failed notification must never roll back a job that really did
advance. Follow the shape in `utils/sms.js` / `utils/push.js`.

### 7. Don't leak who exists
`request-otp`, worker email verification, and `my-bookings` all answer
identically whether or not the account exists. Never branch the response on
existence — it turns the endpoint into an oracle for enumerating customers or
identifying who works for EBUTECH.

## Working style
- Real product, real users in Nigeria. Premium bar for UX and copy.
- Verify before claiming done: the repo has no test runner, so write a check
  script and run it (see how previous work verified security properties).
- Mobile matters most. Form inputs must be ≥16px or iOS zooms on focus.
- Commit with clear messages. Push to the branch above. Don't open PRs unless
  asked.
