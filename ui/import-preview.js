'use strict';

let importing=null;
function previewStatus(message) {$('importStatus').textContent=message;}
function keepOpen(s) {return importing===s && project===s.active && $('importPreview').open;}
$('file').onchange=$('svgfile').onchange=async e=>{
  const file=e.target.files[0];e.target.value='';if(!file) return;
  const s={file,active:project,sheets:[],index:0,addingDrawing:/\.(svg|png|jpe?g)$/i.test(file.name)};importing=s;
  $('importFilename').textContent=file.name;$('importPreview').showModal();$('importApply').disabled=true;
  $('importApply').textContent='Применить к проекту';
  $('pdfEditor').hidden=true;$('importBlocks').replaceChildren();previewStatus('Читаю файл…');
  try {
    if(file.size>64e6) throw Error('Файл должен быть меньше 64 МБ.');
    if(/\.pdf$/i.test(file.name)) {
      s.pdf=await openLocalPdf(file);
      if(!keepOpen(s)) {await s.pdf.destroy();return;}
      if(s.pdf.numPages>500) throw Error('Выбери PDF до 500 страниц.');
      for(let n=1;n<=s.pdf.numPages;n++){
        previewStatus('Разбор страницы '+n+' из '+s.pdf.numPages+'…');
        const page=await inspectPdfPage(s.pdf,n);
        if(!keepOpen(s)) return;
        if(n===1) s.canvas=page.canvas;
        delete page.canvas;s.sheets.push(page);
      }
      s.stage='regions';await displayPdf(s,0);
    } else {
      s.doc=s.addingDrawing ? await draftDrawing(file,s.active) : await readImport(file,s.active);if(!keepOpen(s)) return;
      await prepareReview(s);
    }
    if(keepOpen(s) && s.stage==='regions') $('importApply').disabled=false;
  } catch(e) {if(keepOpen(s)) previewStatus(e.message);}
};
$('importPreview').addEventListener('close',()=>{
  const s=importing;importing=null;s?.pdf?.destroy().catch(()=>{});
});
async function displayPdf(s,n) {
  const turn=s.renderId=(s.renderId || 0)+1;
  const c=n===s.index && s.canvas ? s.canvas : (await pdfRaster(s.pdf,n+1)).canvas;
  if(!keepOpen(s) || turn!==s.renderId) return;
  s.index=n;s.canvas=c;s.selected=null;s.adding=false;
  const page=s.sheets[n];
  $('pdfEditor').hidden=false;$('importApply').textContent='К предпросмотру листов';
  $('pdfIndex').textContent='Страница '+(n+1)+' из '+s.sheets.length;
  $('pdfPrev').disabled=n===0;$('pdfNext').disabled=n===s.sheets.length-1;
  previewStatus(page.warning || 'Подвинь рамку или потяни за край, чтобы включить подписи в чертёж.');
  paintRegions(s);editPdfText(s);
}
function editPdfText(s) {
  const page=s.sheets[s.index],list=$('importBlocks');list.replaceChildren();
  for(const block of pdfBlocks(page)) if(block.type==='text'){
    const field=htmlEl('textarea');field.rows=1;field.value=block.text;field.setAttribute('aria-label','Текст из PDF');
    field.oninput=()=>page.edits.set(block.key,field.value);
    list.append(field);
  }
  const note=htmlEl('textarea');note.rows=1;note.placeholder='Добавить текст к странице';note.value=page.extra || '';
  note.oninput=()=>page.extra=note.value;list.append(note);
}
function paintRegions(s) {
  const page=s.sheets[s.index],c=$('pdfCanvas');
  if(c.width!==s.canvas.width || c.height!==s.canvas.height){c.width=s.canvas.width;c.height=s.canvas.height;}
  const ctx=c.getContext('2d');ctx.drawImage(s.canvas,0,0);
  const thick=Math.max(2,c.width/(c.clientWidth || 600));
  for (const r of page.regions) {
    ctx.strokeStyle=r===s.selected?'#ac5725':'#257051';ctx.fillStyle=r===s.selected?'#ea96362a':'#48a2701f';
    ctx.fillRect(r.x,r.y,r.w,r.h);ctx.lineWidth=2*thick;ctx.strokeRect(r.x,r.y,r.w,r.h);
    for(const x of [r.x,r.x+r.w]) for(const y of [r.y,r.y+r.h]) {ctx.fillStyle=ctx.strokeStyle;ctx.fillRect(x-2*thick,y-2*thick,4*thick,4*thick);}
  }
  $('regionRemove').disabled=!s.selected;$('regionAdd').setAttribute('aria-pressed',String(!!s.adding));
}
$('pdfPrev').onclick=()=>displayPdf(importing,importing.index-1);
$('pdfNext').onclick=()=>displayPdf(importing,importing.index+1);
$('regionAdd').onclick=()=>{importing.adding=!importing.adding;paintRegions(importing);};
$('regionRemove').onclick=()=>{
  const s=importing,p=s.sheets[s.index];p.regions=p.regions.filter(r=>r!==s.selected);s.selected=null;paintRegions(s);editPdfText(s);
};
function pdfPoint(e) {
  const c=$('pdfCanvas'),box=c.getBoundingClientRect();
  return {x:Math.max(0,Math.min(c.width,(e.clientX-box.left)*c.width/box.width)),y:Math.max(0,Math.min(c.height,(e.clientY-box.top)*c.height/box.height))};
}
$('pdfCanvas').onpointerdown=e=>{
  const s=importing,p=s.sheets[s.index],q=pdfPoint(e),tol=9*p.w/$('pdfCanvas').clientWidth;
  let r=s.adding ? null : p.regions.slice().reverse().find(a=>q.x>=a.x-tol && q.x<=a.x+a.w+tol && q.y>=a.y-tol && q.y<=a.y+a.h+tol);
  let edge='';
  if(!r && s.adding) {r={id:crypto.randomUUID(),...q,w:1,h:1};p.regions.push(r);edge='new';s.adding=false;}
  else if(r) {
    if(Math.abs(q.x-r.x)<tol) edge+='l';else if(Math.abs(q.x-r.x-r.w)<tol) edge+='r';
    if(Math.abs(q.y-r.y)<tol) edge+='t';else if(Math.abs(q.y-r.y-r.h)<tol) edge+='b';
  }
  s.selected=r;s.drag=r?{q,original:{...r},edge}:null;
  if(r) $('pdfCanvas').setPointerCapture(e.pointerId);paintRegions(s);
};
$('pdfCanvas').onpointermove=e=>{
  const s=importing;if(!s?.drag) return;
  const {q,original:o,edge}=s.drag,r=s.selected,p=s.sheets[s.index],now=pdfPoint(e);
  let x=o.x,y=o.y,end=x+o.w,bot=y+o.h;
  if(edge==='new') {x=Math.min(q.x,now.x);y=Math.min(q.y,now.y);end=Math.max(q.x,now.x);bot=Math.max(q.y,now.y);}
  else if(!edge) {x=Math.max(0,Math.min(p.w-o.w,o.x+now.x-q.x));y=Math.max(0,Math.min(p.h-o.h,o.y+now.y-q.y));end=x+o.w;bot=y+o.h;}
  else {
    if(edge.includes('l')) x=Math.min(now.x,end-2);if(edge.includes('r')) end=Math.max(now.x,x+2);
    if(edge.includes('t')) y=Math.min(now.y,bot-2);if(edge.includes('b')) bot=Math.max(now.y,y+2);
  }
  Object.assign(r,{x,y,w:Math.max(1,end-x),h:Math.max(1,bot-y)});paintRegions(s);
};
$('pdfCanvas').onpointerup=$('pdfCanvas').onpointercancel=()=>{if(importing?.drag){importing.drag=null;editPdfText(importing);}};
async function buildPdfDocument(s) {
  let id=0;const figs={},text=[];
  const settings=s.active.settings,m=marginsFor(s.active,0);
  for(const [index,page] of s.sheets.entries()) {
    if(!keepOpen(s)) return;
    const c=index===s.index?s.canvas:(await pdfRaster(s.pdf,index+1)).canvas;
    for(const b of pdfBlocks(page)) {
      if(b.type==='text') {text.push(b.text);continue;}
      let paths;
      try { paths=cropRegion(c,b.region); }
      catch(error) {await displayPdf(s,index);throw Error('Страница '+(index+1)+'. Уточни или убери рамку. '+error.message);}
      const box=bounds(paths),width=Math.max(.1,Math.floor(Math.min(
        (settings.w-m.ml-m.mr-.5)*Math.min(1,b.region.w/page.w*1.1),(settings.h-m.mt-m.mb-.5)*(box.w || box.h)/(box.h || 1))*10)/10);
      figs[++id]={paths,width,flow:b.flow};text.push('[[рис:'+id+']]');
    }
    if(page.extra) text.push(page.extra);
  }
  return {figs,text:text.join('\n')};
}
function previewDocPage(s) {
  const box=$('importPaper');if(!box) return;
  try {
    const doc={...s.active,...s.doc},sheets=layout(doc);s.previewIndex=Math.min(s.previewIndex || 0,sheets.length-1);
    const page=sheets[s.previewIndex];box.setAttribute('viewBox','0 0 '+doc.settings.w*5+' '+doc.settings.h*5);
    box.replaceChildren(inkPath(page.paths));
    for (const f of page.figs) {
      const hit=svg('rect',{x:f.x,y:f.y,width:Math.max(f.w,1),height:Math.max(f.h,1),
        fill:'transparent','data-move':f.id});
      box.append(figureOutline(f),hit);
    }
    $('importPageNumber').textContent='Лист '+(s.previewIndex+1)+' из '+sheets.length;
    $('importPageBack').disabled=!s.previewIndex;$('importPageNext').disabled=s.previewIndex===sheets.length-1;
    $('importApply').disabled=false;previewStatus('');
  } catch(error) {box.replaceChildren();previewStatus(error.message);$('importApply').disabled=true;}
}
async function prepareReview(s) {
  if(s.doc.profile) await loadTrueType(s.doc.profile);
  if(!keepOpen(s)) return;
  s.stage='review';$('pdfEditor').hidden=true;$('importApply').textContent='Применить к проекту';
  const list=$('importBlocks');list.replaceChildren();s.previewIndex=s.addingDrawing ? current : 0;
  if(s.pdf) {
    const back=htmlEl('button','← К разметке PDF');back.onclick=async()=>{s.stage='regions';await displayPdf(s,s.index);};list.append(back);
  }
  const text=htmlEl('textarea');text.rows=7;text.value=s.doc.text;text.setAttribute('aria-label','Редактировать содержание импорта');
  text.oninput=()=>{s.doc.text=text.value;previewDocPage(s);};list.append(text);
  for(const [id,f] of Object.entries(s.doc.figs)) {
    const card=htmlEl('section');card.className='figure-card';const title=htmlEl('input');title.value=f.name || 'Чертёж '+id;
    title.setAttribute('aria-label','Название чертежа');title.oninput=()=>f.name=title.value;
    const thumb=svg('svg',{'aria-label':'Чертёж '+id});const b=bounds(f.paths);
    thumb.setAttribute('viewBox',[b.l-1,b.t-1,Math.max(2,b.w+2),Math.max(2,b.h+2)].join(' '));thumb.append(inkPath(f.paths));thumb.classList.add('import-figure');
    const remove=htmlEl('button','Удалить чертёж');remove.onclick=()=>{
      delete s.doc.figs[id];s.doc.text=text.value.split(/\r?\n/).filter(line=>line.trim()!=='[[рис:'+id+']]').join('\n');
      text.value=s.doc.text;card.remove();previewDocPage(s);
    };
    const controls=()=>{const el=figureControls(f,()=>{el.replaceWith(controls());previewDocPage(s);});return el;};
    card.append(title,thumb,controls(),remove);list.append(card);
  }
  const nav=htmlEl('div');nav.className='import-toolbar';
  for(const [id,label,delta] of [['importPageBack','←',-1],['importPageNumber','',0],['importPageNext','→',1]]) {
    const el=htmlEl(delta?'button':'output',label);el.id=id;if(delta)el.onclick=()=>{s.previewIndex+=delta;previewDocPage(s);};nav.append(el);
  }
  const paper=svg('svg',{id:'importPaper','aria-label':'Лист после импорта'});
  list.append(nav,paper);
  let move;
  paper.onpointerdown=event=>{
    const rect=event.target;
    if(event.button!==0 || !rect.dataset.move) return;
    const matrix=paper.getScreenCTM().inverse();
    const p=new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix);
    move={id:rect.dataset.move,matrix,dx:p.x-Number(rect.getAttribute('x')),dy:p.y-Number(rect.getAttribute('y'))};
    paper.setPointerCapture(event.pointerId);
    event.preventDefault();
  };
  paper.onpointermove=event=>{
    if(!move || !paper.hasPointerCapture(event.pointerId)) return;
    const p=new DOMPoint(event.clientX,event.clientY).matrixTransform(move.matrix);
    s.doc.figs[move.id].position={page:s.previewIndex,x:p.x-move.dx,y:p.y-move.dy};
    previewDocPage(s);
  };
  paper.onlostpointercapture=()=>{move=null;};
  previewDocPage(s);
}
$('importApply').onclick=async()=>{
  const s=importing;if(s.busy) return;s.busy=true;$('importApply').disabled=true;
  try {
    if(s.stage==='regions') {
      previewStatus('Подготовка чертежей…');s.doc=await buildPdfDocument(s);
      if(keepOpen(s)) await prepareReview(s);
    } else {
      if(!keepOpen(s)) return;
      const applied=await applyImport(s.doc,s.file,s.active,s.addingDrawing);
      if(keepOpen(s) && applied) $('importPreview').close();
    }
  } catch(error) {if(keepOpen(s)) previewStatus(error.message);}
  finally {s.busy=false;if(keepOpen(s) && (s.stage!=='review' || !$('importStatus').textContent)) $('importApply').disabled=false;}
};
