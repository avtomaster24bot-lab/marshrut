# Сохранение/редактирование маршрутов: python3 test/routes-e2e.py [URL] [leaflet|yandex]
import sys, os, time, threading, http.server, functools, json
from playwright.sync_api import sync_playwright
URL = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1].startswith('http') else None
ENGINE = sys.argv[-1] if sys.argv[-1] in ('leaflet', 'yandex') else 'yandex'
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if not URL:
    class Q(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Q, directory=root))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    URL = 'http://127.0.0.1:%d/index.html' % srv.server_address[1]
ADDR = "ул. Толе би 59\nпр. Абая 150\nмкр Самал-2, 58\nул. Жандосова 55\nпр. Достык 240\nмкр Аксай-4, 10"
shots = os.path.join(root, 'test', 'shots'); os.makedirs(shots, exist_ok=True)
ok = True
def check(name, cond, extra=''):
    global ok
    ok = ok and bool(cond)
    print(('PASS ' if cond else 'FAIL ') + name, extra)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', headless=True, args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 900}, locale='ru-RU', geolocation={'latitude': 43.2389, 'longitude': 76.9455}, permissions=['geolocation'])
    if ENGINE == 'leaflet':
        ctx.route('**/config.js', lambda r: r.fulfill(status=200, content_type='application/javascript', body='window.MARSHRUT_CONFIG={yandexApiKey:""};'))
    pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append('pageerror ' + str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    answers = []
    def on_dialog(d):
        a = answers.pop(0) if answers else None
        if d.type == 'prompt': d.accept(a) if a is not None else d.dismiss()
        else: d.accept()
    pg.on('dialog', on_dialog)
    PIN = '.pin' if ENGINE == 'leaflet' else 'ymaps[class*=placemark]'
    def S(expr): return pg.evaluate('(()=>{const S=__marshrut.S;return ' + expr + '})()')
    def settle(t=60000):
        pg.wait_for_function('!__marshrut.S.routeStale && document.querySelector("#routeBusy").hidden', timeout=t); pg.wait_for_timeout(600)
    def drag(i, dx, dy):
        pg.locator('#map').scroll_into_view_if_needed(); pg.wait_for_timeout(800)
        bb = pg.locator(PIN).nth(i).bounding_box()
        pg.mouse.move(bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2); pg.mouse.down()
        pg.mouse.move(bb['x'] + bb['width'] / 2 + dx, bb['y'] + bb['height'] / 2 + dy, steps=10); pg.mouse.up()
    pg.goto(URL); pg.wait_for_load_state('networkidle'); pg.wait_for_timeout(3000)
    pg.fill('#city', 'Алматы'); pg.fill('#addrs', ADDR); pg.check('input[name=mode][value=car]')
    pg.click('#go'); pg.wait_for_selector('#result:not([hidden]) #list li', timeout=200000); pg.wait_for_timeout(2000)
    n0 = S('S.seq.length'); eng = S('S.view.engine')
    check('движок карты = ' + ENGINE, eng == ENGINE, eng)
    nco = S('S.route.coords.length')
    check('линия по улицам (много узлов, не прямая)', nco > n0 * 4 and not S('S.route.straight'), 'точек %d, узлов линии %d' % (n0, nco))
    check('автосохранение: «Сохранено»', 'Сохранено' in pg.inner_text('#saveInd'), pg.inner_text('#saveInd'))
    # 1. перетаскивание
    before = S('({lat:S.seq[2].lat,lon:S.seq[2].lon,raw:S.seq[2].raw})')
    drag(2, 45, 35); settle()
    after = S('({lat:S.seq[2].lat,lon:S.seq[2].lon,src:S.seq[2].src})')
    check('точка передвинута', abs(after['lat'] - before['lat']) + abs(after['lon'] - before['lon']) > 1e-4 and after['src'] == 'manual', json.dumps(after))
    check('линия пересчитана после перетаскивания', not S('S.routeStale') and S('S.route.coords.length') > n0 * 4)
    check('показан выбор «Пересчитать оптимальный порядок»', pg.is_visible('#dirty') and pg.is_visible('#btnOptimize'))
    dragged = after
    # 2. удалить точку (✕ в списке) + вернуть
    pg.locator('#list li .rm').nth(0).scroll_into_view_if_needed(); gone = S('S.seq[1].raw')
    pg.locator('#list li .rm').nth(1).click(); settle()
    check('удалена точка', S('S.seq.length') == n0 - 1, 'осталось %d' % S('S.seq.length'))
    pg.click('#undoBtn'); settle()
    check('«Вернуть» вернула точку', S('S.seq.length') == n0 and S('S.seq[1].raw') == gone)
    pg.locator('#list li .rm').nth(5).click(); settle()
    check('удалена ещё одна', S('S.seq.length') == n0 - 1)
    # 3. добавить адрес
    pg.fill('#addInput', 'ул. Навои 208'); pg.click('#btnAdd')
    pg.wait_for_function('__marshrut.S.seq.length==%d' % n0, timeout=60000); settle()
    check('добавлен адрес', S('S.seq.some(p=>/Навои/.test(p.raw))'), pg.inner_text('#addMsg'))
    # 4. добавить на карте
    pg.locator('#btnAddMap').scroll_into_view_if_needed(); pg.click('#btnAddMap'); pg.wait_for_timeout(500)
    box = pg.locator('#map').bounding_box()
    pg.mouse.click(box['x'] + box['width'] * 0.28, box['y'] + box['height'] * 0.78)
    pg.wait_for_function('__marshrut.S.seq.length==%d' % (n0 + 1), timeout=30000); settle()
    check('добавлена точка на карте', S('S.seq.length') == n0 + 1 and S('S.seq.some(p=>p.src=="manual" && p.id && /Точка|[А-Яа-я]/.test(p.raw))'), S('S.seq.filter(p=>p.src=="manual").map(p=>p.raw).join(" | ")'))
    # 5. порядок вверх/вниз
    r1 = S('S.seq[3].raw'); pg.locator('#list li .up').nth(3).click(); settle()
    check('▲ переставляет', S('S.seq[2].raw') == r1)
    # 6. отметка «готово»
    pg.locator('#list li .chk').nth(0).check(); pg.wait_for_timeout(500)
    # 7. сохранить с названием
    answers.append('Тест маршрут 1'); pg.click('#btnSave'); pg.wait_for_timeout(1500)
    check('название применено', pg.inner_text('#routeTitle') == 'Тест маршрут 1', pg.inner_text('#routeTitle'))
    snap = S('({n:S.seq.length,pos:S.seq.map(p=>[p.lat,p.lon,p.raw,p.done]),coords:S.route.coords.length,km:S.route.total})')
    pg.screenshot(path=shots + '/routes-%s-1.png' % ENGINE, full_page=False)
    # 8. перезагрузка = восстановление
    pg.reload(); pg.wait_for_load_state('networkidle')
    pg.wait_for_function('__marshrut.S.seq.length>0', timeout=60000); pg.wait_for_timeout(3000)
    snap2 = S('({n:S.seq.length,pos:S.seq.map(p=>[p.lat,p.lon,p.raw,p.done]),coords:S.route.coords.length,km:S.route.total,name:S.meta.name})')
    check('маршрут восстановлен после перезапуска', snap2['n'] == snap['n'] and snap2['name'] == 'Тест маршрут 1', '%d точек' % snap2['n'])
    check('порядок/координаты/«готово» совпали точь-в-точь', snap2['pos'] == snap['pos'])
    check('линия по улицам восстановлена мгновенно', snap2['coords'] == snap['coords'] and abs(snap2['km'] - snap['km']) < 1)
    dp = [x for x in snap2['pos'] if x[2] == before['raw']]
    check('перетащенная позиция сохранилась', dp and abs(dp[0][0] - dragged['lat']) < 1e-9 and abs(dp[0][1] - dragged['lon']) < 1e-9, str(dp))
    check('карта на месте, маркеров %d' % snap2['n'], S('S.view.stats().markers') == snap2['n'])
    # 9. библиотека
    pg.click('#btnLib'); pg.wait_for_selector('#libList .lib-item', timeout=10000)
    txt = pg.inner_text('#libList')
    check('в «Мои маршруты» есть маршрут', 'Тест маршрут 1' in txt and 'точек' in txt, txt.replace('\n', ' | ')[:120])
    answers.append('Переименован'); pg.click('#libList [data-act=rename]'); pg.wait_for_timeout(1000)
    check('переименование', 'Переименован' in pg.inner_text('#libList'))
    pg.click('#libList [data-act=dup]'); pg.wait_for_timeout(1000)
    check('копия', pg.locator('#libList .lib-item').count() == 2, str(pg.locator('#libList .lib-item').count()))
    pg.locator('#libList .lib-item').filter(has_text='(копия)').locator('[data-act=del]').click(); pg.wait_for_timeout(1000)
    pg.wait_for_function('document.querySelectorAll("#libList .lib-item").length==1', timeout=10000)
    check('удаление (с подтверждением)', pg.locator('#libList .lib-item').count() == 1)
    pg.screenshot(path=shots + '/routes-%s-lib.png' % ENGINE)
    # 10. новый маршрут и открыть сохранённый
    pg.click('#btnNew'); pg.wait_for_timeout(500)
    check('«Новый» скрывает результат', not pg.is_visible('#result'))
    pg.click('#btnLib'); pg.wait_for_selector('#libList .lib-item'); pg.click('#libList [data-act=open]')
    pg.wait_for_function('__marshrut.S.seq.length>0', timeout=30000); pg.wait_for_timeout(1500)
    check('«Открыть» из библиотеки', S('S.seq.length') == snap['n'] and S('S.meta.name') == 'Переименован')
    pg.click('#btnOptimize') if pg.is_visible('#btnOptimize') else None
    # 11. оптимизация не трогает перетащенные координаты
    pg.locator('#list li .up').nth(4).click(); settle()
    pg.click('#btnOptimize'); pg.wait_for_timeout(1000); settle()
    dp = [x for x in S('S.seq.map(p=>[p.lat,p.lon,p.raw])') if x[2] == before['raw']]
    check('оптимизация сохранила перетащенные координаты', dp and abs(dp[0][0] - dragged['lat']) < 1e-9 and abs(dp[0][1] - dragged['lon']) < 1e-9)
    check('ошибок консоли нет', not [e for e in errs if 'GL Driver' not in e and 'Invalid API key' not in e], str(errs[:5]))
    print('ИТОГ:', 'ВСЁ ПРОШЛО' if ok else 'ЕСТЬ ОШИБКИ')
    b.close()
