# Payments runbook: Pay with Transfer, EBUPAY, and money that needs a person

This is the operating manual for EBUTECH's payment core. It is written for
whoever is on call for money, and for the next engineering session, which
starts cold. Read it before changing anything under `utils/payments/`.

The short version:

- **Pay with Transfer** gives a client a one-off Paystack account number for
  exactly one payment, drawn inside the app and the website. No links.
- **EBUPAY** (the wallet) and Pay with Transfer are a **pilot**: off for
  everybody except the addresses in `EBUPAY_ALLOWED_EMAILS`. Card payments are
  untouched and work for everybody.
- Money is applied only after **Paystack verifies it**. Anything that does not
  fit exactly (wrong amount, a bill already paid, a cancelled booking, another
  currency, nothing to match) is **held for a person**, never guessed, never
  silently kept, and never refunded by code.
- **Paystack can be switched OFF** by the main admin (Payment settings) while
  it is unverified. Clients then pay EBUTECH's own verified company account
  by bank transfer, from an account in their own name, and staff confirm each
  transfer by hand (section 10).

---

## 1. Where everything lives

| File | What it owns |
|---|---|
| `utils/ebupayAccess.js` | Who may use EBUPAY and Pay with Transfer (the pilot gate). |
| `utils/payments/states.js` | The life of a payment attempt and which moves are allowed. Pure. |
| `models/PaymentAttempt.js` | One attempt to pay EBUTECH, and what became of it. |
| `models/WebhookEvent.js` | Every signed Paystack event, kept until it is processed. |
| `utils/payments/transfers.js` | Starting a transfer; asking Paystack what became of it; the webhook door for `EBUT-` references and `bank.transfer.rejected`. |
| `utils/payments/settle.js` | Verified money applied to a bill or EBUPAY **exactly once**. The `decide()` function is the whole money policy, pure and tested. |
| `utils/payments/attempts.js` | Conditional state moves; the words both clients show; recording money for review. |
| `utils/payments/webhooks.js` | Store-before-acknowledge, deduplication, retries with backoff, dead letters. |
| `utils/payments/refunds.js` | Admin-requested refunds through Paystack, manual refunds, refund events. |
| `utils/payments/review.js` | Crediting held money to EBUPAY (admin decision). |
| `utils/payments/reconcile.js` | The minute sweep that catches what the webhook and the page missed. |
| `utils/payments/alerts.js` | Redacted alerts (log line + email to `ADMIN_EMAIL`). |
| `utils/payments/policy.js` | `PAYMENT_SURPLUS_POLICY`. |
| `utils/payments/txn.js` | MongoDB transactions, with a logged fallback. |
| `controllers/transferController.js` | `POST /api/client/transfers`, `GET /api/client/transfers/:ref`. |
| `controllers/adminPaymentsController.js` | The review queue and health for admins. |
| `controllers/paymentController.js` | The Paystack webhook (`handleWebhook`) and the card routing (`routeChargeSuccess`). |

The card checkout, the per-job dedicated account, the shop checkout and the
EBUPAY ledger (`utils/wallet.js`) keep their own records as before.
PaymentAttempt rows exist for every transfer, and for a **card** payment only
when it needs a person.

## 2. The life of an attempt

```
initiating ──► pending ──► processing ──► paid
     │            │             │
     │            ├──► expired ─┤ (a late success still lands, for a day)
     │            │             │
     └──► rejected ◄────────────┘ (Paystack: failed / reversed)

any settleable state ──► review_required ──► paid (credited to EBUPAY by an admin)
                                   │    ├──► refund_pending ──► refunded
                                   │    └──► refunded (refunded outside Paystack, with a reference)
                                   └──◄ refund_pending (refund failed or was not found)
```

- **initiating**: our reference is reserved, Paystack is being asked for an
  account. A timeout here is never answered by asking again: we check the
  same reference (`GET /charge/:reference`) from ten seconds on.
- **pending**: an account is live. **processing**: Paystack has money and is
  confirming it. **paid**: verified and fully applied.
- **review_required**: verified money held for a person.
- **rejected**, **refunded** are terminal. `paid` only ever moves to a refund.
- Every move is a conditional update naming the states it may come from, so
  two writers cannot both move one attempt.

## 3. Provider facts (checked October 2026)

Verified against Paystack's API reference, its OpenAPI repository
(`PaystackOSS/openapi`) and Paystack's own help-centre pages. The help centre
(`support.paystack.com`) is blocked from this build environment, so its
wording was confirmed through search results that quote it.

