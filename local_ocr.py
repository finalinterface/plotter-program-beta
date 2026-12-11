"""Offline OCR adapters. No document paths or text are sent outside the device."""
import base64
import json
import csv
import io
import shutil
from pathlib import Path
import struct
import subprocess
import sys
import tempfile

NATIVE = Path(__file__).resolve().parent / 'native'

def recognize(encoded):
    data = base64.b64decode(encoded, validate=True)
    if len(data) > 16000000 or data[:8] != b'\x89PNG\r\n\x1a\n':
        raise ValueError('Ожидается изображение страницы PNG.')
    w, h = struct.unpack('>II', data[16:24])
    if not (0 < w <= 3000 and 0 < h <= 3000):
        raise ValueError('Неверные размеры страницы.')
    with tempfile.TemporaryDirectory() as work:
        image = Path(work) / 'page.png'
        image.write_bytes(data)
        cmd = None
        if sys.platform == 'darwin':
            cmd = ['/usr/bin/osascript','-l','JavaScript',str(NATIVE / 'ocr-macos.js'),str(image)]
        elif sys.platform == 'win32':
            cmd = ['powershell.exe','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
                   '-File',str(NATIVE / 'ocr-windows.ps1'),str(image)]
        if cmd:
            try:
                result = subprocess.run(cmd, capture_output=True, timeout=90, check=True)
                words = json.loads(result.stdout.decode('utf-8-sig'))
                if isinstance(words, list) and words:
                    return words
            except (OSError, ValueError, subprocess.SubprocessError):
                pass
        binary = shutil.which('tesseract')
        if not binary:
            raise ValueError('Системное OCR недоступно. Для запасного распознавания установи Tesseract с языками rus и eng.')
        langs = subprocess.run([binary,'--list-langs'],capture_output=True,timeout=10,check=True)
        supported = langs.stdout.decode('utf-8',errors='replace').splitlines()
        use = [lang for lang in ('rus','eng') if lang in supported]
        if not use:
            raise ValueError('В Tesseract отсутствуют языки rus и eng.')
        out = subprocess.run([binary,str(image),'stdout','-l','+'.join(use),'tsv'],
                             capture_output=True,timeout=90,check=True)
        words = []
        for row in csv.DictReader(io.StringIO(out.stdout.decode('utf-8-sig')), delimiter='\t'):
            if row['level']=='5' and row['text'].strip():
                words.append({'text':row['text'], 'x':int(row['left'])/w, 'y':int(row['top'])/h,
                              'w':int(row['width'])/w, 'h':int(row['height'])/h})
        return words
