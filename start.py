import base64
import struct
import hashlib
import json
import os
import re
import secrets
import sys
import threading
import tempfile
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from machine import Machine
ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get('NERVANA_DATA_DIR', ROOT / 'projects'))
DATA.mkdir(exist_ok=True, parents=True)
TOKEN = secrets.token_urlsafe(32)
M = Machine()
LOCK = threading.Lock()

def read(path, default):
    return json.loads(path.read_text('utf-8')) if path.exists() else default

def save(path, data):
    fd, tmp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)

def project_path(key):
    if not re.fullmatch('[a-f0-9-]{36}', key):
        raise ValueError('Неверный номер проекта.')
    return DATA / (key + '.json')

def handwriting_path(key):
    if not isinstance(key, str) or not key.strip():
        raise ValueError('Неверный номер почерка.')
    return DATA / 'handwriting' / (hashlib.sha256(key.encode()).hexdigest() + '.json')

def save_handwriting(profile, rev, font_data=None):
    info = dict(profile)
    encoded = info.pop('ttf', None)
    if encoded or font_data:
        raw = base64.b64decode(encoded or font_data, validate=True)
        if raw[:4] not in (b'\0\1\0\0',b'OTTO'):
            raise ValueError('Ожидается шрифт TTF или OTF.')
        folder = DATA / 'handwriting'
        filename = hashlib.sha256(raw).hexdigest()+('.otf' if raw[:4]==b'OTTO' else '.ttf')
        if not (folder / filename).exists():
            fd, tmp = tempfile.mkstemp(dir=folder)
            try:
                with os.fdopen(fd, 'wb') as stream:
                    stream.write(raw)
                os.replace(tmp, folder / filename)
            finally:
                Path(tmp).unlink(missing_ok=True)
        info['sourceFile' if encoded else 'strokeFile'] = filename
    save(handwriting_path(info['id']), {'profile': info, 'rev':rev})

def initialize_handwriting():
    folder = DATA / 'handwriting'
    folder.mkdir(exist_ok=True)
    marker = folder / 'catalog.json'
    version = read(marker, {}).get('version', 0)
    if version >= 3:
        return folder
    if version < 2:
        seed_handwriting(folder)
    font = (ROOT / 'ui' / 'LiberationMono-Regular.ttf').read_bytes()
    default = {'id':'ttf-'+hashlib.sha256(font).hexdigest(), 'name':'По умолчанию',
               'ttf':base64.b64encode(font).decode(), 'stretch':1, 'slant':0, 'letters':{},
               'glyphs':{k:{} for k in ('book','marks','textMarks','variants','pairs','capDigits')}}
    if not handwriting_path(default['id']).exists():
        save_handwriting(default, 0)
    save(marker, {'version':3})
    return folder

def seed_handwriting(folder):
    raw = (ROOT / 'ui' / 'Notebook.ttf').read_bytes()
    tables = struct.iter_unpack('>4sIII', raw[12:12+16*int.from_bytes(raw[4:6],'big')])
    off, size = next((o,n) for tag,_,o,n in tables if tag == b'Pltr')
    seed = json.loads(raw[off:off+size])['profile']
    legacy = read(DATA / 'workspace-prefs.json', {}).get('profiles', [])
    records = [{'profile':p, 'rev':p.get('rev',0)} for p in [seed,*legacy]]
    records.extend(read(path,{}) for path in folder.glob('*.nvh'))
    for doc in records:
        p = doc['profile']
        save_handwriting({**p,'glyphs':p.get('glyphs',seed['glyphs'])}, doc.get('rev',0),
                         base64.b64encode(raw).decode() if p==seed else None)
    user_font = (ROOT / 'ui' / 'MoyPocherk-Tetrad.ttf').read_bytes()
    save_handwriting({'id':'ttf-'+hashlib.sha256(user_font).hexdigest(),'name':'Moy Pocherk Tetrad',
                      'ttf':base64.b64encode(user_font).decode(),'stretch':1,'slant':0,
                      'letters':{},'glyphs':{k:{} for k in ('book','marks','textMarks','variants','pairs','capDigits')}},0)

