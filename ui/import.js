'use strict';

// Rebuild only local vector geometry. Never insert imported markup into the live document.
function svgFigure(source) {
  const xml = new DOMParser().parseFromString(source, 'image/svg+xml'),
    original = xml.documentElement;
  if (original.localName !== 'svg' || xml.querySelector('parsererror')) throw Error('Не удалось прочитать SVG.');
  const host = svg('svg', {
    width: 500,
    height: 500
  });
  host.style.cssText = 'position:fixed;left:-2000px;top:0;visibility:hidden;pointer-events:none';
  const viewport = original.getAttribute('viewBox');
  if (viewport) host.setAttribute('viewBox', viewport);
  document.body.append(host);
  const paths = [],
    curves = [],
    attrs = {
      path: ['d'],
      polyline: ['points'],
      polygon: ['points'],
      line: ['x1', 'y1', 'x2', 'y2'],
      rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
      circle: ['cx', 'cy', 'r'],
      ellipse: ['cx', 'cy', 'rx', 'ry']
    };
  let nodeCount = 0,
    pointCount = 0;
  function item(tag, src, parent) {
    if (++nodeCount > 20000) throw Error('Слишком много элементов в SVG.');
    const n = svg(tag);
    for (const k of ['transform', ...(attrs[tag] || [])]) if (src.hasAttribute(k)) n.setAttribute(k, src.getAttribute(k));
    parent.append(n);
    return n;
  }
  function walk(src, parent) {
    const t = src.localName;
    if (['title', 'desc', 'metadata', 'defs', 'namedview'].includes(t)) return;
    if (src.getAttribute('display') === 'none' || src.getAttribute('visibility') === 'hidden') return;
    if (['clip-path', 'mask', 'filter', 'marker-start', 'marker-end', 'marker-mid'].some(k => src.hasAttribute(k)) || /(display\s*:|visibility\s*:|url\s*\(|transform\s*:)/i.test(src.getAttribute('style') || '')) throw Error('В SVG есть оформление, которое меняет траектории. Сохрани видимые линии как простые пути.');
    if (t === 'g' || src === original) {
      const group = item('g', src, parent);
      for (const child of src.children) walk(child, group);
      return;
    }
    if (!Object.hasOwn(attrs, t)) throw Error('Элемент SVG «' + t + '» нужно преобразовать в линии или пути.');
    const n = item(t, src, parent);
    if (t === 'path') {
      const d = (n.getAttribute('d') || '').trim(),
        parts = d.match(/[Mm][^Mm]*/g);
      if (!parts || !/^m/i.test(d)) throw Error('Пустой или неверный путь SVG.');
      let end = {
        x: 0,
        y: 0
      };
      for (let part of parts) {
        if (part[0] === 'm') {
          const pair = /^m\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*,?\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)/i.exec(part);
          if (!pair) throw Error('Неверная координата пути SVG.');
          const rest = part.slice(pair[0].length).trim().replace(/^,\s*/, '');
          part = 'M' + (end.x + Number(pair[1])) + ' ' + (end.y + Number(pair[2])) + (/^[\d.+-]/.test(rest) ? ' l' : ' ') + rest;
        }
        const sub = item('path', src, parent);
        sub.setAttribute('d', part);
        const len = sub.getTotalLength();
        end = sub.getPointAtLength(len);
        if (len > 0) curves.push(sub);
      }
      n.remove();
    } else curves.push(n);
  }
  try {
    walk(original, host);
    const inv = host.getScreenCTM().inverse();
    const parts = curves.map(n => {
      const m = inv.multiply(n.getScreenCTM()),
        len = n.getTotalLength(),
        b = n.getBBox();
      const corners = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]].map(([x, y]) => new DOMPoint(x, y).matrixTransform(m));
      return {
        n,
        m,
        len,
        corners
      };
    });
    const range = bounds(parts.map(p => p.corners.map(q => [q.x, q.y]))),
      extent = range.w || range.h;
    if (!(extent > 0)) throw Error('В SVG нет линий.');
    for (const {
      n,
      m,
      len
    } of parts) {
      let pts = [];
      if (n.localName === 'polyline' || n.localName === 'polygon') {
        pts = Array.from(n.points);
        if (n.localName === 'polygon' && pts.length) pts.push(pts[0]);
      } else if (n.localName === 'line') pts = [n.getPointAtLength(0), n.getPointAtLength(len)];else {
        const scale = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
        const segments = Math.max(2, Math.ceil(len * scale / extent * 720));
        if (segments > 180000 - pointCount) throw Error('Чертёж слишком подробный.');
        for (let i = 0; i <= segments; i++) pts.push(n.getPointAtLength(len * i / segments));
      }
      pointCount += pts.length;
      if (pointCount > 180000) throw Error('Чертёж слишком подробный.');
      if (pts.length >= 2) paths.push(pts.map(pt => {
        const p = pt.matrixTransform(m);
        return [p.x, p.y];
      }));
    }
    return checkFigure({
      width: 18,
      paths
    });
  } finally {
    host.remove();
  }
}
function validateSettings(raw) {
  const s = {
    ...BASE
  };
  for (const k of Object.keys(BASE)) if (raw && Object.hasOwn(raw, k)) s[k] = raw[k];
  if (!['bl', 'tr'].includes(s.anchor) || ![...Object.keys(bodyHeight),'custom'].includes(s.size) || !Number.isFinite(s.customSize) || s.customSize<1 || s.customSize>12 || ![3000, 4000, 8000, 13000].includes(s.speed) || typeof s.yo !== 'boolean') throw Error('Неверные настройки проекта.');
  for (const k of ['w', 'h', 'ml', 'mr', 'mt', 'mb', 'top','right','bottom','left']) if (!Number.isFinite(s[k]) || s[k] < 0 || s[k] > 60) throw Error('Проверь размеры и поля проекта.');
  if (!['grid','dots','plain'].includes(s.paper) || typeof s.shared!=='boolean') throw Error('Неверные настройки листа.');
  s.fontId = typeof raw?.fontId==='string' ? raw.fontId : 'original';
  placement(s);
  return s;
}
function file64(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result.split(',')[1]);
    fr.onerror = () => reject(Error('Не удалось прочитать файл.'));
    fr.readAsDataURL(file);
  });
}
