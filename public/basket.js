/* public/basket.js — up to five services from one category, and one under
 * Web Development. The web's copy of the app's `src/basket.ts`.
 *
 * ONE RULE, ONE FILE, and that is the whole reason this is its own file rather
 * than twenty lines inside account-page.js. A client picks a service in four
 * places now — the account's booking form, a category screen, search, and the
 * public request form — and a rule written four times is a rule that will be
 * four different rules by the end of the month. The app learned this the
 * expensive way: three pickers each carrying their own `3` while the server had
 * moved to five, so the form allowed what the next screen refused.
 *
 * WHY ONE CATEGORY. It is not an arbitrary cap. A booking is assigned to ONE
 * verified professional, and a professional is verified for a trade: the
 * electrician who can rewire a flat cannot service the AC on the way out. A
 * booking carrying "Fan repairs" and "Deep clean" has no one person who can do
 * it, so an admin would have to split it on arrival — which is a worse version
 * of the client making two bookings on purpose.
 *
 * HOW MANY IS THE CATEGORY'S ANSWER, NOT THIS FILE'S. The number comes down on
 * the catalogue as `maxServicesPerBooking` and every reader takes it from
 * there; `cap()` below is the only place a fallback is written. The reason it
 * differs by category is what one worker can finish in one engagement. An
 * electrician really does change switches, replace sockets and rewire a flat in
 * an afternoon, and splitting that into three bookings sends three people to
 * one house. A backend developer is a backend developer: bundling frontend and
 * UI/UX with their work assigns somebody jobs they cannot deliver.
 *
 * Plain `<script>`, no module system, because that is what this site is. It
 * hangs one frozen object off `window` and touches nothing else.
 */
(function (w) {
  'use strict';

  /* What to allow when the catalogue has not said. FIVE, matching the server's
     own default, so a page talking to a server that predates the field refuses
     exactly what that server would refuse. One is the other direction and is
     never guessed: a category that wants one says so. */
  var DEFAULT_MAX = 5;

  function cap(category) {
    var n = Number(category && category.maxServicesPerBooking);
    return isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_MAX;
  }

  function services(basket) {
    return (basket && basket.services) || [];
  }

  function has(basket, serviceId) {
    return services(basket).some(function (s) { return s.id === serviceId; });
  }

  function isFull(basket, max) {
    return services(basket).length >= (max || DEFAULT_MAX);
  }

  /**
   * Why this service cannot be added, in a sentence a client can act on — or
   * null when it can.
   *
   * A REASON, NOT A DEAD ROW. A row that simply stops responding is a row
   * somebody taps three times and then decides the site is broken. Both
   * refusals here have a fix the client can carry out, so both say what it is.
   */
  function refusal(basket, categoryId, max) {
    var m = max || DEFAULT_MAX;
    if (services(basket).length && basket.categoryId !== categoryId) {
      return 'One booking goes to one professional, so everything on it has to '
        + 'come from the same category. Finish this one and book the other '
        + 'separately.';
    }
    if (isFull(basket, m)) {
      /* ONE IS A DIFFERENT SENTENCE, not the same one with the number swapped.
         "One service is the most this booking can carry" reads as a limit
         somebody should work around; the honest version says why, because
         under Web Development it really is two pieces of work for two
         people. */
      return m === 1
        ? 'Each of these is its own piece of work and goes to a different '
          + 'professional. Book them separately.'
        : m + ' services is the most one booking can carry. Remove one to '
          + 'add another.';
    }
    return null;
  }

  /**
   * Add or remove, whichever this tap means.
   *
   * Removing is always allowed — including the one that set the category,
   * which is why an emptied basket forgets it. A basket that stayed locked to a
   * category after its last service was taken out would refuse every service on
   * screen with a sentence about a category the client can no longer see.
   */
  function toggle(basket, categoryId, service, max) {
    if (has(basket, service.id)) {
      var left = services(basket).filter(function (s) { return s.id !== service.id; });
      return {
        basket: { categoryId: left.length ? basket.categoryId : '', services: left },
        refused: null,
      };
    }
    var why = refusal(basket, categoryId, max);
    if (why) return { basket: basket, refused: why };
    return {
      basket: {
        categoryId: categoryId,
        services: services(basket).concat([{ id: service.id, name: service.name }]),
      },
      refused: null,
    };
  }

  function empty() {
    return { categoryId: '', services: [] };
  }

  /**
   * "Fan repairs", "Fan repairs and rewiring", "Fan repairs, rewiring and more".
   *
   * ONE LINE, EVERYWHERE, so a booking reads the same in the list, on the
   * tracker and in a notification. `and` rather than a comma before the last
   * one, because this is a sentence somebody reads and not a CSV.
   */
  function summarise(names) {
    var clean = (names || []).filter(Boolean);
    if (!clean.length) return 'Service request';
    if (clean.length === 1) return clean[0];
    if (clean.length === 2) return clean[0] + ' and ' + clean[1];
    return clean.slice(0, -1).join(', ') + ' and ' + clean[clean.length - 1];
  }

  w.EBUBasket = Object.freeze({
    DEFAULT_MAX: DEFAULT_MAX,
    cap: cap,
    has: has,
    isFull: isFull,
    refusal: refusal,
    toggle: toggle,
    empty: empty,
    summarise: summarise,
  });
}(window));
