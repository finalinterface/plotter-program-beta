"""Extract ordered paragraph text and embedded SVG illustrations from DOCX."""
from io import BytesIO
from zipfile import ZipFile
import base64
import posixpath
import xml.etree.ElementTree as ET

def load_docx(payload):
    z = ZipFile(BytesIO(base64.b64decode(payload, validate=True)))
    if sum((i.file_size for i in z.infolist())) > 40000000:
        raise ValueError('Слишком большой DOCX.')
    ns = {'w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'}
    rels = {e.get('Id'): e.get('Target', '') for e in ET.fromstring(z.read('word/_rels/document.xml.rels'))} if 'word/_rels/document.xml.rels' in z.namelist() else {}
    doc = ET.fromstring(z.read('word/document.xml'))
    result = []

    def local(n):
        return n.tag.rsplit('}', 1)[-1]

    def para(n):
        buf = []

        def flush():
            if buf:
                result.append({'type': 'text', 'text': ''.join(buf)})
                buf.clear()

        def walk(e):
            t = local(e)
            if t == 't':
                buf.append(e.text or '')
            elif t == 'tab':
                buf.append('    ')
            elif t in ('br', 'cr'):
                buf.append('\n')
            elif t == 'drawing':
                refs = [x for x in e.iter() if local(x) in ('svgBlip', 'blip', 'imagedata')]
                for ref in sorted(refs, key=lambda x: local(x) != 'svgBlip'):
                    target = rels.get(ref.get('{' + ns['r'] + '}embed'), '')
                    path = posixpath.normpath(posixpath.join('word', target))
                    if target.lower().endswith('.svg'):
                        flush()
                        result.append({'type': 'svg', 'svg': z.read(path).decode('utf-8-sig')})
                        break
                    if target.lower().endswith(('.png', '.jpg', '.jpeg')):
                        flush()
                        result.append({'type': 'raster', 'mime': 'image/png' if target.lower().endswith('.png') else 'image/jpeg', 'data': base64.b64encode(z.read(path)).decode('ascii')})
                        break
                else:
                    raise ValueError('В DOCX есть неподдерживаемый рисунок Office. Экспортируй его как SVG или штриховой PNG.')
            elif t in ('pict', 'oMath', 'oMathPara', 'object'):
                raise ValueError('В документе есть объект Office. Перенеси его в SVG или в текст.')
            else:
                for child in e:
                    walk(child)
        before = len(result)
        walk(n)
        flush()
        if before == len(result):
            result.append({'type': 'text', 'text': ''})
    for el in doc.find('w:body', ns):
        if local(el) == 'p':
            para(el)
        elif local(el) not in ('sectPr', 'bookmarkStart', 'bookmarkEnd'):
            raise ValueError('Для таблиц и сложной вёрстки используй векторный документ JSON.')
    return result
