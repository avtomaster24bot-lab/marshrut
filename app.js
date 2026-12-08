/* Маршрут по адресам — интерфейс */
(function () {
  'use strict';
  var C = window.MarshrutCore;
  var $ = function (id) { return document.getElementById(id); };
  var LS = window.localStorage;
  var store = (function () { try { LS.setItem('marshrut:t', '1'); LS.removeItem('marshrut:t'); return LS; } catch (e) { return C.memoryStorage(); } })();

  var S = {
    meta: null, city: '', cityInfo: null, failed: [], route: null, seq: [], mode: 'walk', roundtrip: false, startMode: 'first', startFixed: true,
    view: null, cancel: false, pickRaw: null, addMode: false, me: null, busy: false, routeStale: false
  };
  var CFG = window.MARSHRUT_CONFIG || {};
  var geocoder = C.createGeocoder({ storage: store });
  var Y = { key: '', ready: false, tried: false };

  var SAMPLE = 'мкр Самал-2, 58\nул. Абая 150\nпр. Аль-Фараби 77/7\nул. Толе би 59\nмкр Орбита-1, 24\nпр. Достык 240\nул. Жандосова 55\nмкр Аксай-4, 10\nул. Сатпаева 90\nпр. Райымбека 212';

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function radio(name) { var e = document.querySelector('input[name=' + name + ']:checked'); return e ? e.value : ''; }
  function setRadio(name, v) { var e = document.querySelector('input[name=' + name + '][value=' + v + ']'); if (e) e.checked = true; }

  /* ---------- сохранение настроек ---------- */
  function loadSettings() {
    $('city').value = store.getItem('marshrut:city') || '';
    $('addrs').value = store.getItem('marshrut:addrs') || '';
    var m = store.getItem('marshrut:mode'); if (m) setRadio('mode', m);
    var st = store.getItem('marshrut:start'); if (st) setRadio('start', st);
    $('roundtrip').checked = store.getItem('marshrut:round') === '1';
    updateCount();
  }
  function saveSettings() {
    store.setItem('marshrut:city', $('city').value.trim());
    store.setItem('marshrut:addrs', $('addrs').value);
    store.setItem('marshrut:mode', radio('mode'));
    store.setItem('marshrut:start', radio('start'));
    store.setItem('marshrut:round', $('roundtrip').checked ? '1' : '0');
  }
  function updateCount() {
    var n = C.parseLines($('addrs').value);
    var w = n.length % 10 === 1 && n.length % 100 !== 11 ? 'адрес' : (n.length % 10 >= 2 && n.length % 10 <= 4 && (n.length % 100 < 10 || n.length % 100 >= 20) ? 'адреса' : 'адресов');
    $('count').textContent = n.length + ' ' + w + (n.dups ? ' (повторов убрано: ' + n.dups + ')' : '');
  }

  /* ---------- прогресс ---------- */
  function setStatus(txt, frac) {
    $('progress').hidden = false;
    $('status').textContent = txt;
    if (frac != null) $('barFill').style.width = Math.round(frac * 100) + '%';
  }
  function showError(msg) { var e = $('error'); e.hidden = !msg; e.textContent = msg || ''; }
  function setBusy(b) {
    S.busy = b;
    $('go').disabled = b; $('stop').hidden = !b;
    if (!b) $('progress').hidden = true;
  }


  /* ---------- Яндекс: загрузка API и геокодер ---------- */
  var geoMode = 'osm';
  function loadYandex(key) {
    return new Promise(function (resolve) {
      if (window.ymaps && window.ymaps.ready) { window.ymaps.ready(function () { resolve(true); }); return; }
      var done = false, to = setTimeout(function () { if (!done) { done = true; resolve(false); } }, 15000);
      var sc = document.createElement('script');
      sc.src = 'https://api-maps.yandex.ru/2.1/?apikey=' + encodeURIComponent(key) + '&lang=ru_RU';
      sc.onload = function () {
        if (!window.ymaps || !window.ymaps.ready) { if (!done) { done = true; clearTimeout(to); resolve(false); } return; }
        window.ymaps.ready(function () { if (!done) { done = true; clearTimeout(to); resolve(true); } });
      };
      sc.onerror = function () { if (!done) { done = true; clearTimeout(to); resolve(false); } };
      document.head.appendChild(sc);
    });
  }
  function ymSearch(q, box) {
    var o = { results: 5 };
    if (box) { o.boundedBy = [[box.minLat, box.minLon], [box.maxLat, box.maxLon]]; o.strictBounds = true; }
    return Promise.resolve(window.ymaps.geocode(q, o)).then(function (res) {
      var out = [];
      res.geoObjects.each(function (obj) {
        var c = obj.geometry.getCoordinates(), g = obj.properties.get('metaDataProperty.GeocoderMetaData') || {}, bb = obj.properties.get('boundedBy');
        out.push({ lat: c[0], lon: c[1], precision: g.precision || '', kind: g.kind || '', text: g.text || obj.getAddressLine(), name: obj.properties.get('name') || '',
          bounds: bb ? { minLat: bb[0][0], minLon: bb[0][1], maxLat: bb[1][0], maxLon: bb[1][1] } : null });
      });
      return out;
    });
  }
  async function initEngine() {
    Y.key = (store.getItem('marshrut:yakey') || CFG.yandexApiKey || '').trim();
    if (Y.key && !Y.tried) { Y.tried = true; Y.p = loadYandex(Y.key).then(function (ok) { Y.ready = ok; }); }
    if (Y.p) await Y.p;
    var mode = Y.ready ? 'yandex' : 'osm';
    if (mode !== geoMode) {
      geoMode = mode;
      geocoder = Y.ready ? C.createGeocoder({ storage: store, yandexKey: Y.key, yandexSearch: ymSearch }) : C.createGeocoder({ storage: store });
    }
    updateEngineStatus();
  }
  function updateEngineStatus() {
    var el = $('engineStatus'); if (!el) return;
    if (Y.ready) el.textContent = '✔ Яндекс подключён: адреса ищутся Яндекс Геокодером, карта — Яндекс.';
    else if (Y.key) el.textContent = '⚠ Ключ задан, но Яндекс не загрузился (проверь ключ и ограничения по адресу сайта). Пока используется OpenStreetMap.';
    else el.textContent = 'Ключ не задан — адреса ищутся по OpenStreetMap (точность хуже, особенно в микрорайонах).';
  }

  function getLocation() {
    return new Promise(function (res, rej) {
      if (!navigator.geolocation) return rej(new Error('Геолокация недоступна в этом браузере.'));
      navigator.geolocation.getCurrentPosition(function (p) { res({ lat: p.coords.latitude, lon: p.coords.longitude }); },
        function (e) { rej(new Error('Не удалось определить местоположение (' + (e.code === 1 ? 'нет разрешения' : 'ошибка') + '). Разреши доступ к геолокации или выбери другой старт.')); },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
    });
  }

  /* ====================================================================
     Хранилище маршрутов: IndexedDB (запасной вариант — localStorage)
     ==================================================================== */
  var DB = (function () {
    var LSK = 'marshrut:routes:v1';
    var mode = null, dbp = null;
    function lsAll() { try { return JSON.parse(store.getItem(LSK) || '{}') || {}; } catch (e) { return {}; } }
    function lsWrite(o) { store.setItem(LSK, JSON.stringify(o)); }
    function open() {
      if (dbp) return dbp;
      dbp = new Promise(function (res, rej) {
        if (!window.indexedDB) return rej(new Error('no idb'));
        var rq;
        try { rq = indexedDB.open('marshrut', 1); } catch (e) { return rej(e); }
        rq.onupgradeneeded = function () { rq.result.createObjectStore('routes', { keyPath: 'id' }); };
        rq.onsuccess = function () { res(rq.result); };
        rq.onerror = function () { rej(rq.error || new Error('idb error')); };
        rq.onblocked = function () { rej(new Error('idb blocked')); };
      });
      return dbp;
    }
    async function backend() {
      if (mode) return mode;
      try { await open(); mode = 'idb'; } catch (e) { mode = 'ls'; }
      return mode;
    }
    function run(kind, fn) {
      return open().then(function (db) {
        return new Promise(function (res, rej) {
          var t = db.transaction('routes', kind), st = t.objectStore('routes'), rq = fn(st);
          t.oncomplete = function () { res(rq ? rq.result : undefined); };
          t.onerror = t.onabort = function () { rej(t.error || new Error('tx failed')); };
        });
      });
    }
    return {
      mode: function () { return mode; },
      put: async function (r) {
        if (await backend() === 'ls') { var o = lsAll(); o[r.id] = r; lsWrite(o); return; }
        return run('readwrite', function (st) { return st.put(r); });
      },
      get: async function (id) {
        if (await backend() === 'ls') return lsAll()[id] || null;
        return (await run('readonly', function (st) { return st.get(id); })) || null;
      },
      del: async function (id) {
        if (await backend() === 'ls') { var o = lsAll(); delete o[id]; lsWrite(o); return; }
        return run('readwrite', function (st) { return st.delete(id); });
      },
      all: async function () {
        var list;
        if (await backend() === 'ls') list = Object.keys(lsAll()).map(function (k) { return lsAll()[k]; });
        else list = (await run('readonly', function (st) { return st.getAll(); })) || [];
        return list.sort(function (a, b) { return (b.updated || 0) - (a.updated || 0); });
      },
      count: async function () {
        if (await backend() === 'ls') return Object.keys(lsAll()).length;
        return (await run('readonly', function (st) { return st.count(); })) || 0;
      }
    };
  })();

  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function defaultName(city) {
    var d = new Date();
    return (city || 'Маршрут') + ', ' + d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }) + ' ' +
      ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  }
  function fmtDate(t) {
    var d = new Date(t || Date.now());
    return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' }) + ', ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  }

  /* ---------- автосохранение ---------- */
  var saveTimer = null, persistAsked = false, saveFails = 0;
  function snapshot() {
    var m = S.meta;
    return {
      v: 1, id: m.id, name: m.name, named: !!m.named, created: m.created, updated: Date.now(),
      city: S.city, cityInfo: S.cityInfo, mode: S.mode, startMode: S.startMode, roundtrip: S.roundtrip, me: S.me,
      pts: S.seq.map(function (p) { return { id: p.id, raw: p.raw, lat: p.lat, lon: p.lon, exact: !!p.exact, src: p.src || '', name: p.name || '', key: p.key || '', done: !!p.done, isMe: !!p.isMe }; }),
      failed: S.failed.map(function (f) { return { raw: f.raw }; }),
      route: S.route ? { legs: S.route.legs || [], coords: S.route.coords || [], total: S.route.total || 0, totalDur: S.route.totalDur || 0, straight: !!S.route.straight, orderApprox: !!S.route.orderApprox, notes: S.route.notes || [] } : null
    };
  }
  function setInd(kind, txt) {
    var el = $('saveInd'); if (!el) return;
    el.className = 'ind ' + kind; el.textContent = txt;
  }
  function touch() {
    if (!S.meta) return;
    setInd('saving', '… сохраняю');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 250);
  }
  async function saveNow() {
    clearTimeout(saveTimer);
    if (!S.meta) return;
    try {
      if (!persistAsked && navigator.storage && navigator.storage.persist) { persistAsked = true; navigator.storage.persist().catch(function () {}); }
      S.meta.updated = Date.now();
      await DB.put(snapshot());
      store.setItem('marshrut:last', S.meta.id);
      saveFails = 0;
      var d = new Date();
      setInd('ok', '✔ Сохранено ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2));
      refreshLibCount();
    } catch (e) {
      saveFails++;
      setInd('err', '⚠ Не удалось сохранить' + (e && e.name === 'QuotaExceededError' ? ' (нет места)' : ''));
    }
  }
  window.addEventListener('pagehide', function () { if (S.meta) saveNow(); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden' && S.meta) saveNow(); });

  /* ====================================================================
     Построение маршрута из формы
     ==================================================================== */
  function pointFrom(r, raw) {
    return { id: uid(), raw: raw, lat: r.lat, lon: r.lon, name: r.name || '', exact: !!r.exact, src: r.src || '', key: r.key || '', done: false };
  }

  async function build() {
    if (S.busy) return;
    showError('');
    var city = $('city').value.trim();
    var entries = C.parseLines($('addrs').value);
    var startMode = radio('start');
    if (!city) { showError('Впиши город — так адреса ищутся точнее.'); $('city').focus(); return; }
    if (entries.length < (startMode === 'me' ? 1 : 2)) { showError('Добавь хотя бы ' + (startMode === 'me' ? 'один адрес' : 'два адреса') + ' (каждый с новой строки).'); return; }
    saveSettings();
    var mode = radio('mode') === 'car' ? 'car' : 'walk', roundtrip = $('roundtrip').checked;
    S.cancel = false; S.pickRaw = null; S.addMode = false; hideHint();
    setBusy(true);
    try {
      setStatus('Подключаю карты…', 0.01);
      await initEngine();
      setStatus('Ищу город «' + city + '»…', 0.02);
      var ci = await geocoder.geocodeCity(city);
      if (!ci) throw new Error('Город «' + city + '» не найден. Проверь написание.');

      var me = null;
      if (startMode === 'me') { setStatus('Определяю твоё местоположение…', 0.04); me = await getLocation(); }

      var found = [], failed = [];
      for (var i = 0; i < entries.length; i++) {
        if (S.cancel) throw new Error('Остановлено.');
        var e = entries[i];
        setStatus('Ищу адреса: ' + (i + 1) + ' из ' + entries.length + ' — ' + e.raw, 0.05 + 0.75 * (i / entries.length));
        var r = null;
        try { r = await geocoder.geocode(e.raw, city, ci); } catch (err) { r = null; }
        if (r) found.push(pointFrom(r, e.raw)); else failed.push({ raw: e.raw });
      }
      var pts = found.slice();
      if (me) pts.unshift({ id: uid(), raw: 'Моё местоположение', lat: me.lat, lon: me.lon, name: 'Старт', exact: true, isMe: true, key: 'me', src: 'gps', done: false });

      // новое состояние маршрута (несохранённый «черновик» перезаписываем, названный — не трогаем)
      var meta = (S.meta && !S.meta.named) ? S.meta : { id: uid(), name: '', named: false, created: Date.now() };
      if (!meta.named) meta.name = defaultName(city);
      S.meta = meta; S.city = city; S.cityInfo = ci; S.mode = mode; S.roundtrip = roundtrip; S.startMode = startMode;
      S.startFixed = startMode !== 'any'; S.me = me; S.failed = failed;

      if (pts.length < 2) {
        S.seq = pts; S.route = { legs: [], coords: [], total: 0, totalDur: 0, notes: [] }; S.routeStale = false;
        setBusy(false); $('result').hidden = false; render({ fit: true }); touch();
        throw new Error('Нужно минимум 2 найденные точки. Не найдено: ' + failed.length + '. Поправь адреса ниже или добавь точки на карте.');
      }
      var res = await C.buildRoute(pts, {
        mode: mode, roundtrip: roundtrip, startFixed: S.startFixed,
        onStatus: function (t) { if (S.cancel) throw new Error('Остановлено.'); setStatus(t, 0.88); }
      });
      S.seq = res.order.map(function (i) { return pts[i]; });
      S.route = { legs: res.legs, coords: res.coords, total: res.total, totalDur: res.totalDur, straight: !!res.straight, orderApprox: !!res.approx && !res.straight,
        notes: res.notes.filter(function (n) { return !/^Линия по дорогам/.test(n); }) };
      S.routeStale = false;
      setBusy(false);
      var rEl = $('result'); rEl.hidden = false; $('library').hidden = true;
      $('dirty').hidden = true;
      render({ fit: true });
      touch();
      setTimeout(function () { rEl.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 50);
    } catch (err) {
      setBusy(false);
      showError(err && err.message ? err.message : String(err));
    }
  }

  /* ====================================================================
     Правка маршрута: перетаскивание, удаление, добавление, порядок
     ==================================================================== */
  var rrTimer = null, rrToken = 0;
  function setRouteBusy(txt) { var e = $('routeBusy'); e.hidden = !txt; e.textContent = txt || ''; }

  function scheduleReroute(delay) {
    clearTimeout(rrTimer);
    S.routeStale = true;
    rrTimer = setTimeout(reroute, delay == null ? 500 : delay);
  }
  async function reroute() {
    var tok = ++rrToken;
    if (!S.seq.length) { S.route = { legs: [], coords: [], total: 0, totalDur: 0, notes: S.route ? S.route.notes : [] }; S.routeStale = false; render({ fit: false }); touch(); return; }
    setRouteBusy('Обновляю линию по улицам…');
    var g;
    try { g = await C.routeGeometry(S.seq, S.mode, S.roundtrip); }
    catch (e) { g = null; }
    if (tok !== rrToken) return;
    setRouteBusy('');
    if (g) {
      S.route = { legs: g.legs, coords: g.coords, total: g.total, totalDur: g.totalDur, straight: g.straight, orderApprox: false, notes: (S.route && S.route.notes) || [] };
      S.routeStale = false;
    }
    render({ fit: false });
    touch();
  }

  // любая правка точек: перерисовать, предложить пересчёт порядка, пересчитать линию по улицам, сохранить
  function edited(opts) {
    opts = opts || {};
    S.routeStale = true;
    $('dirty').hidden = S.seq.length < 3;
    render({ fit: !!opts.fit, quick: true });
    touch();
    scheduleReroute(opts.delay);
  }

  function dragPoint(idx, lat, lon) {
    var p = S.seq[idx]; if (!p) return;
    p.lat = lat; p.lon = lon; p.exact = true; p.src = 'manual'; p.name = p.isMe ? p.name : 'Указано вручную';
    if (p.isMe) S.me = { lat: lat, lon: lon };
    else if (p.key) geocoder.setCached(p.key, { lat: lat, lon: lon, name: 'Указано вручную', exact: true, src: 'manual' });
    edited({ delay: 700 });
  }

  var undoPt = null, undoTimer = null;
  function deletePoint(i) {
    var p = S.seq[i]; if (!p) return;
    S.seq.splice(i, 1);
    undoPt = { p: p, i: i };
    var u = $('undoBar'); u.hidden = false; $('undoTxt').textContent = 'Точка «' + p.raw + '» удалена.';
    clearTimeout(undoTimer); undoTimer = setTimeout(function () { u.hidden = true; undoPt = null; }, 12000);
    edited({ delay: 300 });
  }
  function undoDelete() {
    if (!undoPt) return;
    var i = Math.min(undoPt.i, S.seq.length);
    S.seq.splice(i, 0, undoPt.p); undoPt = null; $('undoBar').hidden = true;
    edited({ fit: false, delay: 300 });
  }
  function movePoint(i, d) {
    var j = i + d; if (j < 0 || j >= S.seq.length) return;
    var t = S.seq[i]; S.seq[i] = S.seq[j]; S.seq[j] = t;
    edited({ delay: 400 });
  }

  function addPoint(p, fit) {
    if (!p.id) p.id = uid();
    var idx = C.cheapestInsertIndex(S.seq, p, S.roundtrip, S.startFixed && S.seq.length > 0);
    S.seq.splice(idx, 0, p);
    if (!S.meta) { S.meta = { id: uid(), name: defaultName(S.city), named: false, created: Date.now() }; }
    $('result').hidden = false;
    edited({ fit: fit !== false, delay: 300 });
    return idx;
  }

  // подпись для точки, поставленной на карте
  async function reverseLabel(lat, lon) {
    try {
      if (Y.ready && window.ymaps) {
        var res = await Promise.resolve(window.ymaps.geocode([lat, lon], { results: 1 }));
        var o = res.geoObjects.get(0);
        if (o) return String(o.getAddressLine()).replace(/^Казахстан,\s*/, '').replace(/^Россия,\s*/, '');
      }
    } catch (e) {}
    try {
      var j = await C.fetchJson('https://nominatim.openstreetmap.org/reverse?format=jsonv2&accept-language=ru&zoom=18&lat=' + lat + '&lon=' + lon, {}, 1);
      var a = j.address || {};
      var line = [a.road, a.house_number].filter(Boolean).join(' ');
      return line || (j.display_name || '').split(',').slice(0, 2).join(',');
    } catch (e) { return ''; }
  }

  async function addAtMap(lat, lon, label) {
    var raw = label || ('Точка на карте (' + lat.toFixed(5) + ', ' + lon.toFixed(5) + ')');
    var p = { id: uid(), raw: raw, lat: lat, lon: lon, name: 'Указано вручную', exact: true, src: 'manual', key: S.city ? geocoder.keyFor(S.city, raw) : '', done: false };
    addPoint(p);
    if (!label) {
      var lb = await reverseLabel(lat, lon);
      if (lb) { p.raw = lb; if (S.city) p.key = geocoder.keyFor(S.city, lb); renderList(); touch(); if (S.view) S.view.draw(S.seq, drawCoords(), !!(S.route && S.route.straight), viewHandlers(), false); }
    }
  }

  async function addByAddress(text) {
    var msg = $('addMsg');
    text = C.cleanLine(text);
    if (!text) return;
    if (!S.city) { msg.hidden = false; msg.textContent = 'Сначала построй маршрут или впиши город.'; return; }
    msg.hidden = false; msg.className = 'muted small'; msg.textContent = 'Ищу «' + text + '»…';
    try {
      await initEngine();
      var ci = S.cityInfo || await geocoder.geocodeCity(S.city);
      var r = await geocoder.geocode(text, S.city, ci);
      if (!r) { msg.className = 'alert err'; msg.textContent = 'Адрес «' + text + '» не найден. Уточни написание или нажми «📍 Добавить на карте».'; return; }
      var p = pointFrom(r, text);
      addPoint(p);
      $('addInput').value = '';
      msg.className = 'muted small'; msg.textContent = '✔ Добавлено' + (r.exact ? '' : ' (положение приблизительное — проверь на карте)') + ': вставил(а) в самое удобное место маршрута.';
    } catch (e) { msg.className = 'alert err'; msg.textContent = 'Ошибка поиска: ' + (e && e.message ? e.message : e); }
  }

  async function optimizeNow() {
    if (S.seq.length < 3) return;
    clearTimeout(rrTimer); rrToken++;
    setRouteBusy('Подбираю оптимальный порядок…');
    $('btnOptimize').disabled = true;
    try {
      var res = await C.buildRoute(S.seq, { mode: S.mode, roundtrip: S.roundtrip, startFixed: S.startFixed });
      S.seq = res.order.map(function (i) { return S.seq[i]; });
      S.route = { legs: res.legs, coords: res.coords, total: res.total, totalDur: res.totalDur, straight: !!res.straight, orderApprox: !!res.approx && !res.straight,
        notes: res.notes.filter(function (n) { return !/^Линия по дорогам/.test(n); }) };
      S.routeStale = false;
      $('dirty').hidden = true;
      render({ fit: true }); touch();
    } catch (e) { showError('Не удалось пересчитать порядок: ' + (e && e.message ? e.message : e)); }
    setRouteBusy(''); $('btnOptimize').disabled = false;
  }

  /* ====================================================================
     Вывод результата
     ==================================================================== */
  function drawCoords() {
    return S.route && S.route.coords && S.route.coords.length && !S.routeStale ? S.route.coords
      : (S.route && S.route.coords && S.route.coords.length ? S.route.coords : S.seq.map(function (p) { return [p.lat, p.lon]; }));
  }
  function viewHandlers() {
    return {
      onDrag: dragPoint,
      onClick: onMapClick,
      onLongPress: function (lat, lon) { if (S.seq.length || S.city) addAtMap(lat, lon); }
    };
  }

  function renderSummary() {
    var r = S.route || { total: 0, totalDur: 0 }, n = S.seq.length, st = S.routeStale;
    var modeTxt = S.mode === 'car' ? '🚚 на машине' : '🚶 пешком';
    var ap = r.straight ? '≈ ' : '';
    $('summary').innerHTML =
      '<div><b>' + n + '</b><span class="k">точек</span></div>' +
      '<div><b>' + (st ? '…' : ap + C.fmtDist(r.total)) + '</b><span class="k">' + (S.roundtrip ? 'всего с возвратом' : 'всего') + '</span></div>' +
      '<div><b>' + (st ? '…' : ap + C.fmtTime(r.totalDur)) + '</b><span class="k">' + modeTxt + '</span></div>';
  }

  function render(opts) {
    opts = opts || {};
    $('routeTitle').textContent = S.meta ? S.meta.name : '';
    renderSummary();
    renderMap(!!opts.fit);
    renderList();
    renderLinks();
    renderFailed();
    var notes = ((S.route && S.route.notes) || []).slice();
    if (S.route && S.route.straight) notes.push('Линия по дорогам не построилась (сервис маршрутов недоступен) — показаны прямые, расстояния и время приблизительные. Нажми «↻ Перерисовать линию по улицам».');
    if (geocoder.yandexError) { notes.push(geocoder.yandexError); $('engineStatus').textContent = '⚠ ' + geocoder.yandexError; }
    var approxPts = S.seq.filter(function (p) { return !p.exact; }).length;
    if (approxPts) notes.push('Точек с приблизительным положением (найдена улица, а не дом): ' + approxPts + ' — они отмечены в списке, проверь и при необходимости перетащи маркер.');
    if (S.seq.some(function (p) { return p.src === 'manual'; })) notes.push('Часть точек поставлена вручную.');
    $('notes').innerHTML = notes.map(function (t) { return '<p>' + esc(t) + '</p>'; }).join('');
    $('btnReroute').hidden = !(S.route && S.route.straight);
  }

  /* ---------- карта: Яндекс (если есть ключ) или Leaflet (запасная) ---------- */
  function pinState(idx, p) { return { start: idx === 0 && S.startFixed, done: !!p.done }; }
  function popupHtml(idx, p) {
    return '<b>' + (idx + 1) + '.</b> ' + esc(p.raw) + (p.exact ? '' : '<br><i>положение приблизительное — перетащи маркер</i>') +
      '<br><button type="button" class="pbtn" onclick="MarshrutUI.del(' + idx + ')">🗑 Удалить точку</button>';
  }

  function LeafletView() {
    var map = L.map('map', { zoomControl: true, tap: true });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
    var layer = L.layerGroup().addTo(map), markers = [], H = null;
    function icon(num, st) {
      var cls = 'pin' + (st.start ? ' start' : '') + (st.done ? ' done' : '') + (num > 99 ? ' wide' : '');
      return L.divIcon({ className: '', html: '<div class="' + cls + '">' + num + '</div>', iconSize: [num > 99 ? 36 : 30, 30], iconAnchor: [num > 99 ? 18 : 15, 15], popupAnchor: [0, -14] });
    }
    map.on('click', function (ev) { if (H) H.onClick(ev.latlng.lat, ev.latlng.lng); });
    map.on('contextmenu', function (ev) { if (H && H.onLongPress) H.onLongPress(ev.latlng.lat, ev.latlng.lng); });
    return {
      engine: 'leaflet',
      draw: function (seq, coords, dashed, handlers, fit) {
        H = handlers; layer.clearLayers(); markers = [];
        if (coords.length > 1) L.polyline(coords, { color: '#0f766e', weight: 5, opacity: .8, dashArray: dashed ? '8 8' : null }).addTo(layer);
        seq.forEach(function (p, idx) {
          var m = L.marker([p.lat, p.lon], { icon: icon(idx + 1, pinState(idx, p)), draggable: true, title: p.raw }).addTo(layer);
          m.bindPopup(popupHtml(idx, p));
          m.on('dragend', function () { var ll = m.getLatLng(); H.onDrag(idx, ll.lat, ll.lng); });
          markers.push(m);
        });
        map.invalidateSize();
        if (fit && (seq.length || coords.length)) map.fitBounds(L.latLngBounds(coords.concat(seq.map(function (p) { return [p.lat, p.lon]; }))), { padding: [24, 24] });
      },
      refresh: function (seq) { markers.forEach(function (m, i) { if (seq[i]) m.setIcon(icon(i + 1, pinState(i, seq[i]))); }); },
      focus: function (i) { var m = markers[i]; if (!m) return; map.setView(m.getLatLng(), Math.max(map.getZoom(), 16)); m.openPopup(); },
      closePopups: function () { map.closePopup(); },
      stats: function () { return { markers: markers.length }; },
      destroy: function () { map.remove(); }
    };
  }

  function YandexView() {
    var c0 = S.cityInfo ? [S.cityInfo.lat, S.cityInfo.lon] : (S.seq[0] ? [S.seq[0].lat, S.seq[0].lon] : [43.2389, 76.9455]);
    var map = new ymaps.Map('map', { center: c0, zoom: 11, controls: ['zoomControl', 'geolocationControl', 'typeSelector'] }, { suppressMapOpenBlock: true });
    var pms = [], H = null;
    function opts(idx, p) {
      var st = pinState(idx, p);
      return { preset: 'islands#circleIcon', iconColor: st.done ? '#94a3b8' : st.start ? '#16a34a' : '#0f766e', draggable: true };
    }
    map.events.add('click', function (e) { var c = e.get('coords'); if (H) H.onClick(c[0], c[1]); });
    map.events.add('contextmenu', function (e) { var c = e.get('coords'); if (H && H.onLongPress) H.onLongPress(c[0], c[1]); });
    return {
      engine: 'yandex',
      draw: function (seq, coords, dashed, handlers, fit) {
        H = handlers; map.geoObjects.removeAll(); pms = [];
        if (coords.length > 1) map.geoObjects.add(new ymaps.Polyline(coords, {}, { strokeColor: '#0f766e', strokeWidth: 5, strokeOpacity: 0.8, strokeStyle: dashed ? 'shortdash' : 'solid' }));
        seq.forEach(function (p, idx) {
          var pm = new ymaps.Placemark([p.lat, p.lon], { iconContent: String(idx + 1), hintContent: p.raw, balloonContentBody: popupHtml(idx, p) }, opts(idx, p));
          pm.events.add('dragend', function () { var c = pm.geometry.getCoordinates(); H.onDrag(idx, c[0], c[1]); });
          map.geoObjects.add(pm); pms.push(pm);
        });
        map.container.fitToViewport();
        if (fit && (seq.length || coords.length)) {
          var la = coords.map(function (c) { return c[0]; }).concat(seq.map(function (p) { return p.lat; }));
          var lo = coords.map(function (c) { return c[1]; }).concat(seq.map(function (p) { return p.lon; }));
          try { map.setBounds([[Math.min.apply(null, la), Math.min.apply(null, lo)], [Math.max.apply(null, la), Math.max.apply(null, lo)]], { checkZoomRange: true, zoomMargin: 36 }); } catch (e) {}
        }
      },
      refresh: function (seq) { pms.forEach(function (pm, i) { if (seq[i]) pm.options.set(opts(i, seq[i])); }); },
      focus: function (i) { var pm = pms[i]; if (!pm) return; map.setCenter(pm.geometry.getCoordinates(), 16); pm.balloon.open(); },
      closePopups: function () { map.balloon.close(); },
      stats: function () { return { markers: pms.length }; },
      destroy: function () { map.destroy(); }
    };
  }

  function renderMap(fit) {
    var want = Y.ready ? 'yandex' : 'leaflet';
    if (S.view && S.view.engine !== want) { S.view.destroy(); S.view = null; fit = true; }
    if (!S.view) { S.view = want === 'yandex' ? YandexView() : LeafletView(); fit = true; }
    S.view.draw(S.seq, drawCoords(), !!(S.route && S.route.straight), viewHandlers(), fit);
  }

  function renderList() {
    var html = '', n = S.seq.length, legs = (S.route && S.route.legs) || [], stale = S.routeStale;
    S.seq.forEach(function (p, idx) {
      var leg = idx > 0 ? legs[idx - 1] : null;
      html += '<li class="' + (p.done ? 'done' : '') + '" data-i="' + idx + '">' +
        '<span class="num">' + (idx + 1) + '</span>' +
        '<div class="txt"><div class="a">' + esc(p.raw) + '</div>' +
        (p.isMe ? '' : '<div class="n">' + esc(p.name || '') + '</div>') +
        (p.exact ? '' : '<div class="ap">⚠ приблизительно: нашлась улица, но не точный дом</div>') +
        (idx > 0 ? '<div class="leg">от предыдущей: ' + (stale || !leg ? '…' : C.fmtDist(leg.dist) + ' · ' + C.fmtTime(leg.dur)) + '</div>' : '<div class="leg">' + (S.startFixed ? 'старт' : 'начало') + '</div>') +
        '<div class="nav"><a href="' + C.navYandex(p, S.mode) + '" target="_blank" rel="noopener">🧭 Яндекс</a>' +
        '<a href="' + C.navGoogle(p, S.mode) + '" target="_blank" rel="noopener">Google</a>' +
        '<a href="' + C.navGis(p) + '" target="_blank" rel="noopener">2ГИС</a></div></div>' +
        '<div class="ctl"><input class="chk" type="checkbox" ' + (p.done ? 'checked' : '') + ' aria-label="Готово">' +
        '<div class="mv"><button type="button" class="ib up" aria-label="Выше"' + (idx === 0 ? ' disabled' : '') + '>▲</button>' +
        '<button type="button" class="ib dn" aria-label="Ниже"' + (idx === n - 1 ? ' disabled' : '') + '>▼</button>' +
        '<button type="button" class="ib rm" aria-label="Удалить точку">✕</button></div></div>' +
        '</li>';
    });
    if (S.roundtrip && n > 1 && !stale && legs.length === n) {
      var l = legs[n - 1];
      html += '<li><span class="num">↩</span><div class="txt"><div class="a">Возврат в точку 1</div><div class="leg">' + C.fmtDist(l.dist) + ' · ' + C.fmtTime(l.dur) + '</div></div></li>';
    }
    if (!n) html = '<li class="empty"><div class="txt muted">Точек нет. Добавь адрес или поставь точку на карте.</div></li>';
    $('list').innerHTML = html;
  }

  function renderLinks() {
    var pts = S.seq.slice();
    if (S.roundtrip && pts.length > 1) pts.push(pts[0]);
    var box = $('openLinks'); box.innerHTML = '';
    if (pts.length < 2) return;
    function group(label, size, fn) {
      var chunks = C.chunkPoints(pts, size);
      chunks.forEach(function (ch) {
        var a = document.createElement('a');
        a.className = 'btn secondary'; a.target = '_blank'; a.rel = 'noopener';
        a.href = fn(ch.pts, S.mode);
        var from = ch.from + 1, to = ch.from + ch.pts.length;
        a.textContent = label + (chunks.length > 1 ? ' · ' + from + '–' + to : '');
        box.appendChild(a);
      });
    }
    group('Яндекс Карты', 15, C.yandexUrl);
    group('Google Maps', 10, C.googleUrl);
    group('2ГИС', 10, C.gisUrl);
  }

  function renderFailed() {
    var box = $('notFound');
    if (!S.failed.length) { box.hidden = true; return; }
    box.hidden = false;
    $('nfList').innerHTML = S.failed.map(function (f, i) {
      return '<div class="nf" data-i="' + i + '"><input type="text" value="' + esc(f.raw) + '" aria-label="Адрес"><button type="button" class="btn secondary pick">📍 На карте</button><button type="button" class="btn secondary drop" aria-label="Убрать">✕</button></div>';
    }).join('');
  }

  function hideHint() { var h = $('pickHint'); h.hidden = true; $('btnAddMap').classList.remove('on'); }
  function showHint(t) { var h = $('pickHint'); h.hidden = false; h.textContent = t; }

  function onMapClick(lat, lon) {
    if (S.pickRaw) {
      var raw = S.pickRaw; S.pickRaw = null; hideHint();
      var p = { id: uid(), raw: raw, lat: lat, lon: lon, name: 'Указано вручную', exact: true, src: 'manual', key: geocoder.keyFor(S.city, raw), done: false };
      geocoder.setCached(p.key, { lat: lat, lon: lon, name: 'Указано вручную', exact: true, src: 'manual' });
      S.failed = S.failed.filter(function (f) { return f.raw !== raw; });
      addPoint(p);
      return;
    }
    if (S.addMode) { S.addMode = false; hideHint(); addAtMap(lat, lon); }
  }

  /* ====================================================================
     Библиотека «Мои маршруты»
     ==================================================================== */
  async function refreshLibCount() {
    try { var n = await DB.count(); $('libCount').textContent = n ? ' (' + n + ')' : ''; } catch (e) {}
  }
  async function renderLibrary() {
    var box = $('libList');
    box.innerHTML = '<p class="muted">Загружаю…</p>';
    var list = [];
    try { list = await DB.all(); } catch (e) { box.innerHTML = '<p class="alert err">Не удалось прочитать сохранённые маршруты.</p>'; return; }
    if (!list.length) { box.innerHTML = '<p class="muted">Пока нет сохранённых маршрутов. Построй маршрут — он сохранится сам.</p>'; return; }
    box.innerHTML = list.map(function (r) {
      var cur = S.meta && S.meta.id === r.id;
      var km = r.route ? C.fmtDist(r.route.total || 0) : '—';
      var done = (r.pts || []).filter(function (p) { return p.done; }).length;
      return '<div class="lib-item' + (cur ? ' cur' : '') + '" data-id="' + esc(r.id) + '">' +
        '<div class="lt"><b>' + esc(r.name) + '</b>' + (cur ? ' <span class="tag">открыт</span>' : '') + (r.named ? '' : ' <span class="tag gray">авто</span>') + '</div>' +
        '<div class="muted small">' + esc(fmtDate(r.updated)) + ' · ' + esc(r.city || '') + '</div>' +
        '<div class="muted small">' + (r.pts || []).length + ' точек · ' + km + ' · ' + (r.mode === 'car' ? '🚚' : '🚶') + (done ? ' · готово ' + done : '') + '</div>' +
        '<div class="btns"><button type="button" class="btn small primary" data-act="open">Открыть</button>' +
        '<button type="button" class="btn small secondary" data-act="rename">Переименовать</button>' +
        '<button type="button" class="btn small secondary" data-act="dup">Копия</button>' +
        '<button type="button" class="btn small danger2" data-act="del">Удалить</button></div></div>';
    }).join('');
  }
  async function toggleLibrary(show) {
    var lib = $('library');
    var want = show == null ? lib.hidden : show;
    lib.hidden = !want;
    if (want) { if (S.meta) await saveNow(); await renderLibrary(); lib.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  }

  async function openRoute(r, quiet) {
    await initEngine();
    S.meta = { id: r.id, name: r.name, named: !!r.named, created: r.created };
    S.city = r.city; S.cityInfo = r.cityInfo || null; S.mode = r.mode === 'car' ? 'car' : 'walk'; S.roundtrip = !!r.roundtrip;
    S.startMode = r.startMode || 'first'; S.startFixed = S.startMode !== 'any'; S.me = r.me || null;
    S.seq = (r.pts || []).map(function (p) { return Object.assign({}, p); });
    S.failed = (r.failed || []).map(function (f) { return { raw: f.raw }; });
    S.route = r.route ? { legs: r.route.legs || [], coords: r.route.coords || [], total: r.route.total || 0, totalDur: r.route.totalDur || 0, straight: !!r.route.straight, orderApprox: !!r.route.orderApprox, notes: r.route.notes || [] } : { legs: [], coords: [], total: 0, totalDur: 0, notes: [] };
    S.routeStale = false; S.pickRaw = null; S.addMode = false; hideHint();
    $('city').value = S.city || ''; setRadio('mode', S.mode); setRadio('start', S.startMode); $('roundtrip').checked = S.roundtrip;
    store.setItem('marshrut:last', r.id);
    $('result').hidden = false; $('library').hidden = true; $('dirty').hidden = true; $('undoBar').hidden = true;
    render({ fit: true });
    setInd('ok', '✔ Открыт сохранённый маршрут');
    refreshLibCount();
    // если линии нет (например, сохранено без интернета) — достроим
    if (S.seq.length > 1 && (!S.route.coords || S.route.coords.length < 2 || S.route.straight)) scheduleReroute(200);
    if (!quiet) setTimeout(function () { $('result').scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 50);
  }

  async function restoreLast() {
    var id = store.getItem('marshrut:last');
    if (!id) return;
    try {
      var r = await DB.get(id);
      if (r) await openRoute(r, true);
    } catch (e) { /* ничего страшного */ }
  }

  function newRoute() {
    if (S.meta) saveNow();
    S.meta = null; S.seq = []; S.failed = []; S.route = null; S.city = ''; S.pickRaw = null; S.addMode = false;
    store.removeItem('marshrut:last');
    $('result').hidden = true; $('library').hidden = true; hideHint();
    $('addrs').value = ''; updateCount(); saveSettings();
    window.scrollTo({ top: 0, behavior: 'smooth' }); $('addrs').focus();
  }

  window.MarshrutUI = { del: function (i) { if (S.view && S.view.closePopups) S.view.closePopups(); deletePoint(i); } };

  /* ====================================================================
     События
     ==================================================================== */
  function copyText(t) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(t);
    return new Promise(function (res) {
      var ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch (e) {} ta.remove(); res();
    });
  }

  $('go').addEventListener('click', function () { build(); });
  $('stop').addEventListener('click', function () { S.cancel = true; $('status').textContent = 'Останавливаю…'; });
  $('btnOptimize').addEventListener('click', optimizeNow);
  $('btnKeep').addEventListener('click', function () { $('dirty').hidden = true; });
  $('btnReroute').addEventListener('click', function () { scheduleReroute(0); });
  $('addrs').addEventListener('input', function () { updateCount(); store.setItem('marshrut:addrs', $('addrs').value); });
  $('city').addEventListener('change', saveSettings);
  $('btnSample').addEventListener('click', function () {
    if (!$('city').value.trim()) $('city').value = 'Алматы';
    $('addrs').value = SAMPLE; updateCount(); saveSettings();
  });
  $('btnClear').addEventListener('click', function () { $('addrs').value = ''; updateCount(); saveSettings(); });
  document.querySelectorAll('input[name=mode],input[name=start],#roundtrip').forEach(function (e) { e.addEventListener('change', saveSettings); });

  $('btnCopy').addEventListener('click', function () {
    var lines = S.seq.map(function (p, i) { return (i + 1) + '. ' + p.raw; });
    if (S.roundtrip) lines.push('↩ возврат в точку 1');
    copyText(lines.join('\n')).then(function () {
      var b = $('btnCopy'), t = b.textContent; b.textContent = '✔ Скопировано'; setTimeout(function () { b.textContent = t; }, 1600);
    });
  });
  $('btnReset').addEventListener('click', function () { S.seq.forEach(function (p) { p.done = false; }); renderList(); refreshIcons(); touch(); });

  function refreshIcons() { if (S.view) S.view.refresh(S.seq); }

  $('list').addEventListener('change', function (ev) {
    if (!ev.target.classList.contains('chk')) return;
    var li = ev.target.closest('li'), i = +li.dataset.i, p = S.seq[i];
    p.done = ev.target.checked;
    li.classList.toggle('done', p.done);
    refreshIcons(); touch();
  });
  $('list').addEventListener('click', function (ev) {
    var li = ev.target.closest('li'); if (!li || li.dataset.i == null) return;
    var i = +li.dataset.i, t = ev.target;
    if (t.classList.contains('up')) return movePoint(i, -1);
    if (t.classList.contains('dn')) return movePoint(i, 1);
    if (t.classList.contains('rm')) return deletePoint(i);
    if (t.classList.contains('a') && S.view) { $('map').scrollIntoView({ behavior: 'smooth', block: 'center' }); S.view.focus(i); }
  });
  $('undoBtn').addEventListener('click', undoDelete);

  // название и сохранение
  $('btnSave').addEventListener('click', async function () {
    if (!S.meta) return;
    var nm = window.prompt('Название маршрута', S.meta.name || defaultName(S.city));
    if (nm == null) return;
    nm = nm.trim(); if (!nm) return;
    S.meta.name = nm; S.meta.named = true;
    $('routeTitle').textContent = nm;
    await saveNow();
    var b = $('btnSave'), t = b.textContent; b.textContent = '✔ Сохранено'; setTimeout(function () { b.textContent = t; }, 1500);
  });
  $('btnLib').addEventListener('click', function () { toggleLibrary(); });
  $('btnLibClose').addEventListener('click', function () { toggleLibrary(false); });
  $('btnNew').addEventListener('click', newRoute);

  $('libList').addEventListener('click', async function (ev) {
    var btn = ev.target.closest('button[data-act]'); if (!btn) return;
    var id = btn.closest('.lib-item').dataset.id, act = btn.dataset.act;
    var r = await DB.get(id); if (!r) return renderLibrary();
    if (act === 'open') return openRoute(r);
    if (act === 'rename') {
      var nm = window.prompt('Новое название', r.name); if (nm == null || !nm.trim()) return;
      r.name = nm.trim(); r.named = true; r.updated = Date.now();
      if (S.meta && S.meta.id === id) { S.meta.name = r.name; S.meta.named = true; $('routeTitle').textContent = r.name; }
      await DB.put(r); return renderLibrary();
    }
    if (act === 'dup') {
      var c = JSON.parse(JSON.stringify(r)); c.id = uid(); c.name = r.name + ' (копия)'; c.named = true; c.created = c.updated = Date.now();
      await DB.put(c); await renderLibrary(); return refreshLibCount();
    }
    if (act === 'del') {
      if (!window.confirm('Удалить маршрут «' + r.name + '»? Это нельзя отменить.')) return;
      await DB.del(id);
      if (S.meta && S.meta.id === id) {
        S.meta = null; S.seq = []; S.failed = []; S.route = null; store.removeItem('marshrut:last'); $('result').hidden = true;
      }
      await renderLibrary(); return refreshLibCount();
    }
  });

  // добавление точек
  $('btnAdd').addEventListener('click', function () { addByAddress($('addInput').value); });
  $('addInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); addByAddress($('addInput').value); } });
  $('btnAddMap').addEventListener('click', function () {
    S.addMode = !S.addMode; S.pickRaw = null;
    if (S.addMode) { $('btnAddMap').classList.add('on'); showHint('Режим добавления: нажми на карте нужное место. (Можно и просто удержать палец на карте.)'); $('map').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    else hideHint();
  });

  // не найденные адреса
  $('nfList').addEventListener('click', function (ev) {
    var row = ev.target.closest('.nf'); if (!row) return;
    var i = +row.dataset.i, f = S.failed[i], inp = row.querySelector('input');
    if (ev.target.classList.contains('drop')) { S.failed.splice(i, 1); renderFailed(); touch(); return; }
    if (!ev.target.classList.contains('pick')) return;
    f.raw = inp.value.trim() || f.raw;
    S.pickRaw = f.raw; S.addMode = false;
    showHint('Нажми на карте место для адреса «' + f.raw + '».');
    $('map').scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  $('btnRetry').addEventListener('click', async function () {
    var btn = $('btnRetry'); btn.disabled = true; var old = btn.textContent; btn.textContent = 'Ищу…';
    try {
      await initEngine();
      var ci = S.cityInfo || await geocoder.geocodeCity(S.city);
      var rows = Array.prototype.slice.call(document.querySelectorAll('#nfList .nf'));
      var still = [];
      for (var k = 0; k < rows.length; k++) {
        var raw = C.cleanLine(rows[k].querySelector('input').value);
        if (!raw) continue;
        var r = null;
        try { r = await geocoder.geocode(raw, S.city, ci, true); } catch (e) { r = null; }
        if (r) addPoint(pointFrom(r, raw), k === rows.length - 1); else still.push({ raw: raw });
      }
      S.failed = still; renderFailed(); touch();
    } finally { btn.disabled = false; btn.textContent = old; }
  });

  /* ---------- фото → текст (Tesseract.js) ---------- */
  var tessPromise = null, worker = null;
  function loadScript(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = function () { rej(new Error('Не удалось загрузить модуль распознавания (нужен интернет).')); };
      document.head.appendChild(s);
    });
  }
  async function getWorker(onProgress) {
    if (!window.Tesseract) await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js');
    if (!worker) {
      var base = new URL('tessdata', location.href.replace(/[^\/]*$/, '')).href;
      worker = await window.Tesseract.createWorker(['rus', 'eng'], 1, {
        langPath: base, gzip: true,
        logger: function (m) { if (onProgress) onProgress(m); }
      });
    }
    return worker;
  }
  function fileToCanvas(file) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var w = img.naturalWidth, h = img.naturalHeight, big = Math.max(w, h), k = 1;
        if (big > 2400) k = 2400 / big; else if (big < 1400) k = Math.min(2, 1400 / big);
        var c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
        var ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        ctx.filter = 'grayscale(1) contrast(1.25)';
        ctx.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url); res(c);
      };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('Не удалось открыть изображение.')); };
      img.src = url;
    });
  }
  function ocrLines(text) {
    return String(text).split(/\r?\n/).map(function (l) {
      return C.cleanLine(l.replace(/[|_~`^<>{}\[\]\\]/g, ' ').replace(/[“”«»]/g, '"'));
    }).filter(function (l) { return l.length >= 4 && /[а-яa-z]/i.test(l) && /\d|[а-я]{4,}/i.test(l); });
  }
  $('photo').addEventListener('change', async function (ev) {
    var files = Array.prototype.slice.call(ev.target.files || []);
    ev.target.value = '';
    if (!files.length) return;
    var st = $('ocrStatus'); st.hidden = false; st.textContent = 'Загружаю распознавание текста (первый раз ~6 МБ)…';
    var all = [];
    try {
      var w = await getWorker(function (m) {
        if (m.status) st.textContent = (m.status === 'recognizing text' ? 'Распознаю текст' : 'Загрузка: ' + m.status) + (m.progress != null ? ' — ' + Math.round(m.progress * 100) + '%' : '');
      });
      for (var i = 0; i < files.length; i++) {
        st.textContent = 'Фото ' + (i + 1) + ' из ' + files.length + ': подготовка…';
        var canvas = await fileToCanvas(files[i]);
        var r = await w.recognize(canvas);
        all = all.concat(ocrLines(r.data.text));
      }
      if (!all.length) { st.textContent = 'Текст на фото не распознан. Попробуй сфотографировать ближе и ровнее, при хорошем свете.'; return; }
      var ta = $('addrs'), cur = ta.value.replace(/\s+$/, '');
      ta.value = (cur ? cur + '\n' : '') + all.join('\n');
      updateCount(); saveSettings();
      st.textContent = '✔ Распознано строк: ' + all.length + '. Проверь и поправь ошибки в списке, затем нажми «Построить маршрут».';
      ta.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (e) {
      st.textContent = 'Ошибка распознавания: ' + (e && e.message ? e.message : e);
    }
  });


  /* ---------- настройки ---------- */
  $('yakey').value = store.getItem('marshrut:yakey') || '';
  $('btnSaveKey').addEventListener('click', function () {
    store.setItem('marshrut:yakey', $('yakey').value.trim());
    $('engineStatus').textContent = 'Сохранено, перезагружаю…';
    setTimeout(function () { location.reload(); }, 300);
  });
  if (CFG.yandexApiKey || store.getItem('marshrut:yakey')) initEngine(); else updateEngineStatus();

  /* ---------- установка на телефон (PWA) ---------- */
  var deferredPrompt = null;
  var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  function hideInstall() { $('installCard').hidden = true; }
  if (standalone) hideInstall();
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); deferredPrompt = e; });
  window.addEventListener('appinstalled', function () { deferredPrompt = null; hideInstall(); });
  $('btnInstall').addEventListener('click', async function () {
    var help = $('installHelp');
    if (deferredPrompt) {
      deferredPrompt.prompt();
      var choice = await deferredPrompt.userChoice.catch(function () { return {}; });
      deferredPrompt = null;
      if (choice.outcome === 'accepted') { hideInstall(); return; }
    }
    var ua = navigator.userAgent || '';
    var ios = /iPhone|iPad|iPod/i.test(ua);
    help.hidden = false;
    help.innerHTML = ios
      ? '<b>На iPhone:</b> нажми «Поделиться» (квадрат со стрелкой внизу Safari) → «На экран “Домой”» → «Добавить».'
      : '<b>На Android (Chrome):</b> нажми меню <b>⋮</b> справа вверху → <b>«Установить приложение»</b> (или «Добавить на главный экран») → «Установить». ' +
        'Если такого пункта нет — открой эту страницу в Chrome. Если приложение уже установлено, ищи значок «Маршрут» на экране телефона.';
  });
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () {}); });
  }

  loadSettings();
  refreshLibCount();
  restoreLast();
  window.__marshrut = { S: S, get geocoder() { return geocoder; }, build: build, ocrLines: ocrLines, DB: DB, saveNow: saveNow, reroute: reroute };
})();
