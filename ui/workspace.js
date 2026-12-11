'use strict';

const coreWidgets = ['content', 'font', 'size'];
const personal={theme:window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light',width:350,order:coreWidgets.slice(),profiles:[]};
let prefsQueue=Promise.resolve();
function remember(key,value) {
  personal[key]=value;
  if(!localMachine) localStorage.setItem('plotter.'+key,JSON.stringify(value));
  else prefsQueue=prefsQueue.catch(()=>{}).then(()=>api('preference',{key,value})).catch(msg);
}
function validateMargins(m) {
  if(m==null)return [];
  if(!Array.isArray(m)||m.length>10000)throw Error('Некорректные поля листов.');
  return m.map(s=>{
    if(!s || !marginKeys.every(k=>Number.isFinite(s[k])&&s[k]>=0&&s[k]<=60))throw Error('Некорректные поля листа.');
    return marginCopy(s);
  });
}
$('scope').onchange = () => {
  setMarginMode(project, current, $('scope').value === 'all');
  change();
  refresh();
};
function theme(value) {
  const dark = value === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  $('theme').setAttribute('aria-pressed', String(dark));
  $('theme').title = dark ? 'Включить светлую тему' : 'Включить тёмную тему';
}
$('theme').onclick = () => {
  remember('theme', personal.theme === 'dark' ? 'light' : 'dark');
  theme(personal.theme);
};
$('mobileTools').onclick=()=>{
  const open=$('editor').classList.toggle('tools-open');
  $('mobileTools').setAttribute('aria-expanded',String(open));
};
const widgetNodes=Array.from(document.querySelectorAll('[data-widget]')), widgets=new Map(widgetNodes.map(n=>[n.dataset.widget,n]));
function arrange(order) {
  personal.order=[...new Set([...order.filter(k=>widgets.has(k)),...coreWidgets])];
  for(const [key,el] of widgets)el.hidden=!personal.order.includes(key);
  personal.order.forEach((key, index) => {
    const node = widgets.get(key);
    const [up, down] = node.querySelectorAll('.widget-menu button');
    up.disabled = index === 0;
    down.disabled = index === personal.order.length - 1;
    $('board').append(node);
  });
}
function updateBoard(order){arrange(order);remember('order',personal.order);}
function shiftWidget(key,direction){
  const list=personal.order.slice(),i=list.indexOf(key),j=i+direction;
  if(j<0||j>=list.length)return;
  list.splice(i,1);list.splice(j,0,key);updateBoard(list);
}
function labeled(text,title,fn) {
  const btn=htmlEl('button',text);btn.title=title;btn.setAttribute('aria-label',title);btn.onclick=fn;return btn;
}
let grabbed;
for(const [key,el] of widgets) {
  const head=el.querySelector('.widget-head'),title=head.querySelector('h2').textContent;head.draggable=true;
  const opts=htmlEl('details'),menu=htmlEl('summary','•••');menu.setAttribute('aria-label','Настроить блок «'+title+'»');
  const tray=htmlEl('div');tray.className='widget-menu';
  tray.append(labeled('Выше',title+' выше',()=>shiftWidget(key,-1)),labeled('Ниже',title+' ниже',()=>shiftWidget(key,1)));
  if(!coreWidgets.includes(key))tray.append(labeled('Убрать','Убрать '+title,()=>updateBoard(personal.order.filter(k=>k!==key))));
  opts.append(menu,tray);head.append(opts);
  tray.addEventListener('click', () => {
    opts.open = false;
    if (el.hidden) $('libraryBtn').focus();
    else menu.focus();
  });
  opts.addEventListener('toggle', () => {
    if (opts.open) for (const other of $('board').querySelectorAll('details[open]')) {
      if (other !== opts) other.open = false;
    }
  });
  head.ondragstart=e=>{
    grabbed=key;
    e.dataTransfer.setData('text/plain',key);
    e.dataTransfer.effectAllowed='move';
  };
  head.ondragend=()=>{
    grabbed=null;
    for(const node of widgets.values()) delete node.dataset.drop;
  };
  el.ondragover=e=>{
    if(!grabbed || grabbed===key) return;
    e.preventDefault();
    const rect=el.getBoundingClientRect();
    el.dataset.drop=e.clientY < rect.top+rect.height/2 ? 'before' : 'after';
  };
  el.ondragleave=e=>{if(!el.contains(e.relatedTarget)) delete el.dataset.drop;};
  el.ondrop=e=>{
    if(!grabbed || grabbed===key) return;
    e.preventDefault();
    const list=personal.order.filter(k=>k!==grabbed);
    list.splice(list.indexOf(key)+Number(el.dataset.drop==='after'),0,grabbed);
    delete el.dataset.drop;
    updateBoard(list);
    grabbed=null;
  };
}
function renderLibrary() {
  const list = $('widgetList');
  list.replaceChildren();
  for (const [key, widget] of widgets) {
    if (coreWidgets.includes(key)) continue;
    const title = widget.querySelector('h2').textContent;
    const card = htmlEl('article');
    card.className = 'tool-card';
    const preview = htmlEl('div');
    preview.className = 'tool-preview';
    preview.dataset.tool = key;
    preview.setAttribute('aria-hidden', 'true');
    if (widget.dataset.image) {
      const photo = htmlEl('img');
      photo.src = widget.dataset.image;
      photo.alt = '';
      preview.append(photo);
    }
    const description = htmlEl('details');
    description.append(htmlEl('summary', widget.dataset.intro), htmlEl('p', widget.dataset.description));
    const add = htmlEl('button');
    function showState() {
      const added = personal.order.includes(key);
      add.textContent = added ? '✓ На панели' : '＋ Добавить';
      add.setAttribute('aria-label', added ? title + ' уже на панели' : 'Добавить инструмент «' + title + '»');
      add.setAttribute('aria-disabled', String(added));
    }
    add.onclick = () => {
      if (personal.order.includes(key)) return;
      updateBoard([...personal.order, key]);
      showState();
    };
    showState();
    card.append(preview, htmlEl('h3', title), description, add);
    list.append(card);
  }
}
$('libraryBtn').onclick=()=>{renderLibrary();$('widgetLib').showModal();};
const bar=$('resizeBar');
const sidebarMin = Number(bar.getAttribute('aria-valuemin'));
const sidebarMax = Number(bar.getAttribute('aria-valuemax'));
function sidebarWidth(value) {
  personal.width = Math.round(Math.max(sidebarMin,Math.min(sidebarMax,Number(value) || sidebarMin)));
  document.documentElement.style.setProperty('--sidebar',personal.width+'px');
  bar.setAttribute('aria-valuenow',personal.width);
}
let resizeStart;
bar.onpointerdown=e=>{
  if(e.button!==0)return;
  resizeStart={x:e.clientX,width:personal.width};
  bar.setPointerCapture(e.pointerId);bar.focus();e.preventDefault();
};
bar.onpointermove=e=>{
  if(resizeStart && bar.hasPointerCapture(e.pointerId)) sidebarWidth(resizeStart.width+e.clientX-resizeStart.x);
};
bar.onlostpointercapture=()=>{if(resizeStart){resizeStart=null;remember('width',personal.width);}};
bar.onkeydown=e=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){e.preventDefault();sidebarWidth(e.key==='Home'?sidebarMin:e.key==='End'?sidebarMax:personal.width+(e.key==='ArrowRight'?10:-10));remember('width',personal.width);}};
function confirmAction(message) {
  const dialog = $('confirmAction');
  if (dialog.open) return Promise.resolve(false);
  $('confirmMessage').textContent = message;
  dialog.returnValue = 'cancel';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), {once:true});
    dialog.showModal();
  });
}

