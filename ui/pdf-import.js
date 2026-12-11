'use strict';
// PDF.js renders and reads the text layer locally. Bounds below are in rendered page pixels.
const inside=(word,r)=>word.x+word.w/2>=r.x && word.x+word.w/2<=r.x+r.w && word.y+word.h/2>=r.y && word.y+word.h/2<=r.y+r.h;
function union(a,b) {
  const x=Math.min(a.x,b.x),y=Math.min(a.y,b.y);
  return {x,y,w:Math.max(a.x+a.w,b.x+b.w)-x,h:Math.max(a.y+a.h,b.y+b.h)-y};
}
function nearby(a,b,gap) {
  return a.x<=b.x+b.w+gap && b.x<=a.x+a.w+gap && a.y<=b.y+b.h+gap && b.y<=a.y+a.h+gap;
}
function detectDrawings(canvas,words) {
  const cell=5,w=Math.ceil(canvas.width/cell),h=Math.ceil(canvas.height/cell);
  const c=document.createElement('canvas');c.width=canvas.width;c.height=canvas.height;
  const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(canvas,0,0);
  ctx.fillStyle='white';
  for(const a of words) ctx.fillRect(a.x-1,a.y-1,a.w+2,a.h+2);
  const pixels=ctx.getImageData(0,0,c.width,c.height).data,mask=new Uint8Array(w*h);
  for(let y=0;y<c.height;y+=2) for(let x=0;x<c.width;x+=2) {
    const i=4*(y*c.width+x);
    if(Math.min(pixels[i],pixels[i+1],pixels[i+2])<180) mask[Math.floor(y/cell)*w+Math.floor(x/cell)]=1;
  }
  const boxes=[];
  for(let i=0;i<mask.length;i++) {
    if(!mask[i]) continue;
    const queue=[i];mask[i]=0;let left=w,top=h,right=0,bottom=0;
    for(let n=0;n<queue.length;n++) {
      const px=queue[n]%w,py=Math.floor(queue[n]/w);
      left=Math.min(left,px);right=Math.max(right,px);top=Math.min(top,py);bottom=Math.max(bottom,py);
      for(let y=Math.max(0,py-1);y<=Math.min(h-1,py+1);y++) for(let x=Math.max(0,px-1);x<=Math.min(w-1,px+1);x++){
        const j=y*w+x;if(mask[j]) {mask[j]=0;queue.push(j);}
      }
    }
    const box={x:left*cell,y:top*cell,w:(right-left+1)*cell,h:(bottom-top+1)*cell};
    if(Math.max(box.w,box.h)>=30 && queue.length>=6) boxes.push(box);
  }
  const groups=[];
  for(let b of boxes) {
    for(let i=groups.length-1;i>=0;i--) if(nearby(b,groups[i],12)) b=union(b,groups.splice(i,1)[0]);
    groups.push(b);
  }
  return groups.filter(b=>b.w>=18 && b.h>=18).map(area=>{
    let box=area;
    for(const word of words) if(word.text.length<=8 && nearby(area,word,Math.max(8,word.h*.8))) box=union(box,word);
    const x=Math.max(0,box.x-3), y=Math.max(0,box.y-3);
    return {x,y,w:Math.min(canvas.width-x,box.w+6),h:Math.min(canvas.height-y,box.h+6)};
  });
}
async function pdfRaster(source,n) {
  const page=await source.getPage(n),at=page.getViewport({scale:1});
  const viewport=page.getViewport({scale:Math.min(2.4,1500/Math.max(at.width,at.height))});
  const canvas=document.createElement('canvas');canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
  await page.render({canvas,viewport,background:'white'}).promise;
  return {canvas,viewport,page};
}
let pdfModule;
async function openLocalPdf(file) {
  pdfModule ||= await import('./pdf-assets/pdf.min.mjs');
  pdfModule.GlobalWorkerOptions.workerSrc=new URL('./pdf-assets/pdf.worker.min.mjs',document.baseURI).href;
  const asset=new URL('./pdf-assets/',document.baseURI).href;
  return pdfModule.getDocument({data:await file.arrayBuffer(),isEvalSupported:false,cMapUrl:asset+'cmaps/',cMapPacked:true,
    standardFontDataUrl:asset+'standard_fonts/',wasmUrl:asset+'wasm/',useWorkerFetch:true}).promise;
}
async function inspectPdfPage(source,n) {
  const {canvas,viewport,page}=await pdfRaster(source,n);
  const content=await page.getTextContent(),words=[];
  for(const item of content.items) {
    if(!item.str?.trim()) continue;
    const m=pdfModule.Util.transform(viewport.transform,item.transform),style=content.styles[item.fontName];
    const h=Math.hypot(m[2],m[3]),width=item.width*viewport.scale;
    const ascent=Number.isFinite(style?.ascent)?style.ascent:.85;
    for(const part of item.str.matchAll(/\S+/gu)) {
      const start=part.index/item.str.length*width,end=(part.index+part[0].length)/item.str.length*width;
      const dir=Math.atan2(m[1],m[0]),xx=Math.cos(dir),yy=Math.sin(dir);
      const points=[[start,-ascent*h],[end,-ascent*h],[start,(1-ascent)*h],[end,(1-ascent)*h]].map(([u,v])=>[m[4]+xx*u-yy*v,m[5]+yy*u+xx*v]);
      const b=bounds([points]);words.push({text:part[0],x:b.l,y:b.t,w:Math.max(1,b.w),h:Math.max(1,b.h)});
    }
  }
  let warning='';
  if(!words.length && localMachine) {
    try {
      const result=await api('ocr',{data:canvas.toDataURL('image/png').split(',')[1]});
      words.push(...result.map(w=>({text:w.text,x:w.x*canvas.width,y:w.y*canvas.height,w:w.w*canvas.width,h:w.h*canvas.height})));
    } catch {warning='Распознавание текста недоступно. Можно выделить чертёж и вписать текст вручную.';}
  } else if(!words.length) warning='Для автоматического распознавания скана открой настольную версию.';
  const regions=detectDrawings(canvas,words).map(r=>({...r,id:crypto.randomUUID()}));
  if(!words.length && !regions.length && warning) regions.push({id:crypto.randomUUID(),x:0,y:0,w:canvas.width,h:canvas.height});
  words.forEach((v,i)=>v.id=i);
  page.cleanup();
  return {w:canvas.width,h:canvas.height,words,regions,edits:new Map(),warning,canvas};
}
function pdfBlocks(page) {
  const outside=page.words.filter(word=>!page.regions.some(r=>inside(word,r)));
  const rows=[];
  for(const word of outside.slice().sort((a,b)=>a.y-b.y || a.x-b.x)) {
    const mid=word.y+word.h/2;
    let row=rows.slice(-10).find(r=>Math.abs(mid-r.mid)<Math.max(2,word.h*.5) && nearby(r.box,word,Math.max(15,word.h*1.6)));
    if(!row) {row={mid,words:[],box:word};rows.push(row);}
    row.words.push(word);row.box=union(row.box,word);
  }
  const blocks=rows.map(row=>{
    row.words.sort((a,b)=>a.x-b.x);
    const key=row.words.map(w=>w.id).join('-');
    return {...row.box,key,type:'text',text:page.edits.get(key) ?? row.words.map(w=>w.text).join(' ')};
  });
  const result=[];
  for(const r of page.regions) {
    const alongside=blocks.filter(b=>!b.figure && b.y+b.h>r.y && b.y<r.y+r.h && (b.x+b.w<=r.x+2 || b.x>=r.x+r.w-2));
    const left=alongside.some(b=>b.x<r.x),right=alongside.some(b=>b.x>r.x);
    alongside.forEach(b=>b.figure=r.id);
    result.push({type:'figure',region:r,x:r.x,y:Math.min(r.y,...alongside.map(b=>b.y)),
      flow:left&&right?'both':left?'left':right?'right':'alone',alongside});
  }
  const groups=[...result,...blocks.filter(b=>!b.figure)].sort((a,b)=>Math.abs(a.y-b.y)<3?a.x-b.x:a.y-b.y);
  return groups.flatMap(b=>b.type==='figure' ? [b,...b.alongside.sort((a,c)=>a.y-c.y || a.x-c.x)] : [b]);
}
function cropRegion(canvas,r) {
  const c=document.createElement('canvas'),scale=Math.min(1,1000/Math.max(r.w,r.h));
  c.width=Math.max(2,Math.round(r.w*scale));c.height=Math.max(2,Math.round(r.h*scale));
  const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(canvas,r.x,r.y,r.w,r.h,0,0,c.width,c.height);
  return rasterLines(ctx.getImageData(0,0,c.width,c.height).data,c.width,c.height);
}
