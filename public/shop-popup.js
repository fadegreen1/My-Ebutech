/* shop-popup.js: the main site's EBUTECH products card.
 *
 * WHAT THE OWNER ASKED FOR. A popup on the main website that advertises the
 * EBUTECH products, one after another in a random order: the photo, the
 * name, the price, and "See specs", which opens that product in the public
 * shop (/shop, open without signing in).
 *
 * HOW IT STAYS AN AD AND NOT A NUISANCE
 *   · A card at the bottom, never a wall over the page, and only after the
 *     visitor has had a few seconds with what they came for (on a phone,
 *     only once they have scrolled past the hero and its Book a Service).
 *   · Once per visit (sessionStorage), and not again for a day once it is
 *     closed or used (localStorage). Both fail quietly in a private window.
 *   · Only on the pages the footer allows (views/partials/footer.ejs):
 *     never over a form someone is filling in, never on a legal page.
 *   · Only products somebody can buy AND that are worth showing: the same
 *     70% rule as the app and the account (utils/shopShowcase.js): a photo,
 *     a name, a price and stock. The server says so on each product
 *     (`showcase.ready`); this checks the four again. A product with no
 *     photo hid the picture column and the phone layout squeezed its name
 *     into the 108px left behind, one word per line (the owner's
 *     screenshot). Only while the shop is taking orders.
 *   · It moves on by itself every few seconds, pauses while the pointer or
 *     focus is on it, and does not move at all for prefers-reduced-motion.
 *
 * SAFE BY CONSTRUCTION. Every product field is set with textContent; a photo
 * is used only from https, our own origin or an inline image; the product's address is built
 * from a slug that must look like one. The shop's address comes from the
 * page (data-shop, siteConfig.LINKS.shop): rule 1.
 */
