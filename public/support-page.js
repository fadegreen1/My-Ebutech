/* support-page.js: the live search on the main site's Help Center (/support).
 *
 * Filters the server-rendered answers as you type: a question shows when
 * every word typed appears in it, its keywords or its answer. No request per
 * key, nothing sent anywhere. Without JavaScript every answer is still on the
 * page, grouped by topic.
 */
(function () {
  'use strict';
  var input = document.getElementById('supQ');
  if (!input) return;
  var items = Array.prototype.slice.call(document.querySelectorAll('[data-sup-q]'));
  var groups = Array.prototype.slice.call(document.querySelectorAll('[data-sup-group]'));
  var tiles = document.getElementById('supTiles');
  var none = document.getElementById('supNoResult');
  input.addEventListener('input', function () {
    var words = input.value.toLowerCase().split(/\s+/).filter(function (w) { return w.length > 1; });
    var shown = 0;
    items.forEach(function (el) {
      var hay = el.getAttribute('data-sup-q') || '';
      var hit = !words.length || words.every(function (w) { return hay.indexOf(w) !== -1; });
      el.hidden = !hit;
      if (hit) shown += 1;
      if (words.length && hit && words.length > 1) el.open = true;
      if (!words.length) el.open = false;
    });
    groups.forEach(function (g) { g.hidden = !g.querySelector('[data-sup-q]:not([hidden])'); });
    if (tiles) tiles.hidden = !!words.length;
    if (none) none.hidden = shown > 0;
  });
})();
