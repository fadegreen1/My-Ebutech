# Database access — who can read what, and how it is granted

This is the runbook for the `conversations` view and for anyone who needs to
look at production data directly. It exists because MongoDB Atlas has two
separate permission systems that are easy to confuse, and getting them the
wrong way round hands somebody everything while looking like it granted them
one collection.

---

## 1. Creating the `conversations` view

`scripts/create-conversation-view.js` builds it. It connects over `MONGO_URI`,
so it runs anywhere with that string and network access to the cluster — a
laptop is fine, and is the normal way to do it. **Render's free tier has no
shell**, so do not go looking for one.

```bash
git clone https://github.com/fadegreen1/My-Ebutech.git
cd My-Ebutech
git checkout claude/ebutech-website-overhaul-b3kenx
npm install
```

Put the production connection string in `.env` (copy it from Render → the
service → Environment):

```
MONGO_URI=mongodb+srv://<user>:<password>@cluster0.xxxxx.mongodb.net/ebutech?appName=Cluster0
```

Then:

```bash
node scripts/create-conversation-view.js          # create or recreate it
node scripts/create-conversation-view.js --drop   # remove it
node scripts/create-conversation-view.js --explain  # print the pipeline, touch nothing
```

It does not report success and leave: it creates the view, adds the indexes,
then **reads it back** — a row count, the five newest conversations, an
assertion that the ordering held, and a proof that a write was refused. If it
prints `✓ conversations is ready`, the thing described below actually exists.

**If Atlas refuses the connection**, it is the IP allowlist: Atlas → Network
Access. A cluster set to `0.0.0.0/0` (usual, because Render's egress IPs are
dynamic) already accepts a laptop. A specific list needs **Add IP Address → Add
Current IP Address**.

**RE-RUN IT IF THE FOUR-HOUR WINDOW EVER CHANGES.** Mongo stores the pipeline
as it was at creation, so a view built today keeps saying four hours after
`OPEN_AFTER_COMPLETION_MS` has moved. Nothing can detect that drift without a
database to look at, which is why it is written down here.

---

## 2. A user who can read conversations and nothing else

### Why this works

**Querying a view requires `find` on the view, and not on the collections
underneath it.** That is what makes the grant below meaningful: the holder can
read every conversation and cannot read `payouts`, `workers`, `jobmessages` or
`contactinquiries` at all — not even the documents the view is built from.

### The grant

**Atlas → Database Access → Custom Roles → Add New Custom Role**

| | |
|---|---|
| Role name | `conversationsReader` |
| Database | `ebutech` |
| Collection | `conversations` |
| Action | `find` |
| Inherited roles | none |

**Atlas → Database Access → Database Users → Add New Database User**

- Password authentication (e.g. user `monitoring`)
- *Database User Privileges* → **Custom Roles** → `conversationsReader`

### The trap that undoes all of it

Atlas permissions come in two unrelated layers:

1. **Database users** — credentials used by a driver, mongosh or Compass. The
   custom role above governs these.
2. **Atlas project members** — people who can sign in to cloud.mongodb.com. What
   they see in the **Data Explorer** is decided by their *Atlas project role*,
   and the custom database role has no bearing on it whatsoever.

So a person invited to the Atlas project as "Project Data Access Read Only"
can read every collection in the browser no matter what custom role you built.

**Therefore: do not add them to the Atlas project.** Give them the connection
string and password for the `monitoring` database user, and have them use
[MongoDB Compass](https://www.mongodb.com/products/compass). That is the entire
grant, and it is enforced by the server rather than by a UI.

### Reading it

```js
db.conversations.find({ code: 'EBU-AB12CD' })                  // one booking
db.conversations.find({ 'worker.number': 'EBU-W-014' }).limit(20)  // one professional
db.conversations.find({ threadOpen: true }).limit(20)          // live threads
db.conversations.find().limit(50)                              // the newest 50
```

Rows are ordered newest activity first. Page a full sweep with `.limit()`
rather than pulling the collection.

### What this still does not give you

**Nobody is logged.** A Compass query leaves no record of who read whose
messages, or when. Under the NDPA these are personal data, and "we cannot say
who looked" is the part that is hard to answer if it is ever asked. Closing
that needs an audited endpoint, not a database role.

---

## 3. Payouts — do NOT grant database write access for these

The obvious next role is "someone who can read conversations *and* edit
payouts". Do it through the **admin dashboard**, not the database.

A payout is not a self-contained document. It is joined to the jobs it settles
through `contactinquiries.earnings.settledPayoutId`, and
`payoutController.updatePayout` keeps the two in step. Editing `payouts` by
hand in Compass skips all of this:

1. **The transition guard.** A `paid` payout cannot be moved back — *"This
   payout has already been sent; releasing its jobs would pay them twice."*
   Compass will happily set any status on any payout.
2. **Releasing the jobs on cancel.** The controller runs

   ```js
   ContactInquiry.updateMany(
     { _id: { $in: payout.jobIds }, 'earnings.settledPayoutId': payout._id },
     { $set: { 'earnings.settledPayoutId': null, 'earnings.settledAt': null } },
   );
   ```

   Setting `status: "cancelled"` by hand does not. Those jobs stay claimed by a
   cancelled payout, so **no future payout run ever picks them up** — the worker
   silently never gets paid for that work, and nothing errors, anywhere.
3. **The worker's email, push and the audit line** naming which admin did it.

### The role that already exists

`models/Admin.js` has two roles: `admin` and `subadmin`. Payouts are
main-admin only:

```js
router.get('/payouts/preview', protect, restrictTo('admin'), payoutController.previewPayouts);
router.post('/payouts/run',    protect, restrictTo('admin'), payoutController.runPayouts);
router.patch('/payouts/:id',   protect, restrictTo('admin'), payoutController.updatePayout);
```

Give the higher body an **admin** account on the dashboard. They get preview,
run and status changes — with the guard rails, the notifications and the log —
plus the conversations view if they are also handed the `monitoring`
credentials. That is the same capability, minus the way to lose somebody's
money.

### If a database role is still wanted

It cannot be `payouts` alone. It would need `find, insert, update, remove` on
**both** `ebutech.payouts` and `ebutech.contactinquiries`, because the two must
move together — and even then a hand edit bypasses the transition guard in (1).
Write that role only with the trade-off understood, and never as the convenient
option.

---

## Summary

| Who | How | Can see |
|---|---|---|
| Monitoring | `conversationsReader` database user, Compass, **not** an Atlas project member | every conversation, nothing else |
| Higher body | admin dashboard, `role: 'admin'` (+ the credentials above if they also monitor) | payouts with the guard rails, conversations |
| Anyone in the Atlas project | the Atlas UI | **everything** — the database roles do not restrain this layer |