(function () {
  'use strict';

  var me = document.currentScript;
  var SHOP = (me && me.getAttribute('data-shop')) || '';
  if (!SHOP || SHOP.charAt(0) !== '/') return;

  var SEEN_KEY = 'ebutech_shop_popup_v1';     // localStorage: closed or used at (ms)
  var VISIT_KEY = 'ebutech_shop_popup_visit';  // sessionStorage: shown this visit
  var QUIET_MS = 24 * 60 * 60 * 1000;
  var DELAY_MS = 7000;
  var STEP_MS = 4500;

  function get(store, k) { try { return window[store].getItem(k); } catch (e) { return null; } }
  function set(store, k, v) { try { window[store].setItem(k, v); } catch (e) { /* private window */ } }

  var closedAt = Number(get('localStorage', SEEN_KEY)) || 0;
  if (Date.now() - closedAt < QUIET_MS) return;
  if (get('sessionStorage', VISIT_KEY)) return;

  var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function naira(n) {
    return typeof n === 'number' && isFinite(n) ? '₦' + Math.round(n).toLocaleString('en-NG') : '';
  }
  /* The small size (the card is 340px wide), from https, our own origin, or
     an inline image (an <img> cannot run anything a data: image carries). */
  function photoOf(p) {
    var im = p && p.images && p.images[0];
    var u = im && (im.thumb || im.url);
    if (typeof u !== 'string') return '';
    u = u.trim();
    return /^https:\/\//i.test(u) || /^\/(?![\/\\])/.test(u)
      || /^data:image\/(?:png|jpe?g|webp|gif|svg\+xml);base64,/i.test(u) ? u : '';
  }
  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i -= 1) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function build(products) {
    var i = 0;
    var timer = null;
    var paused = false;

    var card = el('aside', 'shop-pop');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'EBUTECH STORE');

    var close = el('button', 'shop-pop-x');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close');
    close.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

    var media = el('div', 'shop-pop-media');
    var img = el('img', 'shop-pop-img');
    img.alt = '';
    img.decoding = 'async';
    media.appendChild(img);

    var body = el('div', 'shop-pop-body');
    var eyebrow = el('div', 'shop-pop-eyebrow', 'EBUTECH STORE');
    var name = el('div', 'shop-pop-name');
    var price = el('div', 'shop-pop-price');
    var now = el('span', 'shop-pop-now');
    var was = el('s', 'shop-pop-was');
    price.appendChild(now);
    price.appendChild(was);

    var foot = el('div', 'shop-pop-foot');
    var go = el('a', 'shop-pop-go', 'View');
    var dots = el('div', 'shop-pop-dots');
    products.forEach(function (p, k) {
      var d = el('button', 'shop-pop-dot');
      d.type = 'button';
      d.setAttribute('aria-label', 'Show ' + p.name);
      d.addEventListener('click', function () { show(k); restart(); });
      dots.appendChild(d);
    });
    if (products.length < 2) dots.hidden = true;
    foot.appendChild(go);
    foot.appendChild(dots);

    body.appendChild(eyebrow);
    body.appendChild(name);
    body.appendChild(price);
    body.appendChild(foot);
    card.appendChild(close);
    card.appendChild(media);
    card.appendChild(body);

    function show(k) {
      i = (k + products.length) % products.length;
      var p = products[i];
      card.classList.remove('is-in');
      // A frame, so the crossfade restarts for the next product.
      void card.offsetWidth;
      img.src = photoOf(p);
      img.alt = p.name;
      name.textContent = p.name;
      now.textContent = naira(p.priceNaira);
      was.textContent = p.compareAtNaira && p.compareAtNaira > p.priceNaira ? naira(p.compareAtNaira) : '';
      // The product's own address (utils/storeSeo.js), the one search links to.
      go.href = SHOP + '/' + p.slug;
      go.setAttribute('aria-label', 'See specs for ' + p.name);
      Array.prototype.forEach.call(dots.children, function (d, k2) {
        d.classList.toggle('is-on', k2 === i);
        d.setAttribute('aria-current', k2 === i ? 'true' : 'false');
      });
      card.classList.add('is-in');
    }
    function tick() { if (!paused) show(i + 1); }
    function restart() {
      if (timer) clearInterval(timer);
      timer = null;
      if (!still && products.length > 1) timer = setInterval(tick, STEP_MS);
    }
    function dismiss() {
      set('localStorage', SEEN_KEY, String(Date.now()));
      if (timer) clearInterval(timer);
      card.classList.remove('is-up');
      setTimeout(function () { if (card.parentNode) card.parentNode.removeChild(card); }, still ? 0 : 320);
      document.removeEventListener('keydown', onKey);
    }
    function onKey(e) { if (e.key === 'Escape') dismiss(); }

    close.addEventListener('click', dismiss);
    go.addEventListener('click', function () { set('localStorage', SEEN_KEY, String(Date.now())); });
    ['mouseenter', 'focusin', 'touchstart'].forEach(function (ev) {
      card.addEventListener(ev, function () { paused = true; }, { passive: true });
    });
    ['mouseleave', 'focusout'].forEach(function (ev) {
      card.addEventListener(ev, function () { paused = false; });
    });
    document.addEventListener('keydown', onKey);

    document.body.appendChild(card);
    show(0);
    set('sessionStorage', VISIT_KEY, '1');
    requestAnimationFrame(function () { card.classList.add('is-up'); });
    restart();
  }

  function start() {
    fetch('/api/shop/products', { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || d.checkoutOpen === false || !Array.isArray(d.data)) return;
        var buyable = d.data.filter(function (p) {
          var complete = p && typeof p.name === 'string' && p.name.trim()
            && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(p.slug || ''))
            && typeof p.priceNaira === 'number' && p.priceNaira > 0
            && !(p.availability && p.availability.state === 'out_of_stock')
            && !!photoOf(p);
          // The server's verdict when it gives one; the four checks either way.
          return complete && !(p.showcase && p.showcase.ready === false);
        });
        if (buyable.length) build(shuffle(buyable).slice(0, 8));
      })
      .catch(function () { /* no card: the page is the point */ });
  }

  /* After the page has settled and the visitor has had a moment with it.
     ON A PHONE, ALSO NOT OVER THE HERO: the card sits where the hero's own
     "Book a Service" is, which is the page's first job. So a phone waits
     until the visitor has scrolled past the first screen. */
  var started = false;
  function clear() { return window.innerWidth > 900 || window.scrollY > window.innerHeight * 0.6; }
  function go() {
    if (started) return;
    if (!clear()) return;
    started = true;
    window.removeEventListener('scroll', go);
    start();
  }
  function later() {
    setTimeout(function () {
      go();
      if (!started) window.addEventListener('scroll', go, { passive: true });
    }, DELAY_MS);
  }
  if (document.readyState === 'complete') later();
  else window.addEventListener('load', later);
})();
