'use strict';

const figureFlowLabels={alone:'Отдельная строка',left:'Текст слева',right:'Текст справа',both:'С двух сторон'};
function flowIcon(mode) {
  const icon=svg('svg',{viewBox:'0 0 48 36','aria-hidden':'true'});
  const x={alone:16,left:29,right:3,both:16}[mode];
  const lines=['M3 4H45','M3 32H45'];
  for(const y of [12,18,24]) {
    if(mode==='left' || mode==='both') lines.push('M3 '+y+'H'+(x-3));
    if(mode==='right' || mode==='both') lines.push('M'+(x+18)+' '+y+'H45');
  }
  icon.append(svg('path',{d:lines.join(' '),fill:'none',stroke:'currentColor','stroke-width':1.5}),
    svg('rect',{x,y:9,width:15,height:18,rx:2,fill:'none',stroke:'currentColor'}),
    svg('path',{d:'M'+(x+2)+' 24l5-9 5 9z',fill:'currentColor'}));
  return icon;
}
function numericField(title,value,min,max,callback) {
  const label=htmlEl('label',title), input=htmlEl('input');input.type='number';input.step='.1';
  input.min=min;input.max=max;input.value=value;
  input.onchange=()=>{if(input.value && input.reportValidity()) callback(+input.value);};
  label.append(input);return label;
}
function figureControls(f,commit) {
  const box=htmlEl('div');box.className='figure-options';
  box.append(numericField('Ширина, кл.',f.width,.1,42,n=>{f.width=n;commit();}));
  const modes=htmlEl('div');modes.className='flow-choices';
  for(const [key,title] of Object.entries(figureFlowLabels)) {
    const b=htmlEl('button');b.type='button';b.title=title;b.setAttribute('aria-label',title);
    b.setAttribute('aria-pressed',String((f.flow || 'alone')===key));b.append(flowIcon(key),htmlEl('span',title));
    b.onclick=()=>{f.flow=key;commit();};modes.append(b);
  }
  const pad=htmlEl('details');pad.className='figure-padding';pad.open=Boolean(f._settingsOpen);
  pad.append(htmlEl('summary','Отступы, кл.'));
  pad.ontoggle=()=>{Object.defineProperty(f,'_settingsOpen',{value:pad.open,configurable:true,writable:true});};
  const fields=htmlEl('div');fields.className='padding-fields';
  for(const [key,title] of Object.entries({top:'Сверху',bottom:'Снизу',left:'Слева',right:'Справа'})) {
    fields.append(numericField(title,f.padding?.[key] || 0,0,60,n=>{(f.padding ||= {})[key]=n;commit();}));
  }
  pad.append(fields);box.append(modes,pad);return box;
}
function figureOutline(f) {
  return svg('rect',{x:f.l,y:f.t,width:f.r-f.l,height:f.b-f.t,fill:'none',stroke:'#9a7850',
    'stroke-dasharray':'3 3','stroke-width':1,'vector-effect':'non-scaling-stroke','pointer-events':'none'});
}
function renderFigureCards() {
  const list=$('figtools');list.replaceChildren();
  const commit=()=>{change();refresh();};
  const markers = new Set(project.text.split(/\r?\n/).map(line=>line.trim()));
  for(const [id,f] of Object.entries(project.figs)) {
    const marker='[[рис:'+id+']]';
    if(!markers.has(marker)) continue;
    const index=pages.findIndex(p=>p.figs.some(rect=>rect.id===id));
    const card=htmlEl('section');card.className='figure-card';
    const caption=htmlEl('div');caption.className='figure-caption';
    const pageButton=htmlEl('button','Лист '+(index>=0 ? index+1 : '—'));
    pageButton.disabled=index<0;pageButton.onclick=()=>navigatePage(index);
    caption.append(htmlEl('strong','Чертёж '+id),pageButton);
    const name=htmlEl('input');name.setAttribute('aria-label','Название чертежа '+id);
    name.placeholder='Название';name.value=f.name || '';name.maxLength=80;
    name.onchange=()=>{f.name=name.value.trim();change();};
    const del=htmlEl('button','Удалить');del.onclick=()=>{
      delete project.figs[id];project.text=project.text.split(/\r?\n/).filter(line=>line.trim()!==marker).join('\n');
      $('text').value=project.text;commit();
    };
    card.append(caption,name,figureControls(f,commit));
    if(pages.length>1 && index>=0) {
      const field=htmlEl('label','Переместить на лист'),select=htmlEl('select');
      for(let i=0;i<pages.length;i++) select.add(new Option(String(i+1),String(i)));
      select.value=String(index);select.onchange=()=>{
        const rect=pages[index].figs.find(r=>r.id===id);
        f.position={page:Number(select.value),x:rect.x,y:rect.y};current=f.position.page;commit();
      };
      field.append(select);card.append(field);
    }
    card.append(del);list.append(card);
  }
}
function showDrawingWidget() {
  if(!personal.order.includes('drawings')) updateBoard([...personal.order,'drawings']);
}
