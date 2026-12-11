'use strict';

const fontCache = new Map();
const emptyGlyphs = {book:{}, marks:{}, variants:{}, pairs:{}, capDigits:{}, textMarks:{}};
const fontBytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
function fontBase64(bytes) {
  let s = '';
  for (let i=0; i<bytes.length; i+=8192) s += String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(s);
}
function isOpenType(bytes) {
  return bytes[0] === 79 && bytes[1] === 84 && bytes[2] === 84 && bytes[3] === 79;
}
function fontTables(bytes, cff = isOpenType(bytes)) {
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if (bytes.length < 12 || view.getUint32(0) !== (cff ? 0x4f54544f : 0x10000)) throw Error('Выбери шрифт TTF или OTF.');
  const tables = new Map();
  for (let n=0; n<view.getUint16(4); n++) {
    const i=12+n*16, tag=String.fromCharCode(...bytes.subarray(i,i+4));
    const offset=view.getUint32(i+8), size=view.getUint32(i+12);
    if (offset+size>bytes.length || tables.has(tag)) throw Error('Повреждён файл TTF.');
    tables.set(tag,bytes.slice(offset,offset+size));
  }
  for(const name of ['head','cmap','name','hmtx','maxp','hhea',...(cff ? [tables.has('CFF2') ? 'CFF2' : 'CFF '] : ['glyf','loca'])]) {
    if(!tables.has(name)) throw Error('В TTF отсутствует таблица '+name+'.');
  }
  return tables;
}
function checksum(bytes) {
  let sum=0;
  for(let i=0;i<bytes.length;i+=4) sum=(sum+((bytes[i]<<24)|(bytes[i+1]<<16)|(bytes[i+2]<<8)|bytes[i+3]))>>>0;
  return sum;
}
function packFont(tables) {
  const tags=[...tables.keys()].sort(), directory=12+tags.length*16;
  const bytes=new Uint8Array(directory+tags.reduce((n,t)=>n+Math.ceil(tables.get(t).length/4)*4,0));
  const view=new DataView(bytes.buffer), power=Math.floor(Math.log2(tags.length));
  view.setUint32(0,tables.has('CFF ') || tables.has('CFF2') ? 0x4f54544f : 0x10000);view.setUint16(4,tags.length);view.setUint16(6,16*2**power);
  view.setUint16(8,power);view.setUint16(10,16*tags.length-16*2**power);
  let pos=directory, head;
  tags.forEach((tag,n)=>{
    const data=tables.get(tag), row=12+n*16;
    bytes.set(data,pos);
    if(tag==='head'){head=pos;view.setUint32(pos+8,0);}
    bytes.set([...tag].map(c=>c.charCodeAt(0)),row);
    view.setUint32(row+4,checksum(bytes.subarray(pos,pos+data.length)));
    view.setUint32(row+8,pos);view.setUint32(row+12,data.length);
    pos+=Math.ceil(data.length/4)*4;
  });
  view.setUint32(head+8,(0xb1b0afba-checksum(bytes))>>>0);
  return bytes;
}
function parseOutlines(bytes) {
  // Native shaping handles layout. The outline reader only needs static geometry and metrics.
  const tables=fontTables(bytes);
  for(const tag of ['GSUB','GPOS','GDEF','kern','fvar','gvar']) tables.delete(tag);
  if (tables.delete('CFF2')) {
    // Metadata only. The native font engine draws variable CFF2 glyphs.
    const count = new DataView(tables.get('maxp').buffer).getUint16(4);
    tables.set('glyf',new Uint8Array(0)); tables.set('loca',new Uint8Array(4*(count+1)));
    new DataView(tables.get('head').buffer).setInt16(50,1);
  }
  return opentype.parse(packFont(tables).buffer);
}
async function loadTrueType(profile) {
  if(!profile?.ttf) return;
  if(fontCache.has(profile.ttf)) return fontCache.get(profile.ttf).ready;
  const bytes=fontBytes(profile.ttf), font=parseOutlines(bytes);
  const family='PlotterFont'+crypto.randomUUID().replaceAll('-','');
  const entry={font,words:new Map()};
  entry.ready=(async()=>{
    const face=await new FontFace(family,bytes).load();
    document.fonts.add(face);
    const ctx=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
    ctx.font='80px '+family;
    const lower=['х','x','а'].find(c=>font.charToGlyphIndex(c));
    entry.height=lower ? ctx.measureText(lower).actualBoundingBoxAscent || 40 : 40;
    entry.ctx=ctx;entry.family=family;
  })();
  fontCache.set(profile.ttf,entry);
  try {await entry.ready;} catch(e){fontCache.delete(profile.ttf);throw e;}
}
async function importTrueType(bytes,fileName) {
  const tables=fontTables(bytes);
  if(tables.has('Pltr')) return readHandwritingFile(JSON.parse(new TextDecoder().decode(tables.get('Pltr'))));
  const font=parseOutlines(bytes), names=font.names.fontFamily || {};
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  const id='ttf-'+Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('');
  const profile={id,name:String(names.ru || names.en || Object.values(names)[0] || fileName.replace(/\.(ttf|otf)$/i,'') || 'Почерк').slice(0,70),
    stretch:1,slant:0,ttf:fontBase64(bytes),letters:{},glyphs:emptyGlyphs};
  await loadTrueType(profile);
  return profile;
}
function ttfLines(text,mm,width,profile) {
  const entry=fontCache.get(profile.ttf), ctx=entry.ctx, factor=mm*3.5/7.5/entry.height;
  const lines=[];let line=[], x=0, offset=0;
  function newline(){lines.push(line);line=[];x=0;}
  function add(word){
    if(!line.length) line.startIndex=offset;
    line.push({word,x});
    x+=ctx.measureText(word).width;
    offset+=word.length;
  }
  for(const token of text.match(/\s+|\S+/gu)||[]){
    if(/^\s/u.test(token)){x+=ctx.measureText(token).width;offset+=token.length;continue;}
    const run=ctx.measureText(token).width;
    if(line.length && (x+run)*factor>width)newline();
    if(run*factor<=width){add(token);continue;}
    let part='';
    for(const c of token){
      if(part && (x+ctx.measureText(part+c).width)*factor>width){add(part);newline();part='';}
      part+=c;
    }
    if(part)add(part);
  }
  newline();
  return {lines,factor};
}
function ttfPaths(line,factor,profile) {
  const entry=fontCache.get(profile.ttf), paths=[];
  for(const {word,x} of line){
    let strokes=entry.words.get(word);
    if(!strokes){
      const ctx=entry.ctx, m=ctx.measureText(word), left=Math.ceil(m.actualBoundingBoxLeft)+8, top=Math.ceil(m.actualBoundingBoxAscent)+8;
      const w=Math.max(16,left+Math.ceil(m.actualBoundingBoxRight)+8),h=Math.max(16,top+Math.ceil(m.actualBoundingBoxDescent)+8);
      if(w*h>8e6)throw Error('Строка шрифта слишком велика для предпросмотра.');
      ctx.canvas.width=w;ctx.canvas.height=h;ctx.font='80px '+entry.family;
      ctx.fillText(word,left,top);
      const data=ctx.getImageData(0,0,w,h).data;
      strokes=data.some((v,i)=>i%4===3 && v>48) ? rasterLines(data,w,h,true).map(p=>p.map(([a,b])=>[a-left,b-top])) : [];
      if(entry.words.size>=384)entry.words.delete(entry.words.keys().next().value);
      entry.words.set(word,strokes);
    }
    paths.push(...strokes.map(p=>p.map(([a,b])=>[(a+x)*factor,b*factor])));
  }
  return paths;
}

