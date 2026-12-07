# Сквозной тест в headless Chrome (playwright): python3 test/browser-e2e.py [URL]
import sys, json, time, subprocess, os, threading, http.server, functools
from playwright.sync_api import sync_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else None
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
srv = None
if not URL:
    class Q(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    h = functools.partial(Q, directory=root)
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), h)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    URL = 'http://127.0.0.1:%d/index.html' % srv.server_address[1]
ADDR = """ул. Толе би 59
пр. Абая 150
мкр Самал-2, 58
ул. Жандосова 55
пр. Достык 240
мкр Аксай-4, 10
ул. Сатпаева 90
пр. Райымбека 212
мкр Орбита-1, 24
ул. Тимирязева 42
ул. Несуществующая 99999"""
shots = os.path.join(root, 'test', 'shots'); os.makedirs(shots, exist_ok=True)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', headless=True, args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 800}, device_scale_factor=2, locale='ru-RU',
                        geolocation={'latitude': 43.2389, 'longitude': 76.9455}, permissions=['geolocation'])
    pg = ctx.new_page()
    errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append('console:' + m.text) if m.type == 'error' else None)
    pg.goto(URL); pg.wait_for_load_state('networkidle')
    print('title:', pg.title())
    # 1. сценарий: пешком, с первого адреса
    pg.fill('#city', 'Алматы'); pg.fill('#addrs', ADDR)
    pg.screenshot(path=shots + '/1-form.png')
    t0 = time.time(); pg.click('#go')
    pg.wait_for_selector('#result:not([hidden]) #list li', timeout=180000)
    print('время построения: %.0fс' % (time.time() - t0))
    print('итог:', pg.inner_text('#summary').replace('\n', ' '))
    items = pg.eval_on_selector_all('#list li', 'els=>els.map(e=>e.innerText.split("\\n").slice(0,2).join(" | "))')
    print('\n'.join(items))
    print('не найдено:', pg.inner_text('#nfList') if pg.is_visible('#notFound') else '—')
    print('маркеров на карте:', pg.eval_on_selector_all('.pin', 'e=>e.length'))
    print('ссылки:', pg.eval_on_selector_all('#openLinks a', 'e=>e.map(a=>a.textContent)'))
    pg.screenshot(path=shots + '/2-result.png', full_page=True)
    # отметка выполнено
    pg.check('#list li:nth-child(2) .chk'); 
    assert pg.eval_on_selector('#list li:nth-child(2)', 'e=>e.classList.contains("done")')
    # перезагрузка: город/список/отметки сохраняются
    pg.reload(); pg.wait_for_load_state('networkidle')
    print('после перезагрузки город:', pg.input_value('#city'), '| строк:', len(pg.input_value('#addrs').splitlines()))
    # 2. машина, кольцо, старт — моё местоположение
    pg.check('input[name=mode][value=car]'); pg.check('#roundtrip'); pg.check('input[name=start][value=me]')
    t0 = time.time(); pg.click('#go')
    pg.wait_for_selector('#result:not([hidden]) #list li', timeout=180000)
    pg.wait_for_function('document.querySelector("#summary").innerText.includes("с возвратом")', timeout=60000)
    print('\n[car+round+me] время %.0fс' % (time.time() - t0), pg.inner_text('#summary').replace('\n', ' '))
    print('первая точка:', pg.inner_text('#list li:first-child .a'), '| последняя строка:', pg.inner_text('#list li:last-child .a'))
    # 3. перетаскивание маркера и пересчёт
    pg.locator('#map').scroll_into_view_if_needed(); time.sleep(1)
    box = pg.locator('.pin').nth(2).bounding_box()
    pg.mouse.move(box['x'] + 15, box['y'] + 15); pg.mouse.down(); pg.mouse.move(box['x'] + 60, box['y'] + 40, steps=8); pg.mouse.up()
    print('баннер «пересчитать» виден:', pg.is_visible('#dirty'))
    pg.click('#btnRebuild'); pg.wait_for_selector('#progress[hidden]', state='attached', timeout=90000); time.sleep(3)
    print('после пересчёта:', pg.inner_text('#summary').replace('\n', ' '), '| вручную поставленных:', pg.evaluate("__marshrut.S.seq.filter(p=>p.src=='manual').length"))
    # 4. любой старт
    pg.check('input[name=start][value=any]'); pg.uncheck('#roundtrip')
    pg.click('#go'); pg.wait_for_function('document.querySelector("#summary") && !document.querySelector("#summary").innerText.includes("с возвратом") && document.querySelectorAll("#list li").length>3', timeout=180000)
    time.sleep(1); print('[любой старт, без кольца]', pg.inner_text('#summary').replace('\n', ' '))
    pg.screenshot(path=shots + '/3-any.png', full_page=True)
    # 5. OCR фото
    pg.click('#btnClear'); 
    pg.set_input_files('#photo', os.path.join(root, 'test', 'ocr-sample.png'))
    pg.wait_for_function('document.querySelector("#ocrStatus").innerText.startsWith("✔") || document.querySelector("#ocrStatus").innerText.startsWith("Ошибка") || document.querySelector("#ocrStatus").innerText.startsWith("Текст на фото")', timeout=240000)
    print('\nOCR статус:', pg.inner_text('#ocrStatus')); print('OCR текст:\n' + pg.input_value('#addrs'))
    print('ошибки страницы:', errs)
    b.close()
if srv: srv.shutdown()
