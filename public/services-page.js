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

  /* ---------- Search ---------- */
  function clearSearchMode() {
    cards.forEach(function (card) {
      card.classList.remove('search-hidden');
      // restore all services/groups
      card.querySelectorAll('.svc-list li').forEach(function (li) { li.hidden = false; });
      card.querySelectorAll('.svc-group').forEach(function (g) { g.hidden = false; });
      setOpen(card, false);
    });
    grid.classList.remove('has-open');
    if (emptyEl) emptyEl.hidden = true;
  }

  function runSearch(term) {
    term = term.trim().toLowerCase();
    if (searchClear) searchClear.hidden = term.length === 0;

    if (!term) { clearSearchMode(); applyChip(getActiveChip()); return; }

    // Searching overrides the chip filter.
    setActiveChip('all');

    var visible = 0;
    cards.forEach(function (card) {
      var name = card.getAttribute('data-name') || '';
      var index = (card.getAttribute('data-index') || '');
      var catMatches = name.indexOf(term) !== -1;
      var anyServiceMatch = false;

      card.querySelectorAll('.svc-group').forEach(function (group) {
        var groupTitleEl = group.querySelector('.svc-group-title');
        var groupTitle = groupTitleEl ? groupTitleEl.textContent.toLowerCase() : '';
        var groupMatches = groupTitle.indexOf(term) !== -1;
        var groupHasVisible = false;

        group.querySelectorAll('.svc-list li').forEach(function (li) {
          var svc = (li.getAttribute('data-svc') || '');
          var show = catMatches || groupMatches || svc.indexOf(term) !== -1;
          li.hidden = !show;
          if (show) { groupHasVisible = true; anyServiceMatch = true; }
        });
        group.hidden = !groupHasVisible;
      });

      var cardMatches = catMatches || anyServiceMatch || index.indexOf(term) !== -1;
      card.classList.toggle('search-hidden', !cardMatches);
      setOpen(card, cardMatches); // auto-expand matches so the results are visible
      if (cardMatches) visible++;
    });

    grid.classList.toggle('has-open', visible > 0);
    if (emptyEl) {
      emptyEl.hidden = visible !== 0;
      if (emptyTerm) emptyTerm.textContent = term;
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
