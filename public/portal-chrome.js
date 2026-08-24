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
      (o.dot ? '<span class="chat-dot"></span>' : '') +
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
      h += '<div class="msg' + (mine ? ' msg-mine' : '') +
        (m.from === lastFrom ? ' msg-run' : '') + '">' +
        '<div class="msg-body">' + esc(m.body) + '</div>' +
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
          '<div class="chat-side-sub">' + esc(o.sideSub || 'Your conversations') + '</div>' +
        '</div>' +
        o.list +
      '</aside>' +
      (o.thread || '<div class="chat-blank">' +
        '<div class="empty-circle">' + (o.blankIcon || '') + '</div>' +
        '<div class="chat-blank-title">' + esc(o.blankTitle || 'Pick a conversation') + '</div>' +
        '<p class="chat-blank-text">' + esc(o.blankText || '') + '</p>' +
      '</div>') +
    '</div>';
  }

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

  window.EbuPortal = {
    rail: rail,
    viewport: viewport,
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
  };
})();
