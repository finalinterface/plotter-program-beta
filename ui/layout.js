'use strict';

const bodyHeight = {classic: 3.5, medium: 3.4, small: 2.1, minimum: 2};
const gridUp = mm => Math.ceil(mm / 5 - 1e-9) * 5;
const CELL = 5,
  BED = [210, 300],
  BASE = {
    w: 36,
    h: 54,
    anchor: 'bl',
    paper: 'grid',
    shared: false,
    left: 0,
    bottom: 0,
    right: 0,
    top: 0,
    ml: 1,
    mr: 1,
    mt: 1,
    mb: 1,
    speed: 4000,
    size: 'classic',
    customSize: 3.5,
    yo: false
  };
function flatten(points, k) {
  const out = [points[0].map(v => v * k)],
    mid = (a, b) => a.map((v, i) => (v + b[i]) / 2);
  function dist(p, a, b) {
    const x = b[0] - a[0],
      y = b[1] - a[1],
      t = Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / (x * x + y * y || 1)));
    return Math.hypot(p[0] - a[0] - x * t, p[1] - a[1] - y * t);
  }
  function seg(a, b, c, d) {
    if (Math.max(dist(b, a, d), dist(c, a, d)) * k < .033) {
      const q = d.map(v => v * k);
      if (Math.hypot(q[0] - out.at(-1)[0], q[1] - out.at(-1)[1]) > .0001) out.push(q);
      return;
    }
    const ab = mid(a, b),
      bc = mid(b, c),
      cd = mid(c, d),
      e = mid(ab, bc),
      f = mid(bc, cd),
      m = mid(e, f);
    seg(a, ab, e, m);
    seg(m, f, cd, d);
  }
  for (let i = 1; i < points.length; i += 3) seg(points[i - 1], points[i], points[i + 1], points[i + 2]);
  return out;
}
function bounds(paths) {
  let l = Infinity,
    t = Infinity,
    r = -Infinity,
    b = -Infinity;
  for (const path of paths) for (const [x, y] of path) {
    l = Math.min(x, l);
    t = Math.min(t, y);
    r = Math.max(r, x);
    b = Math.max(b, y);
  }
  return {
    l,
    t,
    r,
    b,
    w: r - l,
    h: b - t
  };
}
const shift = (paths, x, y, k = 1) => paths.map(p => p.map(([a, b]) => [x + k * a, y + k * b]));
function placement(s) {
  let w = s.w * 5,
    h = s.h * 5,
    x = s.anchor === 'tr' ? 210 - w - s.right * 5 : (s.left || 0) * 5,
    y = s.anchor === 'tr' ? 300 - h - s.top * 5 : (s.bottom || 0) * 5;
  if (!(w > 0 && h > 0 && x >= 0 && y >= 0 && x + w <= 210 && y + h <= 300)) throw Error('Лист с таким смещением выходит за поле 42 × 60 клеток.');
  return {
    x,
    y,
    w,
    h
  };
}
const marginKeys = ['ml','mr','mt','mb'];
const marginCopy = s => Object.fromEntries(marginKeys.map(key => [key, s[key]]));
function marginsFor(p, index) {
  if (!p.settings.shared) {
    for (let i=Math.min(index, (p.pageMargins?.length || 0)-1); i>=0; i--) {
      if (p.pageMargins[i]) return {...marginCopy(p.settings), ...p.pageMargins[i]};
    }
  }
  return marginCopy(p.settings);
}
function setPageMargin(p, index, key, value) {
  if (!p.settings.shared) p.pageMargins[index] = {...marginsFor(p,index), [key]:value};
  if (p.settings.shared || index === 0) p.settings[key] = value;
}
function setMarginMode(p, index, shared) {
  if (p.settings.shared === shared) return;
  Object.assign(p.settings, marginsFor(p,index), {shared});
  p.pageMargins = [];
}
const flowModes=['alone','left','right','both'];
function figurePadding(f) {
  const values=f.padding || {};
  return Object.fromEntries(['top','right','bottom','left'].map(k=>[k,(Number(values[k]) || 0)*CELL]));
}
function addFigure(page,id,f,area,at) {
  const box=bounds(f.paths), pad=figurePadding(f), w=f.width*CELL;
  const scale=w/(box.w || box.h), h=Math.max(.1,box.h*scale);
  const xMin=area.left+pad.left, xMax=area.right-w-pad.right;
  const yMin=area.top+pad.top, yMax=area.bottom-h-pad.bottom;
  if (xMax<xMin-.01 || yMax<yMin-.01) throw Error('Чертёж '+id+' с отступами больше области письма. Уменьши его ширину или отступы.');
  const center=(xMin+xMax)/2;
  const x=Math.min(xMax,Math.max(xMin,f.position?.x ?? (f.flow==='left' ? xMax : f.flow==='right' ? xMin : center)));
  const y=Math.min(yMax,Math.max(yMin,f.position?.y ?? at+pad.top));
  const rect={id,x,y,w,h,flow:f.flow || 'alone',l:x-pad.left,r:x+w+pad.right,t:y-pad.top,b:y+h+pad.bottom};
  page.paths.push(...shift(f.paths,x+(box.w ? 0 : w/2)-box.l*scale,y-box.t*scale,scale));
  page.figs.push(rect);
  return rect;
}
function textIntervals(figures,left,right,top,bottom) {
  let spans=[[left,right]];
  for(const f of figures) {
    if(f.t>=bottom || f.b<=top) continue;
    const free=[];
    for(const [a,b] of spans) {
      if(f.flow==='left' || f.flow==='both') free.push([a,Math.min(b,f.l)]);
      if(f.flow==='right' || f.flow==='both') free.push([Math.max(a,f.r),b]);
    }
    spans=free.filter(([a,b])=>b-a>=12);
  }
  return spans;
}
function layout(p) {
  const s = p.settings, {w,h} = placement(s);
  const body = (s.size==='custom' ? s.customSize : bodyHeight[s.size]) ?? bodyHeight.classic, cap = body * 7.5 / 3.5;
  const profile = {...notebookTemplate, ...p.profile};
  const {glyphs, letters} = profile;
  const stretch = profile.stretch ?? 1, slant = profile.slant ?? 0;
  const pages = [];
  const markers=new Set(Array.from(p.text.matchAll(/^\s*\[\[рис:(\d+)\]\]\s*$/gm),m=>m[1]));
  const pinned=new Map();
  for(const id of markers) {
    const f=p.figs[id];
    if(f?.position) {
      const n=f.position.page;
      if(!Number.isInteger(n) || n<0 || n>=10000) throw Error('Недопустимый номер листа чертежа.');
      if(!pinned.has(n)) pinned.set(n,[]);
      pinned.get(n).push([id,f]);
    }
  }
  const lastPinned=pinned.size ? Math.max(...pinned.keys()) : -1;
  let page, base, used, left, top, bottom, width, height;
  const area=()=>({left,top,bottom:bottom-.2,right:left+width});
  function next() {
    const previous = page?.margins || marginCopy(s);
    const m = s.shared ? marginCopy(s) : {...previous, ...p.pageMargins?.[pages.length]};
    left = gridUp(m.ml * 5);
    top = m.mt * 5;
    bottom = h - m.mb * 5;
    width = w - m.mr * 5 - left - .4;
    height = bottom - top - .4;
    if (width < 12 || height < cap + 5) {
      const error = Error('На листе ' + (pages.length+1) + ' слишком мало места для письма. Уменьши поля.');
      error.pageIndex = pages.length;
      throw error;
    }
    page = {paths:[], figs:[], margins:m};
    for(const [id,f] of pinned.get(pages.length) || []) addFigure(page,id,f,area(),top);
    pages.push(page);
    base = top;
    used = false;
  }
  next();
  const input = (s.yo ? p.text.replaceAll('ё', 'е').replaceAll('Ё', 'Е') : p.text).normalize('NFC').replaceAll('\t', '    ');
  let blanks = 0;
  // Seed from the document so its backup and the reopened project use identical ink.
  let seed = 2166136261;
  for (const c of input) seed = Math.imul(seed ^ c.codePointAt(0), 16777619);
  for (const [index, line] of input.split(/\r?\n/).entries()) {
    if (!line.trim()) { blanks++; continue; }
    if (blanks) {
      let gap = (blanks + Number(used)) * CELL;
      while (base + gap > bottom) {
        gap -= Math.max(0, bottom - base);
        next();
      }
      base += gap;
      blanks = 0;
    }
    const tag = /^\s*\[\[рис:(\d+)\]\]\s*$/.exec(line);
    if (tag) {
      const fig = p.figs[tag[1]];
      if (!fig) throw Error('Нет чертежа ' + tag[1]);
      if(fig.position) continue;
      const pad=figurePadding(fig), box=bounds(fig.paths);
      const fullHeight=Math.max(.1,fig.width*CELL*box.h/(box.w || box.h))+pad.top+pad.bottom;
      base=Math.max(base,...page.figs.filter(f=>f.b>base && f.t<base+fullHeight).map(f=>f.b));
      if(base+fullHeight>bottom-.2 && base>top) next();
      const f=addFigure(page,tag[1],fig,area(),base);
      if(f.flow==='alone') base=f.b+1;
      used = true;
      continue;
    }
    const missing = profile.ttf ? [...new Set([...line].filter(c => !/\s/u.test(c) && !fontCache.get(profile.ttf).font.charToGlyphIndex(c)))] : [...new Set(shapeSymbols(line,profile).filter(c => !letter(profile, c) && !Object.hasOwn(letters,c) && !Object.hasOwn(glyphs.marks, c) && !Object.hasOwn(glyphs.variants, c) && !/\s/u.test(c)))];
    if (missing.length) throw Error('В почерке пока нет символов: ' + missing.join(' '));
    let indent = Math.round((line.match(/^ */)[0].length * 22 * body / 21.5) / CELL) * CELL;
    let rest = line;
    if(markers.size) {
      while(rest.trim()) {
        if(base+cap+2>bottom && base>top) {next();continue;}
        const baselineGuess=gridUp(base+cap);
        const spans=textIntervals(page.figs,left,left+width,base,baselineGuess+cap*.65);
        if(!spans.length) {
          const blocking=page.figs.filter(f=>f.b>base && f.t<baselineGuess+cap*.65);
          base=Math.min(...blocking.map(f=>f.b))+.2;
          continue;
        }
        let rowBottom=base;
        for(const [x1,x2] of spans) {
          if(!rest.trim()) break;
          const shaped=typeset(rest,cap,Math.max(3,x2-x1-5)/stretch,seed ^ index,profile);
          const rows=shaped.lines.filter(r=>r.length);
          if(!rows.length) {rest='';break;}
          const ink=renderInkRow(rows[0],shaped.factor,profile).filter(path=>path.length>=2)
            .map(path=>path.map(([x,y])=>[x*stretch-y*slant,y]));
          if(!ink.length) {rest=rows[1] ? rest.slice(rows[1].startIndex) : '';continue;}
          const box=bounds(ink), baseline=gridUp(base+Math.max(-box.t,body));
          if(baseline+box.b>bottom-.15) {
            if(base===top) throw Error('Высота области слишком мала для строки.');
            rowBottom=bottom;break;
          }
          if(box.w>x2-x1+.05) throw Error('Уменьши размер почерка или увеличь место возле чертежа.');
          const inset=Math.min(indent,Math.max(0,x2-x1-box.w));
          page.paths.push(...shift(ink,x1+inset-box.l,baseline));indent=0;
          rowBottom=Math.max(rowBottom,baseline+Math.max(0,box.b)+1);
          used=true;rest=rows[1] ? rest.slice(rows[1].startIndex) : '';
        }
        base=rowBottom;
      }
      continue;
    }
    while (rest) {
     const shaped = typeset(rest, cap, Math.max(3, width - 5) / stretch, seed ^ index, profile);
     let remainder = '';
     for (const letters of shaped.lines) {
      const row = renderInkRow(letters, shaped.factor, profile);
      const paths = row.filter(a => a.length >= 2).map(stroke => stroke.map(([x,y]) => [x * stretch - y * slant, y]));
      if (!paths.length) continue;
      const box = bounds(paths);
      if (box.w > width || box.h > height) throw Error('Строка шире или выше области письма. Измени поля.');
      let baseline = gridUp(base + Math.max(-box.t, body));
      if (base > top && baseline + box.b > bottom - .2) {
        const oldWidth = width;
        next();
        if (width !== oldWidth) {
          remainder = rest.slice(letters.startIndex || 0);
          break;
        }
        baseline = gridUp(base + Math.max(-box.t, body));
      }
      if (baseline + box.b > bottom - .15) throw Error('Высота области слишком мала для строки.');
      // Keep leading whitespace when wrapping leaves room.
      const inset = Math.min(indent, Math.floor((width - box.w) / CELL) * CELL);
      indent = 0;
      page.paths.push(...shift(paths, left + inset - box.l, baseline));
      used = true;
      base = baseline + Math.max(0, box.b) + 1;
     }
     rest = remainder;
    }
  }
  while(pages.length<=lastPinned) next();
  return pages;
}
function machinePoint([x,y], origin) {
  return [+(origin.x+x).toFixed(3), +(origin.y+origin.h-y).toFixed(3)];
}
function machinePage(page, s) {
  const origin = placement(s);
  return page.paths.map(path => path.map(point => machinePoint(point, origin)));
}
function gcode(page, s) {
  const lines = ['G21', 'G90', 'G0 Z0.65 F200', 'G92 X0 Y0'];
  for (const pts of machinePage(page, s)) {
    lines.push('G1 X' + pts[0][0] + ' Y' + pts[0][1] + ' F4500', 'G0 Z0 F200', 'G1 F' + s.speed);
    for (const [x, y] of pts.slice(1)) lines.push('G1 X' + x + ' Y' + y);
    lines.push('G0 Z0.65 F200');
  }
  lines.push('G1 X0 Y0 F4500', 'M2');
  return lines.join('\n') + '\n';
}
function checkFigure(f) {
  if (!f || !Array.isArray(f.paths) || !f.paths.length || !f.paths.every(p => Array.isArray(p) && p.length >= 2 && p.every(v => Array.isArray(v) && v.length === 2 && v.every(n => Number.isFinite(n) && Math.abs(n) < 1e7)))) throw Error('Нужны линии paths из пар чисел [x,y].');
  const b = bounds(f.paths);
  if (!b.w && !b.h) throw Error('Пустой чертёж.');
  if (!(f.width > 0 && Number.isFinite(f.width))) throw Error('Проверь ширину чертежа в клетках.');
  if(f.flow!==undefined && !flowModes.includes(f.flow)) throw Error('Неверное обтекание чертежа.');
  if(f.padding && Object.values(f.padding).some(n=>!Number.isFinite(n) || n<0 || n>60)) throw Error('Неверный отступ чертежа.');
  if(f.position && (![f.position.x,f.position.y].every(Number.isFinite) || !Number.isInteger(f.position.page) || f.position.page<0 || f.position.page>=10000)) throw Error('Неверное положение чертежа.');
  return f;
}
function parseDoc(d) {
  if (d.format !== 'nervana/1' || !Array.isArray(d.blocks)) throw Error('Ожидается документ формата nervana/1.');
  const figs = {},
    parts = [];
  let n = 1;
  for (const b of d.blocks) {
    if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text);else if (b.type === 'figure') {
      figs[n] = checkFigure({
        paths: b.paths,
        width: b.widthCells ?? 18,
        name: typeof b.name === 'string' ? b.name.slice(0,80) : '',
        flow: b.flow ?? 'alone',
        padding: b.padding ?? {},
        ...(b.position ? {position:b.position} : {})
      });
      parts.push('[[рис:' + n + ']]');
      n++;
    } else throw Error('Неизвестный блок документа.');
  }
  return {
    text: parts.join('\n'),
    figs
  };
}
