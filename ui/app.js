'use strict';

const $ = id => document.getElementById(id),
  ns = 'http://www.w3.org/2000/svg';
const loopback = location.hostname === '127.0.0.1';
const token = loopback && (location.hash.slice(1) || sessionStorage.getItem('session'));
const localMachine = Boolean(token);
if (token) sessionStorage.setItem('session', token);
history.replaceState(null, '', location.pathname);
let project = null,
  pages = [],
  current = 0,
  chosen = new Set(),
  defaults = {},
  dirty = false,
  chain = Promise.resolve(),
  timer,
  noticeTimer,
  drag,
  layoutError = '',
  lastPageCount = 0,
  deviceState = {};
function msg(e) {
  const text = e.message || String(e);
  $('notice').textContent = text;
  $('notice').hidden = false;
  if ($('device').open) {
    $('deviceError').textContent = text;
    $('deviceError').hidden = false;
  }
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => $('notice').hidden = true, 8500);
}
window.addEventListener('unhandledrejection', e => {
  e.preventDefault();
  msg(e.reason);
});
async function api(path, body = {}) {
  if (!localMachine && ['list','save','open','profiles','save-profile','delete-profile'].includes(path)) return browserRepo(path,body);
  const r = await fetch('/' + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Session': token
    },
    body: JSON.stringify(body)
  });
  const a = await r.json();
  if (!r.ok) throw Error(a.error || 'Перезапусти программу.');
  return a;
}
function htmlEl(tag, txt) {
  const el = document.createElement(tag);
  if (txt != null) el.textContent = txt;
  return el;
}
function svg(tag, attrs = {}) {
  const el = document.createElementNS(ns, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}
function pathData(paths) {
  return paths.map(p => p.map(([x, y], i) => (i ? 'L' : 'M') + x.toFixed(2) + ' ' + y.toFixed(2)).join('')).join('');
}
const inkPath = paths => svg('path', {
  d: pathData(paths),
  fill: 'none',
  stroke: '#202825',
  'stroke-width': .27,
  'stroke-linecap': 'round',
  'stroke-linejoin': 'round'
});
function download(data, name, type) {
  const u = URL.createObjectURL(new Blob([data], {
    type
  }));
  const a = htmlEl('a');
  a.href = u;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 1000);
}
function change() {
  dirty = true;
  $('saved').textContent = 'Сохранение…';
  clearTimeout(timer);
  timer = setTimeout(() => flush().catch(msg), 350);
}
function flush() {
  clearTimeout(timer);
  const work = async () => {
    if (!project || !dirty) return;
    const snap = structuredClone(project);
    snap.format = 'nervana-project/1';
    if (!layoutError && pages[0]) snap.preview = project.preview = pagePreview(pages,project.settings);
    snap.date = new Date().toISOString();
    dirty = false;
    try {
      const a = await api('save', snap);
      project.rev = a.rev;
      project.date = snap.date;
      $('saved').textContent = dirty ? 'Сохранение…' : 'Сохранено';
    } catch (e) {
      dirty = true;
      $('saved').textContent = 'Ошибка сохранения';
      throw e;
    }
  };
  chain = chain.catch(() => {}).then(work);
  return chain;
}
window.onbeforeunload = e => {
  if (dirty || hasDraftChanges() || $('saved').textContent === 'Сохранение…' || ['busy', 'printing'].includes(deviceState.phase)) {
    e.preventDefault();
    e.returnValue = '';
  }
};
function switchView(view) {
  document.documentElement.dataset.view = view;
  $('editor').hidden = view !== 'project';
  $('home').hidden = view !== 'home';
  $('studio').hidden = view !== 'studio';
  $(view+'Actions').append($('appActions'));
  if (view !== 'project') window.scrollTo(0,0);
}
async function home() {
  if (!await mayLeaveStudio()) return;
  await flush();
  const a = await api('list');
  defaults = {
    ...BASE,
    ...a.defaults
  };
  project = null;
  switchView('home');
  $('home').inert = false;
  renderShelf();
  const cards = $('cards');
  cards.replaceChildren();
  if (!a.projects.length) {
    const empty=htmlEl('div'); empty.className='empty-project';
    empty.append(htmlEl('strong','Здесь будут твои проекты'),htmlEl('small','Открой новый проект, чтобы начать с чистого листа.')); cards.append(empty);
  }
  const recent = personal.recent || [];
  const rank = id => {const i=recent.indexOf(id); return i<0 ? Infinity : i;};
  const sorted=a.projects.sort((a,b)=>rank(a.id)-rank(b.id) || b.date.localeCompare(a.date));
  let shown=0;
  async function more() {
    cards.querySelector('.show-more')?.remove();
    const batch=sorted.slice(shown,shown+5);shown+=batch.length;
    for(const entry of batch) {
      const row=htmlEl('button');row.className='card';
      const thumb=htmlEl('span');thumb.className='sheet-stack';
      const details=htmlEl('span');details.append(htmlEl('strong',entry.name),htmlEl('small',new Date(entry.date).toLocaleString('ru-RU')));
      row.append(thumb,details);cards.append(row);
      row.onclick=async()=>openProject(await api('open',{id:entry.id}));
      let preview=entry.preview;
      if(!preview) {
        try {
          const old=entry.text!==undefined ? entry : await api('open',{id:entry.id});
          await loadTrueType(old.profile);
          const settings={...BASE,...old.settings};
          preview=pagePreview(layout({...old,settings}),settings);
        } catch {preview={count:0};}
      }
      thumb.dataset.depth=Math.min(3,preview.count);
      thumb.setAttribute('aria-hidden','true');
      const tiny=svg('svg',{viewBox:preview.view || '0 0 180 270','aria-hidden':'true'});
      tiny.append(svg('path',{d:preview.ink || '',fill:'none',stroke:'#27282a','stroke-width':1.2}));
      thumb.append(tiny);row.append(htmlEl('small',preview.count ? preview.count+' стр.' : ''));
    }
    if(shown<sorted.length) {
      const button=htmlEl('button','Показать ещё');button.className='show-more';button.onclick=more;cards.append(button);
    }
  }
  await more();
}
function pagePreview(sheets,settings) {
  // A bounded thumbnail keeps the home catalog light even for detailed drawings.
  const paths=sheets[0]?.paths || [];
  const stride=Math.max(1,Math.ceil(paths.length/550));
  const strokes=paths.filter((_,i)=>i%stride===0).map(path=>path.filter((_,i)=>i===path.length-1 || i%Math.max(1,Math.ceil(path.length/16))===0));
  return {count:sheets.length,view:'0 0 '+settings.w*5+' '+settings.h*5,ink:pathData(strokes)};
}
async function openProject(p) {
  await loadTrueType(p.profile);
  project = p;
  remember('recent',[p.id,...(personal.recent || []).filter(id=>id!==p.id)].slice(0,1000));
  project.settings = {...BASE,...p.settings};
  project.pageMargins ||= [];
  // Legacy snapshots used the shipped strokes even after a catalog style was edited.
  const snapshot = p.profile || (p.settings.fontId !== notebookTemplate.id && getProfiles().find(f => f.id === p.settings.fontId)) || notebookTemplate;
  project.profile = validateProfile(snapshot, notebookTemplate.glyphs);
  project.settings.fontId=project.profile.id;
  switchView('project');
  $('editor').classList.remove('tools-open');
  $('mobileTools').setAttribute('aria-expanded','false');
  dirty = false;
  current = 0;
  lastPageCount = 0;
  chosen.clear();
  $('name').value = p.name;
  $('text').value = p.text;
  $('saved').textContent = p.rev ? 'Сохранено' : 'Новый проект';
  sync();
  refresh();
}
$('homeBtn').onclick = home;
$('newBtn').onclick = () => {
  $('newName').value = 'Новый проект';
  $('entry').returnValue = '';
  $('entry').showModal();
  $('newName').select();
};
$('entry').onclose = async () => {
  if ($('entry').returnValue === 'ok') {
    await openProject({
      id: crypto.randomUUID(),
      rev: 0,
      name: $('newName').value.trim() || 'Новый проект',
      settings: {
        ...defaults, shared: false
      },
      profile: getProfiles().find(p => p.id === bundledHandwriting.id) || getProfiles()[0] || bundledHandwriting,
      figs: {},
      text: ''
    });
    change();
    await flush();
  }
};
const settings = ['w', 'h', 'anchor', 'right', 'top', 'bottom', 'left', 'paper', 'ml', 'mr', 'mt', 'mb', 'speed', 'size', 'yo'];
for (const [id, label] of Object.entries({
  ml: 'От левого края',
  mr: 'От правого края',
  mt: 'От верхнего края',
  mb: 'От нижнего края'
})) {
  const l = htmlEl('label', label),
    n = htmlEl('input');
  n.type = 'number';
  n.id = id;
  n.setAttribute('aria-describedby', 'textUnits');
  n.min = 0;
  n.step = .5;
  l.append(n);
  $('margins').append(l);
}
function sync() {
  for (const key of settings) {
    if (key === 'yo') $(key).checked = project.settings[key];else $(key).value = project.settings[key];
  }
  const s = project.settings;
  $('customSizeField').hidden=s.size!=='custom';$('customSize').value=s.customSize || 3.5;
  for (const button of document.querySelectorAll('[data-anchor]')) button.setAttribute('aria-pressed', String(button.dataset.anchor === s.anchor));
  const activeSides = s.anchor === 'tr' ? ['right', 'top'] : ['left', 'bottom'];
  for (const key of ['right','top','left','bottom']) {
    $(key+'Field').hidden = $(key).disabled = !activeSides.includes(key);
    $(key).max = (['left','right'].includes(key) ? 42-s.w : 60-s.h);
  }
  $('scope').value = s.shared ? 'all' : 'page';
  $('scopeHint').textContent = s.shared ? 'Изменения применяются сразу ко всем листам.' :
    'Лист ' + (current+1) + '. Новый лист копирует поля предыдущего.';
  const m = marginsFor(project,current);
  for (const key of marginKeys) {
    $(key).value = m[key];
    $(key).max = key === 'ml' || key === 'mr' ? s.w : s.h;
  }
  updateFontChoice();
}
for (const button of document.querySelectorAll('[data-anchor]')) button.onclick = () => {
  $('anchor').value = button.dataset.anchor;
  $('anchor').onchange();
};
$('customSize').onchange=()=>{
  const el=$('customSize');if(!el.value || !el.reportValidity()) return;
  project.settings.customSize=Number(el.value);change();refresh();
};
for (const key of settings) $(key).onchange = () => {
  const el = $(key),
    v = key === 'yo' ? el.checked : ['anchor','size','paper'].includes(key) ? el.value : Number(el.value);
  if (el.type === 'number' && (!el.value || !el.checkValidity())) {
    sync();
    return msg('Допустимо от '+el.min+' до '+(el.max || 'доступного края листа')+' клеток.');
  }
  if (marginKeys.includes(key)) setPageMargin(project,current,key,v);
  else project.settings[key] = v;
  if (key === 'paper') { change(); draw(); return; }
  if (key==='w' || key==='h') {
    const s=project.settings;
    for (const k of ['left','right']) s[k]=Math.min(s[k],42-s.w);
    for (const k of ['top','bottom']) s[k]=Math.min(s[k],60-s.h);
  }
  sync();
  change();
  refresh();
};
$('name').oninput = () => {
  project.name = $('name').value || 'Без названия';
  change();
};
$('text').oninput = () => {
  project.text = $('text').value;
  change();
  refresh();
};
function refresh(reflow = true) {
  if (reflow) try {
    pages = layout(project);
    layoutError = '';
  } catch (e) {
    pages = [];
    if (Number.isInteger(e.pageIndex)) current = e.pageIndex;
    layoutError = e.message;
  }
  if (!layoutError) {
    if (reflow && !project.settings.shared) {
      project.pageMargins = pages.map(page => marginCopy(page.margins));
    }
    current = Math.max(0,Math.min(current,pages.length-1));
  }
  sync();
  if (reflow && !layoutError) {
    const wasAll = chosen.size === lastPageCount;
    chosen = new Set([...chosen].filter(i => i < pages.length));
    if (wasAll) pages.forEach((p, i) => chosen.add(i));
    lastPageCount = pages.length;
  }
  $('export').disabled = $('print').disabled = !pages.some((p, i) => chosen.has(i) && p.paths.length);
  renderFigureCards();
  draw();
  slides();
}
function draw() {
  const box = $('sheet');
  box.replaceChildren();
  const s = project.settings,
    w = s.w * 5,
    h = s.h * 5;
  $('dims').textContent = layoutError || 'Лист ' + (current + 1) + ' из ' + pages.length + ' · ' + w + ' × ' + h + ' мм';
  const folio = $('folio');
  folio.hidden = !pages.length;
  if (!pages.length) return;
  const bed = $('bed').checked;
  folio.dataset.multiple = String(pages.length > 1);
  folio.style.setProperty('--ratio', ((bed ? 210 : w) + 8) / ((bed ? 300 : h) + 8));
  drawPaper(box, current, bed, true);
  for (const [id, index] of [['prevPage', current - 1], ['nextPage', current + 1]]) {
    const button = $(id);
    button.hidden = !pages[index];
    button.replaceChildren();
    if (button.hidden) continue;
    button.setAttribute('aria-label', 'Перейти на страницу ' + (index + 1));
    const preview = svg('svg', {'aria-hidden': true});
    drawPaper(preview, index, bed, false);
    button.append(preview);
  }
}
// Render paper guides in the SVG itself, including in Windows contrast themes.
function drawRuling(g, mode, w, h, id, mmPerPixel) {
  if (mode === 'plain') return;
  if (mode === 'dots') {
    const tile = svg('pattern', {id, patternUnits:'userSpaceOnUse', x:-CELL/2, y:-CELL/2, width:CELL, height:CELL});
    tile.append(svg('circle', {cx:CELL/2, cy:CELL/2, r:Math.min(.31, Math.max(.19, mmPerPixel * .50)), fill:'#a2acb8'}));
    const defs = svg('defs');
    defs.append(tile);
    g.append(defs, svg('rect', {width:w, height:h, fill:'url(#' + id + ')'}));
    return;
  }
  // Use one screen pixel at every preview scale, including fractional Windows scaling.
  const lines = [];
  for (let x = CELL; x < w; x += CELL) lines.push('M' + x + ' 0V' + h);
  for (let y = CELL; y < h; y += CELL) lines.push('M0 ' + y + 'H' + w);
  g.append(svg('path', {
    d: lines.join(' '), fill: 'none', stroke: '#b4c5d2',
    'stroke-width': 1, 'vector-effect': 'non-scaling-stroke', 'shape-rendering': 'crispEdges'
  }));
}
function drawPaper(box, index, bed, editable) {
  const s = {...project.settings,...pages[index].margins}, w = s.w * 5, h = s.h * 5;
  const o = placement(s), ox = bed ? o.x : 0, oy = bed ? 300 - o.y - h : 0;
  box.setAttribute('viewBox', [-4, -4, (bed ? 210 : w) + 8, (bed ? 300 : h) + 8].join(' '));
  if (bed) box.append(svg('rect', {
    x: 0,
    y: 0,
    width: 210,
    height: 300,
    fill: '#ccd5cd',
    stroke: '#89998e',
    'stroke-width': .35
  }));
  const g = svg('g', {
    transform: 'translate(' + ox + ' ' + oy + ')'
  });
  if (box.id === 'sheet' || box.id === 'largeSheet') {
    const metadata = svg('metadata');
    metadata.textContent = 'Generated by Only Plotter Studio · Software author: Sabirov Kamal · https://github.com/finalinterface';
    box.append(metadata);
  }
  box.append(g);
  g.append(svg('rect', {
    width: w,
    height: h,
    class: 'paper-surface',
    fill: 'white',
    stroke: '#aab8ae',
    'stroke-width': .3
  }));
  const viewWidth = (bed ? 210 : w) + 8;
  const mmPerPixel = viewWidth / (box.clientWidth || $('folio').clientWidth || viewWidth);
  drawRuling(g, s.paper, w, h, (box.id || 'adjacent') + '-ruling-' + index, mmPerPixel);
  g.append(inkPath(pages[index].paths));
  if (!editable) return;
  for (const [key, val, vert] of [['ml', s.ml * 5, true], ['mr', w - s.mr * 5, true], ['mt', s.mt * 5, false], ['mb', h - s.mb * 5, false]]) {
    const line = svg('line', {
      x1: vert ? val : 0,
      x2: vert ? val : w,
      y1: vert ? 0 : val,
      y2: vert ? h : val,
      stroke: '#4d8769',
      'stroke-width': .32,
      'stroke-dasharray': '1.5 1'
    });
    const handle = svg('rect', {
      x: vert ? val - 1.6 : w * .46,
      y: vert ? h * .52 : val - 1.6,
      width: vert ? 3.2 : 10,
      height: vert ? 10 : 3.2,
      rx: 1.2,
      fill: '#337657'
    });
    handle.dataset.margin = key;
    handle.style.cursor = vert ? 'ew-resize' : 'ns-resize';
    const target = line.cloneNode(false);
    target.removeAttribute('stroke-dasharray');
    target.setAttribute('stroke','transparent');
    target.setAttribute('stroke-width',CELL);
    target.dataset.margin = key;
    target.style.cursor = handle.style.cursor;
    g.append(line, target, handle);
  }
  for (const f of pages[current].figs) {
    g.append(figureOutline(f));
    const hit=svg('rect',{x:f.x,y:f.y,width:f.w,height:Math.max(f.h,1),fill:'transparent','data-move':f.id});
    hit.style.cursor='move';g.append(hit);
    const grip = svg('rect', {
      x: f.x + f.w - 2,
      y: f.y + f.h - 2,
      width: 4,
      height: 4,
      fill: '#a36726',
      rx: .5
    });
    grip.dataset.fig = f.id;
    grip.dataset.fx = f.x;
    grip.style.cursor = 'nwse-resize';
    g.append(grip);
  }
}
function navigatePage(index) {
  if (!pages[index] || index === current) return;
  const direction = Math.sign(index - current);
  for (const animation of $('sheet').getAnimations()) animation.cancel();
  current = index;
  sync();
  draw();
  updatePageNav();
  const strip = $('slides');
  for (const [i, tile] of Array.from(strip.children).entries()) {
    tile.classList.toggle('active', i === index);
  }
  const tile = strip.children[index];
  const edge = tile.getBoundingClientRect(), rail = strip.getBoundingClientRect();
  if (edge.left < rail.left) strip.scrollLeft += edge.left - rail.left;
  if (edge.right > rail.right) strip.scrollLeft += edge.right - rail.right;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  $('sheet').animate([
    {opacity:.68, transform:'translateX(' + direction * 8 + 'px)'},
    {opacity:1, transform:'translateX(0)'}
  ], {duration:170, easing:'ease-out'});
}
$('prevPage').onclick = () => navigatePage(current - 1);
$('nextPage').onclick = () => navigatePage(current + 1);
$('railPrev').onclick = () => navigatePage(current - 1);
$('railNext').onclick = () => navigatePage(current + 1);
function updatePageNav() {
  $('railNav').hidden = pages.length < 2;
  $('railPrev').disabled = current <= 0;
  $('railNext').disabled = current >= pages.length - 1;
  $('railPosition').textContent = (current + 1) + ' / ' + pages.length;
}
function slides() {
  updatePageNav();
  const t = $('slides');
  t.replaceChildren();
  pages.forEach((page, i) => {
    const el = htmlEl('div');
    el.className = 'slide' + (i === current ? ' active' : '');
    const cb = htmlEl('input');
    cb.type = 'checkbox';
    cb.checked = chosen.has(i);
    cb.setAttribute('aria-label', 'Печатать страницу ' + (i + 1));
    cb.onchange = () => {
      cb.checked ? chosen.add(i) : chosen.delete(i);
      refresh(false);
    };
    const b = htmlEl('button');
    b.title = 'Открыть страницу ' + (i + 1);
    const thumb = svg('svg', {
      viewBox: '0 0 ' + project.settings.w * 5 + ' ' + project.settings.h * 5
    });
    const ink = inkPath(page.paths);
    ink.setAttribute('stroke-width', 1);
    thumb.append(ink);
    b.append(thumb, htmlEl('span', String(i + 1)));
    b.onclick = () => navigatePage(i);
    el.append(cb, b);
    t.append(el);
  });
}
$('all').onclick = () => {
  chosen = new Set(pages.map((_, i) => i));
  refresh(false);
};
$('none').onclick = () => {
  chosen.clear();
  refresh(false);
};
$('bed').onchange = draw;
new ResizeObserver(([entry]) => {
  $('stage').style.setProperty('--stage-height', entry.contentRect.height + 'px');
  if (project && !$('editor').hidden) draw();
}).observe($('stage'));
$('sheet').onpointerdown = e => {
  sheetHandleClick = !insideSheetPreview(e);
  const key = e.target.dataset.margin,
    fig = e.target.dataset.fig;
  const move=e.target.dataset.move;
  if (!key && !fig && !move) return;
  sheetHandleClick = true;
  const g = $('sheet').querySelector('g');
  const point=new DOMPoint(e.clientX,e.clientY).matrixTransform(g.getScreenCTM().inverse());
  const rect=pages[current].figs.find(f=>f.id===move);
  drag = {
    move,dx:rect ? point.x-rect.x : 0,dy:rect ? point.y-rect.y : 0,
    key,
    page: current,
    fig,
    fx: +e.target.dataset.fx,
    mat: g.getScreenCTM().inverse()
  };
  $('sheet').setPointerCapture(e.pointerId);
  e.preventDefault();
};
$('sheet').onpointermove = e => {
  if (!drag || drag.page !== current) return;
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(drag.mat),
    s = {...project.settings,...marginsFor(project,current)};
  if (drag.move) {
    project.figs[drag.move].position={page:current,x:p.x-drag.dx,y:p.y-drag.dy};
  } else if (drag.fig) {
    const f = project.figs[drag.fig],
      b = bounds(f.paths);
    const max = Math.min(s.w - s.ml - s.mr - .1, (s.h - s.mt - s.mb - .1) * (b.w || b.h) / (b.h || 1));
    f.width = Math.max(.5, Math.min(Math.floor(max * 2) / 2, Math.round((p.x - drag.fx) / 2.5) / 2));
  } else {
    const k = drag.key,
      other = {
        ml: 'mr',
        mr: 'ml',
        mt: 'mb',
        mb: 'mt'
      }[k],
      axis = k === 'ml' || k === 'mr' ? s.w : s.h;
    const n = {
      ml: p.x / 5,
      mr: s.w - p.x / 5,
      mt: p.y / 5,
      mb: s.h - p.y / 5
    }[k];
    setPageMargin(project,current,k,Math.max(0, Math.min(axis - s[other] - 3, Math.round(n * 2) / 2)));
    sync();
  }
  change();
  refresh();
};
$('sheet').onpointerup = $('sheet').onpointercancel = () => drag = null;
const slug = () => project.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().slice(0, 80) || 'Проект';
$('import').onclick = () => $('file').click();
async function readImport(file,active) {
  if (file.size > 64e6) throw Error('Файл должен быть меньше 64 МБ.');
  const ext = file.name.split('.').at(-1).toLowerCase();
  let doc;
  if (['txt','md'].includes(ext)) doc = {
    text: await file.text(),
    figs: {}
  };else if (ext === 'docx') {
    const blocks = localMachine ? await api('docx', {
      data: await file64(file)
    }) : await browserDocx(file);
    const ordered = [];
    for (const b of blocks) {
      if (b.type === 'text') {
        ordered.push(b);
        continue;
      }
      const f = b.type === 'svg' ? svgFigure(b.svg) : await imageFigure(b.data, b.mime);
      ordered.push({
        type: 'figure',
        widthCells: f.width,
        paths: f.paths
      });
    }
    doc = parseDoc({
      format: 'nervana/1',
      blocks: ordered
    });
  } else {
    const obj = JSON.parse(await file.text());
    const oldAutosave = !obj.format && typeof obj.id === 'string' && Number.isInteger(obj.rev) &&
      typeof obj.name === 'string' && obj.settings && obj.figs && typeof obj.text === 'string';
    if (obj.format === 'nervana-project/1' || oldAutosave) {
      if (typeof obj.text !== 'string' || !obj.figs || typeof obj.figs !== 'object') throw Error('Неверная копия проекта.');
      const figs = {};
      for (const [id, f] of Object.entries(obj.figs)) {
        if (!/^\d+$/.test(id)) throw Error('Неверный номер чертежа.');
        figs[id] = checkFigure(f);
      }
      doc = {
        text: obj.text,
        figs,
        settings: validateSettings(obj.settings),
        pageMargins: validateMargins(obj.pageMargins),
        profile: obj.profile ? validateProfile(obj.profile, notebookTemplate.glyphs) :
          getProfiles().find(p => p.id === obj.settings?.fontId && p.id !== notebookTemplate.id) || notebookTemplate,
        name: String(obj.name || active.name)
      };
    } else doc = parseDoc(obj);
  }
  return doc;
}
async function applyImport(doc,file,active,addingDrawing=false) {
  if (project !== active) return;
  if (!addingDrawing && (project.text || Object.keys(project.figs).length) && !await confirmAction('Заменить содержание этого проекта файлом «' + file.name + '»?')) return;
  if (doc.profile) {
    await loadTrueType(doc.profile);
    const imported = await addImportedProfile(doc.profile);
    if (project !== active) return;
    doc.profile = validateProfile(imported);
    doc.settings.fontId = imported.id;
  }
  Object.assign(project, doc);
  if(Object.keys(doc.figs).length) showDrawingWidget();
  $('name').value = project.name;
  $('text').value = project.text;
  if (!addingDrawing) {
    current = 0;
    lastPageCount = 0;
    chosen.clear();
  }
  sync();
  change();
  refresh();
  await flush();
  return true;
};
$('addsvg').onclick = () => $('svgfile').click();
async function draftDrawing(file,active) {
  if (file.size > 8e6) throw Error('Чертёж должен быть меньше 8 МБ.');
  const f = /\.svg$/i.test(file.name) ? svgFigure(await file.text()) :
    await imageFigure(await file64(file), file.type || (/\.png$/i.test(file.name) ? 'image/png' : 'image/jpeg'));
  const box = bounds(f.paths), settings = active.settings, m = marginsFor(active,current);
  const maxWidth = Math.min(18,settings.w-m.ml-m.mr-.1,(settings.h-m.mt-m.mb-.1)*(box.w || box.h)/(box.h || 1));
  f.width = Math.max(.1, Math.floor(maxWidth*10)/10);
  f.name = file.name.replace(/\.[^.]+$/, '').slice(0,80);
  const id = Math.max(active.lastFigureId || 0, ...Object.keys(active.figs).map(Number)) + 1;
  const pos = $('text').selectionStart;
  const before = active.text.slice(0,pos), after = active.text.slice(pos);
  const text = before + (before && !before.endsWith('\n') ? '\n' : '') + '[[рис:'+id+']]' +
    (after && !after.startsWith('\n') ? '\n' : '') + after;
  return {text, figs:{...structuredClone(active.figs), [id]:f}, lastFigureId:id};
}
function selection() {
  return pages.map((page, i) => ({
    page,
    n: i + 1
  })).filter(({
    page,
    n
  }) => chosen.has(n - 1) && page.paths.length);
}
$('export').onclick = async () => {
  const s = project.settings,
    files = selection().map(({
      page,
      n
    }) => ({
      page: n,
      data: gcode(page, s)
    })),
    name = slug();
  if (!files.length) return;
  if (files.length === 1) {
    download(files[0].data, name + '-' + files[0].page + '.gcode', 'text/plain');
    return;
  }
  if (!localMachine) return download(zipPages(files),name+'.zip','application/zip');
  const r = await api('zip', {
    files
  });
  download(Uint8Array.from(atob(r.data), c => c.charCodeAt(0)), name + '.zip', 'application/zip');
};
const phases = {
  offline: 'Отключён',
  unzeroed: 'Нужно задать рабочий ноль',
  idle: 'Готов к подготовке',
  busy: 'Выполняется команда',
  ready: 'Страница готова к печати',
  paused: 'Страница на паузе',
  pausing: 'Завершаются принятые движения',
  alarm: 'Контроллер в состоянии Alarm',
  interlocked: 'Движение занято или приостановлено контроллером',
  printing: 'Идёт печать',
  done: 'Печать завершена',
  fault: 'Остановка'
};
function renderMachine(st) {
  const previous = deviceState.phase;
  deviceState = st;
  if (previous !== st.phase) {
    if (st.phase === 'offline' || st.phase === 'fault') $('connectionPanel').open = true;
    else if (['idle','ready','unzeroed','alarm','interlocked'].includes(st.phase)) $('connectionPanel').open = false;
    if (['alarm','interlocked'].includes(st.phase)) $('calibration').open = true;
  }
  const ph = st.phase,
    on = ph !== 'offline' && ph !== 'fault',
    ready = ph === 'ready',
    idle = ph === 'idle' || ph === 'done';
  $('lamp').style.background = on ? '#b3df8d' : ph === 'fault' ? '#eea892' : '#b1b9b4';
  $('conn').textContent = on ? st.kind === 'demo' ? 'Имитатор' : 'Плоттер подключён' : 'Плоттер';
  $('status').textContent = (st.kind === 'demo' ? 'Имитатор · ' : '') + (phases[ph] || '…');
  const next = st.labels?.[st.index],
    total = st.total;
  const queue = total && ['printing','pausing','paused','ready','done'].includes(ph) ? '«' + st.jobname + '» · ' + st.labels.join(', ') + '. ' : '';
  const info = {
    offline: 'Выбери USB, локальный адрес Wi-Fi или имитатор.',
    unzeroed: 'Если рабочий ноль уже проверен, нажми «В рабочий ноль». Для новой привязки поставь каретку в начало поля и назначь здесь ноль XY.',
    alarm: 'Движение заблокировано. Проверь причину на машине. Для настроенных концевиков доступен поиск машинного нуля. После устранения причины можно снять Alarm и проверить рабочую привязку.',
    interlocked: 'Проверь состояние машины в её панели. После штатной остановки нажми «Проверить состояние». Аварийный стоп прерывает текущее задание.',
    pausing: 'Программа ждёт окончания уже принятых движений и поднимает перо.',
    paused: 'Можно проверить перо, вернуться в рабочий ноль, продолжить с сохранённой точки или подготовить эту страницу заново.',
    idle: project && selection().length ? 'Нажми «Подготовить выбранные». После этого станет доступна печать.' : 'В редакторе отметь хотя бы одну страницу для печати.',
    busy: 'Дождись ответа контроллера.',
    ready: (st.index ? 'Смени лист. ' : 'Уложи первый лист. ') + (next ? 'Следующая страница ' + next + '. ' : '') + 'Можно разработать перо или начать печать.',
    printing: 'Страница ' + next + ' · ' + st.percent + '% команд отправлено.',
    done: 'Все выбранные страницы готовы.',
    fault: st.error || 'Проверь плоттер и подключись заново.'
  };
  $('hint').textContent = [queue + (info[ph] || ''), st.error && ph!=='fault' ? st.error : '',
    st.pen==='up'?'Перо поднято по команде.':st.pen==='down'?'Перо опущено по команде.':''].filter(Boolean).join(' ');
  $('hint').style.overflowWrap = 'anywhere';
  $('progress').hidden = ph !== 'printing';
  $('progress').value = st.percent || 0;
  $('portalExport').disabled = !project || !selection().length;
  $('connectHome').disabled = $('connect').disabled = on;
  $('disconnect').disabled = ['offline','printing','pausing','busy','ready','paused'].includes(ph);
  $('transport').disabled = on;
  $('address').disabled = on;
  $('jogs').hidden = ph !== 'unzeroed';
  $('zero').disabled = !(ph === 'unzeroed' || idle);
  $('prep').disabled = !(idle && project && selection().length);
  const canPosition = ['idle','done','unzeroed','paused','ready'].includes(ph);
  $('park').disabled = $('pendown').disabled = $('penup').disabled = !canPosition;
  $('pause').hidden = !['printing','pausing'].includes(ph);
  $('pause').disabled = ph!=='printing';
  $('resume').hidden = $('restart').hidden = ph!=='paused';
  $('unlock').hidden = ph!=='alarm';
  $('homing').hidden = !['alarm','unzeroed'].includes(ph);
  $('checkStatus').hidden = !['alarm','interlocked','unzeroed'].includes(ph);
  $('go').disabled = $('drop').disabled = !ready;
  $('stop').disabled = !['printing','busy','ready','paused','pausing','interlocked'].includes(ph);
  $('go').textContent = st.index && ready ? 'Печатать лист ' + next : 'Начать печать';
  if(typeof renderPrintStep==='function') renderPrintStep(st);
}
let polling = false,
  controlPending = false;
