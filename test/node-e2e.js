// Сквозная проверка ядра в Node: геокодинг реальных адресов Алматы + оптимизация + OSRM
const C = require('../core.js');
const mode = process.argv[2] || 'car';
const round = process.argv[3] === 'round';
const text = `ул. Толе би 59
пр. Абая 150
пр. Аль-Фараби 77/7
ул. Розыбакиева 247
мкр Самал-2, 58
мкр Орбита-1, 24
ул Тимирязева 42
Достык 240
ул. Жандосова 55
мкр Аксай-4, 10
ул. Сатпаева 90
пр. Райымбека 212
мкр Мамыр-4, 100
ул. Навои 208
ул. Несуществующая 99999`;
(async () => {
  const entries = C.parseLines(text);
  const g = C.createGeocoder({ headers: { 'User-Agent': 'marshrut-test/1.0 (github.com/avtomaster24bot-lab/marshrut)' } });
  const city = await g.geocodeCity('Алматы');
  console.log('Город:', city.name, JSON.stringify(city.box));
  const found = [], failed = [];
  let t0 = Date.now();
  for (const e of entries) {
    const r = await g.geocode(e.raw, 'Алматы', city);
    if (r) { found.push({ ...r, raw: e.raw }); console.log('OK ', r.exact ? 'точно' : 'ПРИБЛ.', r.src.padEnd(9), e.raw, '→', (r.name||'').slice(0, 70)); }
    else { failed.push(e.raw); console.log('--- не найден:', e.raw); }
  }
  console.log(`Геокодинг: ${found.length}/${entries.length} за ${((Date.now()-t0)/1000).toFixed(0)}с, запросы:`, JSON.stringify(g.stats));
  const res = await C.buildRoute(found, { mode, roundtrip: round, startFixed: true, onStatus: s => console.log('  ·', s) });
  console.log(`\nРежим ${mode}${round ? ' (кольцо)' : ''}: ${res.order.length} точек, ${(res.total/1000).toFixed(1)} км, ${C.fmtTime(res.totalDur)}, trip=${res.tripUsed}, приблизительно=${res.approx}`, res.notes);
  res.order.forEach((i, k) => console.log(String(k + 1).padStart(2), found[i].raw, ' [', k ? C.fmtDist(res.legs[k - 1].dist) : 'старт', ']'));
  // сравнение с порядком «как введено»
  const asIs = found.map((_, i) => i);
  const rr = await C.osrmRoute(asIs.map(i => found[i]), mode);
  const asIsKm = rr.legs.reduce((a, l) => a + l.dist, 0) / 1000;
  console.log(`Для сравнения порядок «как введено»: ${asIsKm.toFixed(1)} км; оптимизированный: ${(res.total/1000).toFixed(1)} км`);
  // чисто локальная оптимизация (без trip), сравнение
  const tb = await C.osrmTable(found, mode);
  const d = tb.dist.map((r, i) => r.map((v, j) => (v + tb.dist[j][i]) / 2));
  const ord = C.optimizeOrder(d, { start: 0, roundtrip: round });
  console.log('Локальный 2-opt/Or-opt (по матрице):', (C.pathCost(ord, d, round)/1000).toFixed(1), 'км; OSRM-trip + улучшение:', (C.pathCost(res.order, d, round)/1000).toFixed(1));
  console.log('Ссылки:', C.yandexUrl(res.order.map(i => found[i]), mode).slice(0, 140));
})().catch(e => { console.error('FAIL', e); process.exit(1); });