| Fact | Status | Source |
|---|---|---|
| `POST /charge` with `bank_transfer` answers `pending_bank_transfer` with `account_name`, `account_number`, `bank {slug,name,id}`, `account_expires_at`, `reference`, `display_text` | Verified | OpenAPI `PaymentChannelCreatePayWithTransferChargeResponse` |
| After a timeout or exception on `/charge`, wait at least 10 s, then `GET /charge/:reference` | Verified | API reference, Charge |
| `account_expires_at` accepts 15 minutes to 8 hours ahead; null means 8 hours | Verified | Developer docs, Payment Channels |
| Help centre says the account numbers expire after 30 minutes | Verified wording; conflicts with the line above | Help centre article 2128642 |
| A transfer of the **wrong amount** is not accepted: `bank.transfer.rejected` is sent (also when the fraud system flags the payer) and Paystack refunds the customer | Verified | Developer docs, Payment Channels; help centre |
| A second transfer into the same account: the **excess** is refunded | Verified wording | Help centre |
| A transfer **after expiry** is refunded | Verified wording | Help centre |
| Refund timing of about 24 hours | **Unverified for Nigeria** (the article found is older and Ghana-scoped) | Help centre |
| `GET /transaction/verify/:reference` statuses: success, failed, abandoned, ongoing, pending, processing, queued, reversed | Verified | API reference |
| Webhooks signed with HMAC SHA512 of the raw body in `x-paystack-signature` | Verified | API reference |
| Webhook source IPs 52.31.139.75, 52.49.173.169, 52.214.14.220 | Verified | API reference |
| Webhooks are retried when not answered 200 | Verified; **retry schedule unverified** | API reference |
| Refund events: refund.pending, refund.processing, refund.needs-attention, refund.failed, refund.processed | Verified | API reference, Refunds |
| Exact payload of `bank.transfer.rejected` | **Unverified**: the code looks for our reference in four places and does nothing with money either way | |
| Pay with Transfer fees | **Unverified**: confirm with Paystack | |

What follows from this: a verified success whose amount differs from the bill
is **not the documented path**. The code treats it as an anomaly and, by
default, holds it for a person. Customers are never promised that a wrong or
late transfer becomes EBUPAY money.

## 4. Settings in Render

| Variable | Pilot value | Meaning |
|---|---|---|
| `EBUPAY_ALLOWED_EMAILS` | the owner's own verified address | Who sees EBUPAY and Pay with Transfer. Comma list; `*` is everyone (go-live); unset is **nobody** (fails closed). The account must also have a **verified** email. |
| `PAYSTACK_TRANSFER_ENABLED` | `false` until Paystack confirms activation, then `true` | Pay with Transfer is offered only when this is `true` and `PAYSTACK_SECRET_KEY` is set. |
| `PAYMENT_SURPLUS_POLICY` | `review` | `review`: money that does not fit is held for staff. `wallet`: it goes to the payer's EBUPAY, but only for a client on the pilot list. |
| `TRANSFER_TTL_MIN` | `30` (optional) | How long we ask an account to live, 15 to 60. The clients show only the expiry Paystack answers with. |
| `ADMIN_EMAIL` | already set | Where payment alerts are emailed, AND where the code that confirms a new company bank account goes (section 10). Without it (and EMAIL settings) no company account can be saved. |
| `SHOP_MANUAL_HOLD_MIN` | `2880` (optional) | With Paystack off, how long an unpaid shop order keeps its items (default two days). A client who says they sent the transfer keeps them until staff decide. |
| `APP_BASE_URL` | already set | Alert emails link to `/admin/dashboard#payments` on it. |
| `MONGO_URI` | already set | Must be a replica set for transactions (Atlas always is). |

Nobody else sees any change from the pilot settings: card payments work for
everyone exactly as before.

## 5. Paystack dashboard

1. **Webhook URL**: Settings, API Keys and Webhooks, Live Webhook URL:
   `https://<the live API origin>/api/payments/webhook`. It must be the origin
   that serves this API (today the Render service). Use the **test** URL field
   for test keys.
2. Nothing else needs switching on for webhooks: Paystack sends all events to
   that URL. The code handles `charge.success`, `bank.transfer.rejected` and
   the five `refund.*` events, and acknowledges and ignores the rest.
3. **Pay with Transfer activation**: ask Paystack support to enable the
   Pay with Transfer channel on the business (it is not self-serve). Suggested
   message:

   > Hello Paystack team. Please enable the Pay with Transfer channel for our
   > business EBUTECH (business name as on the dashboard). We will create
   > charges through the Charge API (`POST /charge` with `bank_transfer`) and
   > show the account number inside our own app. Could you also confirm, for
   > Nigeria: the fee for Pay with Transfer, the default and allowed
   > `account_expires_at` range, how long refunds of wrong-amount and late
   > transfers take, and the payload of the `bank.transfer.rejected` event?
   > Thank you.

