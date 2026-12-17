/* Interactive photo map.
 *
 * One SVG map (Mercator) with d3-zoom: drag to pan, pinch / ctrl(⌘)+wheel /
 * double-click / +- buttons to zoom. Hovering shades the region (or, zoomed in,
 * the country) under the cursor and clicking it flies there. Photo pins are
 * clustered in screen space and animate apart / together when the zoom level
 * changes. Clicking any pin opens a card with all the photos under it, and the
 * card opens the shared full-screen viewer (photo-lightbox.js).
 *
 * Markup: <div class="photo-map-section"><div id="photoMap" class="photo-map"
 *          data-locations-url data-china-geo-url data-vendor-base></div></div>
 */
(function () {
  const root = document.getElementById('photoMap');
  if (!root || root.__photoMapInit) return;
  root.__photoMapInit = true;

  const d3 = window.d3;
  const topojson = window.topojson;
  const LB = window.PhotoLightbox;
  if (!d3 || !d3.zoom || !topojson) {
    console.warn('[photo-map] d3 v7 / topojson-client not loaded.');
    return;
  }

  const section = root.closest('.photo-map-section') || root.parentNode;
  const dataUrl = root.getAttribute('data-locations-url') || '/assets/maps/locations.json';
  const mapDataBase = (root.getAttribute('data-map-data') || '/js/map-data/').replace(/\/?$/, '/');

  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const DUR = reduceMotion ? 0 : 1;
  const MAX_ZOOM = 256;
  const REGION_MODE_MAX_K = 2.2; // below this zoom, hovering shades whole regions; above, single countries
  const DETAIL_ZOOM = 3;       // detailed coastlines + province / state borders from here
  const CLUSTER_PX = 34;       // pins closer than this (screen px) merge
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

  const escapeHtml = LB ? LB.escapeHtml : (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const formatDate = LB ? LB.formatDate : () => '';

  /* ---------- DOM ---------- */

  root.innerHTML = '';
  const svg = d3.select(root).append('svg').attr('class', 'pm-svg');
  const gWorld = svg.append('g').attr('class', 'pm-world');
  const gCountries = gWorld.append('g').attr('class', 'pm-countries');
  const gAdmin1 = gWorld.append('g').attr('class', 'pm-admin1-layer');
  const bordersPath = gWorld.append('path').attr('class', 'pm-borders');
  const nationalPath = gWorld.append('path').attr('class', 'pm-borders pm-borders-national');
  const dashPath = gWorld.append('path').attr('class', 'pm-dashes');
  const gPins = svg.append('g').attr('class', 'pm-pins');
  // Top-most layer: the "I am here" marker is drawn above the photo pins.
  const gMe = svg.append('g').attr('class', 'pm-me-layer');

  const controls = document.createElement('div');
  controls.className = 'pm-controls';
  controls.innerHTML =
    '<button type="button" data-act="in" aria-label="Zoom in">+</button>' +
    '<button type="button" data-act="out" aria-label="Zoom out">&minus;</button>' +
    '<button type="button" data-act="reset" aria-label="Reset view" title="Reset view">' +
      '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9M2.5 2.5v3h3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
    '</button>';
  root.appendChild(controls);

  const hint = document.createElement('div');
  hint.className = 'pm-hint';
  hint.textContent = (isMac ? '⌘' : 'Ctrl') + ' + scroll to zoom the map';
  root.appendChild(hint);

  const tooltip = document.createElement('div');
  tooltip.className = 'pm-tooltip';
  section.appendChild(tooltip);

  const card = document.createElement('div');
  card.className = 'pm-card';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', 'Photos at this place');
  section.appendChild(card);

  /* ---------- projection & zoom ---------- */

  let width = 0, height = 0;
  const projection = d3.geoMercator();
  const geoPath = d3.geoPath(projection);
  let transform = d3.zoomIdentity;
  let level = 0;

  const zoom = d3.zoom()
    .scaleExtent([1, MAX_ZOOM])
    .filter((event) => {
      if (event.type === 'wheel') {
        // Let the page scroll; zoom only on pinch (ctrlKey) or ⌘/Ctrl + wheel.
        if (!event.ctrlKey && !event.metaKey) { flashHint(); return false; }
        expand();
        return true;
      }
      if (event.type === 'mousedown' || event.type === 'touchstart' || event.type === 'dblclick') expand();
      return !event.button;
    })
    .on('start', (event) => {
      if (event.sourceEvent && event.sourceEvent.type !== 'wheel') root.classList.add('is-dragging');
      hideTooltip();
      if (typeof setHover === 'function') setHover(null);
    })
    .on('zoom', (event) => onZoom(event.transform))
    .on('end', () => root.classList.remove('is-dragging'));

  svg.call(zoom).on('dblclick.zoom', null);
  svg.on('dblclick', (event) => {
    if (event.target.closest && event.target.closest('.pm-pin, .pm-me')) return;
    // A click on a shaded region / country already flies there.
    if (event.target.classList && (event.target.classList.contains('pm-country') || event.target.classList.contains('pm-admin1')) && flewAt && performance.now() - flewAt < 600) return;
    const p = d3.pointer(event, svg.node());
    svg.transition().duration(400 * DUR).call(zoom.scaleBy, event.shiftKey ? 0.5 : 2, p);
  });
  svg.on('click', (event) => {
    if (event.target.closest && event.target.closest('.pm-pin, .pm-me')) return;
    hideCard();
  });

  function layout() {
    // The SVG keeps the full (expanded) height even while a collapsible map is
    // shown short, so the projection never changes when the map expands.
    const rect = { width: root.getBoundingClientRect().width, height: svg.node().clientHeight || root.clientHeight };
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (w === width && h === height) return false;

    // Keep the same geographic centre and zoom across resizes.
    let centerGeo = null;
    if (width && height) centerGeo = projection.invert(transform.invert([width / 2, height / 2]));

    width = w; height = h;
    svg.attr('width', w).attr('height', h).attr('viewBox', [0, 0, w, h].join(' '));
    projection.fitSize([w, h], { type: 'MultiPoint', coordinates: [[-179.9, -56], [179.9, 78]] });
    const tl = projection([-180, 84]);
    const br = projection([180, -60]);
    zoom.extent([[0, 0], [w, h]]).translateExtent([[Math.min(0, tl[0]), tl[1]], [Math.max(w, br[0]), br[1]]]);

    drawGeography();
    points.forEach((p) => { const xy = projection([p.lng, p.lat]); p.x = xy[0]; p.y = xy[1]; });
    clusterCache.clear();
    if (me) { const xy = projection([me.lng, me.lat]); me.x = xy[0]; me.y = xy[1]; }

    let t = d3.zoomIdentity;
    if (centerGeo) {
      const c = projection(centerGeo);
      t = d3.zoomIdentity.translate(w / 2 - c[0] * transform.k, h / 2 - c[1] * transform.k).scale(transform.k);
    }
    svg.call(zoom.transform, t);
    renderPins(false);
    return true;
  }

  function onZoom(t) {
    transform = t;
    gWorld.attr('transform', t.toString());
    if (t.k >= DETAIL_ZOOM) loadDetail();
    root.classList.toggle('is-detail', t.k >= DETAIL_ZOOM);
    const nextLevel = levelFor(t.k);
    if (nextLevel !== level) {
      level = nextLevel;
      renderPins(true);
    } else {
      placePins();
    }
    placeMe();
    placeCard();
  }

  function levelFor(k) {
    return Math.max(0, Math.floor(Math.log2(k) * 2) / 2);
  }

  function flyTo(t, duration) {
    svg.transition().duration((duration == null ? 900 : duration) * DUR).ease(d3.easeCubicInOut).call(zoom.transform, t);
  }

  function resetView() {
    hideCard();
    flyTo(d3.zoomIdentity, 800);
  }

  controls.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const act = btn.getAttribute('data-act');
    if (act === 'in') svg.transition().duration(350 * DUR).call(zoom.scaleBy, 2);
    if (act === 'out') svg.transition().duration(350 * DUR).call(zoom.scaleBy, 0.5);
    if (act === 'reset') resetView();
  });

  let hintTimer = null;

  /* ---------- collapsible map (homepage) ----------
   * A map with .is-collapsible starts short; the first real interaction (press,
   * tap, pinch, double-click, keyboard focus, ctrl/⌘+wheel) adds .is-expanded and
   * CSS animates the height while the SVG slides so its centre stays put. */

  const collapsible = root.classList.contains('is-collapsible');
  function expand() {
    if (!collapsible || root.classList.contains('is-expanded')) return;
    root.classList.add('is-expanded');
    // Keep an open card glued to its pin while the map grows.
    const until = performance.now() + 800;
    (function follow() {
      placeCard();
      if (performance.now() < until) requestAnimationFrame(follow);
    })();
  }
  root.addEventListener('pointerdown', expand, true);
  root.addEventListener('focusin', expand);
  function flashHint() {
    hint.classList.add('is-visible');
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => hint.classList.remove('is-visible'), 1200);
  }

  /* ---------- geography ----------
   * Country outlines follow Natural Earth's China point of view (Taiwan, Zangnan
   * and Aksai Chin inside China; Hong Kong / Macau merged), plus the ten-dash
   * line. Built by tools/build_map_data.sh. All countries share one fill, so the
   * map reads as plain grey land until a region / country is hovered. */

  const geo = { countries: null, dashes: null, islands: null, borders: null, national: null, admin1: null };
  let detailRequested = false;

  function fetchJson(url) {
    return fetch(url).then((res) => {
      if (!res.ok) throw new Error(url + ' ' + res.status);
      return res.json();
    });
  }

  // d3-geo treats a ring's winding as meaningful (clockwise = the inside). Shapes
  // whose area comes out larger than a hemisphere are wound the other way, so
  // flip them instead of letting them cover the whole globe.
  function rewind(feature) {
    const g = feature.geometry;
    if (!g) return feature;
    const fix = (rings) => (d3.geoArea({ type: 'Polygon', coordinates: rings }) > 2 * Math.PI
      ? rings.map((ring) => ring.slice().reverse())
      : rings);
    if (g.type === 'Polygon') g.coordinates = fix(g.coordinates);
    if (g.type === 'MultiPolygon') g.coordinates = g.coordinates.map(fix);
    return feature;
  }

  function countriesFrom(topo) {
    return topojson.feature(topo, topo.objects.countries).features.map(rewind);
  }

  function drawGeography() {
    if (!width || !geo.countries) return;
    boundsCache.clear();
    const shapes = geo.islands ? geo.countries.concat([geo.islands]) : geo.countries;
    const sel = gCountries.selectAll('path.pm-country').data(shapes, (d) => d.key || d.id);
    sel.exit().remove();
    sel.enter().append('path')
      .attr('class', 'pm-country')
      .merge(sel)
      .attr('data-region', (d) => d.properties.region)
      .attr('d', geoPath);
    if (geo.admin1) {
      const a = gAdmin1.selectAll('path.pm-admin1').data(geo.admin1, (d) => d.id);
      a.exit().remove();
      a.enter().append('path')
        .attr('class', 'pm-admin1')
        .merge(a)
        .attr('d', geoPath);
    }
    if (geo.dashes) dashPath.attr('d', geoPath(geo.dashes));
    if (geo.borders) bordersPath.attr('d', geoPath(geo.borders));
    if (geo.national) nationalPath.attr('d', geoPath(geo.national));
  }

  function loadDetail() {
    if (detailRequested) return;
    detailRequested = true;
    fetchJson(mapDataBase + 'world-high.json').then((topo) => {
      geo.countries = countriesFrom(topo);
      // Land borders between countries (China point of view, like the shapes).
      geo.national = topojson.mesh(topo, topo.objects.countries, (a, b) => a !== b);
      drawGeography();
    }).catch((err) => console.warn('[photo-map] detailed outlines failed', err));
    // Chinese provinces and US states: hover / click targets once zoomed into the
    // country, plus the lines between them.
    fetchJson(mapDataBase + 'admin1.json').then((topo) => {
      const keys = Object.keys(topo.objects);
      geo.admin1 = [].concat(...keys.map((k) => topojson.feature(topo, topo.objects[k]).features.map(rewind)));
      geo.borders = {
        type: 'GeometryCollection',
        geometries: keys.map((k) => topojson.mesh(topo, topo.objects[k], (a, b) => a !== b))
      };
      drawGeography();
    }).catch((err) => console.warn('[photo-map] provinces / states failed', err));
  }

  /* ---------- hover shading + click to zoom ---------- */

  // View boxes [[west, south], [east, north]] for clicking a region at world zoom.
  const REGION_BOXES = {
    'north-america': [[-128, 14], [-60, 55]],
    'south-america': [[-82, -56], [-34, 13]],
    'europe': [[-12, 35], [35, 62]],
    'russia': [[30, 41], [180, 78]],
    'middle-east': [[25, 12], [63, 42]],
    'africa': [[-18, -35], [52, 37]],
    'east-asia': [[73, 17], [146, 54]],
    'southeast-asia': [[92, -11], [141, 24]],
    'south-asia': [[60, 5], [98, 37]],
    'central-asia': [[46, 35], [88, 56]],
    'oceania': [[112, -47], [179, -9]]
  };
  const boundsCache = new Map();
  let hoverKey = null;
  let flewAt = 0;

  function regionBounds(region) {
    const box = REGION_BOXES[region];
    const a = projection([box[0][0], box[1][1]]);
    const b = projection([box[1][0], box[0][1]]);
    return [a, b];
  }

  // Bounds of a shape's largest polygon (ignores far-flung islands and pieces
  // split at the antimeridian).
  function countryBounds(d) {
    const cacheKey = d.key || d.id;
    if (boundsCache.has(cacheKey)) return boundsCache.get(cacheKey);
    let shape = d;
    if (d.geometry.type === 'MultiPolygon') {
      let best = -1;
      d.geometry.coordinates.forEach((coords) => {
        const poly = { type: 'Polygon', coordinates: coords };
        const area = d3.geoArea(poly);
        if (area > best) { best = area; shape = poly; }
      });
    }
    const b = geoPath.bounds(shape);
    boundsCache.set(cacheKey, b);
    return b;
  }

  // Three levels: region (world zoom) -> country -> province / state (once the
  // country itself is already in view).
  function targetFor(d) {
    let admin1 = null;
    if (d.properties && d.properties.country) {
      admin1 = d;
      d = (geo.countries || []).find((c) => c.id === admin1.properties.country) || d;
    }
    // The Diaoyu Islands shape behaves exactly like (the rest of) China.
    if (d.key && geo.countries) d = geo.countries.find((c) => c.id === d.id) || d;
    const region = d.properties.region;
    if (transform.k < REGION_MODE_MAX_K && REGION_BOXES[region]) {
      return { key: 'r:' + region, region: region, bounds: regionBounds(region) };
    }
    const country = { key: 'c:' + d.id, id: d.id, bounds: countryBounds(d) };
    if (!admin1 || zoomable(country)) return country;
    return { key: 'a:' + admin1.id, admin1: admin1.id, bounds: countryBounds(admin1) };
  }

  function transformForBounds(b) {
    const bw = Math.max(1e-6, b[1][0] - b[0][0]);
    const bh = Math.max(1e-6, b[1][1] - b[0][1]);
    const k = Math.min(MAX_ZOOM, 0.88 * Math.min(width / bw, height / bh));
    const cx = (b[0][0] + b[1][0]) / 2, cy = (b[0][1] + b[1][1]) / 2;
    return d3.zoomIdentity.translate(width / 2 - cx * k, height / 2 - cy * k).scale(k);
  }

  function zoomable(target) {
    return transformForBounds(target.bounds).k > transform.k * 1.25;
  }

  function setHover(target) {
    const key = target ? target.key : null;
    if (key === hoverKey) return;
    hoverKey = key;
    gCountries.selectAll('path.pm-country').classed('is-hover', (d) => !!target && !target.admin1 &&
      (target.region ? d.properties.region === target.region : d.id === target.id));
    gAdmin1.selectAll('path.pm-admin1').classed('is-hover', (d) => !!target && d.id === target.admin1);
    root.classList.toggle('is-zoom-hover', !!target);
  }

  function shapeAt(event) {
    const el = event.target;
    if (!el.classList || !(el.classList.contains('pm-country') || el.classList.contains('pm-admin1'))) return null;
    const d = d3.select(el).datum();
    return d && d.properties ? d : null;
  }

  gWorld
    .on('mouseover', (event) => {
      if (root.classList.contains('is-dragging')) return;
      const d = shapeAt(event);
      if (!d) return;
      const target = targetFor(d);
      setHover(zoomable(target) ? target : null);
    })
    .on('mouseleave', () => setHover(null))
    .on('click', (event) => {
      const d = shapeAt(event);
      if (!d) return;
      const target = targetFor(d);
      if (!zoomable(target)) return;
      hideCard();
      setHover(null);
      flewAt = performance.now();
      flyTo(transformForBounds(target.bounds), 950);
    });

  /* ---------- clustering ---------- */

  let points = [];
  const clusterCache = new Map();

  function clusterAt(z) {
    if (clusterCache.has(z)) return clusterCache.get(z);
    const r = CLUSTER_PX / Math.pow(2, z);
    const r2 = r * r;
    const clusters = [];
    points.forEach((p) => {
      let best = null, bestD = Infinity;
      for (const c of clusters) {
        const dx = p.x - c.sx, dy = p.y - c.sy;
        const dd = dx * dx + dy * dy;
        if (dd <= r2 && dd < bestD) { best = c; bestD = dd; }
      }
      if (best) best.items.push(p);
      else clusters.push({ sx: p.x, sy: p.y, items: [p] });
    });
    clusters.forEach((c) => {
      c.x = d3.mean(c.items, (p) => p.x);
      c.y = d3.mean(c.items, (p) => p.y);
      c.key = c.items.map((p) => p.id).sort((a, b) => a - b).join('-');
      c.items.sort((a, b) => (b.time || 0) - (a.time || 0));
    });
    clusterCache.set(z, clusters);
    return clusters;
  }

  function pinRadius(n) {
    return n > 1 ? 9 + Math.min(9, Math.sqrt(n) * 1.5) : 5.5;
  }

  /* ---------- pins ---------- */

  function screen(ax, ay) {
    return [transform.x + ax * transform.k, transform.y + ay * transform.k];
  }

  function placePins() {
    gPins.selectAll('g.pm-pin').attr('transform', (d) => {
      const s = screen(d.ax, d.ay);
      return 'translate(' + s[0] + ',' + s[1] + ')';
    });
  }

  function renderPins(animate) {
    if (!width) return;
    const clusters = clusterAt(level).map((c) => Object.assign({}, c));
    const duration = animate ? 380 * DUR : 0;

    // Where each photo is drawn right now / will be drawn next, for split-merge animation.
    const oldByKey = new Map();
    const oldByItem = new Map();
    gPins.selectAll('g.pm-pin:not(.is-exiting)').each((d) => {
      oldByKey.set(d.key, d);
      d.items.forEach((p) => oldByItem.set(p.id, d));
    });
    const newByItem = new Map();
    clusters.forEach((c) => c.items.forEach((p) => newByItem.set(p.id, c)));

    clusters.forEach((c) => {
      const prev = oldByKey.get(c.key);
      const parent = prev || oldByItem.get(c.items[0].id);
      c.ax = parent ? parent.ax : c.x;
      c.ay = parent ? parent.ay : c.y;
    });

    const sel = gPins.selectAll('g.pm-pin:not(.is-exiting)').data(clusters, (d) => d.key);

    sel.exit()
      .classed('is-exiting', true)
      .interrupt()
      .each(function (d) {
        const target = newByItem.get(d.items[0].id);
        const g = d3.select(this);
        if (!duration || !target) { g.remove(); return; }
        const ix = d3.interpolateNumber(d.ax, target.x);
        const iy = d3.interpolateNumber(d.ay, target.y);
        g.transition().duration(duration).ease(d3.easeCubicOut)
          .style('opacity', 0)
          .tween('pos', () => (t) => { d.ax = ix(t); d.ay = iy(t); placeOne(g, d); })
          .remove();
      });

    const enter = sel.enter().append('g')
      .attr('class', (d) => 'pm-pin' + (d.items.length > 1 ? ' is-cluster' : ''))
      .attr('tabindex', 0)
      .attr('role', 'button')
      .attr('aria-label', (d) => pinLabel(d))
      .style('opacity', duration ? 0 : 1);
    enter.append('circle').attr('class', 'pm-pin-halo');
    enter.append('circle').attr('class', 'pm-pin-dot');
    enter.append('text').attr('class', 'pm-pin-count').attr('dy', '0.35em');

    const merged = enter.merge(sel);
    merged.select('.pm-pin-dot').attr('r', (d) => pinRadius(d.items.length));
    merged.select('.pm-pin-halo').attr('r', (d) => pinRadius(d.items.length) + 4);
    merged.select('.pm-pin-count').text((d) => (d.items.length > 1 ? d.items.length : ''));

    merged.interrupt().each(function (d) {
      const g = d3.select(this);
      if (!duration || (d.ax === d.x && d.ay === d.y)) {
        d.ax = d.x; d.ay = d.y;
        placeOne(g, d);
        if (duration) g.transition().duration(duration).style('opacity', 1);
        else g.style('opacity', 1);
        return;
      }
      const ix = d3.interpolateNumber(d.ax, d.x);
      const iy = d3.interpolateNumber(d.ay, d.y);
      placeOne(g, d);
      g.transition().duration(duration).ease(d3.easeCubicOut)
        .style('opacity', 1)
        .tween('pos', () => (t) => { d.ax = ix(t); d.ay = iy(t); placeOne(g, d); });
    });

    gPins.selectAll('g.pm-pin')
      .on('mouseenter', (event, d) => showTooltip(pinLabel(d), event))
      .on('mousemove', (event) => moveTooltip(event))
      .on('mouseleave', hideTooltip)
      .on('click', (event, d) => { event.stopPropagation(); onPinClick(d, event.currentTarget); })
      .on('keydown', (event, d) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onPinClick(d, event.currentTarget); }
      });
  }

  function placeOne(g, d) {
    const s = screen(d.ax, d.ay);
    g.attr('transform', 'translate(' + s[0] + ',' + s[1] + ')');
  }

  function pinLabel(d) {
    const n = d.items.length;
    const place = shortPlace(d.items);
    return n > 1 ? n + ' photos' + (place ? ' · ' + place : '') : (place || '1 photo');
  }

  // Common trailing part of the place names, e.g. "California, United States".
  function shortPlace(items) {
    const names = items.map((p) => String(p.place_name || '')).filter(Boolean);
    if (!names.length) return '';
    if (names.every((n) => n === names[0])) return names[0];
    const parts = names.map((n) => n.split(',').map((s) => s.trim()));
    const common = [];
    for (let i = 1; i <= parts[0].length; i++) {
      const seg = parts[0][parts[0].length - i];
      if (parts.every((p) => p[p.length - i] === seg)) common.unshift(seg);
      else break;
    }
    return common.join(', ');
  }

  function onPinClick(d, node) {
    hideTooltip();
    setHover(null);
    showCard(d, node);
  }

  /* ---------- tooltip ---------- */

  function showTooltip(text, event) {
    if (cardState.open) return;
    tooltip.textContent = text;
    tooltip.classList.add('is-visible');
    moveTooltip(event);
  }

  function moveTooltip(event) {
    const box = section.getBoundingClientRect();
    tooltip.style.left = (event.clientX - box.left) + 'px';
    tooltip.style.top = (event.clientY - box.top) + 'px';
  }

  function hideTooltip() {
    tooltip.classList.remove('is-visible');
  }

  /* ---------- photo card ---------- */

  const cardState = { items: [], index: 0, ax: 0, ay: 0, r: 0, open: false };

  function showCard(d) {
    cardState.items = d.items;
    cardState.index = 0;
    cardState.ax = d.x;
    cardState.ay = d.y;
    cardState.r = pinRadius(d.items.length);
    cardState.open = true;
    renderCard();
    card.classList.remove('is-visible');
    placeCard();
    panToFitCard();
    // next frame so the entry transition runs
    requestAnimationFrame(() => card.classList.add('is-visible'));
  }

  // Like Google/Apple Maps: nudge the map so the card fits above its pin.
  function panToFitCard() {
    const s = screen(cardState.ax, cardState.ay);
    const need = card.offsetHeight + cardState.r + 22;
    const margin = 16;
    let dy = 0, dx = 0;
    if (s[1] < need && need + margin < height) dy = need - s[1];
    if (s[1] + dy > height - margin) dy = height - margin - s[1];
    const half = card.offsetWidth / 2 + margin;
    if (s[0] < half) dx = half - s[0];
    if (s[0] > width - half) dx = width - half - s[0];
    if (!dx && !dy) return;
    svg.transition().duration(350 * DUR).ease(d3.easeCubicOut)
      .call(zoom.translateBy, dx / transform.k, dy / transform.k);
  }

  function hideCard() {
    if (!cardState.open) return;
    cardState.open = false;
    card.classList.remove('is-visible');
  }

  function renderCard() {
    const items = cardState.items;
    const p = items[cardState.index];
    if (!p) return;
    const multi = items.length > 1;
    const ar = p.width && p.height ? p.width / p.height : 1.5;
    const date = formatDate(p.shot_time);
    const oldStrip = card.querySelector('.pm-card-strip');
    const stripScroll = oldStrip ? oldStrip.scrollLeft : 0;
    card.classList.toggle('has-strip', multi);
    card.innerHTML =
      '<div class="pm-card-figure">' +
      '<button type="button" class="pm-card-close" aria-label="Close">&times;</button>' +
      '<div class="pm-card-media" role="button" tabindex="0" style="aspect-ratio:' + Math.min(2, Math.max(0.75, ar)).toFixed(3) + '" aria-label="View full size">' +
        '<img src="' + escapeHtml(p.photo_src) + '" alt="' + escapeHtml(p.place_name || p.name || '') + '" decoding="async">' +
        '<span class="pm-card-expand" aria-hidden="true">' +
          '<svg viewBox="0 0 16 16" width="12" height="12"><path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
        '</span>' +
      '</div>' +
      (multi
        ? '<button type="button" class="pm-card-nav prev" aria-label="Previous photo">&lsaquo;</button>' +
          '<button type="button" class="pm-card-nav next" aria-label="Next photo">&rsaquo;</button>'
        : '') +
      '</div>' +
      '<div class="pm-card-body">' +
        '<div class="pm-card-place">' + escapeHtml(p.place_name || p.name || '') + '</div>' +
        '<div class="pm-card-sub">' +
          '<span>' + escapeHtml(date) + '</span>' +
          (multi ? '<span class="pm-card-count">' + (cardState.index + 1) + ' / ' + items.length + '</span>' : '') +
        '</div>' +
      '</div>' +
      (multi
        ? '<div class="pm-card-strip" role="listbox" aria-label="All photos here">' +
            items.map((it, i) =>
              '<button type="button" class="pm-card-thumb' + (i === cardState.index ? ' is-active' : '') + '" data-i="' + i + '"' +
                ' role="option" aria-selected="' + (i === cardState.index) + '" aria-label="Photo ' + (i + 1) + '">' +
                '<img src="' + escapeHtml(it.photo_src) + '" alt="" loading="lazy" decoding="async">' +
              '</button>'
            ).join('') +
          '</div>'
        : '');
    if (multi) {
      const strip = card.querySelector('.pm-card-strip');
      strip.scrollLeft = stripScroll;
      const active = strip.querySelector('.is-active');
      const left = active.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2;
      strip.scrollTo({ left: Math.max(0, left), behavior: reduceMotion || !oldStrip ? 'auto' : 'smooth' });
    }
    // Preload the neighbours.
    if (multi) {
      [1, -1].forEach((dlt) => {
        const n = items[(cardState.index + dlt + items.length) % items.length];
        if (n) new Image().src = n.photo_src;
      });
    }
  }

  function stepCard(delta) {
    const n = cardState.items.length;
    if (n < 2) return;
    cardState.index = (cardState.index + delta + n) % n;
    renderCard();
    placeCard();
  }

  card.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.target.closest('.pm-card-close')) { hideCard(); return; }
    const thumb = e.target.closest('.pm-card-thumb');
    if (thumb) {
      cardState.index = Number(thumb.getAttribute('data-i')) || 0;
      renderCard();
      placeCard();
      return;
    }
    if (e.target.closest('.pm-card-nav.prev')) { stepCard(-1); return; }
    if (e.target.closest('.pm-card-nav.next')) { stepCard(1); return; }
    if (e.target.closest('.pm-card-media') && LB) {
      LB.open(cardState.items, cardState.index, {
        onChange: (photo, i) => { cardState.index = i; },
        onClose: () => { if (cardState.open) { renderCard(); placeCard(); } }
      });
    }
  });

  document.addEventListener('keydown', (e) => {
    if (!cardState.open || (LB && LB.isOpen())) return;
    if ((e.key === 'Enter' || e.key === ' ') && e.target.closest && e.target.closest('.pm-card-media')) {
      e.preventDefault();
      e.target.click();
      return;
    }
    if (e.key === 'Escape') hideCard();
    if (e.key === 'ArrowLeft') stepCard(-1);
    if (e.key === 'ArrowRight') stepCard(1);
  });

  // Swipe between photos in the card.
  let cardX0 = null;
  card.addEventListener('touchstart', (e) => { cardX0 = e.touches[0].clientX; }, { passive: true });
  card.addEventListener('touchend', (e) => {
    if (cardX0 === null) return;
    const dx = e.changedTouches[0].clientX - cardX0;
    if (Math.abs(dx) > 40) stepCard(dx < 0 ? 1 : -1);
    cardX0 = null;
  });

  function placeCard() {
    if (!cardState.open) return;
    const s = screen(cardState.ax, cardState.ay);
    // SVG and visible map box, relative to the section (the SVG is shifted while collapsed).
    const secBox = section.getBoundingClientRect();
    const svgBox = svg.node().getBoundingClientRect();
    const mapBox = root.getBoundingClientRect();
    const px = svgBox.left - secBox.left + s[0];
    const py = svgBox.top - secBox.top + s[1];
    const visTop = mapBox.top - secBox.top, visBottom = mapBox.bottom - secBox.top;
    if (s[0] < -10 || s[0] > width + 10 || py < visTop - 10 || py > visBottom + 10) { hideCard(); return; }
    const cw = card.offsetWidth, ch = card.offsetHeight;
    const gap = cardState.r + 10;
    const secW = section.clientWidth;
    let left = Math.min(Math.max(8, px - cw / 2), secW - cw - 8);
    let top = py - ch - gap;
    let below = false;
    if (top < visTop + 6 && py + gap + ch <= visBottom + 6) { top = py + gap; below = true; }
    card.classList.toggle('is-below', below);
    card.style.left = left + 'px';
    card.style.top = top + 'px';
    card.style.setProperty('--arrow-x', Math.min(cw - 18, Math.max(18, px - left)) + 'px');
  }

  /* ---------- "I am here" marker (GitHub profile location) ---------- */

  let me = null;
  const publicConfigEl = document.getElementById('origin-public-config');
  let publicConfig = {};
  try { publicConfig = publicConfigEl ? JSON.parse(publicConfigEl.textContent) : {}; } catch (_) { /* ignore */ }
  const githubUser = String((publicConfig.photo_map || {}).github_user || '').trim();
  const meCacheKey = 'photoMap.githubLocation.v1.' + githubUser;
  const meCacheTtl = 6 * 60 * 60 * 1000;

  function readMeCache() {
    try {
      const c = JSON.parse(localStorage.getItem(meCacheKey) || 'null');
      return c && typeof c.lat === 'number' && typeof c.lng === 'number' ? c : null;
    } catch (_) { return null; }
  }

  function loadMe() {
    if (!githubUser) return Promise.resolve(null);
    const cached = readMeCache();
    if (cached && Date.now() - (cached.fetchedAt || 0) < meCacheTtl) return Promise.resolve(cached);
    return fetchJson('https://api.github.com/users/' + encodeURIComponent(githubUser))
      .then((profile) => {
        const text = profile && typeof profile.location === 'string' ? profile.location.trim() : '';
        if (!text) return null;
        if (cached && cached.locationText === text) {
          cached.fetchedAt = Date.now();
          try { localStorage.setItem(meCacheKey, JSON.stringify(cached)); } catch (_) { /* ignore */ }
          return cached;
        }
        return fetchJson('https://nominatim.openstreetmap.org/search?format=json&limit=1&q=' + encodeURIComponent(text))
          .then((rows) => {
            const row = Array.isArray(rows) && rows[0];
            if (!row) return null;
            const next = { locationText: text, lat: Number(row.lat), lng: Number(row.lon), fetchedAt: Date.now() };
            if (!isFinite(next.lat) || !isFinite(next.lng)) return null;
            try { localStorage.setItem(meCacheKey, JSON.stringify(next)); } catch (_) { /* ignore */ }
            return next;
          });
      })
      .catch(() => cached);
  }

  function renderMe() {
    gMe.selectAll('*').remove();
    if (!me || !width) return;
    const xy = projection([me.lng, me.lat]);
    me.x = xy[0]; me.y = xy[1];
    const g = gMe.append('g').attr('class', 'pm-me').attr('role', 'img')
      .attr('aria-label', 'I am here: ' + (me.locationText || ''));
    g.append('circle').attr('class', 'pm-me-pulse').attr('r', 6);
    g.append('circle').attr('class', 'pm-me-dot').attr('r', 4.5);
    g.append('text').attr('class', 'pm-me-label').attr('x', 9).attr('y', -8).text('I am here');
    // Purely visual (pointer-events: none in CSS) so it never blocks the pins below.
    placeMe();
  }

  function placeMe() {
    if (!me) return;
    const s = screen(me.x, me.y);
    gMe.select('.pm-me').attr('transform', 'translate(' + s[0] + ',' + s[1] + ')');
  }

  /* ---------- boot ---------- */

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (layout()) { renderMe(); placeCard(); } }, 120);
  });

  Promise.all([
    fetchJson(mapDataBase + 'world-low.json'),
    fetchJson(dataUrl)
  ]).then(([worldTopo, data]) => {
    geo.countries = countriesFrom(worldTopo);
    fetchJson(mapDataBase + 'china-extras.json')
      .then((x) => {
        geo.dashes = x.dashes;
        // Diaoyu Dao, Huangwei Yu, Chiwei Yu: drawn (and shaded) as part of China.
        geo.islands = rewind(Object.assign(x.islands, { key: 'CHN-diaoyu' }));
        drawGeography();
      })
      .catch((err) => console.warn('[photo-map] china extras failed', err));
    const list = Array.isArray(data && data.locations) ? data.locations : [];
    points = list
      .filter((p) => isFinite(p.lat) && isFinite(p.lng) && p.photo_src)
      .map((p, i) => Object.assign({}, p, {
        id: typeof p.id === 'number' ? p.id : i,
        time: p.shot_time ? new Date(p.shot_time).getTime() || 0 : 0
      }));
    root.classList.add('is-ready');
    layout();
    loadMe().then((loc) => { me = loc; renderMe(); });
  }).catch((err) => {
    console.warn('[photo-map] failed to load', err);
    root.classList.add('is-failed');
    root.insertAdjacentHTML('beforeend', '<div class="pm-empty">Failed to load the map.</div>');
  });
})();
