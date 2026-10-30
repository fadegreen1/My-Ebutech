/* ============================================================
   EBUTECH – Main JavaScript
   Handles: reload scroll-to-top, mobile nav, scroll effects,
            reveal animations, active nav link tracking,
            contact form submission, dynamic testimonials
   ============================================================ */

/* ------------------------------------------------------------
   0. REFRESH → TOP OF CURRENT PAGE
   Refreshing stays on the same page (no forced redirect to the
   home / personal section) and lands the visitor at the top of
   that page, the way most sites behave. Deep links with a #hash
   (e.g. /book-a-service#request-form) are left untouched so they
   still scroll to their anchor.
   ------------------------------------------------------------ */
(function () {
  try {
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    window.addEventListener('load', function () {
      if (!window.location.hash) window.scrollTo(0, 0);
    });
  } catch (e) { /* no-op — never block the page over this */ }
})();

(function () {
  'use strict';

  /* ---------------------------------------------------------
     CONFIGURATION
     --------------------------------------------------------- */
  // In production this file is served from the same origin,
  // so an empty string resolves to the same host:port.
  const API_BASE = '';

  /* ---------------------------------------------------------
     1. MOBILE NAV TOGGLE
     --------------------------------------------------------- */
  const hamburger = document.getElementById('hamburger');
  const navLinks = document.getElementById('navLinks');
  const navClose = document.getElementById('navClose');

  if (hamburger && navLinks) {
    const setMenuOpen = (open) => {
      navLinks.classList.toggle('open', open);
      hamburger.classList.toggle('open', open);
      hamburger.setAttribute('aria-expanded', open);
      // Prevent background scroll while the menu is open
      document.body.style.overflow = open ? 'hidden' : '';
    };

    hamburger.addEventListener('click', () => {
      setMenuOpen(!navLinks.classList.contains('open'));
    });

    if (navClose) navClose.addEventListener('click', () => setMenuOpen(false));

    // Close when a real menu link is tapped
    navLinks.querySelectorAll('.nav-link').forEach((link) => {
      link.addEventListener('click', () => setMenuOpen(false));
    });

    // Close when the dimmed backdrop (the area outside the panel) is clicked
    navLinks.addEventListener('click', (e) => {
      if (e.target === navLinks) setMenuOpen(false);
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && navLinks.classList.contains('open')) setMenuOpen(false);
    });

    // The hamburger menu is now used at every width (Starlink-style), so there
    // is no desktop layout to revert to — the menu stays open across resizes.
  }

  /* ---------------------------------------------------------
     2. NAVBAR SCROLL SHADOW
     --------------------------------------------------------- */
  const navbar = document.getElementById('navbar');

  function updateNavbarOnScroll() {
    if (!navbar) return;
    // The overlay navbar (home) stays transparent over the hero, turning solid
    // only once you've scrolled roughly past it; other pages flip almost at once.
    var overlay = navbar.classList.contains('navbar-overlay');
    var threshold = overlay ? Math.min(520, Math.round(window.innerHeight * 0.6)) : 10;
    navbar.classList.toggle('scrolled', window.scrollY > threshold);
  }
  updateNavbarOnScroll();
  window.addEventListener('scroll', updateNavbarOnScroll, { passive: true });

  /* ---------------------------------------------------------
     3. ACTIVE NAV LINK
     Each page is now its own EJS view (see views/pages/), so the
     "active" nav link is set server-side by app.js (passed to the
     head-nav partial) rather than tracked via scroll position.
     --------------------------------------------------------- */

  /* ---------------------------------------------------------
     4. SMOOTH SCROLL FOR ANCHOR LINKS
     --------------------------------------------------------- */
  const NAVBAR_HEIGHT = 72;

  document.querySelectorAll('a[href^="#"]').forEach((anchor) => {
    anchor.addEventListener('click', function (e) {
      const targetId = this.getAttribute('href');
      if (targetId === '#') {
        e.preventDefault();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      const targetEl = document.querySelector(targetId);
      if (targetEl) {
        e.preventDefault();
        const targetPosition = targetEl.getBoundingClientRect().top + window.scrollY - NAVBAR_HEIGHT;
        window.scrollTo({ top: targetPosition, behavior: 'smooth' });
      }
    });
  });

  /* ---------------------------------------------------------
     5. SCROLL REVEAL ANIMATIONS
     --------------------------------------------------------- */
  function initScrollReveal() {
    const revealTargets = [
      { selector: '.about-img-wrap', delay: 0 },
      { selector: '.about-content', delay: 1 },
      { selector: '.about-vision', delay: 2 },
      { selector: '.service-card', delay: null, stagger: true },
      { selector: '.stat-card', delay: null, stagger: true },
      { selector: '.why-checklist .check-item', delay: null, stagger: true },
      { selector: '.project-card', delay: null, stagger: true },
      { selector: '.industry-item', delay: null, stagger: true },
      { selector: '.testimonial-card', delay: null, stagger: true },
      { selector: '.section-header', delay: 0 },
      { selector: '.cta-left', delay: 0 },
      { selector: '.contact-info', delay: 1 },
      { selector: '.contact-form-wrap', delay: 2 },
    ];

    revealTargets.forEach(({ selector, delay, stagger }) => {
      document.querySelectorAll(selector).forEach((el, index) => {
        el.classList.add('reveal');
        const delayIndex = stagger ? (index % 5) + 1 : delay;
        if (delayIndex) el.classList.add(`reveal-delay-${delayIndex}`);
      });
    });

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('visible');
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: '0px 0px -40px 0px' }
    );

    document.querySelectorAll('.reveal').forEach((el) => observer.observe(el));
  }

  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!prefersReducedMotion) {
    initScrollReveal();
  }

  /* ---------------------------------------------------------
     6. SERVICE REQUEST FORM — dynamic 3-level catalogue +
        submission to the backend API (multipart, supports
        optional photo/document attachments)
     --------------------------------------------------------- */
  const NIGERIA_STATES = [
    'Abia', 'Adamawa', 'Akwa Ibom', 'Anambra', 'Bauchi', 'Bayelsa', 'Benue', 'Borno',
    'Cross River', 'Delta', 'Ebonyi', 'Edo', 'Ekiti', 'Enugu', 'FCT - Abuja', 'Gombe',
    'Imo', 'Jigawa', 'Kaduna', 'Kano', 'Katsina', 'Kebbi', 'Kogi', 'Kwara', 'Lagos',
    'Nasarawa', 'Niger', 'Ogun', 'Ondo', 'Osun', 'Oyo', 'Plateau', 'Rivers', 'Sokoto',
    'Taraba', 'Yobe', 'Zamfara',
  ];

  const submitBtn = document.getElementById('submitBtn');
  const formSuccess = document.getElementById('formSuccess');
  const contactFormWrap = document.querySelector('.contact-form-wrap');
  const categorySelect = document.getElementById('reqCategory');
  const serviceSelect = document.getElementById('reqService');
  const stateSelect = document.getElementById('reqState');
  const propertyTypeSelect = document.getElementById('reqPropertyType');
  const segmentInput = document.getElementById('reqSegment');

  let serviceCatalogue = []; // full active tree fetched from the API

  function showFormMessage(text, type = 'success') {
    if (!formSuccess) return;
    formSuccess.style.display = 'block';
    if (type === 'success') {
      formSuccess.style.background = '#e8f8e8';
      formSuccess.style.borderColor = '#4caf50';
      formSuccess.style.color = '#2e7d32';
    } else {
      formSuccess.style.background = '#fdecea';
      formSuccess.style.borderColor = '#e53935';
      formSuccess.style.color = '#c62828';
    }
    formSuccess.textContent = text;
  }

  // ── Populate the State dropdown (static list, not part of the catalogue) ──
  if (stateSelect) {
    NIGERIA_STATES.forEach((state) => {
      const opt = document.createElement('option');
      opt.value = state;
      opt.textContent = state;
      stateSelect.appendChild(opt);
    });

    // Region availability: EBUTECH only serves states that have an active
    // worker. Grey out (and block) the rest, and note it. Fail-open — if this
    // fetch fails every state stays selectable and the server still enforces on
    // submit, so a booking is never blocked by a transient error.
    fetch('/api/services/active-states')
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (body) {
        var active = body && body.data && body.data.active;
        if (!active || !active.length) return; // nothing configured yet → leave all on
        var activeSet = {};
        active.forEach(function (s) { activeSet[String(s).toLowerCase()] = true; });
        var anyOff = false;
        Array.prototype.forEach.call(stateSelect.options, function (opt) {
          if (!opt.value) return; // the "State" placeholder
          if (!activeSet[opt.value.toLowerCase()]) {
            opt.disabled = true;
            opt.textContent = opt.value + ' — not available yet';
            anyOff = true;
          }
        });
        // If a saved-address prefill had selected a now-unavailable state, clear
        // it so the form can't carry an out-of-area region.
        if (stateSelect.selectedOptions[0] && stateSelect.selectedOptions[0].disabled) {
          stateSelect.value = '';
        }
        if (anyOff && !document.getElementById('regionNote')) {
          var note = document.createElement('p');
          note.id = 'regionNote';
          note.className = 'form-region-note full-span';
          note.textContent = 'Greyed-out states are not available in your region yet. EBUTECH is expanding fast — check back soon.';
          stateSelect.parentNode.insertBefore(note, stateSelect.nextSibling);
        }
      })
      .catch(function () { /* fail-open — server still enforces */ });
  }

  // ── Fetch the live Service Catalogue and populate Category → Service ──────
  //
  // The audience filtering that used to live here — a hand-copy of
  // utils/serviceFilter.js, kept in the browser because it cannot require a
  // Node module, plus a category allow-list rendered into a data- attribute —
  // is gone. Both now happen on the server behind ?segment=, so there is one
  // rule instead of two copies drifting apart, and a category added in the
  // admin panel reaches this form without anyone editing this file.

  async function loadServiceCatalogue() {
    if (!categorySelect) return;
    try {
      // The audience goes to the server and the server decides what belongs on
      // this form. It used to be decided twice — a category allow-list rendered
      // into the page, plus a copy of the service keyword rules living here in
      // the browser because it cannot require a Node module. Two copies of one
      // rule is two things to keep in step, and a category added in the admin
      // panel was in neither of them, so it appeared on no audience page at all.
      const segEl = document.getElementById('reqSegment');
      const segment = (segEl && segEl.value) || 'general';
      const qs = segment && segment !== 'general' ? `?segment=${encodeURIComponent(segment)}` : '';
      const res = await fetch(`${API_BASE}/api/services/tree${qs}`);
      const raw = await res.text();
      const data = raw ? JSON.parse(raw) : null;
      if (!res.ok || !data || !data.data) throw new Error('Could not load services');

      // Prefer the flat `services` array; fall back to flattening `groups` for
      // older API responses that still nest services under a group.
      serviceCatalogue = (data.data || []).map((cat) => {
        const flat = Array.isArray(cat.services) && cat.services.length
          ? cat.services
          : (cat.groups || []).reduce((acc, g) => acc.concat(g.services || []), []);
        return Object.assign({}, cat, { services: flat });
      }).filter((cat) => cat.services.length > 0);
      categorySelect.innerHTML = '<option value="" disabled selected>Select Service Category</option>';
      serviceCatalogue.forEach((cat) => {
        const opt = document.createElement('option');
        opt.value = cat._id;
        opt.textContent = cat.name;
        categorySelect.appendChild(opt);
      });

      // Pre-fill the category when the Services page deep-links here with
      // ?category=<name> (the "Request Service" / "Talk to an Expert" buttons).
      preselectCategoryFromURL();
    } catch (err) {
      categorySelect.innerHTML = '<option value="" disabled selected>Unable to load services — refresh the page</option>';
    }
  }

  // Populate the service dropdown for a chosen category. The catalogue is
  // Category → Service, so the services list straight off the category,
  // de-duplicated by name.
  function populateServices(cat) {
    serviceSelect.innerHTML = '<option value="" disabled selected>Select the service you need</option>';
    serviceSelect.disabled = true;
    activeCategory = cat || null;
    if (!cat) { renderExtras(); return; }
    const seen = new Set();
    (cat.services || []).forEach((svc) => {
      const key = (svc.name || '').toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      const opt = document.createElement('option');
      opt.value = svc._id;
      opt.textContent = svc.name;
      serviceSelect.appendChild(opt);
    });
    serviceSelect.disabled = serviceSelect.options.length <= 1;
    renderExtras();
  }

  /* ── ANYTHING ELSE IN THE SAME VISIT ──────────────────────────────────────
     One electrician changing switches, replacing sockets and rewiring a
     building is one booking. Before this the form could express one of those,
     so a client either raised three bookings — three workers to one house — or
     mentioned the rest in the description box, where nothing dispatches from.

     THE CAP IS THE CATEGORY'S, read off the catalogue tree rather than
     hardcoded: `maxServicesPerBooking`, five for a trade and ONE for Web
     Development, because a backend developer is not a frontend developer. On a
     category of one this whole block hides, which is the correct UI for "that
     is not a thing you can do here" — far better than offering it and refusing
     the submission.

     Checkboxes with NO `name`, plus one hidden comma-separated field. Same
     shape as the application form's trade tick-list and for the same reason: a
     checkbox group sharing a name collapses under any serialiser that stores
     one value per name, and a <select multiple> reports only its first
     selection. */
  var activeCategory = null;
  const extrasWrap = document.getElementById('reqExtrasWrap');
  const extrasBox = document.getElementById('reqExtras');
  const extrasValue = document.getElementById('reqExtrasValue');
  const extrasHint = document.getElementById('reqExtrasHint');

  function categoryCap(cat) {
    const n = Number(cat && cat.maxServicesPerBooking);
    return n > 0 ? n : 5;
  }

  function chosenExtras() {
    return String((extrasValue && extrasValue.value) || '')
      .split(',').map((x) => x.trim()).filter(Boolean);
  }

  function syncExtras() {
    if (!extrasBox || !extrasValue) return;
    const cap = categoryCap(activeCategory);
    const boxes = [...extrasBox.querySelectorAll('input[type="checkbox"]')];
    let picked = boxes.filter((b) => b.checked).map((b) => b.value);

    /* The main service counts toward the cap, so the extras allowance is one
       less. At the ceiling the unticked boxes are disabled rather than silently
       ignored — a tick that does nothing is the worst of the three options. */
    const room = Math.max(0, cap - 1);
    if (picked.length > room) {
      // Keep the earliest choices; untick whatever went over.
      const keep = new Set(picked.slice(0, room));
      boxes.forEach((b) => { if (b.checked && !keep.has(b.value)) b.checked = false; });
      picked = [...keep];
    }
    boxes.forEach((b) => { b.disabled = !b.checked && picked.length >= room; });
    extrasValue.value = picked.join(',');

    if (extrasHint) {
      const left = room - picked.length;
      extrasHint.textContent = picked.length
        ? (left > 0
          ? picked.length + ' added · you can add ' + left + ' more · one professional, one visit'
          : picked.length + ' added · that is the most for this category · one professional, one visit')
        : 'Optional. Add up to ' + room + ' more and one professional handles all of them in a single visit.';
    }
  }

  function renderExtras() {
    if (!extrasWrap || !extrasBox || !extrasValue) return;
    const cap = categoryCap(activeCategory);
    const chosen = {};
    chosenExtras().forEach((id) => { chosen[id] = true; });
    const main = serviceSelect.value;

    // One service per booking here, so there is nothing to offer and the block
    // should not exist rather than appear and refuse.
    if (!activeCategory || cap <= 1) {
      extrasWrap.classList.add('jw-hidden');
      extrasBox.innerHTML = '';
      extrasValue.value = '';
      return;
    }

    const seen = new Set();
    const html = [];
    (activeCategory.services || []).forEach((svc) => {
      const key = (svc.name || '').toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      if (String(svc._id) === String(main)) return;   // never offer the main one twice
      const id = String(svc._id);
      const label = String(svc.name).replace(/[&<>"]/g, (c) => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]
      ));
      html.push('<label class="book-extra"><input type="checkbox" value="' + id + '"'
        + (chosen[id] ? ' checked' : '') + ' /><span>' + label + '</span></label>');
    });

    extrasBox.innerHTML = html.join('');
    extrasWrap.classList.toggle('jw-hidden', html.length === 0);
    syncExtras();
  }

  if (extrasBox) extrasBox.addEventListener('change', function () { syncExtras(); refreshEstimate(); });
  /* Changing the MAIN service rebuilds the list, because the main one must not
     also be offered as an extra — and whatever was already ticked survives it. */
  if (serviceSelect) serviceSelect.addEventListener('change', function () { renderExtras(); refreshEstimate(); });

  /* ── WHAT WILL THIS COST ──────────────────────────────────────────────────
     Every booking used to go out with no figure on it. A client found out what
     the job cost when a worker was standing in their hallway, so the decision
     to book was made blind and the first conversation on arrival was about
     money.

     Two things make this honest rather than a sales number: it is a RANGE, and
     it says in the same breath that the exact figure is agreed in person. The
     server writes that sentence (utils/estimator.js → estimateSentence) so
     that no surface has to remember to say what an estimate is not.

     PROPERTY TYPE CHANGES IT, which is the whole point — full building wiring
     in a bungalow is not the same job as in a school — so the picker is one of
     the triggers.

     Entirely best-effort: a failed estimate leaves the panel hidden and the
     form works exactly as it did before. Nothing here can block a booking. */
  const estimateWrap = document.getElementById('reqEstimate');
  const estimateBody = document.getElementById('reqEstimateBody');
  let estimateSeq = 0;
  let estimateTimer = null;

  function selectedServiceIds() {
    const ids = [];
    if (serviceSelect && serviceSelect.value) ids.push(serviceSelect.value);
    chosenExtras().forEach(function (id) { if (ids.indexOf(id) === -1) ids.push(id); });
    return ids;
  }

  async function runEstimate() {
    if (!estimateWrap || !estimateBody) return;
    const ids = selectedServiceIds();
    if (!ids.length) { estimateWrap.classList.add('jw-hidden'); return; }

    /* Last request wins. Ticking three services fires three of these and they
       can come back out of order, which would leave the client reading the
       price of a selection they no longer have. */
    const mine = ++estimateSeq;
    const propOpt = propertyTypeSelect && propertyTypeSelect.selectedOptions
      && propertyTypeSelect.selectedOptions[0];
    const propId = propOpt ? (propOpt.dataset.id || '') : '';

    try {
      const res = await fetch('/api/estimate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serviceIds: ids, propertyTypeId: propId || undefined }),
      });
      if (!res.ok) throw new Error('estimate unavailable');
      const json = await res.json();
      if (mine !== estimateSeq) return;
      const d = (json && json.data) || {};

      /* An on-site job with no building picked yet gets the prompt rather than
         a number, because a figure that changes the moment they choose reads
         as a bait. */
      if (d.propertyTypeRequired && !propId) {
        estimateBody.textContent = 'Choose a property type and EBUTECH will show you the expected price.';
        estimateWrap.classList.remove('jw-hidden');
        return;
      }
      estimateBody.textContent = d.sentence || '';
      estimateWrap.classList.toggle('jw-hidden', !d.sentence);
    } catch (err) {
      if (mine !== estimateSeq) return;
      estimateWrap.classList.add('jw-hidden');
    }
  }

  /* Debounced: ticking four extras is one question, not four. */
  function refreshEstimate() {
    if (estimateTimer) clearTimeout(estimateTimer);
    estimateTimer = setTimeout(runEstimate, 220);
  }

  /* ── THE PROPERTY TYPES COME FROM THE DATABASE ────────────────────────────
     They used to be four arrays in the page and a fifth copy in a validator
     whitelist, with a comment reading "MUST stay in sync with". The options
     rendered server-side are now a FALLBACK — if this fetch fails the form
     still submits and the server resolves the label by name — and the ids this
     attaches are what put the booking in the right cell of the price grid. */
  async function loadPropertyTypes() {
    if (!propertyTypeSelect) return;
    const seg = (segmentInput && segmentInput.value) || '';
    try {
      const res = await fetch('/api/property-types' + (seg ? '?segment=' + encodeURIComponent(seg) : ''));
      if (!res.ok) throw new Error('property types unavailable');
      const json = await res.json();
      const list = (json && json.data) || [];
      if (!list.length) return;   // keep the server-rendered fallback

      const previous = propertyTypeSelect.value;
      const first = propertyTypeSelect.options[0];
      propertyTypeSelect.innerHTML = '';
      propertyTypeSelect.appendChild(first || new Option('Property Type *', '', true, true));
      list.forEach(function (t) {
        const opt = document.createElement('option');
        /* The VALUE stays the name, so everything that reads this select —
           including the saved-address prefill, which matches on text — keeps
           working. The id rides along in a data attribute. */
        opt.value = t.name;
        opt.textContent = t.name;
        opt.dataset.id = t.id;
        if (t.hint) opt.title = t.hint;
        propertyTypeSelect.appendChild(opt);
      });
      if (previous) {
        const match = Array.prototype.find.call(propertyTypeSelect.options,
          function (o) { return o.value === previous; });
        if (match) propertyTypeSelect.value = previous;
      }
    } catch (err) {
      /* The fallback options are already in the page. Nothing to do. */
    }
  }

  if (propertyTypeSelect) propertyTypeSelect.addEventListener('change', refreshEstimate);
  loadPropertyTypes();

  function preselectCategoryFromURL() {
    try {
      const params = new URLSearchParams(window.location.search);
      const wantCat = (params.get('category') || '').trim().toLowerCase();
      if (!wantCat) return;
      const cat = serviceCatalogue.find((c) => (c.name || '').toLowerCase() === wantCat);
      if (!cat) return;
      categorySelect.value = cat._id;
      categorySelect.dispatchEvent(new Event('change')); // builds the flat service list

      // Pre-select the specific service if the deep-link names one.
      const wantSvc = (params.get('service') || '').trim().toLowerCase();
      if (wantSvc) {
        const opt = [...serviceSelect.options].find((o) => o.textContent.toLowerCase() === wantSvc);
        if (opt) serviceSelect.value = opt.value;
      }

      // Scroll straight to the form itself (not the contact-info block above it).
      const target = document.getElementById('request-form') || contactFormWrap;
      if (target) setTimeout(() => target.scrollIntoView({ behavior: 'smooth', block: 'start' }), 350);
    } catch (_) { /* non-critical */ }
  }

  loadServiceCatalogue();

  if (categorySelect) {
    categorySelect.addEventListener('change', () => {
      const cat = serviceCatalogue.find((c) => c._id === categorySelect.value);
      populateServices(cat);
    });
  }

  if (submitBtn && contactFormWrap) {
    const nextBtn = document.getElementById('nextBtn');
    const backBtn = document.getElementById('backBtn');
    const step1 = document.getElementById('bookStep1');
    const step2 = document.getElementById('bookStep2');
    const progress = document.getElementById('bookProgress');
    const emailInput = document.getElementById('reqEmail');
    const consentCheckbox = document.getElementById('reqConsent');

    // Step 1 = what & where; Step 2 = your details.
    const step1Selects = [categorySelect, serviceSelect, propertyTypeSelect, stateSelect];
    const step1Text = ['reqAddress'].map((id) => document.getElementById(id));
    const step2Text = ['reqName', 'reqEmail', 'reqPhone', 'reqMessage'].map((id) => document.getElementById(id));

    // Pre-fill the booking for a signed-in client, so they don't retype details
    // we already hold. Same-origin, so the cjwt cookie authenticates it;
    // signed-out or unauthenticated just leaves the fields blank. Never
    // overwrites something the person has already typed.
    fetch('/api/client/auth/me', { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        const c = body && body.data && (body.data.client || body.data);
        if (!c) return;
        const setIfEmpty = (id, val) => {
          const el = document.getElementById(id);
          if (el && !el.value.trim() && val) el.value = val;
        };
        setIfEmpty('reqName', c.fullName);
        setIfEmpty('reqEmail', c.email);
        setIfEmpty('reqPhone', c.phone);
        applySavedAddresses(c.addresses || []);
      })
      .catch(() => { /* booking works fine signed-out */ });

    // Saved addresses: pre-fill the default one, and when the client has more
    // than one, drop a picker above the address field so they just choose which
    // place this booking is for (with an "Enter a new address" escape hatch)
    // instead of retyping it.
    function applySavedAddresses(addresses) {
      if (!addresses || !addresses.length) return;
      const addrInput = document.getElementById('reqAddress');
      if (!addrInput) return;

      const fillFrom = (a) => {
        if (!a) return;
        if (a.address) addrInput.value = a.address;
        if (a.state && stateSelect) {
          const m = Array.prototype.find.call(stateSelect.options,
            (o) => o.value === a.state || o.textContent === a.state);
          if (m && !m.disabled) stateSelect.value = m.value; // don't prefill an unavailable region
        }
        if (a.propertyType && propertyTypeSelect) {
          const pm = Array.prototype.find.call(propertyTypeSelect.options,
            (o) => o.value === a.propertyType || o.textContent === a.propertyType);
          if (pm) propertyTypeSelect.value = pm.value;
        }
      };

      const def = addresses.find((a) => a.isDefault) || addresses[0];
      if (!addrInput.value.trim()) fillFrom(def);

      // One address: prefill is enough. Two or more: offer the picker (once).
      if (addresses.length < 2 || document.getElementById('reqSavedAddr')) return;

      const field = document.createElement('div');
      field.className = 'form-field full-span';
      const lbl = document.createElement('label');
      lbl.className = 'form-field-label';
      lbl.setAttribute('for', 'reqSavedAddr');
      lbl.textContent = 'Use a saved address';
      const sel = document.createElement('select');
      sel.className = 'form-input full-span';
      sel.id = 'reqSavedAddr';
      addresses.forEach((a, i) => {
        const o = document.createElement('option');
        o.value = String(i);
        o.textContent = ((a.label ? a.label + ' — ' : '') + (a.address || '')).slice(0, 90);
        if (a === def) o.selected = true;
        sel.appendChild(o);
      });
      const newOpt = document.createElement('option');
      newOpt.value = '__new';
      newOpt.textContent = 'Enter a new address';
      sel.appendChild(newOpt);
      field.appendChild(lbl);
      field.appendChild(sel);
      addrInput.parentNode.insertBefore(field, addrInput);

      sel.addEventListener('change', () => {
        if (sel.value === '__new') { addrInput.value = ''; addrInput.focus(); }
        else fillFrom(addresses[Number(sel.value)]);
      });
    }

    function markInvalid(el, invalid) {
      if (!el) return;
      el.style.borderColor = invalid ? '#e53935' : '';
    }

    // Requires text before @, text after @, then a dot and a 2+ char TLD —
    // so "augustus@gmail" (no ".com") and "a@b.c" are rejected.
    const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

    // Step 1 validation (service, property type, state, address).
    function validateStep1() {
      let firstMsg = '';
      const fail = (msg) => { if (!firstMsg) firstMsg = msg; };
      step1Selects.forEach((select) => {
        const invalid = !select.value;
        markInvalid(select, invalid);
        if (invalid) fail('Please choose your service, property type and state.');
      });
      step1Text.forEach((input) => {
        const invalid = !input.value.trim();
        markInvalid(input, invalid);
        if (invalid) fail('Please add the address where the service is needed.');
      });
      return firstMsg;
    }

    // Step 2 validation (name, phone, email, message, consent).
    function validateStep2() {
      let firstMsg = '';
      const fail = (msg) => { if (!firstMsg) firstMsg = msg; };
      step2Text.forEach((input) => {
        const value = input.value.trim();
        const badEmail = input === emailInput && value && !EMAIL_RE.test(value);
        const invalid = !value || badEmail;
        markInvalid(input, invalid);
        if (badEmail)     fail('Please enter a valid email address, e.g. name@example.com');
        else if (invalid) fail('Please fill in your name, phone, email and a short description.');
      });
      const consentRow = document.querySelector('.form-consent-row');
      if (!consentCheckbox.checked) {
        if (consentRow) consentRow.style.color = '#e53935';
        fail('Please tick the consent box so we can contact you about your request.');
      } else if (consentRow) {
        consentRow.style.color = '';
      }
      return firstMsg;
    }

    function setStep(n) {
      const onTwo = n === 2;
      step1.hidden = onTwo;
      step2.hidden = !onTwo;
      if (progress) {
        progress.querySelectorAll('.book-progress-step').forEach((el) => {
          el.classList.toggle('is-active', Number(el.dataset.step) <= n);
        });
      }
      const top = document.getElementById('request-form') || contactFormWrap;
      if (top) top.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    // Set once from the URL: the account's "Book <name> again" link.
    const repeatFromCode = (function () {
      try {
        const v = String(new URLSearchParams(location.search).get('repeatFrom') || '')
          .trim().toUpperCase();
        return /^EBU-[A-Z0-9]{6}$/.test(v) ? v : '';
      } catch (e) { return ''; }
    })();

    // Say who is being requested, and promise no more than we can deliver:
    // EBUTECH assigns by hand and the person may simply not be free.
    (function showRepeatBanner() {
      if (!repeatFromCode) return;
      let who = '';
      try {
        who = String(new URLSearchParams(location.search).get('repeatName') || '')
          .replace(/[<>&"']/g, '').slice(0, 60).trim();
      } catch (e) {}
      const host = document.getElementById('request-form');
      if (!host) return;
      const el = document.createElement('div');
      el.className = 'repeat-banner';
      el.innerHTML = '<strong>' + (who ? 'Requesting ' + who : 'Requesting your previous professional') +
        '</strong><span>We will try to send them. If they are not available we will ' +
        'assign another verified professional and tell you who is coming.</span>';
      host.insertBefore(el, host.firstChild);
    })();

    function buildFormData() {
      const fd = new FormData();
      fd.append('name', document.getElementById('reqName').value.trim());
      fd.append('email', document.getElementById('reqEmail').value.trim());
      fd.append('phone', document.getElementById('reqPhone').value.trim());
      fd.append('serviceCategoryId', categorySelect.value);
      /* The main service first, then the extras — order is kept, and the first
         is what the admin, the worker and the tracker all lead with.
         `specificServiceId` is still sent so nothing that reads only that
         breaks; the server takes both and de-duplicates. */
      fd.append('specificServiceId', serviceSelect.value);
      [serviceSelect.value].concat(chosenExtras())
        .filter((v, i, a) => v && a.indexOf(v) === i)
        .forEach((id) => fd.append('specificServiceIds', id));
      fd.append('state', stateSelect.value);
      fd.append('address', document.getElementById('reqAddress').value.trim());
      fd.append('segment', (segmentInput && segmentInput.value) || 'general');
      const propertyType = propertyTypeSelect.value;
      if (propertyType) fd.append('propertyType', propertyType);
      /* The id too, where the list came from the API, so the booking lands in
         the right cell of the price grid without the server having to match a
         label by name. The name is still sent and still resolves on its own —
         this is the precise route, not the only one. */
      const propSel = propertyTypeSelect.selectedOptions && propertyTypeSelect.selectedOptions[0];
      if (propSel && propSel.dataset && propSel.dataset.id) {
        fd.append('propertyTypeId', propSel.dataset.id);
      }
      const preferredDate = document.getElementById('reqDate').value;
      if (preferredDate) fd.append('preferredDate', preferredDate);
      fd.append('message', document.getElementById('reqMessage').value.trim());
      fd.append('consent', consentCheckbox.checked ? 'true' : 'false');

      // "Book <name> again" arrives from the account as ?repeatFrom=<code>.
      // It is the tracking code of a PREVIOUS booking, never a worker id: the
      // server resolves the professional from it after checking that booking
      // really belongs to this phone or email. Validated here too so a
      // hand-edited URL cannot put junk into the request.
      if (repeatFromCode) fd.append('repeatFromCode', repeatFromCode);

      const fileInput = document.getElementById('reqAttachments');
      if (fileInput && fileInput.files) {
        [...fileInput.files].forEach((file) => fd.append('attachments', file));
      }
      return fd;
    }

    function resetForm() {
      [...step1Text, ...step2Text].forEach((input) => { input.value = ''; markInvalid(input, false); });
      document.getElementById('reqDate').value = '';
      document.getElementById('reqAttachments').value = '';
      consentCheckbox.checked = false;
      const consentRow = document.querySelector('.form-consent-row');
      if (consentRow) consentRow.style.color = '';
      step1Selects.forEach((select) => { select.selectedIndex = 0; markInvalid(select, false); });
      serviceSelect.innerHTML = '<option value="" disabled selected>Select a Service Category first</option>';
      serviceSelect.disabled = true;
      activeCategory = null;
      renderExtras();
      setStep(1);
    }

    // Step navigation
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        const err = validateStep1();
        if (err) { showFormMessage(err, 'error'); return; }
        if (formSuccess) formSuccess.style.display = 'none';
        setStep(2);
      });
    }
    if (backBtn) backBtn.addEventListener('click', () => setStep(1));

    submitBtn.addEventListener('click', async () => {
      // Guard both steps (step 1 was validated on Continue, but re-check in case).
      const err = validateStep1() || validateStep2();
      if (err) {
        if (validateStep1()) setStep(1);
        showFormMessage(err, 'error');
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = 'Sending…';

      try {
        const response = await fetch(`${API_BASE}/api/contact`, {
          method: 'POST',
          body: buildFormData(), // multipart/form-data — browser sets the boundary header automatically
        });

        const raw = await response.text();
        let data = null;
        if (raw) {
          try {
            data = JSON.parse(raw);
          } catch (parseErr) {
            throw new Error('Server returned an unexpected response. Is the backend running?');
          }
        }

        if (!response.ok) {
          throw new Error(data?.message || `Submission failed (status ${response.status}).`);
        }

        var trackCode = data && data.data && data.data.trackingCode;
        if (trackCode && formSuccess) {
          // Show the booking reference + a link to the tracker, and leave it
          // on screen (don't auto-hide) so the client can note the code.
          var trackHref = (data.data.trackUrl) || ('/track?code=' + trackCode);
          formSuccess.style.display = 'block';
          formSuccess.style.background = '#e8f8e8';
          formSuccess.style.borderColor = '#4caf50';
          formSuccess.style.color = '#2e7d32';
          formSuccess.innerHTML =
            "<strong>Thank you! We'll be in touch shortly.</strong><br>" +
            'Your booking reference is <strong>' + trackCode + '</strong>. ' +
            '<a href="' + trackHref + '" style="color:#1c7a41;font-weight:700;text-decoration:underline;">Track your booking &rarr;</a>';
          setTimeout(resetForm, 600);
        } else {
          showFormMessage("Thank you! We'll be in touch shortly.", 'success');
          setTimeout(resetForm, 600);
          setTimeout(() => {
            if (formSuccess) formSuccess.style.display = 'none';
          }, 6000);
        }
      } catch (err2) {
        showFormMessage(`${err2.message}`, 'error');
      } finally {
        submitBtn.disabled = false;
        submitBtn.innerHTML = 'Submit Request <span class="btn-arrow">→</span>';
      }
    });

    // Clear red border on correction
    [...step1Selects, ...step1Text, ...step2Text].forEach((input) => {
      input.addEventListener('input', () => markInvalid(input, false));
      input.addEventListener('change', () => markInvalid(input, false));
    });
  }

  /* ---------------------------------------------------------
     7. DYNAMIC TESTIMONIALS from API
     --------------------------------------------------------- */
  async function loadTestimonials() {
    const grid = document.querySelector('.testimonials-grid');
    if (!grid) return;

    try {
      const res = await fetch(`${API_BASE}/api/testimonials`);
      if (!res.ok) return; // Fall back to static HTML on error

      const raw = await res.text();
      if (!raw) return; // Empty body — fall back to static HTML
      let data;
      try {
        data = JSON.parse(raw);
      } catch (parseErr) {
        return; // Non-JSON response — fall back to static HTML
      }
      if (!data.data || data.data.length === 0) return;

      grid.innerHTML = data.data
        .map(
          (t) => `
        <div class="testimonial-card reveal">
          <div class="stars">${'★'.repeat(t.rating)}${'☆'.repeat(5 - t.rating)}</div>
          <p>"${t.testimonial}"</p>
          <div class="testimonial-footer">
            <div class="client-info">
              <strong>— ${t.clientName}</strong>
              <span>${t.company || t.industry}</span>
            </div>
            <div class="quote-icon">"</div>
          </div>
        </div>
      `
        )
        .join('');

      // Re-run scroll reveal on newly inserted cards
      if (!prefersReducedMotion) {
        const observer = new IntersectionObserver(
          (entries) => {
            entries.forEach((entry) => {
              if (entry.isIntersecting) {
                entry.target.classList.add('visible');
                observer.unobserve(entry.target);
              }
            });
          },
          { threshold: 0.12 }
        );
        grid.querySelectorAll('.testimonial-card').forEach((el) => observer.observe(el));
      }
    } catch (_) {
      // Silently fall back to static HTML if API unavailable
    }
  }

  loadTestimonials();

  /* ---------------------------------------------------------
     8. CURRENT YEAR IN FOOTER
     --------------------------------------------------------- */
  const footerCopy = document.querySelector('.footer-copy');
  if (footerCopy) {
    const currentYear = new Date().getFullYear();
    footerCopy.textContent = footerCopy.textContent.replace(/\d{4}/, currentYear);
  }

  /* ---------------------------------------------------------
     9. CMS SITE CONTENT — inject editable content from admin
     --------------------------------------------------------- */
  async function loadSiteContent() {
    try {
      const res  = await fetch(API_BASE + '/api/site-content');
      if (!res.ok) return;
      const { data } = await res.json();
      if (!data) return;

      // Hero section — the headline & subheading are fixed brand copy in the
      // page (kept all-white, no gold accent), so they are intentionally NOT
      // overridden from the CMS. Only the CTA button label is synced.
      if (data.hero) {
        const h = data.hero;
        const cta = document.getElementById('heroCta');
        if (cta && h.ctaText) cta.childNodes[0].textContent = h.ctaText + ' ';
      }

      // About section
      if (data.about) {
        const a = data.about;
        const aboutEyebrow = document.getElementById('aboutEyebrow');
        const aboutHeading = document.getElementById('aboutHeading');
        const aboutP1      = document.getElementById('aboutP1');
        const aboutP2      = document.getElementById('aboutP2');
        if (aboutEyebrow && a.eyebrow)    aboutEyebrow.textContent = a.eyebrow;
        if (aboutHeading && a.heading)    aboutHeading.textContent = a.heading;
        if (aboutP1      && a.paragraph1) aboutP1.textContent      = a.paragraph1;
        if (aboutP2      && a.paragraph2) aboutP2.textContent      = a.paragraph2;
      }

      // Contact / phone
      if (data.contact) {
        const c = data.contact;
        const navPhone     = document.getElementById('navPhone');
        const navPhoneText = document.getElementById('navPhoneText');
        if (navPhone     && c.phoneRaw) navPhone.href        = 'tel:' + c.phoneRaw;
        if (navPhoneText && c.phone)    navPhoneText.textContent = c.phone;
      }
    } catch (_) {
      // Silently ignore — page static content is already in the HTML
    }
  }

  loadSiteContent();

})();

