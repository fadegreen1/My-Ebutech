/* ============================================================
   EBUTECH — Services page
   Expandable category cards (one open at a time), live search,
   category quick-jump / filter chips, smooth scrolling.
   ============================================================ */
(function () {
  'use strict';

  var grid = document.getElementById('svcGrid');
  if (!grid) return;

  var cards = Array.prototype.slice.call(grid.querySelectorAll('.svc-card'));
  var searchInput = document.getElementById('svcSearch');
  var searchClear = document.getElementById('svcSearchClear');
  var chipsWrap = document.getElementById('svcChips');
  var emptyEl = document.getElementById('svcEmpty');
  var emptyTerm = document.getElementById('svcEmptyTerm');
  var navbar = document.getElementById('navbar');
  var toolbar = document.querySelector('.svc-toolbar');

  // Distance from the top a newly-opened card should sit below — the sticky
  // toolbar (and navbar when it's showing). Computed live so it's correct
  // whether or not the navbar is hidden.
  function topOffset() {
    var tb = toolbar ? toolbar.offsetHeight : 0;
    return tb + 10;
  }

  // Immersive focus mode: when a category is expanded we hide the top navbar so
  // the catalogue gets the full height of the screen (biggest win on mobile).
  function setFocus(on) {
    document.body.classList.toggle('svc-focus', on);
    if (navbar) navbar.classList.toggle('nav-hidden', on);
  }

  /* ---------- Expand / collapse ---------- */
  function setOpen(card, open) {
    var head = card.querySelector('.svc-card-head');
    card.classList.toggle('open', open);
    if (head) head.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function openCard(card, scroll) {
    // One open at a time (manual interaction).
    cards.forEach(function (c) { if (c !== card) setOpen(c, false); });
    setOpen(card, true);
    grid.classList.add('has-open');
    setFocus(true);
    if (scroll) {
      // Wait a frame so the navbar has begun sliding away, then bring the card
      // into view just below the sticky toolbar.
      requestAnimationFrame(function () {
        var y = card.getBoundingClientRect().top + window.scrollY - topOffset();
        window.scrollTo({ top: y < 0 ? 0 : y, behavior: 'smooth' });
      });
    }
  }

  function closeCard(card) {
    setOpen(card, false);
    if (!grid.querySelector('.svc-card.open')) { grid.classList.remove('has-open'); setFocus(false); }
  }

  cards.forEach(function (card) {
    var head = card.querySelector('.svc-card-head');
    if (!head) return;
    head.addEventListener('click', function () {
      if (card.classList.contains('open')) closeCard(card);
      else openCard(card, true);
    });
  });

  /* ---------- Search (keyword / token based) ----------
     How it works:
       • The query is split into individual words ("tokens"), each lightly
         "stemmed" (changing→chang, bulbs→bulb) so plurals/verb endings match.
       • Every service is matched against its OWN name PLUS its group name PLUS
         its category name, so a word from any level counts — e.g. "electrical
         bulb" finds "Replacing bulbs" inside Electrical Services.
       • A word matches if the text contains it as a substring OR their stems
         match, so "fix bulb", "bulbs", "bulb" all surface "Replacing bulbs".
       • Smart AND→OR: if some services match ALL the words, we show only those
         (precise, e.g. "office wiring" → just "Office wiring"). If nothing
         matches every word, we fall back to matching ANY word so the search is
         still forgiving (e.g. "fix bulbs" → "Replacing bulbs", since only
         "bulbs" exists in the catalogue). */

  function normalize(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  // Strip one common English suffix so word forms match (min stem length 3).
  function stem(w) {
    var suf = ['ing', 'ed', 'es', 's', 'e'];
    for (var i = 0; i < suf.length; i++) {
      var L = suf[i].length;
      if (w.length - L >= 3 && w.slice(-L) === suf[i]) return w.slice(0, -L);
    }
    return w;
  }
  function stemPhrase(s) { return normalize(s).split(' ').map(stem).join(' '); }

  // Build a search index once: each service carries the combined text of its
  // own name + its group title + its category name (raw + stemmed).
  var searchIndex = cards.map(function (card) {
    var catText = normalize(card.getAttribute('data-name'));
    var catStem = stemPhrase(card.getAttribute('data-name'));
    var groups = Array.prototype.slice.call(card.querySelectorAll('.svc-group')).map(function (group) {
      var titleEl = group.querySelector('.svc-group-title');
      var gt = titleEl ? normalize(titleEl.textContent) : '';
      var gtStem = titleEl ? stemPhrase(titleEl.textContent) : '';
      var items = Array.prototype.slice.call(group.querySelectorAll('.svc-list li')).map(function (li) {
        var t = normalize(li.getAttribute('data-svc') || li.textContent);
        var base = catText + ' ' + gt + ' ' + t;
        return { li: li, text: base, stem: catStem + ' ' + gtStem + ' ' + stemPhrase(t), words: base.split(' ') };
      });
      return { el: group, items: items };
    });
    return { card: card, groups: groups };
  });

  function tokenHits(item, tok, tokStem) {
    // Short tokens (e.g. the acronym "ac") must be a whole word, otherwise they
    // match inside unrelated words like "repl-ac-ing" / "mainten-a-nce".
    if (tok.length <= 2) return item.words.indexOf(tok) !== -1;
    if (item.text.indexOf(tok) !== -1) return true;
    return tokStem.length >= 3 && item.stem.indexOf(tokStem) !== -1;
  }

  function clearSearchMode() {
    cards.forEach(function (card) {
      card.classList.remove('search-hidden');
      card.querySelectorAll('.svc-list li').forEach(function (li) { li.hidden = false; });
      card.querySelectorAll('.svc-group').forEach(function (g) { g.hidden = false; });
      setOpen(card, false);
    });
    grid.classList.remove('has-open');
    if (emptyEl) emptyEl.hidden = true;
  }

  function runSearch(raw) {
    var qn = normalize(raw);
    if (searchClear) searchClear.hidden = qn.length === 0;
    if (!qn) { clearSearchMode(); applyChip(getActiveChip()); return; }

    // Searching overrides the chip filter.
    setActiveChip('all');

    var tokens = qn.split(' ').filter(Boolean);
    var tokStems = tokens.map(stem);

    function hitCount(it) {
      var c = 0;
      for (var i = 0; i < tokens.length; i++) {
        if (tokenHits(it, tokens[i], tokStems[i])) c++;
      }
      return c;
    }

    // Pass 1 — score every service; note whether a full (all-words) match exists.
    var anyFull = false;
    searchIndex.forEach(function (ci) {
      ci.groups.forEach(function (gi) {
        gi.items.forEach(function (it) {
          it._hits = hitCount(it);
          if (it._hits === tokens.length) anyFull = true;
        });
      });
    });
    var need = anyFull ? tokens.length : 1; // precise when possible, forgiving otherwise

    // Pass 2 — show/hide.
    var visibleCards = 0;
    searchIndex.forEach(function (ci) {
      var cardHasVisible = false;
      ci.groups.forEach(function (gi) {
        var groupHasVisible = false;
        gi.items.forEach(function (it) {
          var show = it._hits >= need;
          it.li.hidden = !show;
          if (show) { groupHasVisible = true; cardHasVisible = true; }
        });
        gi.el.hidden = !groupHasVisible;
      });
      ci.card.classList.toggle('search-hidden', !cardHasVisible);
      setOpen(ci.card, cardHasVisible); // auto-expand matches so results are visible
      if (cardHasVisible) visibleCards++;
    });

    grid.classList.toggle('has-open', visibleCards > 0);
    if (emptyEl) {
      emptyEl.hidden = visibleCards !== 0;
      if (emptyTerm) emptyTerm.textContent = raw.trim();
    }
  }

  if (searchInput) {
    searchInput.addEventListener('input', function () { runSearch(searchInput.value); });
  }
  if (searchClear) {
    searchClear.addEventListener('click', function () {
      searchInput.value = '';
      runSearch('');
      searchInput.focus();
    });
  }

  /* ---------- Chips: filter + quick jump ---------- */
  function getActiveChip() {
    var el = chipsWrap ? chipsWrap.querySelector('.svc-chip.is-active') : null;
    return el ? el.getAttribute('data-filter') : 'all';
  }
  function setActiveChip(filter) {
    if (!chipsWrap) return;
    chipsWrap.querySelectorAll('.svc-chip').forEach(function (c) {
      c.classList.toggle('is-active', c.getAttribute('data-filter') === filter);
    });
  }
  function applyChip(filter) {
    if (filter === 'all' || !filter) {
      cards.forEach(function (card) { card.classList.remove('search-hidden'); setOpen(card, false); });
      grid.classList.remove('has-open');
      setFocus(false);
      return;
    }
    var target = null;
    cards.forEach(function (card) {
      var match = card.getAttribute('data-slug') === filter;
      card.classList.toggle('search-hidden', !match);
      setOpen(card, match);
      if (match) target = card;
    });
    grid.classList.toggle('has-open', !!target);
    setFocus(!!target);
    if (target) {
      requestAnimationFrame(function () {
        var y = grid.getBoundingClientRect().top + window.scrollY - topOffset();
        window.scrollTo({ top: y < 0 ? 0 : y, behavior: 'smooth' });
      });
    }
  }

  if (chipsWrap) {
    chipsWrap.addEventListener('click', function (e) {
      var chip = e.target.closest('.svc-chip');
      if (!chip) return;
      var filter = chip.getAttribute('data-filter');
      // Clear any active search first.
      if (searchInput && searchInput.value) { searchInput.value = ''; if (searchClear) searchClear.hidden = true; }
      cards.forEach(function (card) {
        card.querySelectorAll('.svc-list li').forEach(function (li) { li.hidden = false; });
        card.querySelectorAll('.svc-group').forEach(function (g) { g.hidden = false; });
      });
      if (emptyEl) emptyEl.hidden = true;
      setActiveChip(filter);
      applyChip(filter);
    });
  }

  /* ---------- Deep link: /services#cat-<slug> opens that category ---------- */
  if (window.location.hash && window.location.hash.indexOf('#cat-') === 0) {
    var card = document.getElementById(window.location.hash.slice(1));
    if (card && card.classList.contains('svc-card')) {
      setTimeout(function () { openCard(card, true); }, 200);
    }
  }
})();
