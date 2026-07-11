/* ============================================================
   EBUTECH — Hero background slideshow
   Cycles through professional service images behind the hero
   content. Crossfade + slow horizontal pan; auto, infinite loop.
   - Serves WebP where supported, JPEG otherwise.
   - Lazy-loads every slide except the first (which is inlined in
     the HTML for a fast first paint / no layout shift).
   - Respects prefers-reduced-motion (static first image, no cycle).
   ============================================================ */
(function () {
  'use strict';

  var bg = document.getElementById('heroBg');
  if (!bg) return;

  var slides = Array.prototype.slice.call(bg.querySelectorAll('.hero-slide'));
  if (!slides.length) return;

  var SLIDE_MS = 6000;       // ~6s per slide
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Detect WebP support once (canvas encodes webp only where it's supported).
  var ext = 'jpg';
  try {
    var c = document.createElement('canvas');
    if (c.getContext && c.getContext('2d') && c.toDataURL('image/webp').indexOf('data:image/webp') === 0) ext = 'webp';
  } catch (e) { /* keep jpg */ }

  var urlFor = function (name) { return '/images/hero/' + name + '.' + ext; };

  // Preload an image, then set it as a slide's background. Returns a Promise-ish
  // via callback so we only reveal a slide once its image is ready (no flash).
  function loadSlide(slide, cb) {
    if (slide._loaded) { cb && cb(); return; }
    var name = slide.getAttribute('data-img');
    var img = new Image();
    img.onload = function () {
      slide.style.backgroundImage = "url('" + urlFor(name) + "')";
      slide._loaded = true;
      cb && cb();
    };
    img.onerror = function () { cb && cb(); };
    img.src = urlFor(name);
  }

  // Upgrade the first slide (inlined JPEG) to WebP + mark loaded.
  var first = slides[0];
  first._loaded = false;
  loadSlide(first, function () {});

  // Only one image, or reduced motion → no slideshow.
  if (slides.length < 2 || reduce) return;

  var current = 0;

  function preloadNext() {
    var next = slides[(current + 1) % slides.length];
    loadSlide(next, function () {});
  }
  preloadNext();

  function advance() {
    var nextIndex = (current + 1) % slides.length;
    var next = slides[nextIndex];
    loadSlide(next, function () {
      slides[current].classList.remove('is-active');
      next.classList.add('is-active');
      current = nextIndex;
      preloadNext();
    });
  }

  var timer = setInterval(advance, SLIDE_MS);

  // Pause while the tab is hidden (saves work, avoids a jump on return).
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { clearInterval(timer); timer = null; }
    else if (!timer) { timer = setInterval(advance, SLIDE_MS); }
  });
})();
