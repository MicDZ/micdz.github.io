/* Homepage photo preview: a compact mosaic of recent photos from different
 * places, packed with photo-mosaic.js. Tiles fade in when scrolled into view;
 * clicking one opens the shared viewer over all photos.
 *
 * Markup: <div id="homePhotosGrid" class="travel-mosaic home-mosaic"
 *              data-locations-url="/assets/maps/locations.json"></div> */
(function () {
  var grid = document.getElementById('homePhotosGrid');
  var LB = window.PhotoLightbox;
  if (!grid || !LB || !window.PhotoMosaic || grid.__homePhotosInit) return;
  grid.__homePhotosInit = true;

  var dataUrl = grid.getAttribute('data-locations-url') || '/assets/maps/locations.json';
  var all = [];
  var shown = [];
  var lastCols = 0;

  function colsFor() {
    return grid.clientWidth < 560 ? 8 : 16;
  }

  // Newest photos first, at most one per place, then fill up with the rest.
  function pickPhotos(count) {
    var seen = {};
    var picked = [];
    var rest = [];
    all.forEach(function (p) {
      var key = String(p.place_name || p.name);
      if (!seen[key] && picked.length < count) { seen[key] = true; picked.push(p); }
      else rest.push(p);
    });
    return picked.concat(rest.slice(0, Math.max(0, count - picked.length)));
  }

  function render() {
    var cols = colsFor();
    lastCols = cols;
    shown = pickPhotos(cols >= 16 ? 12 : 8);
    var esc = LB.escapeHtml;
    grid.innerHTML = shown.map(function (p, i) {
      var ar = p.width && p.height ? p.width / p.height : 1.5;
      var place = p.place_name || '';
      var short = place.split(',')[0];
      return (
        '<figure tabindex="0" data-index="' + i + '" data-ar="' + ar + '" style="--i:' + i + '">' +
          '<img src="' + esc(p.photo_src) + '" alt="' + esc(place || p.name || 'photo') + '" loading="lazy" decoding="async">' +
          '<figcaption>' + esc(short) + '</figcaption>' +
        '</figure>'
      );
    }).join('');
    window.PhotoMosaic.pack(grid, cols);
  }

  function reveal() {
    if (!('IntersectionObserver' in window)) { grid.classList.add('is-in'); return; }
    var io = new IntersectionObserver(function (entries) {
      if (entries.some(function (e) { return e.isIntersecting; })) {
        grid.classList.add('is-in');
        io.disconnect();
      }
    }, { rootMargin: '0px 0px -10% 0px' });
    io.observe(grid);
  }

  function open(i) {
    var p = shown[i];
    var at = all.indexOf(p);
    LB.open(all, at >= 0 ? at : 0);
  }

  grid.addEventListener('click', function (e) {
    var f = e.target.closest && e.target.closest('figure');
    if (f) open(Number(f.getAttribute('data-index')));
  });
  grid.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    var f = e.target.closest && e.target.closest('figure');
    if (f) open(Number(f.getAttribute('data-index')));
  });

  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      if (colsFor() !== lastCols) render();
    }, 150);
  });

  fetch(dataUrl)
    .then(function (res) {
      if (!res.ok) throw new Error('locations.json ' + res.status);
      return res.json();
    })
    .then(function (data) {
      var list = Array.isArray(data && data.locations) ? data.locations : [];
      all = list.filter(function (p) { return p && p.photo_src; }).sort(function (a, b) {
        var ta = a.shot_time ? new Date(a.shot_time).getTime() : 0;
        var tb = b.shot_time ? new Date(b.shot_time).getTime() : 0;
        return tb - ta;
      });
      if (!all.length) { grid.closest('.home-photos').hidden = true; return; }
      render();
      reveal();
    })
    .catch(function () {
      var wrap = grid.closest('.home-photos');
      if (wrap) wrap.hidden = true;
    });
})();
