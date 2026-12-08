/* Маршрут по адресам — ядро: разбор адресов, геокодинг, оптимизация, ссылки.
   Работает и в браузере (window.MarshrutCore), и в Node (для тестов). */
(function (root) {
  'use strict';
  var Core = {};
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  Core.sleep = sleep;

  var NOMINATIM = 'https://nominatim.openstreetmap.org';
  var PHOTON = 'https://photon.komoot.io';
  Core.OSRM = {
    car: { base: 'https://router.project-osrm.org', prof: 'driving' },
    walk: { base: 'https://routing.openstreetmap.de/routed-foot', prof: 'foot' }
  };

  /* ---------- утилиты ---------- */
  Core.haversine = function (a, b) {
    var R = 6371000, toR = Math.PI / 180;
    var dLat = (b.lat - a.lat) * toR, dLon = (b.lon - a.lon) * toR;
    var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.sqrt(s));
  };

  Core.fmtDist = function (m) {
    if (m < 950) return Math.round(m / 10) * 10 + ' м';
    return (m / 1000).toFixed(m < 10000 ? 2 : 1).replace('.', ',') + ' км';
  };
  Core.fmtTime = function (s) {
    var min = Math.round(s / 60);
    if (min < 1) return '< 1 мин';
    if (min < 60) return min + ' мин';
    var h = Math.floor(min / 60), m = min % 60;
    return h + ' ч' + (m ? ' ' + m + ' мин' : '');
  };

  async function fetchJson(url, opts, tries) {
    opts = opts || {};
    tries = tries || 2;
    var lastErr;
    for (var i = 0; i < tries; i++) {
      var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, opts.timeout || 20000) : null;
      try {
        var headers = opts.headers || {};
        var resp = await fetch(url, { signal: ctrl ? ctrl.signal : undefined, headers: headers });
        if (timer) clearTimeout(timer);
        if (resp.status === 429 || resp.status >= 500) { lastErr = new Error('HTTP ' + resp.status); await sleep(1500 * (i + 1)); continue; }
        if (!resp.ok) { var e = new Error('HTTP ' + resp.status); e.status = resp.status; throw e; }
        return await resp.json();
      } catch (e) {
        if (timer) clearTimeout(timer);
        lastErr = e;
        if (e && e.status && e.status < 500) throw e;
        await sleep(800);
      }
    }
    throw lastErr || new Error('fetch failed');
  }
  Core.fetchJson = fetchJson;

  /* ---------- разбор строк ---------- */
  Core.cleanLine = function (s) {
    return String(s || '')
      .replace(/[\u00a0\u2000-\u200b]/g, ' ')
      .replace(/^\s*\d{1,3}\s*[.)]\s+/, '')   // нумерация «1. » «2) »
      .replace(/^\s*[-–—•*·]+\s*/, '')
      .replace(/\s+/g, ' ')
      .trim();
  };

  Core.parseLines = function (text) {
    var seen = {}, out = [], dups = 0;
    String(text || '').split(/\r?\n/).forEach(function (line, idx) {
      var c = Core.cleanLine(line);
      if (c.length < 2) return;
      var k = c.toLowerCase().replace(/[\s.,]+/g, ' ');
      if (seen[k]) { dups++; return; }
      seen[k] = true;
      out.push({ lineIdx: idx, raw: c });
    });
    out.dups = dups;
    return out;
  };

  var L = '(?<![а-яёa-z0-9])', R = '(?![а-яёa-z0-9])';
  function rx(words, flags) { return new RegExp(L + '(?:' + words + ')' + R, flags || 'gi'); }

  var TYPE_WORDS = ['микрорайон', 'улица', 'проспект', 'переулок', 'бульвар', 'площадь', 'шоссе', 'набережная', 'тракт', 'проезд', 'аллея', 'квартал', 'массив', 'посёлок', 'поселок', 'тупик'];

  Core.normalizeAddress = function (raw) {
    var s = ' ' + Core.cleanLine(raw).toLowerCase().replace(/ё/g, 'е') + ' ';
    // квартира / офис / подъезд — не нужны для маршрута
    s = s.replace(/[,;]?\s*(?:кв|квартира|оф|офис|подъезд|под|этаж|эт|домофон|код)\.?\s*[\d№\-а-я]*\b.*$/i, ' ');
    s = s.replace(rx('г\\.?|город|гор\\.?'), ' ');
    s = s.replace(rx('мкр\\.?|микр\\.?|мк-н|м-н|мик-н|мкрн|микрорайон|мрн'), 'микрорайон');
    s = s.replace(rx('ул\\.?|улица'), 'улица');
    s = s.replace(rx('пр-т|пр-кт|просп\\.?|пр\\.?|проспект'), 'проспект');
    s = s.replace(rx('пер\\.?|переулок'), 'переулок');
    s = s.replace(rx('бул\\.?|б-р|бульвар'), 'бульвар');
    s = s.replace(rx('пл\\.?|площадь'), 'площадь');
    s = s.replace(rx('наб\\.?|набережная'), 'набережная');
    s = s.replace(rx('ш\\.?|шоссе'), 'шоссе');
    s = s.replace(rx('пос\\.?|п\\.|поселок'), 'поселок');
    s = s.replace(rx('кв-л|квартал'), 'квартал');
    s = s.replace(/№/g, ' ');
    // «4 микрорайон 10», «5-й микрорайон, 3» → «микрорайон 4 10»
    s = s.replace(/(^|[\s,])(\d{1,3})(?:-?(?:й|ый|ой|ий))?\s+микрорайон(?![а-я])/g, '$1микрорайон $2');
    s = s.replace(/(?<![а-яеa-z0-9])(?:дом|д)\.?\s*(?=\d)/gi, ' '); // «д.», «дом»
    s = s.replace(/[;]+/g, ',').replace(/\s*,\s*/g, ', ').replace(/\s+/g, ' ').replace(/^[\s,]+|[\s,]+$/g, '');

    // номер дома — последний токен вида 58, 58а, 58/1, 58к2, 58-б
    var house = '', street = s;
    var m = s.match(/^(.*?)[\s,]+(\d+(?:\s?[\/\-]\s?\d+)?\s?(?:[а-яa-z](?![а-яa-z]))?(?:\s?(?:к|корп|стр)\.?\s?\d+)?)$/i);
    if (m) {
      var rest = m[1].trim().replace(/[\s,]+$/, '');
      var restNoType = rest;
      TYPE_WORDS.forEach(function (t) { restNoType = restNoType.replace(new RegExp(L + t + R, 'g'), ' '); });
      restNoType = restNoType.replace(/[\s,]+/g, ' ').trim();
      if (restNoType.length >= 1) { house = m[2].replace(/\s+/g, '').replace(/корп\.?|к\.?/, 'к'); street = rest; }
    }
    street = street.replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
    var streetNoType = street;
    TYPE_WORDS.forEach(function (t) { streetNoType = streetNoType.replace(new RegExp(L + t + R, 'g'), ' '); });
    streetNoType = streetNoType.replace(/\s+/g, ' ').trim();
    var isMicro = /(^|\s)микрорайон(\s|$)/.test(street);
    var type = '';
    TYPE_WORDS.forEach(function (t) { if (!type && new RegExp(L + t + R).test(street)) type = t; });
    return { street: street, streetNoType: streetNoType, house: house, isMicro: isMicro, type: type, norm: s };
  };

  Core.queryVariants = function (raw, city) {
    var a = Core.normalizeAddress(raw);
    var v = [];
    var add = function (q) { q = q.replace(/\s+/g, ' ').trim(); if (q && v.indexOf(q) < 0) v.push(q); };
    if (a.house) {
      add(a.street + ' ' + a.house + ', ' + city);
      add(a.streetNoType + ' ' + a.house + ', ' + city);
      add(a.house + ' ' + a.street + ', ' + city);
      if (a.isMicro) add(a.streetNoType + ' микрорайон ' + a.house + ', ' + city);
      add(raw + ', ' + city);
    } else {
      add(a.norm + ', ' + city);
      add(raw + ', ' + city);
    }
    // запасные варианты с другим типом улицы (ул./пр. часто путают)
    var alts = [];
    if (!a.isMicro && a.streetNoType) {
      var types = a.type === 'улица' ? ['проспект', 'бульвар'] : a.type === 'проспект' ? ['улица', 'бульвар'] :
        a.type ? [] : ['улица', 'проспект'];
      types.forEach(function (t) { alts.push(t + ' ' + a.streetNoType + (a.house ? ' ' + a.house : '') + ', ' + city); });
    }
    // варианты для Яндекса (город — первым, он хорошо разбирает «Алматы, микрорайон Самал-2, 58»)
    var ya = [];
    var addY = function (q) { q = q.replace(/\s+/g, ' ').trim(); if (q && ya.indexOf(q) < 0) ya.push(q); };
    addY(city + ', ' + a.street + (a.house ? ', ' + a.house : ''));
    if (/[а-я]-\d/.test(a.street)) addY(city + ', ' + a.street.replace(/([а-я])-(\d)/g, '$1 $2') + (a.house ? ', ' + a.house : ''));
    if (a.isMicro && /[а-я]/.test(a.streetNoType)) addY(city + ', ' + a.streetNoType + (a.house ? ' ' + a.house : '') );
    addY(city + ', ' + raw);
    return { a: a, variants: v, alts: alts, ya: ya, streetOnly: a.street + ', ' + city };
  };

  function stems(str) {
    var out = [];
    String(str || '').toLowerCase().replace(/ё/g, 'е').split(/[^а-яa-z]+/).forEach(function (w) {
      if (w.length >= 4 && TYPE_WORDS.indexOf(w) < 0) out.push(w.length > 5 ? w.slice(0, w.length - 2) : w.slice(0, w.length - 1));
    });
    return out;
  }
  // совпадает ли название улицы/района в ответе с запросом (чтобы не принять «Тауке хана» за «Абая»)
  function nameOk(a, fields) {
    if (!a.house && !a.type) return true;
    var need = stems(a.streetNoType);
    if (!need.length) return true;
    var blob = fields.filter(Boolean).join(' ').toLowerCase().replace(/ё/g, 'е');
    return need.every(function (st) { return blob.indexOf(st) >= 0; });
  }

  function houseKey(h) {
    var m = String(h || '').toLowerCase().match(/^(\d+)/);
    return m ? m[1] : '';
  }

  /* ---------- Яндекс Геокодер (HTTP) ---------- */
  // Разбор ответа HTTP-геокодера в единый формат. box нужен, чтобы угадать порядок «долгота широта».
  Core.parseYandexHttp = function (j, box) {
    var out = [];
    var fm = (((j || {}).response || {}).GeoObjectCollection || {}).featureMember || [];
    fm.forEach(function (m) {
      var g = m.GeoObject || {}, md = (g.metaDataProperty || {}).GeocoderMetaData || {};
      var pos = String((g.Point || {}).pos || '').split(/\s+/).map(Number);
      if (pos.length < 2 || isNaN(pos[0]) || isNaN(pos[1])) return;
      var lon = pos[0], lat = pos[1];
      if (box && !(lat >= box.minLat && lat <= box.maxLat && lon >= box.minLon && lon <= box.maxLon) &&
        (pos[1] >= box.minLon && pos[1] <= box.maxLon && pos[0] >= box.minLat && pos[0] <= box.maxLat)) { lon = pos[1]; lat = pos[0]; }
      var env = (g.boundedBy || {}).Envelope, bb = null;
      if (env && env.lowerCorner && env.upperCorner) {
        var lo = env.lowerCorner.split(' ').map(Number), up = env.upperCorner.split(' ').map(Number);
        bb = { minLon: Math.min(lo[0], up[0]), maxLon: Math.max(lo[0], up[0]), minLat: Math.min(lo[1], up[1]), maxLat: Math.max(lo[1], up[1]) };
      }
      out.push({ lat: lat, lon: lon, precision: md.precision || '', kind: md.kind || '', text: md.text || (md.Address || {}).formatted || g.name || '', name: g.name || '', bounds: bb });
    });
    return out;
  };
  Core.yandexSearchHttp = async function (key, q, box) {
    var url = 'https://geocode-maps.yandex.ru/v1/?apikey=' + encodeURIComponent(key) + '&format=json&lang=ru_RU&results=5&geocode=' + encodeURIComponent(q);
    if (box) url += '&bbox=' + box.minLon + ',' + box.minLat + '~' + box.maxLon + ',' + box.maxLat + '&rspn=1';
    var j = await fetchJson(url, { timeout: 15000 }, 1);
    return Core.parseYandexHttp(j, box);
  };

  /* ---------- геокодер ---------- */
  function memoryStorage() {
    var d = {};
    return { getItem: function (k) { return k in d ? d[k] : null; }, setItem: function (k, v) { d[k] = String(v); }, removeItem: function (k) { delete d[k]; } };
  }
  Core.memoryStorage = memoryStorage;

  Core.createGeocoder = function (opts) {
    opts = opts || {};
    var storage = opts.storage || memoryStorage();
    var headers = opts.headers || {};
    var yandexKey = opts.yandexKey || '';
    var yandexSearch = opts.yandexSearch || (yandexKey ? function (q, box) { return Core.yandexSearchHttp(yandexKey, q, box); } : null);
    var yandexOn = !!yandexSearch;
    var CACHE_KEY = yandexOn ? 'marshrut:geo:v3y' : 'marshrut:geo:v2';
    var cache = {};
    try { cache = JSON.parse(storage.getItem(CACHE_KEY) || '{}') || {}; } catch (e) { cache = {}; }
    var lastNom = 0, lastPhoton = 0;
    var self = {};
    self.stats = { nominatim: 0, photon: 0, cached: 0, yandex: 0 };
    self.yandexError = '';
    self.isYandex = function () { return yandexOn; };

    function persist() {
      try { storage.setItem(CACHE_KEY, JSON.stringify(cache)); }
      catch (e) { // переполнение — оставим только половину
        var keys = Object.keys(cache);
        keys.slice(0, Math.floor(keys.length / 2)).forEach(function (k) { delete cache[k]; });
        try { storage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch (e2) {}
      }
    }
    self.keyFor = function (city, raw) {
      return String(city).toLowerCase().trim() + '|' + String(raw).toLowerCase().replace(/[\s.,]+/g, ' ').trim();
    };
    self.getCached = function (key) { return cache[key] || null; };
    self.setCached = function (key, val) { cache[key] = val; persist(); };

    async function nomReq(path) {
      var wait = 1100 - (Date.now() - lastNom);
      if (wait > 0) await sleep(wait);
      lastNom = Date.now();
      self.stats.nominatim++;
      return fetchJson(NOMINATIM + path, { headers: headers });
    }
    async function photonReq(path) {
      var wait = 300 - (Date.now() - lastPhoton);
      if (wait > 0) await sleep(wait);
      lastPhoton = Date.now();
      self.stats.photon++;
      return fetchJson(PHOTON + path, { headers: headers });
    }

    function inBox(lat, lon, box) {
      return !box || (lat >= box.minLat && lat <= box.maxLat && lon >= box.minLon && lon <= box.maxLon);
    }

    var lastYa = 0, yaOk = 0, yaFail = 0, curCity = '';
    async function yaReq(q, box) {
      var wait = 120 - (Date.now() - lastYa);
      if (wait > 0) await sleep(wait);
      lastYa = Date.now();
      self.stats.yandex++;
      try { var rr = await yandexSearch(q, box); yaOk++; yaFail = 0; return rr; }
      catch (e) {
        var m = String((e && e.message) || e);
        yaFail++;
        if (/40[13]|key|ключ/i.test(m)) { yandexOn = false; self.yandexError = 'Яндекс не принял ключ (' + m + ') — использую OpenStreetMap.'; }
        else if (yaFail >= 3 && yaOk === 0) { yandexOn = false; self.yandexError = 'Яндекс Геокодер не отвечает (' + m + ') — использую OpenStreetMap.'; }
        throw e;
      }
    }

    // город → центр и рамка
    self.geocodeCity = async function (city) {
      var ck = 'city|' + city.toLowerCase().trim();
      if (cache[ck]) return cache[ck];
      if (yandexOn) {
        try {
          var yr = (await yaReq(city, null)).filter(function (r) { return /locality|province|area|district/.test(r.kind); })[0];
          if (yr) {
            var b = yr.bounds || { minLat: yr.lat - 0.15, maxLat: yr.lat + 0.15, minLon: yr.lon - 0.2, maxLon: yr.lon + 0.2 };
            var padY = 0.04;
            var infoY = { name: yr.text, lat: yr.lat, lon: yr.lon, box: { minLat: b.minLat - padY, maxLat: b.maxLat + padY, minLon: b.minLon - padY, maxLon: b.maxLon + padY } };
            cache[ck] = infoY; persist(); return infoY;
          }
        } catch (e) { /* пойдём в Nominatim */ }
      }
      var res = [];
      try {
        res = await nomReq('/search?format=jsonv2&limit=5&accept-language=ru&q=' + encodeURIComponent(city));
      } catch (e) { res = []; }
      var pick = null;
      for (var i = 0; i < res.length; i++) {
        var r = res[i];
        if (r.category === 'boundary' || r.category === 'place' || /city|town|village|administrative|suburb/.test(r.type)) { pick = r; break; }
      }
      pick = pick || res[0];
      var info = null;
      if (pick) {
        var bb = pick.boundingbox.map(Number); // minlat, maxlat, minlon, maxlon
        var pad = 0.04;
        info = { name: pick.display_name, lat: +pick.lat, lon: +pick.lon,
          box: { minLat: bb[0] - pad, maxLat: bb[1] + pad, minLon: bb[2] - pad, maxLon: bb[3] + pad } };
      } else {
        try {
          var ph = await photonReq('/api/?limit=1&q=' + encodeURIComponent(city));
          var f = ph.features && ph.features[0];
          if (f) {
            var ex = f.properties.extent; // minlon, maxlat, maxlon, minlat
            var c = f.geometry.coordinates;
            info = { name: f.properties.name, lat: c[1], lon: c[0],
              box: ex ? { minLat: ex[3] - 0.04, maxLat: ex[1] + 0.04, minLon: ex[0] - 0.04, maxLon: ex[2] + 0.04 }
                : { minLat: c[1] - 0.3, maxLat: c[1] + 0.3, minLon: c[0] - 0.4, maxLon: c[0] + 0.4 } };
          }
        } catch (e) {}
      }
      if (info) { cache[ck] = info; persist(); }
      return info;
    };

    function scoreNom(r, house) {
      var ad = r.address || {};
      var hn = ad.house_number || '';
      var exact = !!hn && (!house || houseKey(hn) === houseKey(house));
      var hasHouse = !!hn;
      return { exact: exact, hasHouse: hasHouse };
    }

    // возвращает {ok, weak}: ok — подходит по названию, weak — дом найден, но улица названа иначе
    async function nominatim(q, city, a) {
      var house = a.house, box = city.box;
      var path = '/search?format=jsonv2&addressdetails=1&limit=6&accept-language=ru&bounded=1' +
        '&viewbox=' + [box.minLon, box.maxLat, box.maxLon, box.minLat].join(',') + '&q=' + encodeURIComponent(q);
      var res = await nomReq(path);
      var best = null, bestScore = -1, weak = null;
      res.forEach(function (r) {
        if (!inBox(+r.lat, +r.lon, box)) return;
        var ad = r.address || {};
        var sc = scoreNom(r, house);
        var fields = [ad.road, ad.pedestrian, r.name];
        if (a.isMicro) fields = fields.concat([ad.suburb, ad.neighbourhood, ad.quarter, ad.residential, ad.city_district]);
        var good = nameOk(a, fields);
        var cand = { lat: +r.lat, lon: +r.lon, name: r.display_name, exact: sc.exact || !house, src: 'nominatim' };
        if (!good) { if (!weak) weak = Object.assign({}, cand, { exact: false }); return; }
        var s = (sc.exact ? 10 : 0) + (sc.hasHouse ? 2 : 0) + (r.category === 'highway' ? 1 : 0);
        if (s > bestScore) { bestScore = s; best = cand; }
      });
      if (best && house && !best.exact) best.exact = false;
      return { ok: best, weak: weak };
    }

    async function photon(q, city, a) {
      var house = a.house, box = city.box;
      var path = '/api/?limit=6&lat=' + city.lat + '&lon=' + city.lon +
        '&bbox=' + [box.minLon, box.minLat, box.maxLon, box.maxLat].join(',') + '&q=' + encodeURIComponent(q);
      var res = await photonReq(path);
      var best = null, bestScore = -1, weak = null;
      (res.features || []).forEach(function (f) {
        var c = f.geometry.coordinates, p = f.properties || {};
        if (!inBox(c[1], c[0], box)) return;
        var hn = p.housenumber || '';
        var exact = !!hn && (!house || houseKey(hn) === houseKey(house));
        var fields = [p.street, p.name];
        if (a.isMicro) fields = fields.concat([p.district, p.locality, p.name]);
        var good = nameOk(a, fields);
        // Photon часто возвращает одноимённые улицы в соседних посёлках — проверяем, что это нужный город
        var cityBlob = [p.city, p.county, p.state, p.district, p.locality].filter(Boolean).join(' ').toLowerCase().replace(/ё/g, 'е');
        var cst = stems(curCity);
        if (cityBlob && cst.length && !cst.every(function (st) { return cityBlob.indexOf(st) >= 0; })) good = false;
        var nm = [p.street || p.name, hn, p.district || p.city].filter(Boolean).join(', ');
        var cand = { lat: c[1], lon: c[0], name: nm, exact: exact || !house, src: 'photon' };
        if (!good) { if (!weak) weak = Object.assign({}, cand, { exact: false }); return; }
        var s = (exact ? 10 : 0) + (hn ? 2 : 0);
        if (s > bestScore) { bestScore = s; best = cand; }
      });
      return { ok: best, weak: weak };
    }

    // Главная функция: адрес → точка
    self.geocode = async function (raw, city, cityInfo, force) {
      var key = self.keyFor(city, raw);
      if (!force && cache[key]) { self.stats.cached++; return Object.assign({ key: key }, cache[key]); }
      curCity = city;
      var qv = Core.queryVariants(raw, city);
      var a = qv.a;
      var approx = null, found = null, weak = null;
      var tryRun = async function (fn, q) {
        try {
          var r = await fn(q, cityInfo, a);
          if (r.weak && !weak) weak = r.weak;
          if (!r.ok) return false;
          if (r.ok.exact) { found = r.ok; return true; }
          if (!approx) approx = r.ok;
        } catch (e) { /* сеть/лимит — пробуем дальше */ }
        return false;
      };
      var i, usedYa = false;
      // 1) Яндекс — основной источник
      if (yandexOn) {
        usedYa = true;
        for (i = 0; i < qv.ya.length && i < 3 && !found && yandexOn; i++) {
          try {
            var yr = await yaReq(qv.ya[i], cityInfo.box);
            var bestY = null, bestS = -1;
            yr.forEach(function (r) {
              if (!inBox(r.lat, r.lon, cityInfo.box)) return;
              if (!nameOk(a, [r.text])) return;
              var coarse = /^(country|province|area|locality|hydro|vegetation)$/.test(r.kind) && (a.house || a.type);
              var houseLevel = r.kind === 'house' && (r.precision === 'exact' || r.precision === 'number');
              var exact = a.house ? houseLevel : !coarse;
              var sc = (exact ? 10 : 0) + (r.kind === 'house' ? 3 : 0) + (r.precision === 'near' ? 2 : r.precision === 'range' ? 1 : 0) + (r.kind === 'street' ? 1 : 0);
              if (sc > bestS) {
                bestS = sc;
                var pr = r.precision === 'near' ? ' (ближайший дом)' : r.precision === 'range' ? ' (примерно)' : r.precision === 'street' || r.precision === 'other' ? ' (только улица/район)' : '';
                bestY = { lat: r.lat, lon: r.lon, name: r.text + pr, exact: exact, src: 'yandex' };
              }
            });
            if (bestY) { if (bestY.exact) found = bestY; else if (!approx) approx = bestY; }
          } catch (e) { /* ошибка сети/ключа — идём дальше */ }
        }
      }
      // 2) OpenStreetMap — запасной источник (или дополнение, если Яндекс не нашёл дом точно)
      var nomN = usedYa ? 2 : 3, phN = usedYa ? 1 : 2;
      for (i = 0; i < Math.min(nomN, qv.variants.length) && !found; i++) await tryRun(nominatim, qv.variants[i]);
      for (i = 0; i < (usedYa ? 1 : qv.alts.length) && i < qv.alts.length && !found; i++) await tryRun(nominatim, qv.alts[i]);
      for (i = 0; i < Math.min(phN, qv.variants.length) && !found; i++) await tryRun(photon, qv.variants[i]);
      if (!found && !approx && a.house) await tryRun(nominatim, qv.streetOnly);
      if (!found && !approx && weak) { approx = weak; approx.name = '⚠ в OSM улица названа иначе: ' + approx.name; }
      var out = found || approx;
      if (!out) return null;
      var val = { lat: out.lat, lon: out.lon, name: out.name, exact: !!out.exact, src: out.src };
      cache[key] = val; persist();
      return Object.assign({ key: key }, val);
    };

    return self;
  };

  /* ---------- OSRM ---------- */
  function coordStr(pts) { return pts.map(function (p) { return p.lon.toFixed(6) + ',' + p.lat.toFixed(6); }).join(';'); }

  Core.osrmTable = async function (pts, mode) {
    var o = Core.OSRM[mode];
    var j = await fetchJson(o.base + '/table/v1/' + o.prof + '/' + coordStr(pts) + '?annotations=distance,duration', { timeout: 25000 });
    if (j.code !== 'Ok' || !j.distances) throw new Error('table: ' + j.code);
    return { dist: j.distances, dur: j.durations };
  };

  Core.osrmTrip = async function (pts, mode, roundtrip) {
    var o = Core.OSRM[mode];
    var url = o.base + '/trip/v1/' + o.prof + '/' + coordStr(pts) + '?source=first&roundtrip=' + (roundtrip ? 'true' : 'false') +
      (roundtrip ? '' : '&destination=any') + '&overview=false&steps=false';
    var j = await fetchJson(url, { timeout: 25000 });
    if (j.code !== 'Ok' || !j.waypoints) throw new Error('trip: ' + j.code);
    var order = j.waypoints.map(function (w, i) { return { i: i, w: w.waypoint_index }; })
      .sort(function (a, b) { return a.w - b.w; }).map(function (x) { return x.i; });
    return order;
  };

  Core.osrmRoute = async function (pts, mode) {
    var o = Core.OSRM[mode];
    var j = await fetchJson(o.base + '/route/v1/' + o.prof + '/' + coordStr(pts) + '?overview=full&geometries=geojson&steps=false', { timeout: 30000 });
    if (j.code !== 'Ok' || !j.routes || !j.routes[0]) throw new Error('route: ' + j.code);
    var r = j.routes[0];
    return { coords: r.geometry.coordinates.map(function (c) { return [c[1], c[0]]; }), legs: r.legs.map(function (l) { return { dist: l.distance, dur: l.duration }; }) };
  };

  /* ---------- оптимизация (2-opt + Or-opt + ILS) ---------- */
  function cycleCost(t, d) {
    var s = 0, m = t.length;
    for (var i = 0; i < m; i++) s += d[t[i]][t[(i + 1) % m]];
    return s;
  }
  function twoOpt(t, d) {
    var m = t.length, improved = true, any = false;
    while (improved) {
      improved = false;
      for (var i = 0; i < m - 1; i++) {
        for (var j = i + 2; j < m; j++) {
          if (i === 0 && j === m - 1) continue;
          var a = t[i], b = t[i + 1], c = t[j], e = t[(j + 1) % m];
          var delta = d[a][c] + d[b][e] - d[a][b] - d[c][e];
          if (delta < -1e-7) {
            var lo = i + 1, hi = j;
            while (lo < hi) { var tmp = t[lo]; t[lo] = t[hi]; t[hi] = tmp; lo++; hi--; }
            improved = true; any = true;
          }
        }
      }
    }
    return any;
  }
  function orOpt(t, d) {
    var m = t.length, any = false, improved = true;
    if (m < 5) return false;
    while (improved) {
      improved = false;
      for (var len = 1; len <= 3 && !improved; len++) {
        for (var i = 0; i < m && !improved; i++) {
          // сегмент t[i..i+len-1] (циклически)
          var seg = [], idxs = {};
          for (var k = 0; k < len; k++) { seg.push(t[(i + k) % m]); }
          var prev = t[(i - 1 + m) % m], next = t[(i + len) % m];
          var removeGain = d[prev][seg[0]] + d[seg[len - 1]][next] - d[prev][next];
          // остальные в порядке цикла начиная с next
          var rest = [];
          for (var q = 0; q < m - len; q++) rest.push(t[(i + len + q) % m]);
          var bestDelta = -1e-7, bestPos = -1, bestRev = false;
          for (var p = 0; p < rest.length - 1; p++) { // вставка между rest[p] и rest[p+1]
            var x = rest[p], y = rest[p + 1];
            var base = d[x][y];
            var c1 = d[x][seg[0]] + d[seg[len - 1]][y] - base - removeGain;
            var c2 = d[x][seg[len - 1]] + d[seg[0]][y] - base - removeGain;
            if (c1 < bestDelta) { bestDelta = c1; bestPos = p; bestRev = false; }
            if (c2 < bestDelta) { bestDelta = c2; bestPos = p; bestRev = true; }
          }
          if (bestPos >= 0) {
            var s2 = bestRev ? seg.slice().reverse() : seg;
            var nt = rest.slice(0, bestPos + 1).concat(s2, rest.slice(bestPos + 1));
            for (var z = 0; z < m; z++) t[z] = nt[z];
            improved = true; any = true;
          }
        }
      }
    }
    return any;
  }
  function localSearch(t, d) {
    var go = true;
    while (go) { go = false; if (twoOpt(t, d)) go = true; if (orOpt(t, d)) go = true; }
    return t;
  }
  function nearestNeighbor(d, start) {
    var n = d.length, used = new Array(n).fill(false), t = [start]; used[start] = true;
    for (var k = 1; k < n; k++) {
      var cur = t[t.length - 1], best = -1, bd = Infinity;
      for (var j = 0; j < n; j++) if (!used[j] && d[cur][j] < bd) { bd = d[cur][j]; best = j; }
      t.push(best); used[best] = true;
    }
    return t;
  }
  function doubleBridge(t) {
    var m = t.length;
    if (m < 8) return t.slice();
    var p = [1 + Math.floor(Math.random() * (m - 3)), 0, 0];
    var a = 1 + Math.floor(Math.random() * (m - 3));
    var b = 1 + Math.floor(Math.random() * (m - 3));
    var c = 1 + Math.floor(Math.random() * (m - 3));
    var s = [a, b, c].sort(function (x, y) { return x - y; });
    if (s[0] === s[1] || s[1] === s[2]) return t.slice();
    return t.slice(0, s[0]).concat(t.slice(s[1], s[2]), t.slice(s[0], s[1]), t.slice(s[2]));
  }

  /* Возвращает порядок индексов. d — симметричная матрица n×n.
     start: индекс фиксированного старта или null; roundtrip: вернуться ли в начало;
     initial: необязательный начальный порядок (например, из OSRM trip). */
  Core.optimizeOrder = function (d, opts) {
    opts = opts || {};
    var n = d.length, start = (opts.start == null ? null : opts.start), round = !!opts.roundtrip;
    if (n <= 2) return n === 2 ? (start === 1 ? [1, 0] : [0, 1]) : [0].slice(0, n);
    var BIG = 1e9;
    var m = n, M;
    var needDummy = !round;
    if (needDummy) {
      m = n + 1;
      M = d.map(function (row) { return row.concat([0]); });
      M.push(new Array(m).fill(0));
      if (start != null) { M[n][start] = -BIG; M[start][n] = -BIG; }
    } else M = d;
    var cands = [];
    var initial = opts.initial && opts.initial.length === n ? opts.initial.slice() : null;
    if (initial) { if (needDummy) initial.push(n); cands.push(initial); }
    var nnStart = start != null ? start : 0;
    var nn = nearestNeighbor(M, nnStart);
    cands.push(nn);
    var best = null, bestC = Infinity;
    cands.forEach(function (c) { localSearch(c, M); var cc = cycleCost(c, M); if (cc < bestC) { bestC = cc; best = c.slice(); } });
    // iterated local search
    var budget = opts.timeMs != null ? opts.timeMs : (n > 60 ? 1200 : 600);
    var t0 = Date.now(), cur = best.slice(), curC = bestC;
    var iter = 0;
    while (Date.now() - t0 < budget && m >= 8 && iter < 20000) {
      iter++;
      var cand = doubleBridge(cur);
      localSearch(cand, M);
      var cc = cycleCost(cand, M);
      if (cc < curC - 1e-7) { cur = cand; curC = cc; if (cc < bestC) { bestC = cc; best = cand.slice(); } }
    }
    // Превратить цикл в путь
    var res;
    if (needDummy) {
      var di = best.indexOf(n);
      var rot = best.slice(di + 1).concat(best.slice(0, di)); // без dummy
      if (start != null && rot[0] !== start) rot.reverse();
      res = rot;
    } else {
      var si = start != null ? best.indexOf(start) : 0;
      res = best.slice(si).concat(best.slice(0, si));
    }
    return res;
  };

  Core.pathCost = function (order, d, roundtrip) {
    var s = 0;
    for (var i = 0; i + 1 < order.length; i++) s += d[order[i]][order[i + 1]];
    if (roundtrip && order.length > 1) s += d[order[order.length - 1]][order[0]];
    return s;
  };

  /* ---------- построение маршрута ---------- */
  var SPEED = { car: 25 / 3.6, walk: 4.8 / 3.6 }; // м/с (запасная оценка)

  /* Линия по улицам для готовой последовательности точек (OSRM route, куски по 90 точек).
     Возвращает {coords:[[lat,lon]...], legs:[{dist,dur}], total, totalDur, straight}. */
  Core.routeGeometry = async function (seq, mode, roundtrip) {
    mode = mode === 'car' ? 'car' : 'walk';
    var pts = seq.slice();
    if (roundtrip && pts.length > 1) pts.push(seq[0]);
    var coords = [], legs = [], straight = false;
    if (pts.length < 2) return { coords: pts.length ? [[pts[0].lat, pts[0].lon]] : [], legs: [], total: 0, totalDur: 0, straight: false };
    var CH = 90;
    for (var s0 = 0; s0 < pts.length - 1; s0 += CH - 1) {
      var chunk = pts.slice(s0, s0 + CH);
      if (chunk.length < 2) break;
      try {
        var r = await Core.osrmRoute(chunk, mode);
        coords = coords.concat(r.coords); legs = legs.concat(r.legs);
      } catch (e) {
        straight = true;
        for (var k = 0; k < chunk.length - 1; k++) {
          var dd = Core.haversine(chunk[k], chunk[k + 1]) * 1.3;
          legs.push({ dist: dd, dur: dd / SPEED[mode] });
          coords.push([chunk[k].lat, chunk[k].lon]);
        }
        coords.push([chunk[chunk.length - 1].lat, chunk[chunk.length - 1].lon]);
      }
    }
    var total = legs.reduce(function (a, l) { return a + l.dist; }, 0);
    var totalDur = legs.reduce(function (a, l) { return a + l.dur; }, 0);
    return { coords: coords, legs: legs, total: total, totalDur: totalDur, straight: straight };
  };

  /* Куда вставить новую точку, чтобы маршрут вырос меньше всего (первая точка остаётся первой, если keepFirst). */
  Core.cheapestInsertIndex = function (seq, p, roundtrip, keepFirst) {
    var n = seq.length;
    if (n === 0) return 0;
    if (n === 1) return 1;
    var best = n, bestCost = Core.haversine(seq[n - 1], p);   // в конец
    if (roundtrip) bestCost = Core.haversine(seq[n - 1], p) + Core.haversine(p, seq[0]) - Core.haversine(seq[n - 1], seq[0]);
    for (var i = keepFirst ? 1 : 0; i < n; i++) {
      var prev = i > 0 ? seq[i - 1] : null, next = seq[i];
      var c = prev ? Core.haversine(prev, p) + Core.haversine(p, next) - Core.haversine(prev, next) : Core.haversine(p, next);
      if (c < bestCost) { bestCost = c; best = i; }
    }
    return best;
  };

  /* pts: [{lat,lon,...}], opts: {mode, roundtrip, startFixed(bool; точка 0 — старт), onStatus} */
  Core.buildRoute = async function (pts, opts) {
    var mode = opts.mode === 'car' ? 'car' : 'walk';
    var round = !!opts.roundtrip;
    var say = opts.onStatus || function () {};
    var n = pts.length;
    var notes = [];
    var start = opts.startFixed ? 0 : null;
    var order, approx = false;

    // 1. матрица расстояний
    var D, matrixSource = 'osrm';
    var Dsym = null;
    if (n <= 100) {
      say('Считаю расстояния между точками…');
      try {
        var tb = await Core.osrmTable(pts, mode);
        D = tb.dist;
        var fix = false;
        Dsym = D.map(function (row, i) { return row.map(function (v, j) {
          var a = v, b = D[j][i];
          if (a == null && b == null) { fix = true; return Core.haversine(pts[i], pts[j]) * 1.6; }
          if (a == null) return b; if (b == null) return a;
          return (a + b) / 2;
        }); });
        if (fix) notes.push('Для части пар точек дороги не нашлись — расстояние оценено по прямой.');
      } catch (e) { D = null; }
    }
    if (!Dsym) {
      matrixSource = 'haversine';
      Dsym = pts.map(function (a, i) { return pts.map(function (b, j) { return i === j ? 0 : Core.haversine(a, b) * 1.3; }); });
      notes.push(n > 100 ? 'Точек больше 100 — порядок рассчитан по прямым расстояниям (×1,3).' : 'Сервис расстояний недоступен — порядок рассчитан по прямым расстояниям.');
    }

    // 2. начальный порядок: OSRM trip (если старт фиксирован)
    var initial = null, tripUsed = false;
    if (matrixSource === 'osrm' && start === 0 && n >= 3 && n <= 100) {
      say('Подбираю порядок обхода (OSRM)…');
      try { initial = await Core.osrmTrip(pts, mode, round); tripUsed = true; } catch (e) { initial = null; }
    }
    say('Улучшаю порядок (2-opt)…');
    await sleep(10);
    order = Core.optimizeOrder(Dsym, { start: start, roundtrip: round, initial: initial });
    if (initial) {
      var cTrip = Core.pathCost(initial, Dsym, round), cOpt = Core.pathCost(order, Dsym, round);
      if (cTrip <= cOpt) order = initial;
    }
    if (!tripUsed && matrixSource === 'osrm') notes.push('Сервис OSRM trip недоступен — порядок найден локальным алгоритмом.');

    // 3. геометрия и реальные плечи (по улицам)
    say('Прокладываю линию маршрута…');
    var g = await Core.routeGeometry(order.map(function (i) { return pts[i]; }), mode, round);
    if (g.straight) { approx = true; notes.push('Линия по дорогам не построилась — показаны прямые, расстояния и время приблизительные.'); }
    if (matrixSource !== 'osrm') approx = true;
    var coords = g.coords, legs = g.legs, total = g.total, totalDur = g.totalDur;
    return { order: order, legs: legs, coords: coords, total: total, totalDur: totalDur, approx: approx, straight: g.straight, notes: notes, tripUsed: tripUsed, roundtrip: round };
  };

  /* ---------- ссылки на карты ---------- */
  Core.chunkPoints = function (pts, size) {
    if (pts.length <= size) return [{ from: 0, pts: pts }];
    var out = [], i = 0;
    while (i < pts.length - 1) {
      out.push({ from: i, pts: pts.slice(i, i + size) });
      i += size - 1;
    }
    return out;
  };
  var ll = function (p) { return p.lat.toFixed(6) + ',' + p.lon.toFixed(6); };
  Core.yandexUrl = function (pts, mode) {
    return 'https://yandex.ru/maps/?rtext=' + pts.map(ll).join('~') + '&rtt=' + (mode === 'car' ? 'auto' : 'pd');
  };
  Core.googleUrl = function (pts, mode) {
    var u = 'https://www.google.com/maps/dir/?api=1&origin=' + ll(pts[0]) + '&destination=' + ll(pts[pts.length - 1]) +
      '&travelmode=' + (mode === 'car' ? 'driving' : 'walking');
    if (pts.length > 2) u += '&waypoints=' + pts.slice(1, -1).map(ll).join('%7C');
    return u;
  };
  Core.gisUrl = function (pts, mode) {
    return 'https://2gis.kz/directions/points/' + pts.map(function (p) { return p.lon.toFixed(6) + ',' + p.lat.toFixed(6); }).join('%7C');
  };
  // навигация до одной точки
  Core.navYandex = function (p, mode) { return 'https://yandex.ru/maps/?rtext=~' + ll(p) + '&rtt=' + (mode === 'car' ? 'auto' : 'pd'); };
  Core.navGoogle = function (p, mode) { return 'https://www.google.com/maps/dir/?api=1&destination=' + ll(p) + '&travelmode=' + (mode === 'car' ? 'driving' : 'walking'); };
  Core.navGis = function (p) { return 'https://2gis.kz/directions/points/%7C' + p.lon.toFixed(6) + ',' + p.lat.toFixed(6); };

  if (typeof module !== 'undefined' && module.exports) module.exports = Core;
  else root.MarshrutCore = Core;
})(typeof window !== 'undefined' ? window : globalThis);
