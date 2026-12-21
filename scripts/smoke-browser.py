"""Run after npm run build. Requires Python Playwright + Chromium. No public rooms are used.
Set CHROMIUM_PATH when the browser isn't installed in Playwright's standard location.
"""
import json, os, re, threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
OUT = Path(os.environ.get('MAXIFY_QA_DIR', ROOT / '.git' / 'maxify-qa'))
OUT.mkdir(parents=True, exist_ok=True)
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args): pass
server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(ROOT/'dist')))
threading.Thread(target=server.serve_forever, daemon=True).start()
url = f'http://127.0.0.1:{server.server_port}/'
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH'), args=['--no-sandbox','--allow-loopback-in-peer-connection','--disable-features=WebRtcHideLocalIpsWithMdns'])
    peers = {}; errors = []
    def wire(route):
        peer_id = parse_qs(urlparse(route.url).query).get('id',[''])[0]
        assert peer_id
        peers[peer_id] = route
        if os.getenv('MAXIFY_TRACE'): print('Peer socket:',peer_id,flush=True)
        def incoming(raw):
            msg = json.loads(raw); target = msg.get('dst')
            if os.getenv('MAXIFY_TRACE'): print('Signal:',msg['type'],bool(target in peers),flush=True)
            if not target: return
            if target in peers:
                peers[target].send(json.dumps({**msg, 'src':peer_id}))
            elif msg['type'] == 'OFFER':
                route.send(json.dumps({'type':'EXPIRE','src':target,'payload':{}}))
        route.on_message(incoming)
        # Each simulated participant gets a fresh, unique peer ID.
        route.send('{"type":"OPEN"}')
    def page(w,h,signal=wire):
        ctx=browser.new_context(viewport={'width':w,'height':h},reduced_motion='reduce')
        # All peers run on loopback. Do not ask any external STUN/TURN services.
        ctx.add_init_script('''const Native = window.RTCPeerConnection;
        window.RTCPeerConnection = class extends Native {
          constructor(configuration = {}, ...args) { super({...configuration, iceServers: [], iceCandidatePoolSize: 0}, ...args);
          for (const event of ['iceconnectionstatechange','icegatheringstatechange','connectionstatechange']) this.addEventListener(event, () => console.debug('RTC',event,this.iceConnectionState,this.iceGatheringState,this.connectionState)); }
        };''')
        ctx.route_web_socket(re.compile('.*'),signal)
        ctx.route(re.compile(r'^https?://(?!127\.0\.0\.1)'), lambda route: route.abort())
        p=ctx.new_page();p.on('pageerror',lambda e: errors.append(str(e)))
        if os.getenv('MAXIFY_TRACE'): p.on('console',lambda m: print('Browser:',m.type,m.text[:190],flush=True))
        return p
    host=page(1366,820);host.goto(url);host.locator('figure img').evaluate('(i) => i.decode()')
    expect(host.get_by_role('heading',name='Ваш сеанс')).to_be_visible()
    host.screenshot(path=str(OUT/'Maxify-desktop.png'),full_page=True)
    mobile=page(390,844); mobile.goto(url)
    expect(mobile.get_by_role('button',name='Открыть новый зал')).to_be_in_viewport()
    mobile.screenshot(path=str(OUT/'Maxify-mobile.png'),full_page=True)
    for width in (320,390,740,768,1024,1440):
        mobile.set_viewport_size({'width':width,'height':830})
        assert mobile.evaluate('document.documentElement.scrollWidth <= innerWidth'), f'overflow: {width}'
    host.get_by_label('Ваше имя').fill('Кира')
    host.get_by_role('button',name='Открыть новый зал').click()
    expect(host.get_by_text('Готов к началу показа')).to_be_visible(timeout=8000)
    code = parse_qs(urlparse(host.url).query)['room'][0]
    assert re.fullmatch(r'[A-Z2-9]{6}',code)
    host.screenshot(path=str(OUT/'Maxify-room.png'),full_page=True)
    # Denying clipboard access still gives the owner a selectable invite URL.
    host.evaluate("Object.defineProperty(navigator, 'clipboard', {configurable:true, value:{writeText:()=>Promise.reject(new Error('denied'))}})")
    host.get_by_title('Скопировать ссылку-приглашение').click()
    expect(host.get_by_label('Скопируйте ссылку для друзей')).to_have_value(host.url)
    host.get_by_role('button',name='Готово',exact=True).click()
    missing=page(800,740);missing.goto(url+'#room=K7MX42')
    expect(missing.get_by_label('Код или ссылка')).to_have_value('K7MX42')
    missing.get_by_role('button',name='Войти в зал').click()
    expect(missing.get_by_role('alert')).to_contain_text('не найден',timeout=7500)
    expect(missing.get_by_role('button',name='Попробовать снова')).to_be_enabled()
    stuck=page(390,844,lambda route: None); stuck.goto(url)
    stuck.get_by_role('button',name='Открыть новый зал').click()
    stuck.get_by_role('button',name='Отменить подключение').click()
    expect(stuck.get_by_role('button',name='Открыть новый зал')).to_be_enabled()
    stuck.get_by_role('button',name='Открыть новый зал').click()
    expect(stuck.get_by_role('status')).to_have_text('Повторная попытка подключения…',timeout=13000)
    expect(stuck.get_by_role('alert')).to_contain_text('вовремя',timeout=14000)
    expect(stuck.get_by_role('button',name='Попробовать снова')).to_be_enabled()
    if os.getenv("MAXIFY_NATIVE_PEERS"):
        guest = page(390,844); guest.goto(url+'?room='+code)
        expect(guest.get_by_label('Код или ссылка')).to_have_value(code)
        guest.get_by_label('Ваше имя').fill('Мира');guest.get_by_role('button',name='Войти в зал').click()
        expect(guest.get_by_text('Готов к началу показа')).to_be_visible(timeout=18000)
        expect(host.get_by_title('Зрителей в зале')).to_contain_text('2')
        guest.get_by_placeholder('Написать в чат…').fill('Проверка связи')
        guest.get_by_placeholder('Написать в чат…').press('Enter')
        expect(host.get_by_text('Проверка связи',exact=True)).to_be_visible(timeout=6000)
        guest.get_by_title('Выйти из зала').click()
        expect(guest.get_by_role('heading',name='Ваш сеанс')).to_be_visible()
        expect(host.get_by_title('Зрителей в зале')).to_contain_text('1')
        print("PASS: two distinct browser clients joined, chatted and left over an actual RTC data channel.")
    assert not errors, errors
    print('PASS: responsive widths, desktop/mobile, host, invite, clipboard fallback, missing room, cancel, retry and offline deadline. No public signaling.')
    browser.close()
server.shutdown()