/* ═══════════════════════════════════════════════════════════════════
   SCROLL BANNER
   Shows when user scrolls past the hero section, hides when back
   at the top. Can be dismissed once per page session.
   ═══════════════════════════════════════════════════════════════════ */
(function () {
  const banner   = document.getElementById('scrollBanner');
  const navbar   = document.getElementById('navbar');

  // Personal section only — skip Business pages entirely
  if (navbar && navbar.dataset.mode === 'business') return;
  // Skip Services and Book a Service — the banner is redundant there
  if (document.getElementById('svcGrid') || document.getElementById('request-form')) return;

  const hero     = document.getElementById('home') || document.querySelector('.page-hero');
  if (!banner || !hero) return;

  let dismissed  = false;
  let isVisible  = false;

  function showBanner() {
    if (dismissed || isVisible) return;
    isVisible = true;
    banner.classList.remove('is-dismissed');
    if (navbar) navbar.classList.add('nav-hidden');
    // Tiny rAF ensures transition fires (avoids display: none flash)
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        banner.classList.add('is-visible');
        banner.removeAttribute('aria-hidden');
      });
    });
  }

  function hideBanner() {
    if (!isVisible) return;
    isVisible = false;
    banner.classList.remove('is-visible');
    banner.setAttribute('aria-hidden', 'true');
    if (navbar) navbar.classList.remove('nav-hidden');
  }

  // Use IntersectionObserver — fires when hero bottom leaves viewport
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) {
          // Hero is fully off screen → show banner
          showBanner();
        } else {
          // Hero is back in view → hide banner (unless dismissed)
          hideBanner();
        }
      });
    },
    {
      root: null,
      // Fire when hero has scrolled 100% out of view
      threshold: 0,
      rootMargin: '0px 0px 0px 0px',
    }
  );

  observer.observe(hero);

  /* CTA — smooth-scroll when it points INSIDE this page, navigate otherwise.
     This used to pass the href straight to querySelector, which was fine while
     the banner pointed at "#contact" and became a thrown SyntaxError the day it
     pointed at a path: "/book-a-service" is not a valid selector. The link
     still worked, by accident — the throw happened before preventDefault, so
     the browser followed the href — while logging an exception on every click
     and never running the dismissal below it. Only an id fragment is a
     same-page target. */
  const cta = banner.querySelector('.scroll-banner-cta');
  if (cta) {
    cta.addEventListener('click', (e) => {
      const href = cta.getAttribute('href') || '';
      const target = href.charAt(0) === '#' && href.length > 1
        ? document.getElementById(href.slice(1))
        : null;
      if (target) {
        e.preventDefault();
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        // Slight delay then dismiss so it doesn't feel abrupt
        setTimeout(() => {
          dismissed = true;
          banner.classList.add('is-dismissed');
          banner.classList.remove('is-visible');
          banner.setAttribute('aria-hidden', 'true');
          if (navbar) navbar.classList.remove('nav-hidden');
        }, 400);
      }
    });
  }

})();