function namedTable(bytes,name) {
  const view=new DataView(bytes.buffer,bytes.byteOffset), rows=[], strings=[];
  const ps='Plotter-'+Array.from(name,c=>c.codePointAt(0).toString(16)).join('').slice(0,52);
  // Preserve copyright, license and other name records in their original encoding.
  for(let i=0;i<view.getUint16(2);i++){
    const r=6+i*12, id=view.getUint16(r+6), lang=view.getUint16(r+4);
    if([1,2,3,4,6,16,17,21,22].includes(id)||lang>=0x8000)continue;
    const start=view.getUint16(4)+view.getUint16(r+10);
    rows.push([view.getUint16(r),view.getUint16(r+2),lang,id]);
    strings.push(bytes.slice(start,start+view.getUint16(r+8)));
  }
  for(const [id,value] of [[1,name],[2,'Regular'],[3,ps],[4,name],[6,ps]]){
    const data=new Uint8Array(value.length*2), dv=new DataView(data.buffer);
    for(let i=0;i<value.length;i++)dv.setUint16(2*i,value.charCodeAt(i));
    rows.push([3,1,0x409,id]);strings.push(data);
  }
  const header=6+rows.length*12, out=new Uint8Array(header+strings.reduce((n,b)=>n+b.length,0)), dv=new DataView(out.buffer);
  dv.setUint16(2,rows.length);dv.setUint16(4,header);let pos=header;
  const order=rows.map((r,i)=>i).sort((a,b)=>{for(let k=0;k<4;k++)if(rows[a][k]!==rows[b][k])return rows[a][k]-rows[b][k];return 0;});
  order.forEach((i,j)=>{
    [...rows[i],strings[i].length,pos-header].forEach((v,k)=>dv.setUint16(6+j*12+k*2,v));
    out.set(strings[i],pos);pos+=strings[i].length;
  });
  return out;
}
function encodeOutlines(tables,glyphs,profile) {
  const chunks=[],loca=new Uint8Array(4*(glyphs.length+1)),metrics=new Uint8Array(4*glyphs.length);
  const lv=new DataView(loca.buffer),mv=new DataView(metrics.buffer);
  let length=0,maxPoints=0,maxContours=0,xMin=0,yMin=0,xMax=0,yMax=0,maxAdvance=0,minLeft=32767,minRight=32767,maxExtent=-32768;
  glyphs.forEach(({points,advance},index)=>{
    const coords=points.map(p=>({...p,x:Math.round(p.x*profile.stretch+p.y*profile.slant),y:Math.round(p.y)}));
    const ends=[];let l=32767,b=32767,r=-32768,t=-32768;
    coords.forEach((p,i)=>{
      if(p.lastPointOfContour)ends.push(i);
      l=Math.min(l,p.x);b=Math.min(b,p.y);r=Math.max(r,p.x);t=Math.max(t,p.y);
    });
    if(!coords.length)l=b=r=t=0;
    if(coords.length>65535 || l< -32768 || b< -32768 || r>32767 || t>32767)throw Error('Размер контура выходит за диапазон TrueType.');
    lv.setUint32(4*index,length);
    const aw=Math.round(advance*profile.stretch);
    mv.setUint16(index*4,aw);mv.setInt16(index*4+2,l);
    maxAdvance=Math.max(maxAdvance,aw);minLeft=Math.min(minLeft,l);minRight=Math.min(minRight,aw-r);maxExtent=Math.max(maxExtent,r);
    if(!coords.length)return;
    const size=12+2*ends.length+5*coords.length, bytes=new Uint8Array(size+(size%2)), d=new DataView(bytes.buffer);
    [ends.length,l,b,r,t].forEach((v,i)=>d.setInt16(i*2,v));
    ends.forEach((v,i)=>d.setUint16(10+i*2,v));
    let offset=12+2*ends.length,lastX=0,lastY=0;
    coords.forEach((p,i)=>{
      const dx=p.x-lastX,dy=p.y-lastY;
      if(Math.abs(dx)>32767 || Math.abs(dy)>32767)throw Error('Слишком большое смещение точек TTF.');
      bytes[offset+i]=Number(p.onCurve);d.setInt16(offset+coords.length+i*2,dx);
      d.setInt16(offset+3*coords.length+i*2,dy);lastX=p.x;lastY=p.y;
    });
    length+=bytes.length;chunks.push(bytes);maxPoints=Math.max(maxPoints,coords.length);maxContours=Math.max(maxContours,ends.length);
    xMin=Math.min(xMin,l);yMin=Math.min(yMin,b);xMax=Math.max(xMax,r);yMax=Math.max(yMax,t);
  });
  lv.setUint32(4*glyphs.length,length);
  const glyf=new Uint8Array(length);let off=0;
  for(const c of chunks){glyf.set(c,off);off+=c.length;}
  tables.set('glyf',glyf);tables.set('loca',loca);tables.set('hmtx',metrics);
  const maxp=new Uint8Array(32),md=new DataView(maxp.buffer);
  md.setUint32(0,0x10000);md.setUint16(4,glyphs.length);md.setUint16(6,maxPoints);md.setUint16(8,maxContours);md.setUint16(14,1);
  tables.set('maxp',maxp);
  const head=new DataView(tables.get('head').buffer),hhea=new DataView(tables.get('hhea').buffer);
  head.setInt16(50,1);[xMin,yMin,xMax,yMax].forEach((n,i)=>head.setInt16(36+i*2,n));
  hhea.setUint16(34,glyphs.length);hhea.setUint16(10,maxAdvance);
  [minLeft,minRight,maxExtent].forEach((n,i)=>hhea.setInt16(12+i*2,n));
}
function legacyTrueType(profile) {
  const model=[], glyphs=[];
  function add(name,unicode,advance,points){
    glyphs.push(new opentype.Glyph({name,unicode,advanceWidth:advance,path:new opentype.Path()}));
    model.push({points,advance});
  }
  add('.notdef',undefined,500,[]);add('space',32,330,[]);
  const g=profile.glyphs, chars=new Set([...Object.keys(g.book),...Object.keys(g.marks),...Object.keys(g.variants),...Object.keys(profile.letters)]);
  for(const c of chars){
    if([...c].length!==1 || c===' ')continue;
    const form=profile.letters[c]||g.book[c+'.isol']||g.book[c]||g.variants[c]?.[0]||g.marks[c];
    if(!form)continue;
    const points=[];
    for(const stroke of form.p){
      const ps=flatten(stroke,1);
      if(ps.length<2)continue;
      const left=[],right=[];
      for(let i=0;i<ps.length;i++){
        const a=ps[Math.max(0,i-1)], b=ps[Math.min(ps.length-1,i+1)],len=Math.hypot(b[0]-a[0],b[1]-a[1])||1;
        const nx=-(b[1]-a[1])/len*.65,ny=(b[0]-a[0])/len*.65;
        left.push([ps[i][0]+nx,ps[i][1]+ny]);right.push([ps[i][0]-nx,ps[i][1]-ny]);
      }
      const polygon=[...right,...left.reverse()];
      polygon.forEach(([x,y],i)=>points.push({x:x*15,y:-y*15,onCurve:true,lastPointOfContour:i===polygon.length-1}));
    }
    add('uni'+c.codePointAt(0).toString(16),c.codePointAt(0),Math.round(form.w*15),points);
  }
  const font=new opentype.Font({familyName:'Plotter Handwriting',styleName:'Regular',unitsPerEm:1000,ascender:800,descender:-200,glyphs});
  const tables=fontTables(new Uint8Array(font.toArrayBuffer()),true);
  tables.delete('CFF ');encodeOutlines(tables,model,profile);
  tables.set('name',namedTable(tables.get('name'),profile.name));
  tables.set('Pltr',new TextEncoder().encode(writeHandwritingFile(profile)));
  return packFont(tables);
}
// Convert CFF cubic contours to a polyline within one font unit for static TTF export.
function cffPoints(path) {
  const points = [];
  let previous, start;
  const put = (x,y) => { points.push({x,y,onCurve:true}); previous=[x,y]; };
  function cubic(a,b,c,d,depth=0) {
    const err = Math.max(...[0,1].flatMap(k=>[Math.abs(3*b[k]-2*a[k]-d[k]),Math.abs(3*c[k]-a[k]-2*d[k])]));
    if (err < 2 || depth >= 12) { put(...d); return; }
    const mid=(p,q)=>[(p[0]+q[0])/2,(p[1]+q[1])/2];
    const ab=mid(a,b),bc=mid(b,c),cd=mid(c,d),e=mid(ab,bc),f=mid(bc,cd),m=mid(e,f);
    cubic(a,ab,e,m,depth+1); cubic(m,f,cd,d,depth+1);
  }
  function finish() {
    if (start === undefined) return;
    if (points.length>start+1 && previous[0]===points[start].x && previous[1]===points[start].y) points.pop();
    points.at(-1).lastPointOfContour=true; start=undefined;
  }
  for (const c of path.commands) {
    if (c.type==='M') {finish();start=points.length;put(c.x,c.y);}
    else if(c.type==='L') put(c.x,c.y);
    else if(c.type==='C') cubic(previous,[c.x1,c.y1],[c.x2,c.y2],[c.x,c.y]);
    else if(c.type==='Z') finish();
  }
  finish(); return points;
}
function exportTrueType(profile) {
  if(!profile.ttf)return legacyTrueType(profile);
  const bytes=fontBytes(profile.ttf), font=fontCache.get(profile.ttf)?.font || parseOutlines(bytes), tables=fontTables(bytes);
  const family=font.names.fontFamily || {};
  const renamed=profile.name!==(family.ru || family.en || Object.values(family)[0]);
  const transformed=profile.stretch!==1 || profile.slant!==0;
  if(!renamed && !transformed)return bytes;
  tables.delete('DSIG');
  if(renamed)tables.set('name',namedTable(tables.get('name'),profile.name));
  if(transformed){
    if(tables.has('CFF2')) throw Error('Для экспорта переменного OTF с изменённой геометрией используй статическую версию шрифта.');
    const cff=tables.delete('CFF ');
    const glyphs=[];
    for(let i=0;i<font.numGlyphs;i++){
      const g=font.glyphs.get(i);
      void g.path; // Resolves composite outlines and their component transforms.
      glyphs.push({points:cff ? cffPoints(g.path) : g.points || [],advance:g.advanceWidth});
    }
    encodeOutlines(tables,glyphs,profile);
    for(const tag of ['fvar','gvar','avar','HVAR','VVAR','MVAR','cvar','STAT','hdmx','LTSH','VDMX','cvt ','prep','fpgm','EBDT','EBLC','sbix'])tables.delete(tag);
  }
  return packFont(tables);
}
