# Живой сайт: карта Яндекса, геокодинг, маршрут, ошибки консоли. Ключ не печатаем.
import time, re, os
from playwright.sync_api import sync_playwright
URL='https://avtomaster24bot-lab.github.io/marshrut/'
KEY=os.environ.get('YANDEX_MAPS_API_KEY','')
ADDR='ул. Толе би 59\nпр. Абая 150\nмкр Самал-2, 58\nул. Жандосова 55\nпр. Достык 240\nмкр Аксай-4, 10'
def scrub(s):
    s=str(s)
    if KEY: s=s.replace(KEY,'[REDACTED]')
    s=re.sub(r'(?i)(apikey=)[^&\s\"\']+','\\1[REDACTED]',s)
    return s
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',headless=True,args=['--no-sandbox'])
    ctx=b.new_context(viewport={'width':390,'height':800},locale='ru-RU')
    pg=ctx.new_page(); logs=[]; yandex_http=[]
    pg.on('pageerror',lambda e: logs.append('pageerror '+scrub(e)))
    pg.on('console',lambda m: logs.append(m.type+': '+scrub(m.text)[:240]) if m.type in ('error','warning') else None)
    pg.on('response',lambda r: yandex_http.append((r.status, scrub(r.url)[:140])) if ('geocode-maps.yandex' in r.url or 'api-maps.yandex.ru/2.1/?' in r.url or 'geocode' in r.url and 'yandex' in r.url) else None)
    pg.goto(URL); pg.wait_for_load_state('networkidle'); time.sleep(8)
    st=pg.inner_text('#engineStatus') if pg.is_visible('#engineStatus') else '(нет)'
    print('статус движка:', st)
    print('ymaps загружен:', pg.evaluate('!!(window.ymaps && window.ymaps.ready)'))
    print('ключ в config (длина):', pg.evaluate("(window.MARSHRUT_CONFIG&&window.MARSHRUT_CONFIG.yandexApiKey||'').length"))
    pg.fill('#city','Алматы'); pg.fill('#addrs',ADDR); pg.check('input[name=mode][value=car]')
    t0=time.time(); pg.click('#go')
    try:
        pg.wait_for_selector('#result:not([hidden]) #list li',timeout=180000)
        print('маршрут построен за %.0fс'% (time.time()-t0))
        print('итог:', pg.inner_text('#summary').replace('\n',' '))
        print('карта:', pg.evaluate('__marshrut.S.view && __marshrut.S.view.engine'))
        srcs=pg.evaluate("__marshrut.S.seq.map(p=>({raw:p.raw,src:p.src,exact:p.exact,name:(p.name||'').slice(0,70)}))")
        for s in srcs: print(' ',s['raw'],'src=',s['src'],'exact=',s['exact'],s['name'])
        print('геокодер yandexError:', pg.evaluate('__marshrut.geocoder.yandexError||""'))
        print('статы:', pg.evaluate('JSON.stringify(__marshrut.geocoder.stats)'))
        print('ymaps placemarks:', pg.eval_on_selector_all('ymaps[class*=placemark], .pin','e=>e.length'))
        print('notes:', pg.inner_text('#notes')[:400] if pg.is_visible('#notes') else '')
        time.sleep(3)
        pg.locator('#map').scroll_into_view_if_needed(); time.sleep(2)
        pg.screenshot(path='/workspace/marshrut/test/shots/live-yandex.png')
    except Exception as e:
        print('FAIL build:', type(e).__name__, scrub(e))
        print('error box:', pg.inner_text('#error') if pg.is_visible('#error') else '')
        pg.screenshot(path='/workspace/marshrut/test/shots/live-yandex-fail.png')
    print('yandex HTTP:')
    for stt,u in yandex_http[:20]: print(' ',stt,u)
    print('консоль:')
    for L in logs[:25]: print(' ',L)
    b.close()