async function poll() {
  if (polling || controlPending) return;
  polling = true;
  try {
    const state = await api('state');
    if (!controlPending) renderMachine(state);
  } catch (e) {
    $('status').textContent = 'Связь с локальной программой потеряна.';
  } finally {
    polling = false;
  }
}
let ports = [],
  addresses = {},
  lastTransport = 'usb';
async function transportFields() {
  const kind = $('transport').value;
  $('addressLabel').hidden = kind === 'demo';
  const el = $('address');
  el.placeholder = kind === 'wifi' ? 'Например, 192.168.4.1:23' : 'COM3 или /dev/cu.…';
  el.value = addresses[kind] || (kind === 'usb' && ports.length ? ports[0].path : '');
  $('ports').replaceChildren();
  if (kind === 'usb') for (const p of ports) {
    const opt = htmlEl('option');
    opt.value = p.path;
    opt.label = p.label;
    $('ports').append(opt);
  }
}
$('transport').value = 'usb';
$('transport').onchange = transportFields;
async function showDevice() {
  if (!localMachine) {
    $('webExport').disabled=!project;
    if(project) $('webExport').disabled=!selection().length;
    return $('webPrint').showModal();
  }
  $('deviceError').hidden = true;
  if (!$('device').open) $('device').showModal();
  const [available, prefs] = await Promise.all([api('ports'), api('deviceprefs')]);
  ports = available;
  addresses = prefs.addresses || {};
  lastTransport = prefs.kind || 'usb';
  $('transport').value = deviceState.kind && deviceState.phase !== 'offline' ? deviceState.kind : lastTransport;
  await transportFields();
  await poll();
}
$('print').onclick = $('deviceBtn').onclick = showDevice;
$('close').onclick = () => $('device').close();
async function control(action, args = {}) {
  if (controlPending && action !== 'stop') return;
  controlPending = true;
  $('deviceError').hidden = true;
  for (const id of ['connect', 'zero', 'prep','connectHome','park','pause','go', 'drop', 'disconnect']) $(id).disabled = true;
  if (['next','resume','restart'].includes(action)) args = {
    ...args,
    index: deviceState.index,
    jobid: deviceState.jobid
  };
  try {
    renderMachine(await api('control', {
      action,
      ...args
    }));
  } catch (e) {
    msg(e);
  } finally {
    controlPending = false;
  }
}
const parkCheck = 'Проверены рабочий ноль XY (нижний левый угол поля) и высоты пера? Каретка поднимет перо и поедет в текущий рабочий X0 Y0 контроллера.';
async function connectDevice(autoPark) {
  const kind = $('transport').value,
    address = $('address').value.trim();
  if (kind !== 'demo' && !address) return msg('Укажи порт или локальный адрес.');
  if (autoPark && kind!=='demo' && !await confirmAction(parkCheck)) return;
  addresses[kind] = address;
  lastTransport = kind;
  control('connect', {
    kind, address, autoPark
  });
}
$('connect').onclick = () => connectDevice(false);
$('connectHome').onclick = () => connectDevice(true);
$('prep').onclick = () => {
  const choice = selection();
  control('prepare', {
    name: project.name,
    labels: choice.map(x => x.n),
    pages: choice.map(x => machinePage(x.page, project.settings)),
    speed: project.settings.speed
  });
};
for (const [id, action] of Object.entries({
  penup:'penup', pendown:'pendown', pause:'pause', resume:'resume', checkStatus:'status',
  go: 'next',
  drop: 'cancel',
  stop: 'stop',
  disconnect: 'disconnect'
})) $(id).onclick = () => control(action);
$('park').onclick = async () => {
  if (deviceState.phase!=='unzeroed' || await confirmAction(parkCheck)) control('park',{confirmed:true});
};
$('zero').onclick = async () => {
  if (await confirmAction('Назначить текущее положение новым началом поля XY?')) control('zero');
};
$('restart').onclick = () => control('restart');
$('unlock').onclick = async () => {
  if (await confirmAction('Машина неподвижна и причина аварии устранена? Команда $X снимет Alarm. Затем потребуется проверить привязку координат.')) control('recover',{confirmed:true});
};
$('homing').onclick = async () => {
  if (await confirmAction('На этой машине установлены и настроены концевики и проверен штатный цикл поиска нуля? Освободи путь каретки. Программа проверит $22 и запустит цикл $H.')) control('homing',{confirmed:true});
};
$('stop').onclick = () => control('stop');
for (const b of document.querySelectorAll('[data-jog]')) b.onclick = () => control('jog', {
  direction: b.dataset.jog,
  step: Number($('jogstep').value)
});
$('portalExport').onclick = () => $('export').onclick();
if(localMachine) poll();
setInterval(() => {
  if (localMachine && ($('device').open || ['printing', 'busy'].includes(deviceState.phase))) poll();
}, 420);