for (const dialog of document.querySelectorAll('dialog')) {
  let pressedOutside = false;
  function onBackdrop(event) {
    if (event.target !== dialog) return false;
    const rect = dialog.getBoundingClientRect();
    return event.clientX < rect.left || event.clientX >= rect.right ||
      event.clientY < rect.top || event.clientY >= rect.bottom;
  }
  dialog.addEventListener('pointerdown', e => { pressedOutside = e.isPrimary && e.button === 0 && onBackdrop(e); });
  dialog.addEventListener('pointercancel', () => { pressedOutside = false; });
  dialog.addEventListener('click', e => {
    if (pressedOutside && onBackdrop(e)) dialog.close('cancel');
    pressedOutside = false;
  });
}
document.addEventListener('pointerdown', e => {
  for (const menu of document.querySelectorAll('.widget-head details[open]')) {
    if (!menu.contains(e.target)) menu.open = false;
  }
});
for(const btn of document.querySelectorAll('[data-close]'))btn.onclick=()=>$(btn.dataset.close).close();
$('webExport').onclick=()=>$('export').onclick();
let bundledHandwriting;
async function initializeWorkspace() {
  for(const k of ['theme','width','order','models','recent']){
    try {
      const value=localStorage.getItem('plotter.'+k);
      if(value) personal[k]=JSON.parse(value);
    } catch {}
  }
  async function bundled(file) {
    const response=await fetch(file);
    if (!response.ok) throw Error('Не удалось открыть '+file);
    return importTrueType(new Uint8Array(await response.arrayBuffer()),file);
  }
  [notebookTemplate,bundledHandwriting]=await Promise.all([bundled('Notebook.ttf'),bundled('LiberationMono-Regular.ttf')]);
  bundledHandwriting.name='По умолчанию';
  const [profiles, preferences] = await Promise.all([api('profiles'),localMachine ? api('preferences') : {}]);
  await Promise.all(profiles.map(loadTrueType));
  Object.assign(personal, preferences, {profiles});
  // Preserve custom layouts from the versions with combined or optional font controls.
  if(Array.isArray(personal.order) && !personal.order.includes('font')){
    const sizeIndex = personal.order.indexOf('size');
    personal.order.splice(sizeIndex < 0 ? personal.order.indexOf('content') + 1 : sizeIndex, 0, 'font');
  }
  if(Array.isArray(personal.order) && !personal.order.includes('size')){
    personal.order.splice(Math.max(0,personal.order.indexOf('font')+1),0,'size');
  }
  theme(personal.theme);
  arrange(Array.isArray(personal.order) ? personal.order : coreWidgets);
  sidebarWidth(personal.width);
  await home();
}

window.addEventListener('DOMContentLoaded', () => initializeWorkspace().catch(msg), {once:true});
