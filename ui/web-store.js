'use strict';
// Browser repository. The local controller edition uses the same UI with its HTTP adapter.
let browserDatabase;
function database() {
  if (!browserDatabase) browserDatabase = new Promise((resolve,reject) => {
    const req = indexedDB.open('plotter-interface',2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects',{keyPath:'id'});
      if (!db.objectStoreNames.contains('preferences')) db.createObjectStore('preferences');
      db.createObjectStore('profiles',{keyPath:'id'});
    };
    req.onsuccess = () => {
      req.result.onversionchange = () => { req.result.close(); browserDatabase = undefined; };
      resolve(req.result);
    };
    req.onblocked = () => msg('Закрой другие вкладки редактора для обновления хранилища.');
    req.onerror = () => reject(req.error);
  });
  return browserDatabase;
}
function result(request) {
  return new Promise((resolve,reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function browserRepo(action, data) {
  const db = await database();
  if (['profiles','save-profile','delete-profile'].includes(action)) return browserProfiles(db, action, data);
  const tx = db.transaction(['projects','preferences'],action==='save'?'readwrite':'readonly');
  const projects = tx.objectStore('projects'), prefs = tx.objectStore('preferences');
  if (action === 'list') {
    const [all,defaults] = await Promise.all([result(projects.getAll()),result(prefs.get('defaults'))]);
    return {projects:all.sort((a,b)=>b.date.localeCompare(a.date)), defaults};
  }
  if (action === 'open') return result(projects.get(data.id));
  const old = await result(projects.get(data.id));
  if ((old?.rev || 0) !== data.rev) throw Error('Проект открыт в другом окне. Открой актуальную версию.');
  const rev = data.rev + 1;
  projects.put({...data,rev});
  prefs.put(data.settings,'defaults');
  await new Promise((resolve,reject) => {
    tx.oncomplete=resolve;
    tx.onerror=tx.onabort=()=>reject(tx.error || Error('Сохранение прервано.'));
  });
  return {rev};
}
async function browserProfiles(db, action, data) {
  const tx = db.transaction(['preferences','profiles'], 'readwrite');
  const prefs = tx.objectStore('preferences'), catalog = tx.objectStore('profiles');
  if (!await result(prefs.get('handwritingMigrated'))) {
    let legacy = await result(prefs.get('profiles'));
    if (!Array.isArray(legacy)) {
      try { legacy = JSON.parse(localStorage.getItem('plotter.profiles')); } catch {}
    }
    catalog.put({...notebookTemplate, rev:0});
    for (const p of Array.isArray(legacy) ? legacy : []) {
      catalog.put({...p, glyphs:p.glyphs || notebookTemplate.glyphs, rev:p.rev || 0});
    }
    prefs.put(true, 'handwritingMigrated');
  }
  if (!await result(prefs.get('monoDefaultInstalled'))) {
    if (await result(catalog.getKey(bundledHandwriting.id)) === undefined) catalog.put({...bundledHandwriting,rev:0});
    prefs.put(true,'monoDefaultInstalled');
  }
  let response;
  if (action === 'delete-profile') {
    const current=await result(catalog.get(data.id));
    if (!current || current.rev!==data.expectedRev) throw Error('Список почерков изменился. Открой его заново.');
    catalog.delete(data.id);response={};
  } else if (action === 'save-profile') {
    const old = await result(catalog.get(data.profile.id));
    if ((old?.rev ?? null) !== data.expectedRev) throw Error('Почерк изменился в другом окне. Обнови страницу перед сохранением.');
    const profile = {...data.profile, rev:(old?.rev || 0)+1};
    catalog.put(profile);
    response = {profile};
  } else response = await result(catalog.getAll());
  await new Promise((resolve,reject) => {
    tx.oncomplete = resolve;
    tx.onerror = tx.onabort = () => reject(tx.error || Error('Не удалось сохранить почерк.'));
  });
  return response;
}
const encoder = new TextEncoder(), decoder = new TextDecoder();
function zipPages(files) {
  const chunks=[], directory=[];
  let offset=0, size=0;
  function header(length,signature) {
    const bytes=new Uint8Array(length), v=new DataView(bytes.buffer);
    v.setUint32(0,signature,true);
    return {bytes, u16:(at,n)=>v.setUint16(at,n,true), u32:(at,n)=>v.setUint32(at,n,true)};
  }
  for(const file of files) {
    const name=encoder.encode('page-'+String(file.page).padStart(3,'0')+'.gcode'), data=encoder.encode(file.data);
    let crc=-1;
    for(const byte of data) {crc^=byte;for(let i=0;i<8;i++) crc=(crc>>>1)^(-(crc&1)&0xedb88320);}
    crc=(crc^-1)>>>0;
    const h=header(30,0x04034b50), c=header(46,0x02014b50);
    h.u16(4,20);h.u32(14,crc);h.u32(18,data.length);h.u32(22,data.length);h.u16(26,name.length);
    c.u16(4,20);c.u16(6,20);c.u32(16,crc);c.u32(20,data.length);c.u32(24,data.length);c.u16(28,name.length);c.u32(42,offset);
    chunks.push(h.bytes,name,data);directory.push(c.bytes,name);
    offset+=30+name.length+data.length;size+=46+name.length;
  }
  const end=header(22,0x06054b50);
  end.u16(8,files.length);end.u16(10,files.length);end.u32(12,size);end.u32(16,offset);
  return new Blob([...chunks,...directory,end.bytes],{type:'application/zip'});
}
async function browserDocx(file) {
  const bytes=new Uint8Array(await file.arrayBuffer()), v=new DataView(bytes.buffer);
  const u16=i=>v.getUint16(i,true), u32=i=>v.getUint32(i,true);
  let end=bytes.length-22;
  while(end>=Math.max(0,bytes.length-65557) && u32(end)!==0x06054b50) end--;
  if(end<0 || u32(end)!==0x06054b50) throw Error('Повреждённый DOCX.');
  const entries=new Map();let total=0;
  for(let i=0, pos=u32(end+16); i<u16(end+10);i++) {
    if(u32(pos)!==0x02014b50) throw Error('Ошибка каталога DOCX.');
    const n=u16(pos+28), name=decoder.decode(bytes.subarray(pos+46,pos+46+n));
    const size=u32(pos+24); total+=size;
    if(total>40000000) throw Error('Слишком большой DOCX.');
    entries.set(name,{size,off:u32(pos+42),packed:u32(pos+20),method:u16(pos+10)});
    pos+=46+n+u16(pos+30)+u16(pos+32);
  }
  async function read(name) {
    const entry=entries.get(name);if(!entry) throw Error('В DOCX отсутствует '+name);
    const {size,off,packed,method}=entry, start=off+30+u16(off+26)+u16(off+28);
    if(u32(off)!==0x04034b50 || start+packed>bytes.length) throw Error('Повреждённый файл в DOCX.');
    const raw=bytes.subarray(start,start+packed);
    if(method===0 && raw.length===size) return raw;
    if(method!==8) throw Error('Неизвестный метод сжатия DOCX.');
    const stream=new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const out=new Uint8Array(size);let cursor=0;
    for(;;) {const {value,done}=await stream.read();if(done)break;
      if(cursor+value.length>size) {await stream.cancel();throw Error('Повреждённый размер DOCX.');}
      out.set(value,cursor);cursor+=value.length;
    }
    if(cursor!==size)throw Error('Неполный DOCX.');
    return out;
  }
  const xml=async name=>{
    const d=new DOMParser().parseFromString(decoder.decode(await read(name)),'application/xml');
    if(d.querySelector('parsererror'))throw Error('Ошибка XML в DOCX.');return d;
  };
  const doc=await xml('word/document.xml'), relName='word/_rels/document.xml.rels', rels=new Map();
  if(entries.has(relName)) for(const r of (await xml(relName)).documentElement.children)
    if(r.getAttribute('TargetMode')!=='External')rels.set(r.getAttribute('Id'),r.getAttribute('Target'));
  const out=[], body=doc.getElementsByTagNameNS('*','body')[0];
  for(const p of body.children) {
    if(['sectPr','bookmarkStart','bookmarkEnd'].includes(p.localName))continue;
    if(p.localName!=='p')throw Error('Для таблиц и сложной вёрстки используй JSON с чертежами.');
    let buf='',start=out.length;
    function flush(){if(buf){out.push({type:'text',text:buf});buf='';}}
    async function walk(e) {
      switch(e.localName) {
        case 't':buf+=e.textContent;return;
        case 'tab':buf+='    ';return;
        case 'br':case 'cr':buf+='\n';return;
        case 'drawing': {
          const refs=['svgBlip','blip'].flatMap(n=>Array.from(e.getElementsByTagNameNS('*',n)));
          for(const ref of refs) {
            const id=Array.from(ref.attributes).find(a=>a.localName==='embed')?.value,target=rels.get(id);
            if(!target||!/[.](svg|png|jpe?g)$/i.test(target))continue;
            const name=new URL(target,'https://doc.invalid/word/').pathname.slice(1), content=await read(name);
            flush();
            if(/\.svg$/i.test(name))out.push({type:'svg',svg:decoder.decode(content)});
            else {const mime=/\.png$/i.test(name)?'image/png':'image/jpeg';out.push({type:'raster',mime,data:await file64(new Blob([content],{type:mime}))});}
            return;
          }
          throw Error('Сохрани рисунок в DOCX как SVG, PNG или JPEG.');
        }
        case 'pict':case 'oMath':case 'oMathPara':case 'object':throw Error('Перенеси объект Office в чертёж или текст.');
        default:for(const child of e.children)await walk(child);
      }
    }
    await walk(p);flush();if(out.length===start)out.push({type:'text',text:''});
  }
  return out;
}
