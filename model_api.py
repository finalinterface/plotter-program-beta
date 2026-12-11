"""Desktop transport for user-selected model APIs and a bounded local response cache."""
import json
import re
import sqlite3
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def request_model(args):
    url, kind = args['url'], args['kind']
    target = urlsplit(url)
    local = target.hostname in ('localhost', '127.0.0.1', '::1')
    if (not target.hostname or target.username or target.password or target.query or target.fragment or
            not (target.scheme == 'https' or (target.scheme == 'http' and local))):
        raise ValueError('Укажи HTTPS-адрес API или локальный HTTP-адрес.')
    suffix = {'anthropic':'/messages','openai':'/chat/completions','ollama':'/chat/completions'}[kind]
    if not target.path.endswith(suffix):
        raise ValueError('Проверь адрес API.')
    headers = {'Content-Type':'application/json'}
    secret = args.get('key','')
    if kind == 'anthropic':
        headers.update({'anthropic-version':'2023-06-01', 'x-api-key':secret})
    elif secret:
        headers['Authorization'] = 'Bearer ' + secret
    data = json.dumps(args['payload'], ensure_ascii=False).encode()
    request = Request(url, data=data, headers=headers, method='POST')
    try:
        with build_opener(NoRedirect()).open(request, timeout=100) as response:
            raw = response.read(4_000_001)
            if len(raw) > 4_000_000:
                raise ValueError('Ответ модели слишком большой.')
            return json.loads(raw)
    except HTTPError as exc:
        try:
            detail = json.loads(exc.read(4096)).get('error', {})
            detail = detail.get('message','') if isinstance(detail, dict) else str(detail)
        except (ValueError, AttributeError):
            detail = ''
        if secret:
            detail = detail.replace(secret, '…')
        raise ValueError(f'API вернул HTTP {exc.code}. {detail[:300]}') from None
    except (TimeoutError, URLError):
        raise ValueError('Не удалось связаться с моделью. Проверь адрес и доступность API.') from None


def cached_response(folder, args):
    key = args['hash']
    if not re.fullmatch('[a-f0-9]{64}', key):
        raise ValueError('Некорректный ключ кеша.')
    with sqlite3.connect(folder / 'ai-cache.sqlite3') as db:
        db.execute('CREATE TABLE IF NOT EXISTS responses (key TEXT PRIMARY KEY, created INTEGER, value TEXT)')
        now = int(time.time())
        db.execute('DELETE FROM responses WHERE created < ?', (now - 7*86400,))
        if 'text' in args:
            value = args['text']
            if not isinstance(value, str) or not 0 < len(value) <= 120_000:
                raise ValueError('Некорректный ответ модели.')
            db.execute('INSERT OR REPLACE INTO responses VALUES (?,?,?)', (key,now,value))
            db.execute('DELETE FROM responses WHERE key IN (SELECT key FROM responses ORDER BY created DESC, rowid DESC LIMIT -1 OFFSET 64)')
        row = db.execute('SELECT value FROM responses WHERE key=?', (key,)).fetchone()
        return {'text':row[0] if row else None}
