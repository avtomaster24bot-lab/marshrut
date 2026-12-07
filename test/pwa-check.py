# Проверка PWA на живом сайте: манифест, service worker, installability (CDP), кнопка установки, ошибки консоли
import sys, time, json
from playwright.sync_api import sync_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else 'https://avtomaster24bot-lab.github.io/marshrut/'
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', headless=True, args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 800}, locale='ru-RU')
    pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.on('requestfailed', lambda r: errs.append('requestfailed ' + r.url))
    pg.goto(URL); pg.wait_for_load_state('networkidle'); time.sleep(3)
    m = pg.evaluate("fetch(document.querySelector('link[rel=manifest]').href).then(r=>r.json())")
    print('manifest:', m['name'], m['display'], m['theme_color'], [(i['sizes'], i['purpose']) for i in m['icons']], 'start_url', m['start_url'])
    print('SW зарегистрирован:', pg.evaluate("navigator.serviceWorker.getRegistration().then(r=>!!r&&!!(r.active||r.waiting||r.installing))"))
    pg.evaluate("navigator.serviceWorker.ready"); time.sleep(1)
    print('кэш оболочки:', pg.evaluate("caches.keys().then(async k=>{const c=await caches.open(k[0]);return k[0]+': '+(await c.keys()).length+' файлов'})"))
    cdp = ctx.new_cdp_session(pg)
    cdp.send('Page.enable')
    r = cdp.send('Page.getInstallabilityErrors'); print('ошибки installability:', r.get('installabilityErrors'))
    print('кнопка установки видна:', pg.is_visible('#btnInstall'), '| текст:', pg.inner_text('#btnInstall'))
    pg.click('#btnInstall'); time.sleep(.5)
    print('подсказка:', pg.inner_text('#installHelp') if pg.is_visible('#installHelp') else '(не показана)')
    # офлайн-загрузка оболочки
    ctx.set_offline(True); pg.reload(); time.sleep(1.5)
    print('офлайн: заголовок', repr(pg.title()), '| форма видна:', pg.is_visible('#go'))
    ctx.set_offline(False)
    # эмуляция beforeinstallprompt
    pg.goto(URL); time.sleep(1)
    pg.evaluate("window.__called=0; const e=new Event('beforeinstallprompt'); e.prompt=()=>{window.__called++}; e.userChoice=Promise.resolve({outcome:'accepted'}); window.dispatchEvent(e)")
    pg.click('#btnInstall'); time.sleep(.5)
    print('beforeinstallprompt.prompt() вызван:', pg.evaluate("window.__called"), '| карточка скрыта после accept:', not pg.is_visible('#installCard'))
    pg.screenshot(path='/workspace/marshrut/test/shots/pwa-top.png')
    print('ошибки консоли:', errs)
    b.close()
