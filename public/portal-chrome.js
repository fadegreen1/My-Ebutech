/* portal-chrome.js — behaviour shared by both signed-in portals.
 *
 * portal.css already says a change to the design system should land on the
 * worker portal and the customer account at once. This is the JavaScript half
 * of that: the pieces that are about the *shell* rather than about whose data
 * is on screen — the collapsing rail, the visual-viewport plumbing that keeps
 * a keyboard off the composer, the composer's own behaviour, and the small
 * date/avatar helpers a conversation is drawn from.
 *
 * It deliberately does NOT know about clients, workers, jobs or bookings.
 * Anything that reads an API response belongs in the page that owns it.
 *
 * Loaded before account-page.js / worker-dashboard.js and used as
 * `window.EbuPortal`.
 */
(function () {
  'use strict';

  var root = document.documentElement;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ══ WHAT THE SHELL DOES ON EACH SCREEN ═══════════════════════════════════
   *
   * THE APP DECIDES THIS, NOT THIS FILE. In the mobile app a screen is either
   * inside `app/(client)/(tabs)/` — a tab destination, which keeps the bottom
   * bar — or it is PUSHED over the whole tab navigator, which takes both bars
   * away. There is no third case and no judgement involved. This table is that
   * structure written out for the browser, and nothing more.
   *
   * IT USED TO BE A JUDGEMENT, and the judgement was wrong. The rule here was
   * "a PLACE you navigate from keeps the bar, a TASK you complete and leave
   * sheds it", which sounded right and put Browse, a category, search, a
   * professional, a booking and the wallet history in the `full` column. The
   * app pushes every one of them. So the same person, doing the same thing,
   * met two different products: tapping Electrical in the app gave a full
   * screen of services, and tapping it in the browser left a wordmark, a Book
   * a service button, a bell and five tabs around a list they had gone there
   * to read. It was reported from a phone, with a screenshot, and it is the
   * kind of thing an argument in a comment is very good at hiding.
   *
   * `scripts/check-app-parity.js` now reads the app's route folders directly
   * and fails if this table and that structure disagree, so the argument
   * cannot come back.
   *
   * THREE STATES:
   *
   *   full   the top bar and the tabs. A tab destination.
   *   min    the tabs, and a top bar collapsed to its safe-area inset. A tab
   *          destination whose own content already says where you are.
   *   off    neither. Anything the app pushes.
   *
   * A SCREEN MARKED `off` MUST CARRY ITS OWN WAY BACK, and its own
   * `env(safe-area-inset-top)` padding for it, because the top bar was
   * providing both. check-context-chrome.js asserts exactly that for every
   * screen in this table — without it, marking a screen `off` is how you build
   * a trap or put a back button under a notch.
   */
  var CHROME = {
    account: {
      /* THE FIVE TAB DESTINATIONS, and nothing else, keep a bar. EBUPAY and
         the account keep the tabs and collapse the top bar to its safe-area
         inset: one opens with a balance that has to be read in a glance, the
         other with a face and a name, and a wordmark plus a booking CTA plus a
         bell adds nothing to either. */
      ebupay: 'min',
      account: 'min',

      /* EVERYTHING ELSE. See the note above the table: these are the screens
         the app PUSHES, and a pushed screen in the app has neither bar. */
      categories: 'off',
      category: 'off',
      search: 'off',
      pro: 'off',
      booking: 'off',
      status: 'off',
      /* Paying by transfer: a task with one way on, like the PIN keypad. */
      transfer: 'off',
      alerts: 'off',
      notifications: 'off',
      pay: 'off',
      /* The payment history and the name step before paying: both pushed in
         the app (payments.tsx, pay-name.tsx), found missing here when the
         parity check started reading every screen the page has. */
      payments: 'off',
      'pay-name': 'off',
      'wallet-history': 'off',
      'wallet-receipt': 'off',
      chat: 'off',
      'payment-pin': 'off',
      book: 'off',
      settings: 'off',
      'home-settings': 'off',
      'payment-settings': 'off',
      profile: 'off',
      addresses: 'off',
      security: 'off',
      legal: 'off',
      care: 'off',
      /* The shop: every screen of it is pushed from Home or the account in
         the app, so none of them keeps either bar. */
      /* EBUTECH STORE: the view is `store` now (#/shop is rewritten to it).
         When it was renamed, `store` was missing here and fell through to
         `full`, so the store came back with the wordmark, the bell and the
         tabs around it. `shop` is kept for any old caller. */
      store: 'off',
      shop: 'off',
      product: 'off',
      cart: 'off',
      checkout: 'off',
      orders: 'off',
      order: 'off',
      /* EBUTECH Support: pushed in the app (app/(client)/support), so neither
         bar. The chat gets the whole screen for the conversation. */
      support: 'off',
      'support-topic': 'off',
      'support-chat': 'off',
    },
    worker: {
      /* Home, Jobs, Earnings and EBUCHAT are the four tabs. Everything below
         is pushed in the app. */
      job: 'off',
      jobstatus: 'off',
      jobclient: 'off',
      bill: 'off',
      notifications: 'off',
      profile: 'off',
      /* THE OLD PATH, kept alive because links to it are loose in the world
         (worker-dashboard.js resolves `account` to viewProfile). It has to
         carry the same answer as the name that replaced it, or the shell
         depends on which link somebody happened to follow. */
      account: 'off',
      chat: 'off',
      settings: 'off',
      // Settings' own pages, one tap in (the owner's second pass).
      'notification-settings': 'off',
      security: 'off',
      'change-pin': 'off',
      legal: 'off',
      currency: 'off',
      payout: 'off',
      payouts: 'off',
      id: 'off',
      // Asking the client for money, and adjusting the price: pushed in the app.
      payreq: 'off',
      adjust: 'off',
      // EBUTECH Support, pushed from Settings in the app (app/(worker)/support).
      support: 'off',
      'support-topic': 'off',
      'support-chat': 'off',
    },
  };

  /**
   * Put the shell into the state this screen asks for.
   * Called from render() on both portals — the ONE place either of them says
   * anything about the shell.
   */

  /* ══ WHAT A BUTTON SAYS AFTER YOU PRESS IT ════════════════════════════════
   *
   * Every button on both portals did the same thing: `disabled = true`, then
   * the RESULT arrived as a toast in the corner. So the control you pressed
   * went back to looking exactly as it did before you pressed it, and whether
   * anything happened was a question you answered by looking somewhere else —
   * at a message that has already started fading.
   *
   * FOUR PHASES, the same two sequences the app's <Button> has:
   *
   *   idle → working → done      Save → Saving → Saved
   *   idle → working → failed    Save → Saving → Try again
   *
   * `failed` TAKES THE LABEL WITH IT. Leaving "Pay" on a control that just
   * refused a payment invites the identical press with no reason to expect
   * anything different, which is how somebody pays twice.
   *
   * The original markup is stored on the element and restored on `idle`, so a
   * button carrying an icon gets its icon back rather than being flattened to
   * text by the first state change.
   *
   * `aria-live` is what makes the sequence audible: a screen reader announces
   * a button's label at the moment of the press and never again, so without it
   * the spinner, the tick and the refusal are all silent.
   */
  function btnState(btn, phase, opts) {
    if (!btn) return;
    opts = opts || {};

    if (!btn.hasAttribute('data-btn-html')) {
      btn.setAttribute('data-btn-html', btn.innerHTML);
    }

    btn.classList.toggle('is-busy', phase === 'working');
    btn.classList.toggle('is-done', phase === 'done');
    btn.classList.toggle('is-failed', phase === 'failed');
    /* Only `working` disables. A failed button MUST stay pressable — it is the
       way to try again, and disabling it is the dead end this exists to
       remove. */
    btn.disabled = phase === 'working';
    btn.setAttribute('aria-live', phase === 'idle' ? 'off' : 'polite');
    if (phase === 'working') btn.setAttribute('aria-busy', 'true');
    else btn.removeAttribute('aria-busy');

    if (phase === 'idle') {
      btn.innerHTML = btn.getAttribute('data-btn-html');
      return;
    }
    var text = phase === 'working' ? (opts.working || '')
      : phase === 'done' ? (opts.done || '')
      : (opts.failed || 'Try again');
    if (!text) { btn.innerHTML = btn.getAttribute('data-btn-html'); return; }
    btn.textContent = text;
  }

  function chrome(portal, view) {
    var mode = (CHROME[portal] || {})[view] || 'full';
    var body = document.body;
    body.classList.toggle('chrome-min', mode === 'min');
    body.classList.toggle('chrome-off', mode === 'off');
    /* A STALE `tabs-hidden` IS A BAR THAT NEVER COMES BACK. The scroll
       auto-hide leaves that class on the body, and a screen with no bar to
       hide never removes it — so scrolling down on Home and then going back
       to it from a focused screen used to arrive with the navigation already
       gone and nothing able to bring it back until you scrolled again.

       IT HAS THREE SIBLINGS, and that is deliberate rather than sloppy:
       `autoHideTabs` resets on hashchange, `measure()` shows the bar inside
       the top zone, and a reversal of scroll direction shows it too. Every
       view change trips at least one. Removing any single one of them — this
       line included, and the first two together — leaves the body class
       byte-for-byte identical, which was measured rather than assumed.

       So do not read a passing check as evidence that THIS line is doing the
       work, and do not delete it on the grounds that the check stays green:
       the check stays green for all four, which is the point. It costs one
       classList call and it puts the guarantee in the function that decides a
       screen is focused. `verify-context-chrome.js` records why it stopped
       trying to break this one. */
    if (mode === 'off') body.classList.remove('tabs-hidden');
    return mode;
  }

  /* ── The collapsing rail ──────────────────────────────────────────────────
     Desktop only — a phone has a tab bar, and there is nothing to collapse.
     The choice is stored per portal, because someone can reasonably want the
     labels while they are learning the worker portal and not want them on the
     account they use every week. */
  function rail(storeKey) {
    var btn = document.getElementById('railBtn');
    if (!btn) return;

    var stored = null;
    try { stored = localStorage.getItem(storeKey); } catch (e) { /* private mode */ }
    apply(stored === 'mini');

    btn.addEventListener('click', function () {
      var next = root.getAttribute('data-rail') !== 'mini';
      apply(next);
      try { localStorage.setItem(storeKey, next ? 'mini' : 'full'); } catch (e) { /* ignore */ }
    });

    function apply(mini) {
      if (mini) root.setAttribute('data-rail', 'mini');
      else root.removeAttribute('data-rail');
      btn.setAttribute('aria-expanded', String(!mini));
      btn.setAttribute('aria-label', mini ? 'Expand the menu' : 'Collapse the menu');
      // The icons are all a tab has left when the labels go.
      document.querySelectorAll('.tab').forEach(function (t) {
        var label = t.querySelector('span:not(.tab-badge)');
        if (label) t.title = mini ? label.textContent : '';
      });
    }
  }

  /* ── The visual viewport ──────────────────────────────────────────────────
     The whole fix for "my keyboard covers the screen".

     On iOS the layout viewport does not shrink when the keyboard opens — it
     scrolls underneath instead. So `position: fixed; bottom: 0` puts the
     composer under the keys, and `100dvh` describes a height that is no longer
     visible. window.visualViewport reports what the person can actually see;
     writing it into CSS variables lets the stylesheet size a conversation
     against that instead.

     `--vv-top` matters as much as `--vv-h`: without it the chat stays pinned
     to the top of the document while the visible area has scrolled down it. */
  function viewport() {
    var vv = window.visualViewport;
    if (!vv) return;               // dvh fallback in the CSS covers this

    var frame = null;
    function sync() {
      if (frame) return;
      frame = requestAnimationFrame(function () {
        frame = null;
        root.style.setProperty('--vv-h', vv.height + 'px');
        root.style.setProperty('--vv-top', vv.offsetTop + 'px');
        // How much is being covered — the keyboard, in practice. Used to drop
        // the home-indicator padding, which the keys are already covering.
        var covered = window.innerHeight - vv.height - vv.offsetTop;
        document.body.classList.toggle('kb-open', covered > 120);
      });
    }

    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    window.addEventListener('orientationchange', sync);
    sync();
  }

  /* ── The tab bar gets out of the way ──────────────────────────────────────
   *
   * Scroll down and the bottom tabs slide away; scroll up and they come
   * straight back. The pattern people know from X, and it is worth having for
   * the same reason: on a 667px phone the bar is 56px of permanent chrome —
   * nearly a tenth of the screen — spent on navigation you are not using while
   * you are reading.
   *
   * FOUR RULES, and each exists because breaking it makes the bar feel broken
   * rather than clever:
   *
   *   · A THRESHOLD before it moves. Reacting to every pixel means a thumb
   *     resting on the glass, or iOS momentum wobbling by 2px, flickers it in
   *     and out. Movement has to accumulate in one direction first, and a
   *     reversal resets the count — so a deliberate flick flips it and a
   *     twitch does not.
   *   · ALWAYS VISIBLE AT THE TOP. The top of a screen is where you arrive
   *     and where you decide where to go next.
   *   · ALWAYS VISIBLE AT THE BOTTOM. You have run out of page; there is
   *     nothing further to scroll for, and hiding navigation from someone who
   *     has reached the end of a screen leaves them at a dead end.
   *   · NEVER ON DESKTOP. Past 900px the same element is a persistent left
   *     rail, and a rail that slid away on scroll would just be a bug.
   *
   * It moves with `transform`, never `height` or `bottom`: a transform
   * composites on the GPU and moves nothing else on the page, so the content
   * underneath cannot reflow or jump while somebody is reading it. The bottom
   * padding on `.wrap` stays reserved either way — the gap the bar leaves
   * behind is deliberate, and the alternative is text sliding under a bar that
   * is about to come back.
   */
  /**
   * THE LENS UNDER THE CHOSEN TAB, the app's (src/components/TabBar.tsx): one
   * soft gold pill that slides from tab to tab when the choice changes. It
   * follows `aria-selected`, which both portals already set, so neither page
   * has to know it exists. It moves with `transform` and `width` only (the
   * spring is in portal.css), which the compositor runs at the screen's frame
   * rate. The first placement does not slide: it simply is there.
   */
  function tabLens(tabs) {
    if (!tabs || tabs.querySelector('.tab-lens')) return;
    var lens = document.createElement('span');
    lens.className = 'tab-lens';
    lens.setAttribute('aria-hidden', 'true');
    tabs.insertBefore(lens, tabs.firstChild);
    function place() {
      var on = tabs.querySelector('.tab[aria-selected="true"]');
      if (!on || on.hidden || !on.offsetWidth) { lens.classList.remove('is-on'); return; }
      lens.style.width = on.offsetWidth + 'px';
      lens.style.transform = 'translateX(' + on.offsetLeft + 'px)';
      lens.classList.add('is-on');
    }
    place();
    // Only once it has a place does it start to slide between places.
    requestAnimationFrame(function () { requestAnimationFrame(function () { lens.classList.add('is-ready'); }); });
    new MutationObserver(place).observe(tabs, { subtree: true, attributes: true, attributeFilter: ['aria-selected', 'hidden'] });
    window.addEventListener('resize', place);
  }

  function autoHideTabs() {
    var tabs = document.querySelector('.tabs');
    if (!tabs) return;
    // Both portals start the bar here, so the lens starts with it.
    tabLens(tabs);

    /** Consistent movement in one direction before the bar reacts, in px. */
    var THRESHOLD = 12;
    /** Treat this much of the top as "the top" — it survives a rubber-band. */
    var TOP_ZONE = 24;
    /** How close to the end counts as the end. */
    var END_ZONE = 8;
    /** Below this width the element is the bottom bar; above it, the rail. */
    var PHONE_MAX = 899;

    var lastY = window.scrollY || 0;
    var acc = 0;
    var hidden = false;
    var frame = null;

    function show() {
      if (!hidden) return;
      hidden = false;
      document.body.classList.remove('tabs-hidden');
    }
    function hide() {
      if (hidden) return;
      hidden = true;
      document.body.classList.add('tabs-hidden');
    }

    function measure() {
      frame = null;

      /* A conversation already hides the whole shell, and a rail is not a
         thing that slides. Both must leave the bar in its resting state rather
         than merely stop updating it — otherwise rotating a tablet from
         portrait to landscape strands a translated rail off the left edge.

         `map-home` stays in the guard although nothing sets it any more. It
         marked the account's old Home — a fixed map with a sheet pinned over
         it, no page under the bar to scroll away from — and Home is an
         ordinary scrolling feed now, so the class is never added. The check
         costs one classList read per frame and it is the difference between a
         cached copy of the old script degrading gracefully and it hiding the
         navigation on a screen that cannot scroll. */
      if (window.innerWidth > PHONE_MAX
          || document.body.classList.contains('chat-open')
          /* A focused screen has no bar to hide, and letting the scroll
             handler write `tabs-hidden` there leaves it set for the screen
             AFTER it. */
          || document.body.classList.contains('chrome-off')
          || document.body.classList.contains('map-home')) {
        acc = 0;
        show();
        return;
      }

      var max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      // iOS rubber-banding reports past both ends; clamping keeps the deltas
      // honest so a bounce does not read as a deliberate flick.
      var y = Math.min(Math.max(window.scrollY || 0, 0), max);
      var delta = y - lastY;
      lastY = y;

      // Nothing to scroll away from.
      if (max <= TOP_ZONE + END_ZONE) { acc = 0; show(); return; }
      if (y <= TOP_ZONE) { acc = 0; show(); return; }
      if (y >= max - END_ZONE) { acc = 0; show(); return; }

      // Accumulate in one direction; a change of direction starts again.
      if (delta > 0) acc = acc > 0 ? acc + delta : delta;
      else if (delta < 0) acc = acc < 0 ? acc + delta : delta;

      if (acc >= THRESHOLD) { acc = 0; hide(); }
      else if (acc <= -THRESHOLD) { acc = 0; show(); }
    }

    function onScroll() {
      if (frame) return;                        // one measure per frame, no more
      frame = requestAnimationFrame(measure);
    }

    // Passive: this never calls preventDefault, and saying so lets the browser
    // scroll without waiting to find out.
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    window.addEventListener('orientationchange', onScroll);

    // Changing screen resets it. A BACKSTOP, not the mechanism: today every
    // view change re-renders at the top, so the top-zone rule already shows
    // the bar and this cannot be observed doing anything. It earns its place
    // the day a screen restores its scroll position instead — arriving
    // somewhere with the navigation already hidden, from a scroll you did on
    // the previous screen, would be a small mystery every time.
    window.addEventListener('hashchange', function () {
      acc = 0;
      // Read where we ACTUALLY are rather than assuming zero: if a screen ever
      // does land mid-page, a hardcoded 0 makes the next scroll event look
      // like a hundreds-of-pixels flick and hides the bar instantly.
      lastY = Math.max(0, window.scrollY || 0);
      show();
    });

    measure();
  }

  /**
   * Two separate facts, because they drive different things.
   *
   *   inChat   — EBUCHAT is the view, list or conversation. On a desktop this
   *              widens the page: the rest of the portal is a 620px reading
   *              column, which is right for a settings screen and absurd for
   *              two panes side by side — it wraps messages after a few words.
   *   inThread — a conversation is actually open. On a phone that one takes
   *              the whole screen: no top bar, no tab bar.
   */
  function chatMode(inChat, inThread) {
    document.body.classList.toggle('chat-view', !!inChat);
    document.body.classList.toggle('chat-open', !!inThread);
    if (!inThread) document.body.classList.remove('kb-open');
    // Leaving a conversation puts the tab bar back on screen. Without this you
    // would return from a chat to a screen whose navigation is still hidden
    // from a scroll you did before you opened it.
    if (!inThread) document.body.classList.remove('tabs-hidden');
  }

  /* ── Small pieces a conversation is drawn from ────────────────────────── */

  function initialsOf(name) {
    return String(name || '').trim().split(/\s+/).slice(0, 2)
      .map(function (p) { return (p[0] || '').toUpperCase(); }).join('') || '?';
  }

  /**
   * An avatar. The photo sits OVER the initials rather than replacing them, so
   * a broken or slow image degrades to initials instead of an empty circle.
   * Pair with bindAvatars() to drop the img when it fails to load.
   */
  function avatar(name, photoUrl, opts) {
    var o = opts || {};
    return '<span class="chat-avatar' + (o.small ? ' chat-avatar-sm' : '') + '">' +
      esc(initialsOf(name)) +
      (photoUrl ? '<img class="chat-photo" src="' + esc(photoUrl) + '" alt="" />' : '') +
    '</span>';
  }

  /**
   * A photo that 404s must show initials, not a broken-image glyph. `error`
   * does not bubble, so this is bound per image rather than delegated — and
   * inline onerror is not an option under the site's CSP.
   */
  function bindAvatars(scope) {
    (scope || document).querySelectorAll('img.chat-photo').forEach(function (im) {
      im.addEventListener('error', function () { im.remove(); });
    });
  }

  function dayKeyOf(iso) {
    try { return new Date(iso).toDateString(); } catch (e) { return ''; }
  }

  /** "Today", "Yesterday", or a date — the three answers anyone wants. */
  function dayLabelOf(iso) {
    try {
      var d = new Date(iso), now = new Date();
      var y = new Date(now.getTime() - 86400000);
      if (d.toDateString() === now.toDateString()) return 'Today';
      if (d.toDateString() === y.toDateString()) return 'Yesterday';
      var opts = { day: 'numeric', month: 'long' };
      if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
      return d.toLocaleDateString('en-NG', opts);
    } catch (e) { return ''; }
  }

  function clockOf(iso) {
    try {
      return new Date(iso).toLocaleTimeString('en-NG',
        { hour: '2-digit', minute: '2-digit', hour12: false });
    } catch (e) { return ''; }
  }

  /** "09:14" today, "Yesterday", "Mon", or a date. What a chat list shows. */
  function shortWhen(iso) {
    try {
      var d = new Date(iso), now = new Date();
      if (d.toDateString() === now.toDateString()) return clockOf(iso);
      var y = new Date(now.getTime() - 86400000);
      if (d.toDateString() === y.toDateString()) return 'Yesterday';
      if (now.getTime() - d.getTime() < 7 * 86400000) {
        return d.toLocaleDateString('en-NG', { weekday: 'short' });
      }
      return d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short' });
    } catch (e) { return ''; }
  }

  /**
   * The messages themselves, grouped into days and runs.
   * `mineIs` is which `from` value belongs to whoever is looking.
   */
  function messages(list, mineIs) {
    var lastDay = '';
    var lastFrom = '';
    return (list || []).map(function (m) {
      var h = '';
      var day = dayKeyOf(m.createdAt);
      if (day !== lastDay) {
        h += '<div class="chat-day"><span>' + esc(dayLabelOf(m.createdAt)) + '</span></div>';
        lastDay = day;
        lastFrom = '';
      }
      var mine = m.from === mineIs;
      // A run from one side sits tighter, so it reads as one turn rather than
      // a stack of identical cards.
      /* A PHOTO fills its bubble; the caption, if any, sits under it. The
         thumb is drawn (640px, WebP where taken) and the full size opens on
         a tap. The ratio is held so the thread does not jump as it loads. */
      var im = m.image;
      var ratio = im && im.width && im.height ? Math.max(0.75, Math.min(1.6, im.width / im.height)) : 4 / 3;
      h += '<div class="msg' + (mine ? ' msg-mine' : '') + (im ? ' msg-has-photo' : '') +
        (m.from === lastFrom ? ' msg-run' : '') + '">' +
        (im ? '<button type="button" class="msg-photo" data-photo-full="' + esc(im.url) + '" ' +
            'aria-label="' + (mine ? 'Your photo. Open it' : 'Photo. Open it') + '">' +
            '<img src="' + esc(im.thumb || im.url) + '" alt="" loading="lazy" style="aspect-ratio:' + ratio.toFixed(3) + '" />' +
          '</button>' : '') +
        (m.body ? '<div class="msg-body">' + esc(m.body) + '</div>' : '') +
        '<div class="msg-meta">' + esc(clockOf(m.createdAt)) + '</div>' +
      '</div>';
      lastFrom = m.from;
      return h;
    }).join('');
  }

  /**
   * The EBUCHAT shell: a list, and either a conversation or an explanation of
   * why there isn't one.
   *
   * Both panes are always in the markup and CSS decides what is on screen — a
   * phone shows one, a desktop shows both. Asking JS which layout we are in
   * would mean a resize across the breakpoint renders the wrong thing until
   * something happens to re-render, and a phone turned to landscape is exactly
   * that resize.
   */
  function chatShell(o) {
    return '<div class="chat-pane' + (o.thread ? ' has-thread' : '') + '">' +
      '<aside class="chat-side">' +
        '<div class="chat-side-head">' +
          '<div class="chat-side-title">EBUCHAT</div>' +
          '<div class="chat-side-sub">' + esc(o.sideSub || 'Your conversations, in one place') + '</div>' +
        '</div>' +
        o.list +
      '</aside>' +
      /* THE GRIP. Desktop only (hidden by CSS below the two-pane breakpoint) —
         a phone shows one pane at a time and has nothing to divide. It is a
         real control rather than decoration: `separator` with an aria-valuenow
         so a keyboard can move it too, because a mouse-only resize is a resize
         half the people reading this cannot do. */
      '<div class="chat-grip" role="separator" aria-orientation="vertical" tabindex="0" ' +
        'aria-label="Resize the conversation list"></div>' +
      (o.thread || '<div class="chat-blank">' +
        '<div class="empty-circle">' + (o.blankIcon || '') + '</div>' +
        '<div class="chat-blank-title">' + esc(o.blankTitle || 'Pick a conversation') + '</div>' +
        '<p class="chat-blank-text">' + esc(o.blankText || '') + '</p>' +
      '</div>') +
    '</div>';
  }

  /* ── The gold tick ────────────────────────────────────────────────────────
     Marks EBUTECH and nothing else: the Assistant, EBUTECH Support and a team
     member's replies. The same 24-point seal as the app's VerifiedTick
     (src/components/swiss.tsx), gold fill with the ink check on it. */
  var SEAL = (function () {
    var pts = [];
    for (var i = 0; i < 24; i += 1) {
      var a = (Math.PI * 2 * i) / 24 - Math.PI / 2;
      var r = i % 2 === 0 ? 11 : 9.4;
      pts.push((12 + r * Math.cos(a)).toFixed(2) + ' ' + (12 + r * Math.sin(a)).toFixed(2));
    }
    return 'M' + pts.join(' L') + ' Z';
  })();
  function tick(cls) {
    return '<svg class="vtick' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" role="img" ' +
      'aria-label="Verified by EBUTECH"><path class="vtick-seal" d="' + SEAL + '"/>' +
      '<path class="vtick-check" d="M7.6 12.3l2.9 2.9 5.9-6.2"/></svg>';
  }

  // Small inline glyphs the two pages' sprites do not both carry.
  var GLYPH = {
    spark: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M10 3l1.6 4.9L16.5 9.5l-4.9 1.6L10 16l-1.6-4.9L3.5 9.5l4.9-1.6zM18 13l.9 2.6 2.6.9-2.6.9L18 20l-.9-2.6-2.6-.9 2.6-.9z"/></svg>',
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M12 5v14M5 12h14"/></svg>',
    photo: '<svg viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l5-5 4 4 3-3 4 4"/></g></svg>',
    search: '<svg viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></g></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M6 6l12 12M18 6 6 18"/></svg>',
    camera: '<svg viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M4 8h3l1.6-2.2h6.8L17 8h3v11H4z"/><circle cx="12" cy="13.2" r="3.4"/></g></svg>',
  };

  /* ── The EBUCHAT inbox ────────────────────────────────────────────────────
     A messenger's list (the owner's 2026 redesign, the same as the app's
     src/components/ChatInbox.tsx): search, three filters with their counts,
     the EBUTECH Assistant pinned at the top with the gold tick, then the
     threads under Today and Earlier. No lines between rows.

     o = { conversations, side: 'client'|'worker', openId, query, filter,
           pin: { id, preview, when, unread } | null,
           errorHtml: what to say when the list failed to load }

     SEARCH IS NOT A DIRECTORY: it filters threads that already exist, so it
     cannot be used to find who works for EBUTECH or to take a job off the
     platform. */
  var PIN_WORDS = 'ebutech assistant support help customer care team';

  function inboxHaystack(c) {
    var cp = c.counterpart || {};
    return [cp.name, cp.profession, c.service, c.category, c.code]
      .filter(Boolean).join(' ').toLowerCase();
  }

  function inbox(o) {
    var list = o.conversations || [];
    var side = o.side;
    var filter = o.filter || 'all';
    var q = String(o.query || '').trim().toLowerCase();
    var counts = {
      all: list.length,
      unread: list.filter(function (c) { return c.unread > 0; }).length,
      open: list.filter(function (c) { return c.canSend; }).length,
    };

    var h = '<div class="chat-list">' +
      '<div class="chat-search">' +
        '<span class="chat-search-ic">' + GLYPH.search + '</span>' +
        '<input class="chat-search-in" id="chatQ" type="search" placeholder="Search conversations" ' +
          'aria-label="Search your conversations" value="' + esc(o.query || '') + '" />' +
        (q ? '<button class="chat-search-x" data-chat-clear aria-label="Clear search">' + GLYPH.close + '</button>' : '') +
      '</div>' +
      '<div class="chat-chips" role="group" aria-label="Show">' +
        ['all', 'unread', 'open'].map(function (k) {
          var label = k === 'all' ? 'All' : k === 'unread' ? 'Unread' : 'Open';
          return '<button class="chat-chip' + (filter === k ? ' is-on' : '') + '" data-chat-filter="' + k + '" ' +
            'aria-pressed="' + (filter === k) + '">' + label + ' <b>' + counts[k] + '</b></button>';
        }).join('') +
      '</div>';

    if (o.pin && filter === 'all' && (!q || PIN_WORDS.indexOf(q) !== -1)) {
      var p = o.pin;
      var pu = p.unread || 0;
      h += '<button class="chat-row chat-pin' + (pu ? ' is-unread' : '') + '" data-chat-pin="' + esc(p.id) + '" ' +
          'aria-label="EBUTECH Assistant, verified by EBUTECH' + (pu ? ', ' + pu + ' unread' : '') + '">' +
        '<span class="chat-avatar chat-avatar-pin">' + GLYPH.spark + '</span>' +
        '<span class="chat-main">' +
          '<span class="chat-top"><span class="chat-name">EBUTECH Assistant</span>' + tick() +
            (p.when ? '<span class="chat-when">' + esc(shortWhen(p.when)) + '</span>' : '') + '</span>' +
          // The name, the tick and one line: nothing else (the owner's call).
          '<span class="chat-bottom"><span class="chat-preview">' +
            '<span class="chat-preview-t">' + esc(p.preview || 'Ask anything') + '</span></span>' +
            (pu ? '<span class="chat-badge">' + (pu > 9 ? '9+' : pu) + '</span>' : '') +
          '</span>' +
        '</span>' +
      '</button>';
    }

    var shown = list.filter(function (c) {
      if (q && inboxHaystack(c).indexOf(q) === -1) return false;
      return filter === 'unread' ? c.unread > 0 : filter === 'open' ? c.canSend : true;
    });
    var today = new Date().toDateString();
    var isToday = function (c) {
      try { return new Date((c.lastMessage && c.lastMessage.createdAt) || c.updatedAt).toDateString() === today; }
      catch (e) { return false; }
    };
    var now = shown.filter(isToday);
    var before = shown.filter(function (c) { return !isToday(c); });

    var row = function (c) {
      var last = c.lastMessage;
      var mine = last && last.from === side;
      var unread = c.unread > 0;
      var cp = c.counterpart || {};
      var who = cp.name || (side === 'client' ? 'Your professional' : 'Your client');
      var said = last ? (last.body || (last.photo ? 'Photo' : '')) : 'No messages yet';
      return '<button class="chat-row' + (c.id === o.openId ? ' is-open' : '') + (unread ? ' is-unread' : '') +
          '" data-chat="' + esc(c.id) + '">' +
        avatar(who, cp.photoUrl) +
        '<span class="chat-main">' +
          '<span class="chat-top"><span class="chat-name">' + esc(who) + '</span>' +
            (last ? '<span class="chat-when">' + esc(shortWhen(last.createdAt)) + '</span>' : '') + '</span>' +
          /* Who they are to you: the professional's profession, or for a
             worker the service booked. NO booking code (the owner's call); the
             code is still searched. Gold while the thread is open. */
          '<span class="chat-service' + (c.canSend ? ' is-live' : '') + '">' +
            esc((side === 'client' && cp.profession) || c.service || '') + '</span>' +
          '<span class="chat-bottom"><span class="chat-preview">' +
            (last && last.photo ? GLYPH.photo : '') +
            '<span class="chat-preview-t">' + esc((mine ? 'You: ' : '') + said) + '</span></span>' +
            (!c.canSend ? '<span class="chat-closed">Closed</span>'
              : unread ? '<span class="chat-badge">' + (c.unread > 9 ? '9+' : c.unread) + '</span>' : '') +
          '</span>' +
        '</span>' +
      '</button>';
    };
    if (now.length) h += '<div class="chat-sec">Today</div>' + now.map(row).join('');
    if (before.length) h += '<div class="chat-sec">' + (now.length ? 'Earlier' : 'Recent') + '</div>' + before.map(row).join('');

    if (!shown.length && !list.length && o.errorHtml) return h + o.errorHtml + '</div>';
    if (!shown.length) {
      var title, text;
      if (!list.length) {
        title = 'No conversations yet';
        text = side === 'client'
          ? 'Once a professional is assigned to a booking, you can message them here.'
          : 'When you are assigned a job, you can message the client here.';
      } else if (q) {
        title = 'Nothing matches “' + String(o.query).trim() + '”';
        text = 'Search by name, service or booking code.';
      } else if (filter === 'unread') {
        title = 'All read'; text = 'You are up to date.';
      } else {
        title = 'No open conversations'; text = 'A conversation closes four hours after the job is done.';
      }
      h += '<div class="empty chat-empty"><div class="empty-title">' + esc(title) + '</div>' +
        '<p class="empty-text">' + esc(text) + '</p></div>';
    }
    return h + '</div>';
  }

  /* ── The composer, with a photo ───────────────────────────────────────────
     A + for a photo, the field, and Send. A picked photo waits above it with
     an x, so a caption can be typed first. o = { sending, photoUrl } */
  function composerHtml(o) {
    var x = o || {};
    return (x.photoUrl
      ? '<div class="chat-pending"><img src="' + esc(x.photoUrl) + '" alt="" />' +
          '<span class="chat-pending-b"><b>Photo ready</b><span>Add a caption, or send it as it is.</span></span>' +
          '<button type="button" class="chat-pending-x" data-photo-clear aria-label="Remove the photo">' + GLYPH.close + '</button>' +
        '</div>'
      : '') +
      '<form class="chat-composer" id="chatForm">' +
        '<label class="chat-attach" aria-label="Send a photo" title="Send a photo">' + GLYPH.plus +
          '<input class="chat-file" id="chatFile" type="file" accept="image/*" />' +
        '</label>' +
        '<textarea class="chat-input" id="chatBox" rows="1" maxlength="2000" placeholder="Message" aria-label="Message"></textarea>' +
        '<button class="chat-send" type="submit" aria-label="Send"' + (x.sending ? ' disabled' : '') + '>' +
          '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.2" ' +
          'stroke-linecap="round" stroke-linejoin="round" d="M12 19V5M6 11l6-6 6 6"/></svg></button>' +
      '</form>';
  }

  /* ── A photo made SMALLER before it is sent ───────────────────────────────
     1280px on the long edge and JPEG at 70%, the same numbers as the app
     (src/chatPhoto.ts) and the server's own limit (middleware/chatPhoto.js),
     so nothing is thrown away twice. A 4MB phone photo leaves as 150 to
     350KB. A picture the browser cannot open (some HEIC) goes as it is and the
     server reduces it instead. Resolves a Blob. */
  function shrinkPhoto(file) {
    return new Promise(function (resolve) {
      if (!file || !/^image\//.test(file.type || '') || !window.URL || !URL.createObjectURL) { resolve(file); return; }
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        try {
          var w = img.naturalWidth, h = img.naturalHeight;
          var s = Math.min(1, 1280 / Math.max(w, h));
          var c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(w * s)); c.height = Math.max(1, Math.round(h * s));
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          URL.revokeObjectURL(url);
          c.toBlob(function (b) { resolve(b && b.size < file.size ? b : file); }, 'image/jpeg', 0.7);
        } catch (e) { URL.revokeObjectURL(url); resolve(file); }
      };
      img.onerror = function () { URL.revokeObjectURL(url); resolve(file); };
      img.src = url;
    });
  }

  /* ── A photo full screen ──────────────────────────────────────────────────
     Black behind it on both themes and an x. Delegated once, so every thread
     on either page opens the same way; Escape closes it. */
  function openPhoto(url) {
    var v = document.createElement('div');
    v.className = 'photo-view';
    v.setAttribute('role', 'dialog');
    v.setAttribute('aria-label', 'Photo');
    v.innerHTML = '<img src="' + esc(url) + '" alt="Photo" />' +
      '<button class="photo-view-x" aria-label="Close the photo">' + GLYPH.close + '</button>';
    var close = function () { v.remove(); document.removeEventListener('keydown', onKey); };
    var onKey = function (e) { if (e.key === 'Escape') close(); };
    v.addEventListener('click', function (e) { if (e.target === v || e.target.closest('.photo-view-x')) close(); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(v);
    var x = v.querySelector('.photo-view-x');
    if (x) x.focus();
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-photo-full]');
    if (b) { e.preventDefault(); openPhoto(b.getAttribute('data-photo-full')); }
  });

  /* ══ THE PROFILE ═════════════════════════════════════════════════════════
     The same profile as the app's (src/components/ProfilePhoto.tsx), for the
     customer account and the worker portal alike: a cover, the face large and
     centred over its edge, the name with its seal, then the figures. Tap the
     face and it grows out of its circle into the photo; change it from the
     camera badge or from the viewer.

     THE PHOTO IS MADE SMALL BEFORE IT LEAVES. A phone photo is 3 to 12MB; the
     server refuses anything over 5MB and keeps 640px of what it does take.
     So the browser crops it to a centred square (a profile photo is drawn in
     a circle everywhere) and re-encodes it as a 640px JPEG at 60%: tens of
     KB, seconds on a weak signal, and the same picture the server keeps. A
     JPEG every time, so an iPhone's HEIC (which Safari hands over as one it
     can decode) never reaches a server that would refuse it. */
  var AVATAR_EDGE = 640;
  function shrinkAvatar(file) {
    return new Promise(function (resolve) {
      if (!file || !window.URL || !URL.createObjectURL) { resolve(null); return; }
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        try {
          var w = img.naturalWidth, h = img.naturalHeight;
          var side = Math.min(w, h);
          var out = Math.min(AVATAR_EDGE, side);
          var c = document.createElement('canvas');
          c.width = out; c.height = out;
          c.getContext('2d').drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, out, out);
          URL.revokeObjectURL(url);
          c.toBlob(function (b) { resolve(b || null); }, 'image/jpeg', 0.6);
        } catch (e) { URL.revokeObjectURL(url); resolve(null); }
      };
      // A format this browser cannot open (HEIC on a desktop): said, not sent.
      img.onerror = function () { URL.revokeObjectURL(url); resolve(null); };
      img.src = url;
    });
  }

  /* Sends one photo, with progress. XHR rather than fetch for the progress
     event, which is what fills the ring round the face while it goes up. The
     error is always a sentence: a dropped connection says so, and a server
     answer that is not JSON (a proxy's error page) never surfaces as a JSON
     parse error, which is what the worker portal used to show. */
  function sendPhoto(o) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      var fd = new FormData();
      fd.append('photo', o.blob, 'photo.jpg');
      xhr.open('POST', o.url);
      xhr.withCredentials = true;
      Object.keys(o.headers || {}).forEach(function (k) { xhr.setRequestHeader(k, o.headers[k]); });
      xhr.timeout = 60000;
      if (o.onProgress && xhr.upload) {
        xhr.upload.onprogress = function (e) {
          if (e.lengthComputable && e.total) o.onProgress(Math.min(1, e.loaded / e.total));
        };
      }
      xhr.onload = function () {
        var d = null;
        try { d = xhr.responseText ? JSON.parse(xhr.responseText) : null; } catch (e) { d = null; }
        if (xhr.status >= 200 && xhr.status < 300) { resolve(d || {}); return; }
        var err = new Error((d && d.message) || 'Could not update your photo. Please try again.');
        err.status = xhr.status;
        reject(err);
      };
      xhr.onerror = function () { reject(networkError(false)); };
      xhr.ontimeout = function () { reject(networkError(true)); };
      xhr.send(fd);
    });
  }

  /**
   * The header. `o`:
   *   name, sub, credential   the lines under the face
   *   thumb, full             the photo at both sizes (NEW-49); either may be null
   *   preview                 the chosen file, shown while it uploads
   *   progress                0..1 while sending, null otherwise
   *   verified, verifiedLabel, verifiedNote
   *   editable                the camera badge (and "Change photo" in the viewer)
   *   figures                 [{ v, l, small }]
   *   extra                   HTML under the lines (a verify chip, skills)
   */
  /* The face alone: the circle, the ring while sending, the camera badge.
     Its own function so the details form draws the same face as the
     profile above it. */
  function profileFace(o) {
    var shown = o.preview || o.thumb;
    var big = o.preview || o.full || o.thumb;
    var sending = o.progress !== null && o.progress !== undefined;
    var ring = '';
    if (sending) {
      var p = Math.max(0.04, Math.min(1, o.progress || 0));
      var C = 2 * Math.PI * 54;
      ring = '<svg class="ph-ring" viewBox="0 0 112 112" aria-hidden="true">' +
        '<circle cx="56" cy="56" r="54" stroke-dasharray="' + C.toFixed(1) + '" ' +
        'stroke-dashoffset="' + (C * (1 - p)).toFixed(1) + '"/></svg>';
    }
    var face = shown
      ? '<img src="' + esc(shown) + '" alt="" />'
      : '<span class="ph-initials">' + esc(initialsOf(o.name)) + '</span>';
    return '<div class="ph-face-wrap">' +
        '<button class="ph-face' + (sending ? ' is-sending' : '') + '" type="button" ' +
          (big
            ? 'data-photo-view="' + esc(big) + '" data-photo-thumb="' + esc(shown || '') + '" ' +
              'data-photo-title="' + esc(o.name || '') + '"' + (o.verified ? ' data-photo-verified="' + esc(o.verifiedLabel || '') + '"' : '') +
              (o.editable ? ' data-photo-editable' : '') + ' aria-label="Open profile photo"'
            : (o.editable ? 'data-photo-change aria-label="Add a profile photo"' : 'aria-label="No profile photo"')) + '>' +
          face + ring +
        '</button>' +
        (o.editable
          ? '<button class="ph-cam" id="photoBtn" type="button" aria-label="Change your profile photo"' +
              (sending ? ' disabled' : '') + '><span>' + GLYPH.camera + '</span></button>'
          : '') +
      '</div>';
  }

  function profileHero(o) {
    var seal = o.verified
      ? '<button class="ph-seal" type="button" data-seal-note="' + esc(o.verifiedNote || '') + '" ' +
          'aria-label="' + esc(o.verifiedLabel || 'Verified') + '">' +
          tick().replace('aria-label="Verified by EBUTECH"', 'aria-label="' + esc(o.verifiedLabel || 'Verified') + '"') +
        '</button>'
      : '';
    return '<section class="ph">' +
      '<div class="ph-cover" aria-hidden="true"></div>' +
      profileFace(o) +
      '<div class="ph-name' + (String(o.name || '').length > 20 ? ' is-long' : '') + '"><span>' + esc(o.name || '') + '</span>' + seal + '</div>' +
      (o.sub ? '<div class="ph-sub">' + esc(o.sub) + '</div>' : '') +
      (o.credential ? '<div class="ph-cred">' + esc(o.credential) + '</div>' : '') +
      (o.extra || '') +
      ((o.figures || []).length
        ? '<div class="ph-figs">' + o.figures.map(function (f) {
            return '<div class="ph-fig' + (f.small ? ' is-wide' : '') + '">' +
              '<b class="' + (f.small ? 'is-sm' : '') + '">' + esc(f.v) + '</b>' +
              '<span>' + esc(f.l) + '</span></div>';
          }).join('') + '</div>'
        : '') +
    '</section>';
  }

  /* The motion scale, read from the stylesheet so the viewer moves on the
     same numbers as everything else (and at once under reduced motion). */
  function motionMs(step, fallback) {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return 1;
    var v = getComputedStyle(document.documentElement).getPropertyValue('--motion-' + step);
    var n = parseFloat(v);
    return isFinite(n) && n > 0 ? n : fallback;
  }

  /* THE VIEWER. The photo grows out of the circle it was in: the frame is
     laid out where it ends, then animated FROM the circle's box (position,
     scale, and a 50% corner that squares off), so the whole move is one
     compositor transform. Tap round it, press Escape, the x, or drag it away
     on a phone, and it shrinks back into the circle. */
  function openProfilePhoto(from) {
    var src = from.getAttribute('data-photo-view');
    var thumb = from.getAttribute('data-photo-thumb') || '';
    var title = from.getAttribute('data-photo-title') || '';
    var verified = from.getAttribute('data-photo-verified');
    var editable = from.hasAttribute('data-photo-editable');

    var v = document.createElement('div');
    v.className = 'pv';
    v.setAttribute('role', 'dialog');
    v.setAttribute('aria-modal', 'true');
    v.setAttribute('aria-label', title ? title + ', profile photo' : 'Profile photo');
    v.innerHTML =
      '<div class="pv-ground"></div>' +
      '<div class="pv-top">' +
        '<div class="pv-title"><span>' + esc(title) + '</span>' + (verified ? tick() : '') + '</div>' +
        '<button class="pv-x" type="button" aria-label="Close photo">' + GLYPH.close + '</button>' +
      '</div>' +
      '<div class="pv-frame">' +
        (thumb ? '<img class="pv-thumb" src="' + esc(thumb) + '" alt="" />' : '') +
        '<img class="pv-img" src="' + esc(src) + '" alt="' + esc(title ? title + '’s profile photo' : 'Profile photo') + '" />' +
      '</div>' +
      (editable
        ? '<div class="pv-foot"><button class="btn btn-quiet pv-change" type="button">' +
            GLYPH.camera + '<span>Change photo</span></button></div>'
        : '');
    document.body.appendChild(v);

    var frame = v.querySelector('.pv-frame');
    var ground = v.querySelector('.pv-ground');
    var chrome = [v.querySelector('.pv-top'), v.querySelector('.pv-foot')].filter(Boolean);
    var endRadius = getComputedStyle(frame).borderTopLeftRadius;

    function startTransform() {
      var a = from.getBoundingClientRect();
      var b = frame.getBoundingClientRect();
      if (!a.width || !b.width) return 'none';
      var dx = (a.left + a.width / 2) - (b.left + b.width / 2);
      var dy = (a.top + a.height / 2) - (b.top + b.height / 2);
      return 'translate(' + dx + 'px,' + dy + 'px) scale(' + (a.width / b.width) + ')';
    }
    var animate = !!frame.animate;
    var IN = motionMs('surface', 260);
    var OUT = motionMs('control', 180);
    if (animate) {
      frame.animate([
        { transform: startTransform(), borderRadius: '50%' },
        { transform: 'none', borderRadius: endRadius },
      ], { duration: IN, easing: 'cubic-bezier(.2,.8,.2,1)' });
      ground.animate([{ opacity: 0 }, { opacity: 1 }], { duration: IN, easing: 'ease-out' });
      chrome.forEach(function (c) {
        c.animate([{ opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1 }], { duration: IN });
      });
    }

    var closing = false;
    function close() {
      if (closing) return;
      closing = true;
      document.removeEventListener('keydown', onKey);
      if (!animate) { v.remove(); from.focus(); return; }
      var current = frame.style.transform || 'none';
      frame.animate([
        { transform: current, borderRadius: endRadius },
        { transform: startTransform(), borderRadius: '50%' },
      ], { duration: OUT, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' });
      chrome.forEach(function (c) { c.style.opacity = '0'; });
      ground.animate([{ opacity: 1 }, { opacity: 0 }], { duration: OUT, fill: 'forwards' })
        .onfinish = function () { v.remove(); from.focus(); };
    }
    function onKey(e) { if (e.key === 'Escape') close(); }
    document.addEventListener('keydown', onKey);

    v.addEventListener('click', function (e) {
      if (e.target.closest('.pv-change')) {
        close();
        var cam = document.getElementById('photoBtn');
        if (cam) cam.click();
        return;
      }
      if (e.target.closest('.pv-x') || !e.target.closest('.pv-frame, .pv-top, .pv-foot')) close();
    });

    /* Drag it away, as in Photos: a short drag springs back. */
    var y0 = null;
    frame.addEventListener('pointerdown', function (e) { y0 = e.clientY; frame.setPointerCapture(e.pointerId); });
    frame.addEventListener('pointermove', function (e) {
      if (y0 === null) return;
      var dy = e.clientY - y0;
      frame.style.transform = 'translateY(' + dy + 'px)';
      ground.style.opacity = String(Math.max(0.35, 1 - Math.abs(dy) / 320));
    });
    function release(e) {
      if (y0 === null) return;
      var dy = e.clientY - y0;
      y0 = null;
      if (Math.abs(dy) > 100) { close(); return; }
      frame.style.transform = '';
      ground.style.opacity = '';
    }
    frame.addEventListener('pointerup', release);
    frame.addEventListener('pointercancel', release);

    var x = v.querySelector('.pv-x');
    if (x) x.focus();
  }

  document.addEventListener('click', function (e) {
    if (!e.target.closest) return;
    var face = e.target.closest('[data-photo-view]');
    if (face) { e.preventDefault(); openProfilePhoto(face); return; }
    var add = e.target.closest('[data-photo-change]');
    if (add) {
      e.preventDefault();
      var cam = document.getElementById('photoBtn');
      if (cam) cam.click();
      return;
    }
    // The seal says what it means, in words, when it is tapped.
    var seal = e.target.closest('[data-seal-note]');
    if (seal && seal.getAttribute('data-seal-note')) {
      e.preventDefault();
      var note = seal.querySelector('.ph-seal-note');
      if (note) { note.remove(); return; }
      var n = document.createElement('span');
      n.className = 'ph-seal-note';
      n.setAttribute('role', 'status');
      n.textContent = seal.getAttribute('data-seal-note');
      seal.appendChild(n);
      setTimeout(function () { if (n.parentNode) n.remove(); }, 4000);
    }
  });

  /**
   * Pin the thread to the newest message.
   *
   * Twice, across two frames. Called straight after a render the element has
   * been written but not laid out, so scrollHeight is still the old value and
   * the newest message ends up half-hidden behind the composer — which is
   * exactly the message you opened the conversation to read.
   */
  function scrollToEnd() {
    var pin = function () {
      var body = document.getElementById('chatBody');
      if (body) body.scrollTop = body.scrollHeight;
    };
    pin();
    requestAnimationFrame(function () { requestAnimationFrame(pin); });
  }

  /**
   * Composer behaviour: grow with the message, send on Enter where there is a
   * real keyboard, and never on a touch keyboard — there, Enter is how people
   * write a second line, and hijacking it sends half-finished messages.
   */
  function composer(form, onSend) {
    var box = form.querySelector('.chat-input');
    if (!box) return;

    autogrow(box);
    box.addEventListener('input', function () { autogrow(box); });

    box.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.shiftKey) return;
      if (window.matchMedia && !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
      e.preventDefault();
      onSend();
    });

    // Opening the keyboard changes what is visible; the newest message should
    // stay the thing you are looking at.
    box.addEventListener('focus', function () { setTimeout(scrollToEnd, 250); });
  }

  function autogrow(box) {
    box.style.height = 'auto';
    box.style.height = Math.min(box.scrollHeight, 140) + 'px';
  }

  /* ── When a job thread stops accepting messages ──────────────────────────
     A job thread exists to get one job done. Four hours after the work is
     completed it becomes a record — see OPEN_AFTER_COMPLETION_MS in
     controllers/jobMessageController.js, which is where the rule actually
     lives. THE SERVER DECIDES; this only phrases what it decided, so a client
     is told before the composer goes rather than by finding it gone. */

  /** "closes at 14:20", "closes tomorrow at 09:05", or '' when nothing is
   *  scheduled — a live job has no closing time. */
  function closesLine(closesAt) {
    if (!closesAt) return '';
    var at = new Date(closesAt);
    if (isNaN(at.getTime())) return '';
    var mins = Math.round((at.getTime() - Date.now()) / 60000);
    if (mins <= 0) return '';
    if (mins < 60) return 'This conversation closes in ' + mins + ' minute' + (mins === 1 ? '' : 's') + '.';
    var sameDay = at.toDateString() === new Date().toDateString();
    return 'This conversation closes ' + (sameDay ? 'at ' : 'tomorrow at ')
      + clockOf(closesAt) + '.';
  }

  /** Why a thread is read-only. `stage` distinguishes a job that was closed
   *  or cancelled from one that simply finished four hours ago. */
  function closedReason(stage) {
    if (stage === 'cancelled') return 'This booking was cancelled. The conversation is kept as a record.';
    if (stage === 'closed') return 'This job is closed. The conversation is kept as a record.';
    return 'This conversation closed four hours after the job was completed. '
      + 'It is kept as a record. Contact EBUTECH if you still need something.';
  }

  /* ── The EBUCHAT splitter ─────────────────────────────────────────────────
   *
   * DELEGATED AND IDEMPOTENT. Both portals re-render #view wholesale on every
   * poll, so the grip element is destroyed and rebuilt constantly — a listener
   * bound to it would die with the first refresh. These are bound once, to the
   * document, and find the grip at the moment of the gesture.
   *
   * The width lives in a CSS custom property on the pane and in localStorage.
   * Not in a JS variable: the pane is re-rendered from scratch, so anything
   * held in memory would have to be re-applied after every render by whoever
   * remembered to. A property read from storage on first paint is applied by
   * the stylesheet itself.
   */
  var GRIP_KEY = 'ebutech_chat_side_w';
  var GRIP_MIN = 220;
  var GRIP_MAX = 560;

  function clampGrip(px) { return Math.max(GRIP_MIN, Math.min(GRIP_MAX, Math.round(px))); }

  function applyGrip(px) {
    document.documentElement.style.setProperty('--chat-side-w', clampGrip(px) + 'px');
    try { localStorage.setItem(GRIP_KEY, String(clampGrip(px))); } catch (e) { /* private mode */ }
  }

  function restoreGrip() {
    try {
      var v = parseInt(localStorage.getItem(GRIP_KEY), 10);
      if (v) document.documentElement.style.setProperty('--chat-side-w', clampGrip(v) + 'px');
    } catch (e) { /* nothing stored, or storage is blocked — the default holds */ }
  }

  function initChatGrip() {
    restoreGrip();

    var dragging = false;
    var pane = null;

    document.addEventListener('pointerdown', function (e) {
      var grip = e.target.closest && e.target.closest('.chat-grip');
      if (!grip) return;
      pane = grip.closest('.chat-pane');
      if (!pane) return;
      dragging = true;
      // Capture, so a fast drag that leaves the 6px grip keeps sending moves.
      grip.setPointerCapture && grip.setPointerCapture(e.pointerId);
      document.body.classList.add('is-resizing');
      e.preventDefault();
    });

    document.addEventListener('pointermove', function (e) {
      if (!dragging || !pane) return;
      applyGrip(e.clientX - pane.getBoundingClientRect().left);
    });

    var stop = function () {
      if (!dragging) return;
      dragging = false;
      pane = null;
      document.body.classList.remove('is-resizing');
    };
    document.addEventListener('pointerup', stop);
    document.addEventListener('pointercancel', stop);

    /* KEYBOARD TOO. A splitter that only answers to a mouse is a splitter half
       the people reading this cannot move. */
    document.addEventListener('keydown', function (e) {
      var grip = e.target.closest && e.target.closest('.chat-grip');
      if (!grip) return;
      var p = grip.closest('.chat-pane');
      if (!p) return;
      var side = p.querySelector('.chat-side');
      if (!side) return;
      var w = side.getBoundingClientRect().width;
      if (e.key === 'ArrowLeft') { applyGrip(w - 24); e.preventDefault(); }
      if (e.key === 'ArrowRight') { applyGrip(w + 24); e.preventDefault(); }
      // Home/End snap to the two ends, so a keyboard can reach them in one press.
      if (e.key === 'Home') { applyGrip(GRIP_MIN); e.preventDefault(); }
      if (e.key === 'End') { applyGrip(GRIP_MAX); e.preventDefault(); }
    });
  }

  /* ── What a failure SAYS ──────────────────────────────────────────────────
   *
   * A STATUS CODE IS NOT A MESSAGE. Nobody outside this repo knows what 403
   * means, and a person who is told one concludes the app is broken rather
   * than that they typed something wrong. The worker portal used to answer an
   * unexplained failure with:
   *
   *     'That request was refused (error ' + res.status + '). Please try again.'
   *
   * which is how a worker who mistyped a client's arrival code came to be
   * shown "error 403" instead of "that code does not match". The number was
   * there so it could be read off a screenshot for support; `err.status` still
   * carries it for exactly that, and it no longer has to be in the sentence a
   * person reads.
   *
   * WHEN THIS FIRES AT ALL. Almost never, now that the server keeps its own
   * messages (its error handler used to drop every one of them in production).
   * It is for the bodies that genuinely carry no message: express-rate-limit
   * answers in PLAIN TEXT unless given a JSON message, and a proxy or a cold
   * start answers 502/504 in HTML. Neither parses to `{ message }`.
   *
   * WORD FOR WORD THE APP'S `messageForStatus` (src/errors.ts). Somebody who
   * hits the same failure on their phone and then on a laptop must not be told
   * two different things about it.
   */
  function statusMessage(status) {
    /* SHORT, word for word the app's messageForStatus (src/errors.ts);
       check-error-messages holds the two equal. */
    var s = Number(status);
    if (s === 400 || s === 422) return 'Please check the details and try again.';
    if (s === 401) return 'Your session has expired. Please sign in again.';
    if (s === 403) return 'You do not have access to this.';
    if (s === 404) return 'This could not be found.';
    if (s === 409) return 'This has changed. Refresh and try again.';
    if (s === 413) return 'This file is too large.';
    if (s === 429) return 'Too many attempts. Please wait a moment.';
    if (s >= 500) return 'Something went wrong. Please try again shortly.';
    return 'Something went wrong. Please try again.';
  }

  /* ── WHAT WENT WRONG, IN ONE WORD: the app's ErrorKind table (src/errors.ts)
     on the web. A failure says what it is, shortly: "You're offline", not a
     paragraph covering every possibility. `networkError` decides it where the
     request failed; `failureCopy` turns an error or its sentence into a title
     and a line for an error state. */
  var ERROR_COPY = {
    offline: { title: "You're offline", line: 'Check your connection and try again.' },
    slow: { title: 'Connection is slow', line: 'Please try again.' },
    unreachable: { title: "Can't reach EBUTECH", line: 'Please try again in a moment.' },
    server: { title: 'Something went wrong', line: 'Please try again shortly.' },
    session: { title: 'Session expired', line: 'Please sign in again.' },
    busy: { title: 'Too many attempts', line: 'Please wait a moment.' },
    other: { title: 'Something went wrong', line: 'Please try again.' },
  };
  var NETWORK_LINES = {
    "You're offline. Check your connection.": 'offline',
    'Connection is slow. Please try again.': 'slow',
    "Can't reach EBUTECH. Please try again.": 'unreachable',
    'Something went wrong. Please try again shortly.': 'server',
    'Your session has expired. Please sign in again.': 'session',
    'Too many attempts. Please wait a moment.': 'busy',
  };
  /** The Error to throw when a request never got an answer. */
  function networkError(timedOut) {
    var kind = timedOut ? 'slow' : (navigator.onLine === false ? 'offline' : 'unreachable');
    var e = new Error(kind === 'offline' ? "You're offline. Check your connection."
      : kind === 'slow' ? 'Connection is slow. Please try again.'
        : "Can't reach EBUTECH. Please try again.");
    e.status = 0;
    e.kind = kind;
    return e;
  }
  function failureCopy(x) {
    var kind = (x && typeof x === 'object' && x.kind && ERROR_COPY[x.kind]) ? x.kind
      : NETWORK_LINES[String((x && x.message) || x || '').trim()] || null;
    return kind ? ERROR_COPY[kind] : null;
  }


  /**
   * The message for a failed response: the server's own words when it has any,
   * and the sentence for its status when it does not.
   *
   * `.trim()`, not just a truthiness test on the field. The server sent
   * `message: ""` for every operational error in production for as long as its
   * handler cloned the Error with `Object.assign` — which does not copy
   * `message`, because `Error` defines it non-enumerable. A blank message and a
   * missing one have to behave the same or the bug comes back quietly.
   */
  function failureMessage(data, status) {
    var msg = data && typeof data === 'object' && data.message;
    if (typeof msg === 'string' && msg.trim() && !/^request failed/i.test(msg)) return msg;
    return statusMessage(status);
  }

  /* ── Where a notification leads ───────────────────────────────────────────
   *
   * The same table as the app's `src/pushRoutes.ts`, for the same reason: a
   * notification is one thing, and the screen it opens must not depend on
   * which surface somebody happens to be holding.
   *
   * Both portals got this wrong, in two different ways. The worker's
   * `openNotification` read:
   *
   *     if (jobId && jobs.some(…)) { go('jobs'); return; }
   *     go('jobs');
   *
   * Two branches, one destination. EVERY notification a worker could receive
   * landed on the job list: a message, a cancelled job, a payout, all of them.
   * The client's went to the booking, which is right for most types and wrong
   * for the two that matter most — a message belongs in the conversation, and
   * money landing in a wallet belongs in the wallet.
   *
   * `type` decides, and the id says which side. Returns a { view, param } pair
   * because that is what both portals' `go()` takes, or null when there is
   * nothing routable, which is the caller's cue to fall back.
   */
  var CODE_RE = /^EBU-[A-Z0-9]{6}$/;
  var OBJECT_ID_RE = /^[a-f0-9]{24}$/i;

  var NOTIF_DESTINATIONS = {
    /* Both sides, addressed differently: the worker by job id, the client by
       booking code. */
    job_message: { worker: 'chat', client: 'chat' },
    payment_confirmed: { worker: 'jobs', client: 'booking' },

    /* Worker. `jobs` with a job id opens that job on the jobs screen. */
    job_assigned: { worker: 'jobs' },
    // The private offer (M-3). Lands on the jobs screen, where the offer card
    // sits above the assigned work.
    job_offered: { worker: 'jobs' },
    job_cancelled: { worker: 'jobs' },
    payout_processing: { fixed: 'earnings' },
    payout_paid: { fixed: 'earnings' },

    /* Client. */
    worker_assigned: { client: 'booking' },
    job_accepted: { client: 'booking' },
    /* The ring. `search_resumed` replaced `worker_reassigning` in R-4; the old
       name stays because feed rows written before that deploy are still in the
       database and a row that leads nowhere is worse than no row. */
    search_resumed: { client: 'booking' },
    candidates_ready: { client: 'booking' },
    worker_reassigning: { client: 'booking' },
    worker_en_route: { client: 'booking' },
    // The arrival code is on the booking, and somebody at the door needs it.
    worker_arrived: { client: 'booking' },
    job_started: { client: 'booking' },
    payment_requested: { client: 'booking' },
    appointment_set: { client: 'booking' },
    ebupay_topup: { fixed: 'ebupay' },
  };

  /**
   * @param {{type?:string, jobId?:string, code?:string}} n a feed row
   * @param {'worker'|'client'} side which portal is asking
   * @returns {{view:string, param:(string|undefined)}|null}
   */
  function notifRoute(n, side) {
    var d = n || {};
    var type = String(d.type || '').trim();
    var jobId = String(d.jobId || '').trim();
    var code = String(d.code || '').trim().toUpperCase();
    var dest = NOTIF_DESTINATIONS[type];

    if (dest) {
      if (dest.fixed) return { view: dest.fixed, param: undefined };
      if (side === 'client' && dest.client && CODE_RE.test(code)) {
        return { view: dest.client, param: code };
      }
      if (side === 'worker' && dest.worker && OBJECT_ID_RE.test(jobId)) {
        return { view: dest.worker, param: jobId };
      }
      // Right type, unusable id: fall through rather than routing on a value
      // that failed its shape check.
    }

    /* A type this build has not heard of. The server can add one before a
       deploy of this file, and the booking or the job is a great deal better
       than a row that does nothing when clicked. */
    if (side === 'client' && CODE_RE.test(code)) return { view: 'booking', param: code };
    if (side === 'worker' && OBJECT_ID_RE.test(jobId)) return { view: 'jobs', param: jobId };
    return null;
  }

  /* ── Appearance: Match my phone, Light, Dark ────────────────────────────
   *
   * THE APP'S CONTROL, the app's words (src/components/ThemePicker.tsx): a
   * three-way switch under an "Appearance" label, the short "Phone" in the
   * segment because "Match my phone" does not fit a third of a phone, and the
   * sentence underneath. Stored under the app's key, ebutech_theme_v1, and
   * read by each shell before first paint, so a reload never flashes the
   * other theme. "Match my phone" removes the attribute and the device's own
   * setting decides through the media query in portal.css.
   *
   * One implementation for both portals, so the worker's Settings and the
   * client's cannot drift.
   */
  var THEME_KEY = 'ebutech_theme_v1';
  var THEME_ICON = {
    system: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/></svg>',
    light: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/></svg>',
    dark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg>',
  };
  var THEME_OPTIONS = [
    { value: 'system', label: 'Phone', full: 'Match my phone' },
    { value: 'light', label: 'Light', full: 'Light' },
    { value: 'dark', label: 'Dark', full: 'Dark' },
  ];

  function themeChoice() {
    try {
      var t = localStorage.getItem(THEME_KEY);
      return t === 'light' || t === 'dark' ? t : 'system';
    } catch (e) { return 'system'; }
  }

  function setTheme(t) {
    try {
      if (t === 'light' || t === 'dark') localStorage.setItem(THEME_KEY, t);
      else localStorage.removeItem(THEME_KEY);
    } catch (e) { /* private mode: it still applies for this visit */ }
    var root = document.documentElement;
    if (t === 'light' || t === 'dark') root.setAttribute('data-theme', t);
    else root.removeAttribute('data-theme');
  }

  function themePicker() {
    var c = themeChoice();
    return '<div class="theme-pick">' +
      '<div class="theme-pick-l">Appearance</div>' +
      '<div class="theme-seg" role="radiogroup" aria-label="Appearance">' +
        THEME_OPTIONS.map(function (o) {
          var on = o.value === c;
          return '<button type="button" class="theme-opt' + (on ? ' is-on' : '') + '" role="radio" ' +
              'aria-checked="' + (on ? 'true' : 'false') + '" aria-label="' + o.full + '" ' +
              'data-theme-pick="' + o.value + '">' + THEME_ICON[o.value] + '<span>' + o.label + '</span></button>';
        }).join('') +
      '</div>' +
      '<p class="theme-pick-h">' + (c === 'system'
        ? 'EBUTECH follows your phone, so it turns dark when your phone does.'
        : 'Always ' + c + ', whatever your phone is set to.') + '</p>' +
    '</div>';
  }

  /* Delegated once, for whichever portal drew the picker. It redraws only
     itself: the page repaints through the tokens, nothing needs a render. */
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest && e.target.closest('[data-theme-pick]');
    if (!b) return;
    setTheme(b.getAttribute('data-theme-pick'));
    var host = b.closest('.theme-pick');
    if (host) host.outerHTML = themePicker();
  });

  window.EbuPortal = {
    themePicker: themePicker,
    themeChoice: themeChoice,
    setTheme: setTheme,
    chrome: chrome,
    btnState: btnState,
    CHROME: CHROME,
    rail: rail,
    statusMessage: statusMessage,
    failureMessage: failureMessage,
    networkError: networkError,
    failureCopy: failureCopy,
    ERROR_COPY: ERROR_COPY,
    notifRoute: notifRoute,
    NOTIF_DESTINATIONS: NOTIF_DESTINATIONS,
    initChatGrip: initChatGrip,
    viewport: viewport,
    autoHideTabs: autoHideTabs,
    chatMode: chatMode,
    avatar: avatar,
    bindAvatars: bindAvatars,
    initialsOf: initialsOf,
    dayKeyOf: dayKeyOf,
    dayLabelOf: dayLabelOf,
    clockOf: clockOf,
    shortWhen: shortWhen,
    messages: messages,
    chatShell: chatShell,
    scrollToEnd: scrollToEnd,
    composer: composer,
    autogrow: autogrow,
    closesLine: closesLine,
    closedReason: closedReason,
    tick: tick,
    inbox: inbox,
    composerHtml: composerHtml,
    shrinkPhoto: shrinkPhoto,
    openPhoto: openPhoto,
    shrinkAvatar: shrinkAvatar,
    sendPhoto: sendPhoto,
    profileHero: profileHero,
    profileFace: profileFace,
    openProfilePhoto: openProfilePhoto,
  };
})();
