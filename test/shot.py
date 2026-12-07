import sys, os, time, threading, http.server, functools
from playwright.sync_api import sync_playwright
root=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
h=functools.partial(http.server.SimpleHTTPRequestHandler,directory=root)
class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self,*a): pass
srv=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Q,directory=root)); threading.Thread(target=srv.serve_forever,daemon=True).start()
URL='http://127.0.0.1:%d/index.html'%srv.server_address[1]
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',headless=True,args=['--no-sandbox'])
    pg=b.new_context(viewport={'width':390,'height':800},device_scale_factor=2,locale='ru-RU').new_page()
    reqs=[]
    pg.on('requestfailed',lambda r:reqs.append(r.url[:80]))
    pg.goto(URL); pg.click('#btnSample'); pg.click('#go')
    pg.wait_for_selector('#result:not([hidden]) #list li',timeout=180000); time.sleep(4)
    pg.screenshot(path=root+'/test/shots/map-view.png')
    print('failed requests:',reqs[:5])
    # drag test
    pg.locator('#map').scroll_into_view_if_needed(); time.sleep(1)
    pin=pg.locator('.pin').nth(3); bb=pin.bounding_box(); print(bb)
    pg.mouse.move(bb['x']+15,bb['y']+15); pg.mouse.down(); pg.mouse.move(bb['x']+70,bb['y']+50,steps=10); pg.mouse.up(); time.sleep(.5)
    print('dirty visible:',pg.is_visible('#dirty'))
    pg.click('#btnRebuild'); pg.wait_for_selector('#progress[hidden]',state='attached',timeout=60000); time.sleep(8)
    print(pg.inner_text('#summary').replace('\n',' '), '| src manual:', pg.evaluate("__marshrut.S.seq.filter(p=>p.src=='manual').length"))
    pg.locator('#map').scroll_into_view_if_needed(); time.sleep(3); pg.screenshot(path=root+'/test/shots/map-after-drag.png')
    pg.locator('#list').scroll_into_view_if_needed(); pg.screenshot(path=root+'/test/shots/list.png')
    b.close()