/* ═══════════════════════════════════════════════════════════════════
   AUTO-HIDE NAVBAR (interior pages)
   Once you scroll past the hero, the fixed navbar smoothly slides up and
   hides; it slides back when you return to the hero. Position-based with a
   hysteresis gap + rAF throttle so small scrolls never flicker.
   Excluded: the home page (its navbar is absolute and scrolls away with the
   hero) and the Services page (self-managed in services-page.js).
   ═══════════════════════════════════════════════════════════════════ */
(function () {
  var navbar = document.getElementById('navbar');
  if (!navbar) return;
  if (navbar.classList.contains('navbar-overlay')) return; // home
  if (document.getElementById('svcGrid')) return;          // services (self-managed)

  var hero = document.querySelector('.page-hero') || document.querySelector('section');
  if (!hero) return;

  var hidden = false;
  function threshold() { return hero.offsetTop + hero.offsetHeight - 64; }
  function setHidden(h) {
    if (h === hidden) return;
    hidden = h;
    navbar.classList.toggle('nav-hidden', h);
  }
  function update() {
    var y = window.pageYOffset, t = threshold();
    if (!hidden && y > t) setHidden(true);
    else if (hidden && y < t - 90) setHidden(false); // hysteresis
  }
  var ticking = false;
  window.addEventListener('scroll', function () {
    if (!ticking) { ticking = true; requestAnimationFrame(function () { update(); ticking = false; }); }
  }, { passive: true });
  window.addEventListener('resize', update, { passive: true });
  update();
})();