4. After activation, test with **test keys** first (section 8), then set
   `PAYSTACK_TRANSFER_ENABLED=true` in Render.

## 6. Day to day: money that needs a person

**You will be told.** Every held payment raises an alert: an ERROR log line
`PAYMENTS ALERT [reference] ...` (search for it in Render's logs) and an email
to `ADMIN_EMAIL`, at most once per item per six hours. Alerts carry the
reference, purpose, bill and amounts, never a customer's details or a full
account number.

**The queue** (main admin decides, sub-admins can read):

- `GET /api/admin/payments/health`: transactions working, transfer channel
  on or off, how many on the pilot list (never who), held count, refunds
  pending, stuck starts, failed and dead webhook events, the last sweep.
- `GET /api/admin/payments/attempts?status=attention` (or any state).
- `GET /api/admin/payments/attempts/:ref`: everything about one, with its
  history.
- `POST /api/admin/payments/attempts/:ref/credit-wallet { note }`: put the
  held money in the client's EBUPAY. Only for a client on the pilot list,
  in naira. Ledger reference `RVW:<ref>`, so it can happen once.
- `POST /api/admin/payments/attempts/:ref/refund { amount?, note }`: ask
  Paystack to refund up to the held amount. The attempt becomes
  `refund_pending`; it becomes `refunded` only when Paystack sends
  `refund.processed`. A failure comes back to the queue with an alert.
  **Never request it again from the Paystack dashboard while it is pending.**
- `POST /api/admin/payments/attempts/:ref/manual-refund { externalReference, amount?, note }`:
  you refunded it some other way; the reference is required.
- `POST /api/admin/payments/reconcile`: run one sweep now.

Every decision needs a note, is recorded with who made it, and can only be
made once (a second admin acting at the same moment is refused).

**How to decide.** Check the payment in the Paystack dashboard by its
reference first. Then:

| Code | What happened | Usual decision |
|---|---|---|
| `OVERPAID` | More than the bill (the bill is paid if it was a bill) | Refund the excess, or credit EBUPAY if the client asks |
| `UNDERPAID` | Less than the bill; the bill is NOT paid | Refund, or credit EBUPAY so the client can pay the rest from there |
| `PAID_ELSEWHERE` | The bill was already paid another way | Refund (most clients paid twice by mistake) |
| `TARGET_NOT_PAYABLE` | The booking was cancelled, or the order cannot take payment | Refund |
| `TARGET_GONE` / `UNMATCHED` | Nothing to apply it to | Find the payer in Paystack; refund |
| `WRONG_CURRENCY` | Not naira | Refund (crediting is refused) |
| `SUCCESS_AFTER_REJECTED` | Paystack reported success after it had reported failure | Check with Paystack before anything else |

Paystack's transaction fee is not returned on a refund.

**A refund stuck at `needs-attention`** means Paystack needs the customer's
bank details (common for transfers). Supply them on the Paystack dashboard
(Refunds), or with Paystack's retry-with-customer-details call.

## 7. Reliability notes

- **Webhook**: signature over raw bytes, then the event is stored, then 200.
  A store failure answers 500 and Paystack retries. Processing happens from
  the stored row: at once, then by the sweep with backoff (30 s doubling to
  an hour), up to 12 tries, then `dead` and an alert. Duplicate deliveries
  store one row.
- **The sweep** (every minute, `server.js`): due webhook events; transfers
  still starting; live transfers nobody is watching (every 2 minutes);
  expired ones within a day (every 10 minutes); settles stopped half-way;
  refund requests Paystack never confirmed; held payments nobody was told
  about; and every six hours, EBUPAY balances against their ledgers.
- **Render free plan**: the instance sleeps after 15 minutes without traffic,
  and a sleeping instance runs no timers. A Paystack delivery wakes it and
  Paystack retries cover the cold start, so nothing is lost, but the sweep only
  runs while awake. For the pilot this is acceptable. Before go-live, either
  move to a paid instance or point an external monitor at `GET /api/health`
  every 10 minutes.
- **Transactions**: wallet credit plus the attempt's move happen in one
  MongoDB transaction. If the deployment ever refuses transactions
  (standalone server), the health endpoint says `unavailable`, an ERROR is
  logged once, and the reference-claim path (unique ledger references) keeps
  every write idempotent.
- **Logs** never carry the secret key, a full account number, or customer
  details. The check suite asserts the first two.

## 8. Test plans

### Running the payments checks locally

```bash
docker run -d --name ebt-mongo -p 27027:27017 mongo:7.0 --replSet rs0 --bind_ip_all
docker exec ebt-mongo mongosh --quiet --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'127.0.0.1:27017'}]})"
node scripts/check-payments-core.js     # 52 checks against a real replica set, Paystack faked
node scripts/verify-payments-core.js    # plants 10 money bugs; the check must catch each
node scripts/check-transfers.js         # rules, words and wiring, no database
node scripts/check-manual-payments.js   # 45 checks: the Paystack switch, the company account,
                                        # bank transfers confirmed by hand (section 10)
```

`check-payments-core.js` uses its own database and drops it; it never calls
Paystack. Without a replica set it prints BLOCKED and exits 2.

### On Render with TEST keys (staging)

Use a separate Render service or a preview with `PAYSTACK_SECRET_KEY=sk_test_...`,
the test webhook URL pointed at it, `EBUPAY_ALLOWED_EMAILS=<your test account>`
and `PAYSTACK_TRANSFER_ENABLED=true`.

1. Sign in with the allowed, verified email. EBUPAY tab visible; Pay by
   transfer offered. Sign in with any other account: neither is visible, and
   the card still works.
2. Top up ₦1,000 by transfer. The page shows bank, number, name, amount,
   countdown. Complete it with Paystack's test transfer flow. The page turns
   to paid on its own; the balance moves once; the ledger row is `PSK:EBUT-...`.
3. Leave and return to the page mid-payment: same account, not a new one.
   Tap twice quickly on Pay by transfer: one account.
4. Pay a test order by transfer, and a test booking by transfer.
5. Let an account expire with nothing sent: the page says expired, offers a
   new account; Paystack's late-transfer behaviour is reported, not assumed.
6. Pay a booking by card, then try to pay it by transfer: refused as already
   paid. Pay a card checkout twice in test mode if possible: the second is
   held (`PAID_ELSEWHERE`) and alerted.
7. In the admin queue: credit one held test payment to EBUPAY, refund
   another through Paystack, record a manual refund for a third. Watch
   `refund.processed` arrive and the attempt become `refunded`.
8. Stop the service for a minute while a test payment completes; start it:
   the stored or retried webhook settles it, the sweep logs it.
9. `GET /api/admin/payments/health`: transactions `working`, no dead events.

### The live pilot (your account only, small amounts)

`EBUPAY_ALLOWED_EMAILS=<the owner's address>`, `PAYSTACK_TRANSFER_ENABLED=true`
only after Paystack confirms activation. Repeat steps 1 to 4 with ₦100 to
₦1,000, then one deliberate wrong amount to see Paystack's
`bank.transfer.rejected` and refund for yourself, and note how long the
refund took. Keep `PAYMENT_SURPLUS_POLICY=review`.

### Production checklist before opening to everyone

- [ ] Paystack confirmed activation, fees and refund timing in writing.
- [ ] Live webhook URL set and a live test payment confirmed end to end.
- [ ] `GET /api/admin/payments/health` shows transactions `working`.
- [ ] Pilot ran for at least a week with no `dead` events and no drift alert.
- [ ] Someone named owns the review queue and the alert inbox.
- [ ] Render instance does not sleep (paid plan or external monitor).
- [ ] App build with the gate shipped to the stores (older builds still show
      EBUPAY entry points; the server refuses them, so they fail safe).
- [ ] Then, and only then: `EBUPAY_ALLOWED_EMAILS=*`.

## 9. Not migrated: worker-raised mid-job payment requests

Payment requests a worker raises during a job (materials, workmanship, extra
work: `paymentRequestController.js`, references `EBU-XXXXXX-P...`) and
admin-approved additional charges (`jobIssueController.js`, `EBU-XXXXXX-X...`)
still use the Paystack checkout link and settle from the card webhook as
before. This task deliberately did not move them onto PaymentAttempt.

What changed around them: an error while settling one is now **retried** (the
stored event fails and is processed again) instead of being logged and falling
through to the booking matching, whose customer-code-plus-amount fallback
could otherwise have settled the whole booking with the price of the extra.

Two later changes touch them, without migrating them. `settleRequest` and
`settleAdditionalCharge` now pay with one conditional update (they used to
read, change and save, which let two payments landing together both "pay"
one request) and say `settledNow`. And while Paystack is switched off
(section 10), a bank transfer staff confirm for one is RECORDED as a
PaymentAttempt with purpose `request` or `charge`, so its bank reference is
unique like every other; their Paystack path is unchanged.

What migrating them would take, as a separate task:

1. Purpose `request` and `charge` on PaymentAttempt, the target being the
   request id; the amount read from the approved request on the server.
2. `readBill`/`payBill` in `settle.js` for those purposes, calling the
   existing `settleRequest` / `settleAdditionalCharge`, which are already
   idempotent on their reference.
3. Pay by transfer offered on the request screens in the app and website, behind
   the same pilot gate.
4. Duplicate and wrong-amount card payments for requests recorded for review,
   as bookings now are.
5. Tests in `check-payments-core.js` for each, and the worker app's request
   status reading the new states.


## 10. Paystack switched off: bank transfers confirmed by hand

**What it is.** While Paystack is unverified (test keys only), the main admin
can switch Paystack OFF in **Admin, Payment settings**. Every bill (bookings,
shop orders, mid-job payment requests, extra charges) is then paid by bank
transfer to **EBUTECH's own company account**, and a person confirms each
transfer. Card, Pay with Transfer and EBUPAY top-ups pause; EBUPAY balances
can still be spent. Switching Paystack back ON returns everything to Paystack
and gives unpaid bookings a card checkout again (except those whose client
already said they sent a transfer: staff decide those first).

Code: `utils/paymentMode.js` (the mode, cached 15 s), `utils/payments/manual.js`
(the transfers), `controllers/adminPaymentSettingsController.js` (admin),
`models/PaymentSettings.js` (the switch, the account, its history).
Check: `node scripts/check-manual-payments.js`.

### Setting the company account

1. Payment settings, **Add the account**: choose the bank, enter the 10-digit
   number and the account name exactly as the bank shows it. It must be
   EBUTECH's: a name without EBUTECH is refused, and when Paystack keys are on
   the server the bank is asked for the real name too (a mismatch is refused).
2. A 6-digit code and a link are emailed to `ADMIN_EMAIL`. Nothing is saved
   yet. Open the link (or the **Enter the code** button), which goes to its own
   page, `/admin/payment-account/verify`. You must be signed in as the main
   admin. Check the account and confirm.
3. The code lasts 30 minutes and allows 5 tries. The company mailbox is told
   of every change.

Only then can Paystack be switched off.

### What clients are told

The company account, **the exact amount**, **what to write as the
description** (the booking code, the order number, or the request's own
reference) and **the name the transfer must come from**: the name on their
EBUTECH profile (for a guest booking, the name on the booking). Example: a
profile named "Okafor Chief" must send from an account named Okafor Chief.
Each payment shows **Pending, Processing, Paid**. Tapping **I've sent it**
moves it to Processing and emails the company; it proves nothing. A client
whose profile has no full name is asked for the name on their bank account
first, on its own page, before the account is shown.

### Confirming a transfer (Admin, Bank transfers)

For each row under **Clients say they sent it**, open the company bank
account and find the transfer. Then, in the row's **Check**:

| What the statement shows | Do this | What happens |
|---|---|---|
| The exact amount, from the payer's name | **Confirm payment** with the amount, the sender's name as the statement shows it and the bank's reference | The bill is paid (receipt, worker counts, the shop order moves). Paid. |
| A different amount | **Hold for review** with a note | Recorded, nothing paid. Return it from the bank, then record the refund in Payments review. The client is told to send the exact amount. |
| Another person's name | **Hold for review** with a note | Same. The client is told it was not from their name. |
| Nothing yet | **Not received yet** | The client is told; they can say they sent it again. Nothing closes: a slow transfer can still be confirmed later. |

The server enforces the first row: a confirmation is refused unless the
amount is exact, the sender's name matches (at least two of the payer's
names, one in full, an initial may stand for the other), and the bank
reference has never been used before. **One bank reference can confirm one
payment, ever.** Transfers nobody pressed "I have sent it" for (guests, mid-job
requests) are under **Waiting for payment**: **Record a transfer** does the same.

### Money that arrived but does not match

It is **held** (Payments review, "Bank transfer from a different name" or
"of a different amount", or "already paid another way"). It is never sent to
Paystack to refund: return it from the company bank, then **Record the refund
from the bank** with the bank's reference. For a client on EBUPAY, crediting
EBUPAY is also available.

### Guarantees (each is a check in `check-manual-payments.js`)

- A company account is saved only with the emailed code, only if it is
  EBUTECH's; two confirmations at once apply once.
- A bill is paid once, even when a card payment and a confirmed transfer land
  together; the loser is held, never absorbed.
- No log line carries the company account number or a payer's name; no push
  carries an amount or a name.
