/* Spectrum Hub map.
   1) Reads places.json (places the team has listed).
   2) Finds the typed place with a geocoder (OpenStreetMap Nominatim by default).
   3) Looks for autism-related places mapped by the OpenStreetMap community near that point (Overpass API).
   Nothing is stored. Coordinates sent to Overpass are rounded to about 1 km. */
(function () {
  'use strict';
  var box = document.getElementById('hubmap');
  if (!box || !window.L) return;

  var GEO = box.getAttribute('data-geocoder');
  var REVERSE = GEO.replace(/\/search\/?$/, '/reverse');
  var OVERPASS = (box.getAttribute('data-overpass') || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
  // the word for autism in many languages, so places mapped under local names are found too
  var LATIN = 'autis|autiz|autyz|asperger|neurodiver|otizm|usonji';
  var OTHER = 'аутизм|аутист|自闭|自閉|孤独症|孤獨症|자폐|التوحد|توحد|ออทิสติก|tự kỷ|ऑटिज|ऑटिस्म|אוטיזם|αυτισμ';
  var AUTISM_RX = new RegExp(LATIN + '|' + OTHER, 'i');
  var TYPES = {organization: 'Organization', clinic: 'Clinic or center', support: 'Support group', social: 'Social space or club', school: 'School or program'};
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var $ = function (id) { return document.getElementById(id); };
  var distSel = $('mdist'), relBox = $('mrel'), form = $('mq'), input = $('mplace'), typeSel = $('mtype'), status = $('mstat'), pick = $('mpick'), results = $('mres'), heading = $('mhead'), locBtn = $('mloc');
  var places = [], state = null, here = null, map, seq = 0, limit = 8;
  var pins = L.layerGroup(), osmPins = L.layerGroup();

  function el(tag, attrs, kids) {
    var n = document.createElement(tag), k;
    for (k in (attrs || {})) { if (k === 'text') n.textContent = attrs[k]; else n.setAttribute(k, attrs[k]); }
    (kids || []).forEach(function (c) { n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  function say(msg) { status.textContent = msg; }
  function short(name, n) {  // first few parts plus the country (last part), so a bare postcode is easy to check
    var p = String(name).split(',').map(function (x) { return x.trim(); });
    return p.length <= n ? p.join(', ') : p.slice(0, n).join(', ') + ', ' + p[p.length - 1];
  }
  function km(a, b, c, d) {
    var r = Math.PI / 180, x = (c - a) * r, y = (d - b) * r;
    var h = Math.sin(x / 2) * Math.sin(x / 2) + Math.cos(a * r) * Math.cos(c * r) * Math.sin(y / 2) * Math.sin(y / 2);
    return 12742 * Math.asin(Math.sqrt(h));
  }
  function dist(k) { var mi = k * 0.621371; return (k < 10 ? k.toFixed(1) : Math.round(k)) + ' km (' + (mi < 10 ? mi.toFixed(1) : Math.round(mi)) + ' mi)'; }
  function typeOk(p) { return (!typeSel.value || p.type === typeSel.value) && (!p.related || relBox.checked); }
  function radius() { return +distSel.value; }
  function osmKm() { return Math.max(10, Math.min(radius(), 500)); }  // what we ask OpenStreetMap for
  function distLabel(k) { return k >= 20000 ? 'any distance' : dist(k); }
  function safeUrl(u) {
    if (!u) return '';
    u = String(u).trim();
    if (/^https?:\/\//i.test(u)) return u;
    return /^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(u) ? 'https://' + u : '';
  }

  /* ---------- OpenStreetMap places ---------- */
  function inferType(t) {
    if (/support group/i.test(t.name || '')) return 'support';
    if (t.amenity === 'school' || t.amenity === 'kindergarten' || t.amenity === 'college' || t.amenity === 'university') return 'school';
    if (t.healthcare || t.amenity === 'clinic' || t.amenity === 'doctors' || t.amenity === 'hospital') return 'clinic';
    return 'organization';
  }
  function fromOsm(e) {
    var t = e.tags || {}, lat = e.lat !== undefined ? e.lat : (e.center && e.center.lat), lon = e.lon !== undefined ? e.lon : (e.center && e.center.lon);
    if (!t.name || lat === undefined || lon === undefined) return null;
    var street = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ');
    var hay = [t.name, t.description, t['healthcare:speciality'], t['social_facility:for']].join(' ');
    return {
      name: t.name, type: inferType(t), lat: +lat, lon: +lon, osm: true, related: !AUTISM_RX.test(hay),
      url: safeUrl(t.website || t['contact:website'] || t.url),
      osmUrl: 'https://www.openstreetmap.org/' + e.type + '/' + e.id,
      address: [street, t['addr:city'], t['addr:postcode']].filter(Boolean).join(', '),
      phone: String(t.phone || t['contact:phone'] || '').slice(0, 40)
    };
  }
  function words(s) { return String(s).toLowerCase().split(/[^a-z0-9]+/).filter(function (w) { return w.length >= 5; }); }
  function duplicate(o) {  // already listed by the team?
    return places.some(function (p) {
      if (p.scope !== 'local' || km(p.lat, p.lon, o.lat, o.lon) > 0.5) return false;
      var a = words(p.name); return words(o.name).some(function (w) { return a.indexOf(w) > -1; });
    });
  }
  function around(r, lat, lon) { return '(around:' + (r * 1000) + ',' + lat + ',' + lon + ')'; }
  function wrap(body) { return '[out:json][timeout:15];(' + body + ');out center tags 200;'; }
  function qLatin(r, lat, lon) {
    var a = around(r, lat, lon);
    return wrap('nwr["name"~"' + LATIN + '",i]' + a + ';nwr["healthcare:speciality"~"autis",i]' + a + ';nwr["social_facility:for"~"autis",i]' + a + ';nwr["description"~"autis",i]' + a + ';');
  }
  function qOther(r, lat, lon) {
    var a = around(r, lat, lon);
    return wrap('nwr["name"~"' + OTHER + '",i]' + a + ';nwr["description"~"' + OTHER + '",i]' + a + ';');
  }
  function qRelated(r, lat, lon) {
    var b = around(Math.min(r, 50), lat, lon);
    return wrap('nwr["name"~"applied behavio|behaviou?r analy|developmental|special needs|special education|neurodevelopment|early intervention|disabilit",i]' + b +
      ';nwr["social_facility:for"~"disabled|mental_health|learning|intellectual",i]' + b + ';nwr["healthcare:speciality"~"developmental",i]' + b + ';nwr["school:for"~"special|disabled|autis",i]' + b + ';');
  }
  function overpass(q, i) {
    if (i >= OVERPASS.length) return Promise.reject(new Error('no overpass'));
    var c = new AbortController(), t = setTimeout(function () { c.abort(); }, 16000);
    return fetch(OVERPASS[i] + '?data=' + encodeURIComponent(q), {signal: c.signal}).then(function (r) {
      clearTimeout(t); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json();
    }).catch(function (err) { clearTimeout(t); overpass.last = (err && err.name === 'AbortError') ? 'timed out' : String((err && err.message) || err); return overpass(q, i + 1); });
  }
  // Nominatim searches OpenStreetMap names from an index, so it answers fast even in big cities.
  // Overpass scans names inside an area, which is slow in a large city, so it only looks near the place and adds to what Nominatim finds.
  function fromNominatim(r) {
    var ex = r.extratags || {}, name = r.name || String(r.display_name).split(',')[0];
    var cat = r.category || '';
    if (!AUTISM_RX.test(name) || /^(highway|place|boundary|natural|landuse|waterway|railway)$/.test(cat)) return null;  // skip streets and areas that merely carry the word
    return {name: name, type: (cat === 'healthcare' || cat === 'amenity') ? 'clinic' : 'organization', lat: +r.lat, lon: +r.lon, osm: true, related: false,
      url: safeUrl(ex.website || ex['contact:website']), osmUrl: 'https://www.openstreetmap.org/' + r.osm_type + '/' + r.osm_id,
      address: String(r.display_name).split(',').slice(1, 4).join(',').trim(), phone: String(ex.phone || ex['contact:phone'] || '').slice(0, 40)};
  }
  function labelFor(r) {
    var a = r.address || {}, first = r.name || String(r.display_name).split(',')[0].trim();
    var region = a.state || a.region || a.province || '', country = a.country || '';
    var town = /\d/.test(first) ? (a.city || a.town || a.village || a.municipality || '') : '';  // a zip code alone is hard to check, so add its town
    var parts = [first, town, region, country].filter(function (x, i, arr) { return x && arr.indexOf(x) === i; });
    return parts.length > 1 ? parts.join(', ') : short(r.display_name, 2);
  }

  function findOsm(s, token) {
    var lat = Math.round(s.lat * 100) / 100, lon = Math.round(s.lon * 100) / 100;  // about 1 km
    var r = osmKm(), rO = Math.min(r, 30), rN = Math.min(r, 300), finished = false, pending = 2, deadline;
    s.osmState = 'loading'; s.osmKm = r; s.osm = []; s.errors = 0; s.sent = 0; s.slow = false; s.log = [];

    function add(p) {
      if (!p) return;
      var n = p.name.toLowerCase().replace(/[^a-z0-9\u00c0-\uffff]+/g, '');
      for (var i = 0; i < s.osm.length; i++) {
        var q = s.osm[i];
        if (q.name.toLowerCase().replace(/[^a-z0-9\u00c0-\uffff]+/g, '') === n && km(q.lat, q.lon, p.lat, p.lon) < 0.3) {  // same place found twice: keep the fuller record
          q.url = q.url || p.url; q.phone = q.phone || p.phone; q.address = q.address || p.address; return;
        }
      }
      if (!duplicate(p)) s.osm.push(p);
    }
    function finish(why) {
      if (finished || token !== seq) return;
      finished = true; clearTimeout(deadline); if (why === 'slow') s.log.push('Stopped waiting after ' + Math.round((+box0() || 30000) / 1000) + ' seconds.');
      var auto = s.osm.filter(function (p) { return !p.related; }).length, rel = s.osm.length - auto;
      s.osmState = (s.errors >= s.sent && !s.osm.length) ? 'failed' : 'done';
      s.osmNote = s.osmState === 'failed' ? 'The OpenStreetMap servers did not answer just now, so only places the team has listed are shown. Please try again in a minute.'
        : 'OpenStreetMap check: ' + auto + ' autism-specific and ' + rel + ' related place' + (rel === 1 ? '' : 's') + ' found' + ((s.errors || why === 'slow') ? ' (part of the lookup was slow or did not answer, so there may be more)' : '') + '.';
      render(true);
    }
    function settled() { if (--pending === 0) finish('done'); }

    // route 1: Overpass, one lightweight query at a time
    var chainO = Promise.resolve(), oi = 0;
    [qLatin(rO, lat, lon), qOther(rO, lat, lon), qRelated(Math.min(rO, 25), lat, lon)].forEach(function (q) {
      chainO = chainO.then(function () {
        if (finished || token !== seq) return;
        s.sent++; var tag = 'Overpass ' + (++oi) + ' of 3';
        return overpass(q, 0).then(function (d) { var n = (d.elements || []).length; s.log.push(tag + ': ' + n + ' found'); (d.elements || []).forEach(function (e) { add(fromOsm(e)); }); if (!finished && token === seq) render(true); }, function () { s.errors++; s.log.push(tag + ': failed (' + (overpass.last || 'no answer') + ')'); });
      });
    });
    chainO.then(settled, settled);

    // route 2: Nominatim name search in a box around the place, one request per second as its usage policy asks
    var dLat = rN / 111, dLon = rN / (111 * Math.max(0.2, Math.cos(s.lat * Math.PI / 180)));
    var vb = [s.lon - dLon, s.lat + dLat, s.lon + dLon, s.lat - dLat].map(function (x) { return x.toFixed(3); }).join(',');
    var chainN = Promise.resolve();
    ['autism', 'autistic', 'neurodiversity', 'autismo', 'autisme', 'autismus'].forEach(function (term, i) {
      chainN = chainN.then(function () {
        if (finished || token !== seq) return;
        return new Promise(function (ok) { setTimeout(ok, i ? 1100 : 0); }).then(function () {
          if (finished || token !== seq) return;
          s.sent++;
          return get(GEO + '?format=jsonv2&limit=40&extratags=1&bounded=1&viewbox=' + vb + '&q=' + encodeURIComponent(term)).then(function (list) {
            var kept = 0; list.forEach(function (x) { var p = fromNominatim(x); if (p) { kept++; add(p); } });
            s.log.push('Nominatim “' + term + '”: ' + list.length + ' returned, ' + kept + ' kept'); if (!finished && token === seq) render(true);
          }, function (err) { s.errors++; s.log.push('Nominatim “' + term + '”: failed (' + err.message + ')'); });
        });
      });
    });
    chainN.then(settled, settled);

    // never leave the page waiting: show what we have after a while
    deadline = setTimeout(function () { s.slow = true; finish('slow'); }, +box0() || 30000);
  }
  function box0() { return box.getAttribute('data-deadline'); }

  /* ---------- drawing ---------- */
  function popup(p) {
    var kids = [el('strong', {text: p.name})];
    if (p.city) kids.push(el('br'), el('span', {text: p.city}));
    if (p.address) kids.push(el('br'), el('span', {text: p.address}));
    kids.push(el('br'), el('a', {href: p.url || p.osmUrl, target: '_blank', rel: 'noopener noreferrer', text: p.url ? 'Website' : 'View on OpenStreetMap'}));
    return el('div', {}, kids);
  }
  function drawPins() {
    pins.clearLayers(); osmPins.clearLayers();
    places.filter(function (p) { return p.scope === 'local' && typeOk(p); }).forEach(function (p) {
      L.marker([p.lat, p.lon], {title: p.name, alt: p.name}).bindPopup(popup(p)).addTo(pins);
    });
    ((state && state.osm) || []).filter(typeOk).forEach(function (p) {
      L.marker([p.lat, p.lon], {title: p.name, alt: p.name, icon: L.divIcon({className: 'mosm', iconSize: [16, 16]})}).bindPopup(popup(p)).addTo(osmPins);
    });
  }

  function card(x) {
    var p = x.p, meta = [TYPES[p.type] || 'Organization'];
    if (p.city) meta.push(p.city);
    if (p.related) meta.push('Related service');
    if (p.osm) meta.push('OpenStreetMap');
    meta.push(dist(x.d) + ' away');
    var li = el('li', {'class': 'mitem'}, [
      el('h4', {}, [el('a', {href: p.url || p.osmUrl, target: '_blank', rel: 'noopener noreferrer', text: p.name})]),
      el('p', {'class': 'nt', text: meta.join(' · ')})
    ]);
    if (p.summary) li.appendChild(el('p', {text: p.summary}));
    if (p.osm) {
      if (p.address) li.appendChild(el('p', {text: p.address}));
      if (p.phone) li.appendChild(el('p', {text: 'Phone: ' + p.phone}));
      li.appendChild(el('p', {}, [el('a', {href: p.osmUrl, target: '_blank', rel: 'noopener noreferrer', text: 'View on OpenStreetMap'})]));
    }
    return li;
  }
  function group(title, items) {
    var ol = el('ol', {'class': 'mlist'});
    items.forEach(function (x) { ol.appendChild(card(x)); });
    return el('div', {}, [el('h3', {text: title}), ol]);
  }
  function countryGroup(items, title) {
    var ol = el('ol', {'class': 'mlist'});
    items.forEach(function (p) {
      ol.appendChild(el('li', {'class': 'mitem'}, [
        el('h4', {}, [el('a', {href: p.url, target: '_blank', rel: 'noopener noreferrer', text: p.name})]),
        el('p', {'class': 'nt', text: TYPES[p.type] || 'Organization'}), el('p', {text: p.summary})]));
    });
    return el('div', {}, [el('h3', {text: title || 'Organizations for your country'}), ol]);
  }

  function otherMaps(s) {
    var where = s.label === 'your location' ? s.lat.toFixed(4) + ',' + s.lon.toFixed(4) : s.label, qs = 'autism services near ' + where;
    function ext(href, text) { return el('a', {href: href, target: '_blank', rel: 'noopener noreferrer', text: text}); }
    return [ext('https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(qs), 'Google Maps'), ' · ',
      ext('https://maps.apple.com/?q=' + encodeURIComponent('autism services') + '&sll=' + s.lat + ',' + s.lon, 'Apple Maps'), ' · ',
      ext('https://www.bing.com/maps?q=' + encodeURIComponent(qs), 'Bing Maps')];
  }
  function render(fromOsm) {
    drawPins();
    results.textContent = '';
    if (!state) return;
    var s = state;
    var R = radius();
    var all = places.filter(function (p) { return p.scope === 'local' && typeOk(p); }).concat((s.osm || []).filter(typeOk))
      .map(function (p) { return {p: p, d: km(s.lat, s.lon, p.lat, p.lon)}; }).sort(function (a, b) { return a.d - b.d; });
    var within = all.filter(function (x) { return x.d <= R; });
    var near = within.length ? within.slice(0, limit) : all.slice(0, 3);
    var country = s.cc ? places.filter(function (p) { return p.scope === 'country' && p.country === s.cc && typeOk(p); }) : [];

    if (s.osmState === 'loading') results.appendChild(el('p', {'class': 'card', role: 'status', text: 'Still searching OpenStreetMap for places near ' + s.label + '. Results appear below as they arrive.'}));
    if (!within.length && s.osmState !== 'loading') results.appendChild(el('div', {'class': 'card'}, [el('p', {}, [el('strong', {text: 'No places found within ' + distLabel(R) + ' of ' + s.label + ' yet.'})]), el('p', {}, ['Try these maps: '].concat(otherMaps(s), ['. You can also choose a wider distance above.']))]));
    if (near.length) results.appendChild(group(within.length ? 'Within ' + distLabel(R) + ' of ' + s.label : 'Nothing within ' + distLabel(R) + ' yet. The closest are:', near));
    if (within.length > limit) {
      var more = el('button', {type: 'button', 'class': 'mlink', text: 'Show more places (' + (within.length - limit) + ' more)'});
      more.addEventListener('click', function () { limit += 12; render(true); });
      results.appendChild(el('p', {}, [more]));
    }
    var wider = [].slice.call(distSel.options).filter(function (o) { return +o.value > R; })[0];
    if (wider && within.length < 4 && s.osmState !== 'loading') {
      var wb = el('button', {type: 'button', 'class': 'mlink', text: 'Search within ' + wider.text});
      wb.addEventListener('click', function () { distSel.value = wider.value; distSel.dispatchEvent(new Event('change')); });
      results.appendChild(el('p', {}, ['Only ' + within.length + ' found. ', wb]));
    }
    if (s.osmNote && s.osmState !== 'loading') results.appendChild(el('p', {'class': 'nt', text: s.osmNote}));
    if (country.length) results.appendChild(countryGroup(country));
    else {
      var anywhere = places.filter(function (p) { return p.scope === 'global' && typeOk(p); });
      if (anywhere.length) results.appendChild(countryGroup(anywhere, 'Resources for anywhere in the world'));
    }
    if (!near.length && !country.length && s.osmState !== 'loading') results.appendChild(el('p', {text: 'Nothing matches this filter yet.'}));
    if (!within.length && !country.length && s.osmState === 'done' && R >= 300) {
      results.appendChild(el('p', {'class': 'card', text: 'No places are listed for this area yet. That is a gap in the data, not a sign that none exist. Try the main search and country pages for national and online resources.'}));
    }
    results.appendChild(el('p', {}, ['Not enough here? Search other maps: '].concat(otherMaps(s), ['. Confirm details with the organization. ', el('a', {href: 'privacy.html#map', text: 'More in Privacy and safety'}), '.'])));
    if (s.log && s.log.length && s.osmState !== 'loading') {
      var det = el('details', {'class': 'nt'}, [el('summary', {text: 'Search details'}),
        el('p', {text: 'Searched around ' + s.lat.toFixed(2) + ', ' + s.lon.toFixed(2) + ' (' + s.label + '), ' + (s.osmKm || '') + ' km.'})]);
      var ul = el('ul'); s.log.forEach(function (x) { ul.appendChild(el('li', {text: x})); }); det.appendChild(ul); results.appendChild(det);
    }
    results.appendChild(el('p', {'class': 'nt'}, ['Missing a place? Add it on ', el('a', {href: 'https://www.openstreetmap.org/', target: '_blank', rel: 'noopener noreferrer', text: 'OpenStreetMap'}), ' and it can appear here, or email us using the link below. ', el('a', {href: 'index.html', text: 'Search all resources'}), ' · ', el('a', {href: 'regions/index.html', text: 'Browse by country'})]));

    if (!fromOsm || !here) {
      var pts = [[s.lat, s.lon]].concat(within.slice(0, 3).map(function (x) { return [x.p.lat, x.p.lon]; }));
      if (here) map.removeLayer(here);
      here = L.marker([s.lat, s.lon], {icon: L.divIcon({className: 'mhere', iconSize: [20, 20]}), title: 'Your search', alt: 'Your search', keyboard: false}).addTo(map);
      if (pts.length > 1) map.fitBounds(pts, {padding: [40, 40], maxZoom: 11, animate: !reduce});
      else map.setView([s.lat, s.lon], 6, {animate: !reduce});
    }
    say(within.length ? within.length + ' place' + (within.length === 1 ? '' : 's') + ' within ' + distLabel(R) + ' of ' + s.label + (s.osmState === 'loading' ? ', still checking for more.' : '.')
      : (s.osmState === 'loading' ? 'Looking for places near ' + s.label + '…' : 'No places within ' + distLabel(R) + ' of ' + s.label + '.'));
    if (!fromOsm) heading.focus();
  }

  function choose(r, others) {
    state = {lat: +r.lat, lon: +r.lon, cc: ((r.address && r.address.country_code) || '').toUpperCase(), label: r.display_name === 'your location' ? 'your location' : labelFor(r), osm: [], osmState: 'loading'};
    limit = 8; pick.textContent = '';
    if (others && others.length) {
      var row = el('p', {'class': 'nt'}, ['Not the right place? ']);
      others.forEach(function (o) {
        var b = el('button', {type: 'button', 'class': 'mlink', text: short(o.display_name, 3)});
        b.addEventListener('click', function () { choose(o, []); });
        row.appendChild(b); row.appendChild(document.createTextNode(' '));
      });
      pick.appendChild(row);
    }
    var token = ++seq;
    render(false);
    findOsm(state, token);
  }

  function reset() {
    state = null; pick.textContent = ''; results.textContent = ''; seq++;
    if (here) { map.removeLayer(here); here = null; }
    drawPins();
    results.appendChild(el('p', {'class': 'nt', text: 'Search for a place to see the closest listings.'}));
  }
  function get(url) {
    var c = new AbortController(), t = setTimeout(function () { c.abort(); }, 10000);
    return fetch(url, {signal: c.signal, headers: {'Accept': 'application/json'}}).then(function (r) { clearTimeout(t); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); },
      function (err) { clearTimeout(t); throw new Error(err && err.name === 'AbortError' ? 'timed out' : 'network error'); });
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
      }, function () { choose({lat: lat, lon: lon, display_name: 'your location', address: {}}, []); });
    }, function () { say('Location was not shared. Type a place instead.'); }, {timeout: 10000, maximumAge: 600000});
  }

  map = L.map('mapview', {worldCopyJump: true, scrollWheelZoom: false}).setView([15, 10], 2);
  L.Icon.Default.imagePath = 'vendor/leaflet/images/';
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom: 18, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'}).addTo(map);
  pins.addTo(map); osmPins.addTo(map);
  map.on('focus', function () { map.scrollWheelZoom.enable(); }); map.on('blur', function () { map.scrollWheelZoom.disable(); });

  form.addEventListener('submit', function (ev) { ev.preventDefault(); var t = input.value.trim(); if (t) search(t); else say('Type a city, town or postcode first.'); });
  typeSel.addEventListener('change', function () { render(true); });
  relBox.addEventListener('change', function () { render(true); });
  distSel.addEventListener('change', function () {
    if (!state) return;
    limit = 8;
    if (osmKm() > (state.osmKm || 0)) { var token = ++seq; state.osmState = 'loading'; render(true); findOsm(state, token); } else render(true);
  });
  locBtn.addEventListener('click', locate);

  get('places.json?v=' + Date.now()).then(function (d) {
    places = d.places || [];
    var n = places.filter(function (p) { return p.scope === 'local'; }).length;
    $('mcount').textContent = n + ' places and ' + (places.length - n) + ' national organizations listed by the team. When you search, the map also checks OpenStreetMap for more.';
    drawPins();
  }, function () { say('The list of places could not be loaded.'); });
})();