class Handler(BaseHTTPRequestHandler):

    def log_message(self, *unused):
        pass

    def reply(self, value, code=200, mime='application/json'):
        body = value if isinstance(value, bytes) else json.dumps(value, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('X-Frame-Options', 'DENY')
        self.end_headers()
        self.wfile.write(body)

    def allowed(self):
        return self.headers.get('Host') == f'127.0.0.1:{self.server.server_port}'

    def do_GET(self):
        if not self.allowed():
            return self.reply({}, 403)
        name = urlsplit(self.path).path.lstrip('/') or 'index.html'
        path = ROOT / 'ui' / name
        import mimetypes
        directory = (ROOT / 'ui').resolve()
        path = path.resolve()
        if not path.is_relative_to(directory) or not path.is_file():
            return self.reply({}, 404)
        public = {'.js','.mjs','.css','.html','.ttf','.svg','.wasm','.pfb','.bcmap'}
        if path.suffix not in public:
            return self.reply({}, 404)
        mime = {'.js':'text/javascript','.mjs':'text/javascript','.wasm':'application/wasm'}.get(path.suffix)
        self.reply(path.read_bytes(), mime=mime or mimetypes.guess_type(name)[0] or 'application/octet-stream')

    def do_POST(self):
        if not self.allowed() or self.headers.get('X-Session') != TOKEN:
            return self.reply({}, 403)
        try:
            n = int(self.headers.get('Content-Length', 0))
            if not 0 < n <= 64000000:
                raise ValueError('Слишком большой запрос.')
            args = json.loads(self.rfile.read(n))
            route = self.path
            if route == '/ai-chat':
                from model_api import request_model
                result = request_model(args)
            elif route == '/ai-cache':
                from model_api import cached_response
                result = cached_response(DATA, args)
            elif route == '/ocr':
                from local_ocr import recognize
                result = recognize(args['data'])
            elif route == '/docx':
                from docx_import import load_docx
                result = load_docx(args['data'])
            elif route == '/zip':
                import io, zipfile
                files = args['files']
                if not isinstance(files, list) or len(files) > 500:
                    raise ValueError('Слишком много страниц.')
                buf = io.BytesIO()
                with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
                    for f in files:
                        n = f['page']
                        if not isinstance(n, int) or n < 1:
                            raise ValueError('Неверная страница.')
                        z.writestr(f'page-{n:03}.gcode', f['data'])
                result = {'data': base64.b64encode(buf.getvalue()).decode('ascii')}
            elif route == '/state':
                result = M.state()
            elif route == '/job-preview':
                with M.lock:
                    if args.get('jobid') != M.jobid:
                        raise ValueError('Очередь печати изменилась.')
                    pages = list(M.pages)
                thumbs = []
                for page in pages:
                    ink = []
                    for stroke in page[::max(1, (len(page) + 549) // 550)]:
                        step = max(1, (len(stroke) + 15) // 16)
                        points = [*stroke[:-1:step], stroke[-1]]
                        ink.append('M' + 'L'.join(f'{x:.2f} {300-y:.2f}' for x, y in points))
                    thumbs.append({'view':'0 0 210 300', 'ink':''.join(ink)})
                result = {'thumbs':thumbs}
            elif route == '/ports':
                try:
                    from serial.tools.list_ports import comports
                    result = [{'path': p.device, 'label': p.description} for p in comports()]
                except ImportError:
                    result = []
            elif route == '/control':
                M.run(args['action'], args)
                result = M.state()
                if args['action'] == 'connect' and args.get('kind') in ('usb', 'wifi', 'demo'):
                    with LOCK:
                        prefs = read(DATA / 'device.json', {'addresses': {}})
                        prefs['kind'] = args['kind']
                        prefs['addresses'][args['kind']] = str(args.get('address', ''))[:200]
                        save(DATA / 'device.json', prefs)
            elif route == '/deviceprefs':
                with LOCK:
                    result = read(DATA / 'device.json', {'addresses': {}})
            else:
                with LOCK:
                    if route == '/preferences':
                        result = read(DATA / 'workspace-prefs.json', {})
                        result.pop('profiles', None)
                    elif route == '/profiles':
                        result = []
                        for path in sorted(initialize_handwriting().glob('*.json')):
                            if path.name == 'catalog.json':
                                continue
                            doc = read(path, None)
                            p = doc['profile']
                            filename = p.pop('sourceFile', None)
                            p.pop('strokeFile', None)
                            if filename:
                                p['ttf'] = base64.b64encode((path.parent / filename).read_bytes()).decode()
                            result.append({**p,'rev':doc.get('rev',0)})
                    elif route == '/delete-profile':
                        path = handwriting_path(args['id'])
                        previous = read(path, None)
                        if not previous or previous['rev'] != args['expectedRev']:
                            return self.reply({'error':'Список почерков изменился. Открой его заново.'}, 409)
                        path.unlink()
                        result = {}
                    elif route == '/save-profile':
                        initialize_handwriting()
                        profile = args['profile']
                        path = handwriting_path(profile['id'])
                        previous = read(path, None)
                        rev = previous.get('rev', 0) if previous else None
                        if rev != args['expectedRev']:
                            return self.reply({'error': 'Почерк изменился в другом окне. Обнови страницу перед сохранением.'}, 409)
                        revision = (rev or 0) + 1
                        save_handwriting(profile, revision, args.get('fontData'))
                        result = {'profile': {**profile, 'rev': revision}}
                    elif route == '/preference':
                        if args.get('key') not in ('theme','width','order','models','recent'):
                            raise ValueError('Неизвестная настройка.')
                        prefs = read(DATA / 'workspace-prefs.json', {})
                        prefs[args['key']] = args['value']
                        save(DATA / 'workspace-prefs.json', prefs)
                        result = {}
                    elif route == '/list':
                        result = {'projects': [], 'defaults': read(DATA / 'defaults.json', {})}
                        for p in DATA.glob('????????-????-????-????-????????????.json'):
                            a = read(p, {})
                            result['projects'].append({k: a.get(k) for k in ('id','name','date','preview')})
                        result['projects'].sort(key=lambda x: x['date'], reverse=True)
                    elif route == '/open':
                        result = read(project_path(args['id']), None)
                    elif route == '/save':
                        p = project_path(args['id'])
                        old = read(p, {})
                        if args.get('rev', 0) != old.get('rev', 0):
                            return self.reply({'error': 'Проект изменён в другом окне. Открой актуальную версию проекта.'}, 409)
                        args['rev'] = args.get('rev', 0) + 1
                        save(p, args)
                        save(DATA / 'defaults.json', args['settings'])
                        result = {'rev': args['rev']}
                    else:
                        return self.reply({}, 404)
            self.reply(result)
        except Exception as e:
            self.reply({'error': str(e)}, 400)
if __name__ == '__main__':
    instance = open(DATA / 'session.lock', 'a+b')
    try:
        if os.name == 'nt':
            import msvcrt
            instance.seek(0)
            msvcrt.locking(instance.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(instance, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        existing = read(DATA / 'active-window.json', {})
        port, key = existing.get('port'), existing.get('key', '')
        if isinstance(port,int) and 1 <= port <= 65535 and re.fullmatch(r'[A-Za-z0-9_-]{43}', key):
            url = f'http://127.0.0.1:{port}/#{key}'
            print(url, flush=True)
            if '--test' not in sys.argv:
                webbrowser.open(url)
            sys.exit(0)
        sys.exit('Программа уже запущена. Открой полный адрес из первого окна Терминала.')
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    url = f'http://127.0.0.1:{server.server_port}/#{TOKEN}'
    save(DATA / 'active-window.json', {'port': server.server_port, 'key': TOKEN})
    print(url, flush=True)
    if '--test' not in sys.argv:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if M.phase in ('busy', 'printing', 'pausing'):
            M.run('stop', {})
        server.server_close()
        (DATA / 'active-window.json').unlink(missing_ok=True)
