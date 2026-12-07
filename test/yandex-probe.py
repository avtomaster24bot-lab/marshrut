import os, threading, http.server, functools, time
from playwright.sync_api import sync_playwright
root=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self,*a): pass
srv=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Q,directory=root)); threading.Thread(target=srv.serve_forever,daemon=True).start()
URL='http://127.0.0.1:%d/index.html'%srv.server_address[1]
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',headless=True,args=['--no-sandbox'])
    ctx=b.new_context(viewport={'width':390,'height':800},locale='ru-RU')
    ctx.add_init_script("localStorage.setItem('marshrut:yakey','FAKE-KEY-0000')")
    pg=ctx.new_page(); logs=[]
    pg.on('console',lambda m:logs.append(m.type+': '+m.text[:200])); pg.on('pageerror',lambda e:logs.append('pageerror '+str(e)[:200]))
    pg.on('response',lambda r: logs.append('%s %s'%(r.status,r.url[:110])) if 'yandex' in r.url and ('geocode' in r.url or '2.1/?' in r.url) else None)
    pg.goto(URL); time.sleep(6)
    print(pg.inner_text('#engineStatus'))
    pg.click('#btnSample'); pg.click('#go'); 
    try: pg.wait_for_selector('#result:not([hidden]) #list li',timeout=200000)
    except Exception as e: print('no result', pg.inner_text('#error'))
    time.sleep(3)
    print(pg.inner_text('#summary').replace('\n',' '))
    print('engine:',pg.evaluate("__marshrut.S.view&&__marshrut.S.view.engine"), 'notes:', pg.inner_text('#notes')[:300])
    print('yandex pins:',pg.eval_on_selector_all('ymaps[class*=placemark]','e=>e.length'))
    pg.screenshot(path=root+'/test/shots/yandex-probe.png')
    print('\n'.join(logs[:30]))
    b.close()