/* ═══════════════════════════════════════════════════════════════════
   NEWSLETTER SIGNUP (footer)
   Posts the email to /api/subscribe and shows an inline status message.
   ═══════════════════════════════════════════════════════════════════ */
(function () {
  var form = document.getElementById('newsletterForm');
  if (!form) return;

  var email  = document.getElementById('nlEmail');
  var btn    = document.getElementById('nlBtn');
  var msg    = document.getElementById('nlMsg');
  var source = document.getElementById('nlSource');
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  function setMsg(text, type) {
    msg.textContent = text;
    msg.className = 'footer-nl-msg' + (type ? ' is-' + type : '');
  }

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    var value = (email.value || '').trim();

    if (!EMAIL_RE.test(value)) {
      setMsg('Please enter a valid email address.', 'error');
      email.focus();
      return;
    }

    btn.disabled = true;
    var original = btn.textContent;
    btn.textContent = 'Subscribing…';

    try {
      var res = await fetch('/api/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: value, source: source ? source.value : 'personal' }),
      });

      var raw = await res.text();
      var data = null;
      if (raw) { try { data = JSON.parse(raw); } catch (e2) { /* ignore */ } }

      if (!res.ok) {
        throw new Error((data && data.message) || 'Something went wrong. Please try again.');
      }

      setMsg((data && data.message) || 'You are subscribed. Thank you!', 'success');
      form.reset();
    } catch (err) {
      setMsg(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  });
})();
