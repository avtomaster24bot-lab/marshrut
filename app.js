/* Маршрут по адресам — интерфейс */
(function () {
  'use strict';
  var C = window.MarshrutCore;
  var $ = function (id) { return document.getElementById(id); };
  var LS = window.localStorage;
  var store = (function () { try { LS.setItem('marshrut:t', '1'); LS.removeItem('marshrut:t'); return LS; } catch (e) { return C.memoryStorage(); } })();

  var S = {
    cityInfo: null, entries: [], failed: [], pts: [], route: null, seq: [], mode: 'walk', roundtrip: false,
    map: null, markers: [], line: null, layer: null, cancel: false, pickKey: null, me: null, busy: false, doneSig: '', done: {}
  };
  var geocoder = C.createGeocoder({ storage: store });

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

  function getLocation() {
    return new Promise(function (res, rej) {
      if (!navigator.geolocation) return rej(new Error('Геолокация недоступна в этом браузере.'));
      navigator.geolocation.getCurrentPosition(function (p) { res({ lat: p.coords.latitude, lon: p.coords.longitude }); },
        function (e) { rej(new Error('Не удалось определить местоположение (' + (e.code === 1 ? 'нет разрешения' : 'ошибка') + '). Разреши доступ к геолокации или выбери другой старт.')); },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
    });
  }

  /* ---------- основной процесс ---------- */
  async function build(opts) {
    opts = opts || {};
    if (S.busy) return;
    showError('');
    var city = $('city').value.trim();
    var entries = C.parseLines($('addrs').value);
    var startMode = radio('start');
    if (!city) { showError('Впиши город — так адреса ищутся точнее.'); $('city').focus(); return; }
    if (entries.length < (startMode === 'me' ? 1 : 2)) { showError('Добавь хотя бы ' + (startMode === 'me' ? 'один адрес' : 'два адреса') + ' (каждый с новой строки).'); return; }
    saveSettings();
    S.mode = radio('mode') === 'car' ? 'car' : 'walk';
    S.roundtrip = $('roundtrip').checked;
    S.cancel = false; S.pickKey = null; $('pickHint').hidden = true;
    setBusy(true);
    try {
      setStatus('Ищу город «' + city + '»…', 0.02);
      var ci = await geocoder.geocodeCity(city);
      if (!ci) throw new Error('Город «' + city + '» не найден. Проверь написание.');
      S.cityInfo = ci;

      var me = null;
      if (startMode === 'me') {
        if (opts.reuseMe && S.me) me = S.me;
        else { setStatus('Определяю твоё местоположение…', 0.04); me = await getLocation(); S.me = me; }
      }

      var found = [], failed = [];
      for (var i = 0; i < entries.length; i++) {
        if (S.cancel) throw new Error('Остановлено.');
        var e = entries[i];
        setStatus('Ищу адреса: ' + (i + 1) + ' из ' + entries.length + ' — ' + e.raw, 0.05 + 0.75 * (i / entries.length));
        var r = null;
        try { r = await geocoder.geocode(e.raw, city, ci); } catch (err) { r = null; }
        if (r) found.push({ raw: e.raw, lat: r.lat, lon: r.lon, name: r.name, exact: r.exact, src: r.src, key: r.key });
        else failed.push({ raw: e.raw, lineIdx: e.lineIdx, key: geocoder.keyFor(city, e.raw) });
      }
      S.failed = failed;
      var pts = found.slice();
      if (me) pts.unshift({ raw: 'Моё местоположение', lat: me.lat, lon: me.lon, name: 'Старт', exact: true, isMe: true, key: 'me' });
      if (pts.length < 2) {
        renderFailed();
        $('result').hidden = false;
        $('summary').innerHTML = '<span>Нашлось слишком мало адресов для маршрута. Поправь список ниже.</span>';
        throw new Error('Нужно минимум 2 найденные точки. Не найдено: ' + failed.length + '.');
      }
      var fixedStart = startMode !== 'any';
      var res = await C.buildRoute(pts, {
        mode: S.mode, roundtrip: S.roundtrip, startFixed: fixedStart,
        onStatus: function (t) { if (S.cancel) throw new Error('Остановлено.'); setStatus(t, 0.88); }
      });
      S.pts = pts; S.route = res; S.seq = res.order.map(function (i) { return pts[i]; });
      S.startFixed = fixedStart;
      setBusy(false);
      var rEl = $('result'); rEl.hidden = false;
      $('dirty').hidden = true;
      render();
      setTimeout(function () { rEl.scrollIntoView({ behavior: 'smooth', block: 'start' }); if (S.map) S.map.invalidateSize(); }, 50);
    } catch (err) {
      setBusy(false);
      showError(err && err.message ? err.message : String(err));
    }
  }

  /* ---------- вывод результата ---------- */
  function sigOf(seq) {
    var s = seq.map(function (p) { return p.key; }).sort().join('|');
    var h = 0; for (var i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) | 0; }
    return String(h);
  }
  function loadDone() {
    S.doneSig = sigOf(S.seq);
    try { S.done = JSON.parse(store.getItem('marshrut:done:' + S.doneSig) || '{}'); } catch (e) { S.done = {}; }
  }
  function saveDone() { try { store.setItem('marshrut:done:' + S.doneSig, JSON.stringify(S.done)); } catch (e) {} }

  function render() {
    loadDone();
    var r = S.route, n = S.seq.length;
    var modeTxt = S.mode === 'car' ? '🚚 на машине' : '🚶 пешком';
    $('summary').innerHTML =
      '<div><b>' + n + '</b><span class="k">точек</span></div>' +
      '<div><b>' + (r.approx ? '≈ ' : '') + C.fmtDist(r.total) + '</b><span class="k">' + (r.roundtrip ? 'всего с возвратом' : 'всего') + '</span></div>' +
      '<div><b>' + (r.approx ? '≈ ' : '') + C.fmtTime(r.totalDur) + '</b><span class="k">' + modeTxt + '</span></div>';
    renderMap();
    renderList();
    renderLinks();
    renderFailed();
    var notes = r.notes.slice();
    var approxPts = S.seq.filter(function (p) { return !p.exact; }).length;
    if (approxPts) notes.push('Точек с приблизительным положением (найдена улица, а не дом): ' + approxPts + ' — они отмечены в списке, проверь и при необходимости перетащи маркер.');
    if (S.seq.some(function (p) { return p.src === 'manual'; })) notes.push('Часть точек поставлена вручную.');
    $('notes').innerHTML = notes.map(function (t) { return '<p>' + esc(t) + '</p>'; }).join('');
  }

  function icon(num, p, idx) {
    var cls = 'pin' + (idx === 0 && S.startFixed ? ' start' : '') + (S.done[p.key] ? ' done' : '') + (num > 99 ? ' wide' : '');
    return L.divIcon({ className: '', html: '<div class="' + cls + '">' + num + '</div>', iconSize: [num > 99 ? 36 : 30, 30], iconAnchor: [num > 99 ? 18 : 15, 15], popupAnchor: [0, -14] });
  }

  function renderMap() {
    if (!S.map) {
      S.map = L.map('map', { zoomControl: true, tap: true });
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(S.map);
      S.layer = L.layerGroup().addTo(S.map);
      S.map.on('click', onMapClick);
    }
    S.layer.clearLayers();
    S.markers = [];
    var latlngs = S.route.coords && S.route.coords.length ? S.route.coords : S.seq.map(function (p) { return [p.lat, p.lon]; });
    S.line = L.polyline(latlngs, { color: '#0f766e', weight: 5, opacity: .8, dashArray: S.route.approx ? '8 8' : null }).addTo(S.layer);
    S.seq.forEach(function (p, idx) {
      var m = L.marker([p.lat, p.lon], { icon: icon(idx + 1, p, idx), draggable: true, title: p.raw, riseOnHover: true }).addTo(S.layer);
      m.bindPopup('<b>' + (idx + 1) + '.</b> ' + esc(p.raw) + (p.exact ? '' : '<br><i>положение приблизительное — перетащи маркер</i>'));
      m.on('dragend', function () {
        var ll = m.getLatLng();
        p.lat = ll.lat; p.lon = ll.lng; p.exact = true; p.src = 'manual';
        if (p.isMe) S.me = { lat: ll.lat, lon: ll.lng };
        else geocoder.setCached(p.key, { lat: ll.lat, lon: ll.lng, name: 'Указано вручную', exact: true, src: 'manual' });
        $('dirty').hidden = false;
      });
      S.markers.push(m);
    });
    var b = L.latLngBounds(latlngs.concat(S.seq.map(function (p) { return [p.lat, p.lon]; })));
    S.map.invalidateSize();
    S.map.fitBounds(b, { padding: [24, 24] });
  }

  function renderList() {
    var html = '';
    S.seq.forEach(function (p, idx) {
      var leg = idx > 0 ? S.route.legs[idx - 1] : null;
      var done = !!S.done[p.key];
      html += '<li class="' + (done ? 'done' : '') + '" data-i="' + idx + '">' +
        '<span class="num">' + (idx + 1) + '</span>' +
        '<div class="txt"><div class="a">' + esc(p.raw) + '</div>' +
        (p.isMe ? '' : '<div class="n">' + esc(p.name || '') + '</div>') +
        (p.exact ? '' : '<div class="ap">⚠ приблизительно: нашлась улица, но не точный дом</div>') +
        (leg ? '<div class="leg">от предыдущей: ' + C.fmtDist(leg.dist) + ' · ' + C.fmtTime(leg.dur) + '</div>' : '<div class="leg">' + (S.startFixed ? 'старт' : 'начало') + '</div>') +
        '<div class="nav"><a href="' + C.navYandex(p, S.mode) + '" target="_blank" rel="noopener">🧭 Яндекс</a>' +
        '<a href="' + C.navGoogle(p, S.mode) + '" target="_blank" rel="noopener">Google</a>' +
        '<a href="' + C.navGis(p) + '" target="_blank" rel="noopener">2ГИС</a></div></div>' +
        '<input class="chk" type="checkbox" ' + (done ? 'checked' : '') + ' aria-label="Готово">' +
        '</li>';
    });
    if (S.route.roundtrip && S.route.legs.length === S.seq.length) {
      var l = S.route.legs[S.seq.length - 1];
      html += '<li><span class="num">↩</span><div class="txt"><div class="a">Возврат в точку 1</div><div class="leg">' + C.fmtDist(l.dist) + ' · ' + C.fmtTime(l.dur) + '</div></div></li>';
    }
    $('list').innerHTML = html;
  }

  function renderLinks() {
    var pts = S.seq.slice();
    if (S.route.roundtrip && pts.length > 1) pts.push(pts[0]);
    var box = $('openLinks'); box.innerHTML = '';
    function group(label, size, fn) {
      var chunks = C.chunkPoints(pts, size);
      chunks.forEach(function (ch, i) {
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
      return '<div class="nf" data-i="' + i + '"><input type="text" value="' + esc(f.raw) + '" aria-label="Адрес"><button type="button" class="btn secondary pick">📍 На карте</button></div>';
    }).join('');
  }

  function onMapClick(ev) {
    if (!S.pickKey) return;
    geocoder.setCached(S.pickKey, { lat: ev.latlng.lat, lon: ev.latlng.lng, name: 'Указано вручную', exact: true, src: 'manual' });
    S.pickKey = null; $('pickHint').hidden = true;
    build({ reuseMe: true });
  }

  /* ---------- события ---------- */
  function copyText(t) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(t);
    return new Promise(function (res) {
      var ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch (e) {} ta.remove(); res();
    });
  }

  $('go').addEventListener('click', function () { build(); });
  $('stop').addEventListener('click', function () { S.cancel = true; $('status').textContent = 'Останавливаю…'; });
  $('btnRebuild').addEventListener('click', function () { build({ reuseMe: true }); });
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
    if (S.route.roundtrip) lines.push('↩ возврат в точку 1');
    copyText(lines.join('\n')).then(function () {
      var b = $('btnCopy'), t = b.textContent; b.textContent = '✔ Скопировано'; setTimeout(function () { b.textContent = t; }, 1600);
    });
  });
  $('btnReset').addEventListener('click', function () { S.done = {}; saveDone(); renderList(); refreshIcons(); });

  function refreshIcons() { S.markers.forEach(function (m, i) { m.setIcon(icon(i + 1, S.seq[i], i)); }); }

  $('list').addEventListener('change', function (ev) {
    if (!ev.target.classList.contains('chk')) return;
    var li = ev.target.closest('li'), i = +li.dataset.i, p = S.seq[i];
    if (ev.target.checked) S.done[p.key] = true; else delete S.done[p.key];
    li.classList.toggle('done', ev.target.checked);
    saveDone(); S.markers[i].setIcon(icon(i + 1, p, i));
  });
  $('list').addEventListener('click', function (ev) {
    if (!ev.target.classList.contains('a')) return;
    var i = +ev.target.closest('li').dataset.i, m = S.markers[i];
    if (!m) return;
    $('map').scrollIntoView({ behavior: 'smooth', block: 'center' });
    S.map.setView(m.getLatLng(), Math.max(S.map.getZoom(), 16)); m.openPopup();
  });

  $('nfList').addEventListener('click', function (ev) {
    if (!ev.target.classList.contains('pick')) return;
    var i = +ev.target.closest('.nf').dataset.i, f = S.failed[i];
    var inp = ev.target.closest('.nf').querySelector('input');
    // ключ по тому тексту, что сейчас в поле
    S.pickKey = geocoder.keyFor($('city').value.trim(), inp.value);
    var h = $('pickHint'); h.hidden = false; h.textContent = 'Нажми на карте место для адреса «' + inp.value + '».';
    if (inp.value !== f.raw) replaceLine(f, inp.value);
    $('map').scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  function replaceLine(f, newText) {
    var lines = $('addrs').value.split(/\r?\n/), idx = -1;
    for (var i = 0; i < lines.length; i++) if (C.cleanLine(lines[i]) === f.raw) { idx = i; break; }
    if (idx < 0) idx = f.lineIdx;
    if (idx >= 0 && idx < lines.length) lines[idx] = newText; else lines.push(newText);
    $('addrs').value = lines.join('\n'); f.raw = newText; updateCount(); saveSettings();
  }
  $('btnRetry').addEventListener('click', function () {
    document.querySelectorAll('#nfList .nf').forEach(function (row) {
      var f = S.failed[+row.dataset.i], v = row.querySelector('input').value.trim();
      if (v && v !== f.raw) replaceLine(f, v);
    });
    build({ reuseMe: true });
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

  loadSettings();
  window.__marshrut = { S: S, geocoder: geocoder, build: build, ocrLines: ocrLines };
})();
