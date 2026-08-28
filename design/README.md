# design/ — the account redesign canvas

Source for the map-led redesign of the customer account, drawn after the
existing account was called dull twice. Each `.dc.html` is one phone screen
(390×844); `canvas.json` lays them out.

| File | Screen |
|---|---|
| `Main.dc.html` | Home — one professional en route, ETA as the headline |
| `ThreeJobs.dc.html` | Home — three jobs at once |
| `Idle.dc.html` | Home — nothing running, booking entry |
| `Bookings.dc.html` | Bookings, active and past |
| `Detail.dc.html` | A booking at the door, with the arrival code |
| `Account.dc.html` | Account |

## What it changes, and why

The account was every-element-the-same: white rounded cards on light grey, so
a professional driving toward your door read exactly like a link to the safety
page. These make the map the screen and everything else a sheet over it — the
route, the professional's face on it, the ETA as the headline.

Two things it fixes that are structural rather than cosmetic:

- **More than one job at a time.** The live card shipped in `account-page.js`
  assumes ONE active job (`liveCard(list[0])`). A client can have two
  professionals en route and a third already working. `ThreeJobs` is the
  answer: a pin per job in its own stage colour, a card per job in a swipe
  rail, each with its own headline — minutes away / the code to read out /
  time elapsed.
- **Home and Bookings stop being the same screen.** They felt repetitive
  because the singular card had nowhere else to live. Home is the map and
  what is happening now; Bookings is the ledger.

## Values

Brand gold (`#DFA828` light, `#F0D060` on dark), every stage colour, the 40px
tap floor and the radii are lifted exactly from `public/portal.css` — these
extend the product, they do not replace it. The one deliberate departure is
type: Archivo (display and numerals) with Manrope (body), where the shipped
portal uses the system stack, which is a large part of why it reads generic.

## Rebuilding the canvas

The published `.html` is a build artefact (gitignored — ~2.5 MB of editor
bundle with these files embedded). Re-seed it with the `design` skill's helper
from the sources here; publishing the same file path updates the same canvas.

**Nothing here is wired to the API.** These are mockups. What ships is whatever
gets built back into `public/account-page.js` and `public/portal.css`.
