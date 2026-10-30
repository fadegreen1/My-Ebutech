/* ============================================================
   EBUTECH — Hero background slideshow
   Cycles through professional service images behind the hero
   content. Crossfade + slow horizontal pan; auto, infinite loop.
   - Art-directed: a portrait "-mobile" crop is served on phones so
     the subject isn't cropped out; the wide image is used on desktop.
   - Serves WebP where supported, JPEG otherwise.
   - Lazy-loads each slide's image; pauses when the tab is hidden;
     respects prefers-reduced-motion (static first image, no cycle).
   ============================================================ */
(function () {
  'use strict';

  var bg = document.getElementById('heroBg');
  if (!bg) return;

  var slides = Array.prototype.slice.call(bg.querySelectorAll('.hero-slide'));
  if (!slides.length) return;

  var SLIDE_MS = 6000;       // ~6s per slide
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var mobileMQ = window.matchMedia('(max-width: 640px)');

  // WebP support (canvas encodes webp only where it's supported).
  var ext = 'jpg';
  try {
    var c = document.createElement('canvas');
    if (c.getContext && c.getContext('2d') && c.toDataURL('image/webp').indexOf('data:image/webp') === 0) ext = 'webp';
  } catch (e) { /* keep jpg */ }

  // Cache-busting version (content hash) supplied by the server. Images are
  // served with a long cache, so without this a replaced photo would keep
  // showing the stale version until the browser cache expired.
  var ver = bg.getAttribute('data-ver') || '';
  var qs = ver ? '?v=' + ver : '';

  // On phones use the "-mobile" crop; on desktop/tablet the wide image.
  function suffix() { return mobileMQ.matches ? '-mobile' : ''; }
  function urlFor(name) { return '/images/hero/' + name + suffix() + '.' + ext + qs; }

  var current = 0;

  // Preload an image, then set it as a slide's background (no flash).
  function loadSlide(slide, cb) {
    if (slide._loaded && slide._variant === suffix()) { cb && cb(); return; }
    var name = slide.getAttribute('data-img');
    var url = urlFor(name);
    var img = new Image();
    img.onload = function () {
      slide.style.backgroundImage = "url('" + url + "')";
      slide._loaded = true;
      slide._variant = suffix();
      cb && cb();
    };
    img.onerror = function () { cb && cb(); };
    img.src = url;
  }

  // Show the first slide immediately.
  loadSlide(slides[0]);

  // When crossing the mobile/desktop breakpoint (resize or rotate), reload the
  // visible slide with the correct crop; others reload when next shown.
  function onBreakpointChange() {
    slides.forEach(function (s) { s._loaded = false; });
    loadSlide(slides[current]);
  }
  if (mobileMQ.addEventListener) mobileMQ.addEventListener('change', onBreakpointChange);
  else if (mobileMQ.addListener) mobileMQ.addListener(onBreakpointChange);

  // Only one image, or reduced motion → no slideshow.
  if (slides.length < 2 || reduce) return;

  function preloadNext() { loadSlide(slides[(current + 1) % slides.length]); }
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
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { clearInterval(timer); timer = null; }
    else if (!timer) { timer = setInterval(advance, SLIDE_MS); }
  });
})();
