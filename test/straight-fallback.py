# Если OSRM-маршрутизация недоступна: показываем прямые и честно говорим об этом; потом «Перерисовать» достраивает по улицам
import os, threading, http.server, functools
from playwright.sync_api import sync_playwright
root=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self,*a): pass
srv=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Q,directory=root)); threading.Thread(target=srv.serve_forever,daemon=True).start()
URL='http://127.0.0.1:%d/index.html'%srv.server_address[1]
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',headless=True,args=['--no-sandbox'])
    ctx=b.new_context(viewport={'width':390,'height':900},locale='ru-RU')
    ctx.route('**/config.js', lambda r: r.fulfill(status=200, content_type='application/javascript', body='window.MARSHRUT_CONFIG={yandexApiKey:""};'))
    state={'block':True}
    def osrm(r):
        if state['block'] and '/route/v1/' in r.request.url: r.abort()
        else: r.continue_()
    ctx.route('**/*', lambda r: osrm(r) if ('osrm' in r.request.url or 'routing.openstreetmap' in r.request.url) else r.fallback())
    pg=ctx.new_page(); pg.goto(URL); pg.click('#btnSample'); pg.click('#go'); pg.wait_for_selector('#list li',timeout=150000); pg.wait_for_timeout(2500)
    S=lambda e: pg.evaluate('(()=>{const S=__marshrut.S;return '+e+'})()')
    print('straight =',S('S.route.straight'),'| заметка:',pg.inner_text('#notes')[:160].replace('\n',' '),'| кнопка перерисовки видна:',pg.is_visible('#btnReroute'))
    state['block']=False; pg.click('#btnReroute'); pg.wait_for_function('!__marshrut.S.route.straight && !__marshrut.S.routeStale',timeout=60000)
    print('после «Перерисовать»: straight =',S('S.route.straight'),'узлов линии',S('S.route.coords.length'))
    b.close()
