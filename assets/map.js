/* Spectrum Hub map. Reads places.json, finds a typed place with a geocoder, and lists the nearest listed places.
   Nothing is stored. The searched text goes to the geocoder named in data-geocoder (OpenStreetMap Nominatim by default). */
(function () {
  'use strict';
  var box = document.getElementById('hubmap');
  if (!box || !window.L) return;

  var GEO = box.getAttribute('data-geocoder');
  var REVERSE = GEO.replace(/\/search\/?$/, '/reverse');
  var TYPES = {organization: 'Organization', clinic: 'Clinic or center', support: 'Support group', social: 'Social space or club', school: 'School or program'};
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var $ = function (id) { return document.getElementById(id); };
  var form = $('mq'), input = $('mplace'), typeSel = $('mtype'), status = $('mstat'), pick = $('mpick'), results = $('mres'), heading = $('mhead'), locBtn = $('mloc');
  var places = [], state = null, markers = L.layerGroup(), here = null, map;

  function el(tag, attrs, kids) {
    var n = document.createElement(tag), k;
    for (k in (attrs || {})) { if (k === 'text') n.textContent = attrs[k]; else n.setAttribute(k, attrs[k]); }
    (kids || []).forEach(function (c) { n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  function short(name, n) {  // first few parts plus the country (last part), so a bare postcode is easy to check
    var p = String(name).split(',').map(function (x) { return x.trim(); });
    return p.length <= n ? p.join(', ') : p.slice(0, n).join(', ') + ', ' + p[p.length - 1];
  }
  function say(msg) { status.textContent = msg; }
  function km(a, b, c, d) {
    var r = Math.PI / 180, x = (c - a) * r, y = (d - b) * r;
    var h = Math.sin(x / 2) * Math.sin(x / 2) + Math.cos(a * r) * Math.cos(c * r) * Math.sin(y / 2) * Math.sin(y / 2);
    return 12742 * Math.asin(Math.sqrt(h));
  }
  function dist(k) { var r = Math.round(k); return (r < 10 ? k.toFixed(1) : r) + ' km (' + (k * 0.621371 < 10 ? (k * 0.621371).toFixed(1) : Math.round(k * 0.621371)) + ' mi)'; }
  function typeOk(p) { return !typeSel.value || p.type === typeSel.value; }

  function card(p, d) {
    var meta = [TYPES[p.type] || 'Organization'];
    if (p.city) meta.push(p.city);
    if (d != null) meta.push(dist(d) + ' away');
    var li = el('li', {'class': 'mitem'}, [
      el('h4', {}, [el('a', {href: p.url, target: '_blank', rel: 'noopener noreferrer', text: p.name})]),
      el('p', {'class': 'nt', text: meta.join(' · ')}),
      el('p', {text: p.summary})
    ]);
    if (p.precision === 'city' || p.precision === 'area') li.appendChild(el('p', {'class': 'nt', text: 'Pin is approximate. Check the website for the address.'}));
    return li;
  }
  function group(title, items, withDist) {
    var wrap = el('div', {}, [el('h3', {text: title})]);
    var ol = el('ol', {'class': 'mlist'});
    items.forEach(function (x) { ol.appendChild(card(withDist ? x.p : x, withDist ? x.d : null)); });
    wrap.appendChild(ol);
    return wrap;
  }

  function popup(p) {
    return el('div', {}, [el('strong', {text: p.name}), el('br'), el('span', {text: p.city || ''}), el('br'),
      el('a', {href: p.url, target: '_blank', rel: 'noopener noreferrer', text: 'Website'})]);
  }
  function drawPins() {
    markers.clearLayers();
    places.filter(function (p) { return p.scope === 'local' && typeOk(p); }).forEach(function (p) {
      L.marker([p.lat, p.lon], {title: p.name, alt: p.name}).bindPopup(popup(p)).addTo(markers);
    });
  }

  function render() {
    drawPins();
    results.textContent = '';
    if (!state) return;
    var s = state, local = places.filter(function (p) { return p.scope === 'local' && typeOk(p); })
      .map(function (p) { return {p: p, d: km(s.lat, s.lon, p.lat, p.lon)}; }).sort(function (a, b) { return a.d - b.d; });
    var within = local.filter(function (x) { return x.d <= 300; }), near = within.length ? within.slice(0, 8) : local.slice(0, 3);
    var country = s.cc ? places.filter(function (p) { return p.scope === 'country' && p.country === s.cc && typeOk(p); }) : [];

    if (near.length) {
      var title = within.length ? 'Closest listed places to ' + s.label : 'No listed places within 300 km yet. The closest are:';
      results.appendChild(group(title, near, true));
    }
    if (country.length) results.appendChild(group('Organizations for your country', country, false));
    if (!near.length && !country.length) results.appendChild(el('p', {text: 'Nothing matches this filter yet.'}));
    if (!within.length && !country.length) {
      results.appendChild(el('p', {'class': 'card', text: 'The map has no places for this area yet, and that is a gap in the Hub, not a sign that none exist. Try the Places pages and the main search for national and online resources, or suggest a place below.'}));
    }
    results.appendChild(el('p', {}, [el('a', {href: 'index.html', text: 'Search all resources'}), ' · ', el('a', {href: 'regions/index.html', text: 'Browse by country'})]));

    var pts = [[s.lat, s.lon]].concat(within.slice(0, 3).map(function (x) { return [x.p.lat, x.p.lon]; }));
    if (here) map.removeLayer(here);
    here = L.marker([s.lat, s.lon], {icon: L.divIcon({className: 'mhere', iconSize: [20, 20]}), title: 'Your search', alt: 'Your search', keyboard: false}).addTo(map);
    if (pts.length > 1) map.fitBounds(pts, {padding: [40, 40], maxZoom: 11, animate: !reduce});
    else map.setView([s.lat, s.lon], 6, {animate: !reduce});
    say(within.length ? within.length + ' listed place' + (within.length === 1 ? '' : 's') + ' within 300 km of ' + s.label + '.' : 'No listed places within 300 km of ' + s.label + '.');
    heading.focus();
  }

  function choose(r, others) {
    state = {lat: +r.lat, lon: +r.lon, cc: ((r.address && r.address.country_code) || '').toUpperCase(), label: short(r.display_name, 2)};
    pick.textContent = '';
    if (others && others.length) {
      var row = el('p', {'class': 'nt'}, ['Not the right place? ']);
      others.forEach(function (o) {
        var b = el('button', {type: 'button', 'class': 'mlink', text: short(o.display_name, 3)});
        b.addEventListener('click', function () { choose(o, []); });
        row.appendChild(b); row.appendChild(document.createTextNode(' '));
      });
      pick.appendChild(row);
    }
    render();
  }

  function reset() {
    state = null; pick.textContent = ''; results.textContent = '';
    if (here) { map.removeLayer(here); here = null; }
    results.appendChild(el('p', {'class': 'nt', text: 'Search for a place to see the closest listings. Until then, every pin on the map is a listed place.'}));
  }
  function get(url) {
    var c = new AbortController(), t = setTimeout(function () { c.abort(); }, 10000);
    return fetch(url, {signal: c.signal, headers: {'Accept': 'application/json'}}).then(function (r) { clearTimeout(t); if (!r.ok) throw new Error('http ' + r.status); return r.json(); });
  }
  function search(text) {
    say('Searching…'); pick.textContent = '';
    var lang = encodeURIComponent((navigator.language || 'en').split('-')[0]);
    get(GEO + '?format=jsonv2&addressdetails=1&limit=5&accept-language=' + lang + '&q=' + encodeURIComponent(text)).then(function (list) {
      if (!list.length) { reset(); say('We could not find that place. Try a nearby city, add the country, or use a postcode.'); return; }
      try { choose(list[0], list.slice(1)); } catch (err) { say('Something went wrong showing the results. Please try again.'); }
    }, function () { say('Place search is not available right now. You can still browse the pins on the map.'); });
  }
  function locate() {
    if (!navigator.geolocation) { say('Your browser does not offer location. Type a place instead.'); return; }
    say('Asking your device for its location…');
    navigator.geolocation.getCurrentPosition(function (pos) {
      var lat = pos.coords.latitude, lon = pos.coords.longitude;
      get(REVERSE + '?format=jsonv2&zoom=3&lat=' + lat + '&lon=' + lon).then(function (r) {
        choose({lat: lat, lon: lon, display_name: 'your location', address: r.address || {}}, []);
      }).catch(function () { choose({lat: lat, lon: lon, display_name: 'your location', address: {}}, []); });
    }, function () { say('Location was not shared. Type a place instead.'); }, {timeout: 10000, maximumAge: 600000});
  }

  map = L.map('mapview', {worldCopyJump: true, scrollWheelZoom: false}).setView([15, 10], 2);
  L.Icon.Default.imagePath = 'vendor/leaflet/images/';
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom: 18, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'}).addTo(map);
  markers.addTo(map);
  map.on('focus', function () { map.scrollWheelZoom.enable(); }); map.on('blur', function () { map.scrollWheelZoom.disable(); });

  form.addEventListener('submit', function (ev) { ev.preventDefault(); var t = input.value.trim(); if (t) search(t); else say('Type a city, town or postcode first.'); });
  typeSel.addEventListener('change', render);
  locBtn.addEventListener('click', locate);

  get('places.json?v=' + Date.now()).then(function (d) {
    places = d.places || [];
    var n = places.filter(function (p) { return p.scope === 'local'; }).length;
    $('mcount').textContent = n + ' pins and ' + (places.length - n) + ' national organizations listed so far.';
    drawPins();
  }).catch(function () { say('The list of places could not be loaded.'); });
})();
