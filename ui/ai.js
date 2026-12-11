'use strict';

const apiDefaults = {
  openai:'https://api.openai.com/v1',
  anthropic:'https://api.anthropic.com/v1',
  ollama:'http://localhost:11434/v1'
};
const chatSessions = new Map(), sessionKeys = new Map();
let chat, editingModel;

function modelEndpoint(kind, input) {
  const url = new URL(input);
  const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (local && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash) throw Error('Укажи базовый HTTPS-адрес API или локальный HTTP-адрес.');
  const suffix = kind === 'anthropic' ? '/messages' : '/chat/completions';
  const base = url.href.replace(/\/+$/, '');
  return base.endsWith(suffix) ? base : base + suffix;
}
function modelCatalog() {
  const saved = personal.models || {};
  if (Array.isArray(saved.items)) return saved;
  // Import the single saved connection per API from earlier versions.
  const items = Object.keys(apiDefaults).filter(kind => saved[kind]?.model).map(kind => ({
    id:kind, kind, url:saved[kind].url || apiDefaults[kind], model:saved[kind].model, label:saved[kind].model
  }));
  return {items, selected:items.find(m=>m.id===saved.selected)?.id || items[0]?.id || ''};
}
function activeModel() {
  const catalog=modelCatalog();
  return catalog.items.find(m=>m.id===catalog.selected);
}
function showModels() {
  const {items,selected}=modelCatalog();
  const options=items.map(m=>new Option(m.label,m.id));
  if (!items.length) options.push(new Option('Выбрать модель',''));
  options.push(new Option('＋ Добавить модель…','add'));
  $('modelChoice').replaceChildren(...options);
  $('modelChoice').value=selected;
  $('editModel').hidden=!items.length;
}
function keySlot(m) { return JSON.stringify([m.id,m.kind,modelEndpoint(m.kind,m.url)]); }
function openModelForm(m) {
  editingModel=m || null;
  $('modelTitle').textContent=m ? 'Изменить модель' : 'Добавить модель';
  $('modelLabel').value=m?.label || '';
  $('modelApi').value=m?.kind || 'openai';
  $('modelName').value=m?.model || '';
  $('modelUrl').value=m?.url || apiDefaults.openai;
  $('modelKey').value=m ? sessionKeys.get(keySlot(m)) || '' : '';
  $('modelError').textContent='';
  $('modelDialog').showModal();$('modelLabel').focus();
}
$('modelChoice').onchange=()=>{
  const selected=$('modelChoice').value;
  if (selected==='add') {showModels();openModelForm(null);return;}
  if (selected) remember('models',{...modelCatalog(),selected});
};
$('editModel').onclick=()=>openModelForm(activeModel());
$('modelApi').onchange=()=>{ $('modelUrl').value=apiDefaults[$('modelApi').value];$('modelKey').value=''; };
$('modelUrl').oninput=()=>{ $('modelKey').value=''; };
$('modelForm').onsubmit=e=>{
  e.preventDefault();
  try {
    const kind=$('modelApi').value, url=$('modelUrl').value.trim(), model=$('modelName').value.trim();
    if (!model) throw Error('Укажи ID модели.');
    modelEndpoint(kind,url);
    const id=editingModel?.id || crypto.randomUUID();
    const m={id,kind,url,model,label:$('modelLabel').value.trim() || model};
    const catalog=modelCatalog();
    const items=editingModel ? catalog.items.map(item=>item.id===id?m:item) : [...catalog.items,m];
    if(editingModel) sessionKeys.delete(keySlot(editingModel));
    sessionKeys.set(keySlot(m),$('modelKey').value.trim());
    remember('models',{items,selected:id});
    showModels();$('modelDialog').close();$('chatPrompt').focus();
  } catch(error) { $('modelError').textContent=error.message; }
};
$('modelDialog').onclose=()=>{ $('modelKey').value=''; };
function modelPayload(kind, model, system, messages) {
  function parts(message) {
    if (!message.image) return message.content;
    const {mime,data} = message.image;
    const picture = kind === 'anthropic' ? {type:'image', source:{type:'base64',media_type:mime,data}} :
      {type:'image_url', image_url:{url:'data:'+mime+';base64,'+data}};
    return [{type:'text',text:message.content},picture];
  }
  const turns = messages.map(m => ({role:m.role, content:parts(m)}));
  if (kind === 'anthropic') return {model, max_tokens:4096, system, messages:turns};
  return {model,messages:[{role:'system',content:system},...turns]};
}

async function replyCache(hash, text) {
  if (localMachine) return (await api('ai-cache',text === undefined ? {hash} : {hash,text})).text;
  const key='plotter.ai.cache', cutoff=Date.now()-7*864e5;
  let rows=[];
  try {
    const saved=JSON.parse(localStorage.getItem(key)||'[]');
    rows=saved.filter(r=>r.time>=cutoff);
    if(rows.length!==saved.length) localStorage.setItem(key,JSON.stringify(rows));
  } catch {}
  if (text === undefined) return rows.find(r=>r.hash===hash)?.text;
  rows=[{hash,text,time:Date.now()},...rows.filter(r=>r.hash!==hash)].slice(0,64);
  while (rows.length) {
    try { localStorage.setItem(key,JSON.stringify(rows)); break; }
    catch {rows.pop();}
  }
}
async function requestReply(settings, system, messages) {
  const {kind,model,url,key} = settings;
  const payload = modelPayload(kind,model,system,messages);
  const body = JSON.stringify(payload);
  if (new Blob([body]).size>24e6) throw Error('Диалог слишком большой. Начни новый или уменьши вложение.');
  const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([kind,url,key,body])));
  const hash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
  const hit=await replyCache(hash).catch(()=>null);
  if (hit) return {text:hit,cached:true};
  let result;
  if (localMachine) result=await api('ai-chat',{kind,url,key,payload});
  else {
    const headers={'Content-Type':'application/json'};
    if (kind==='anthropic') Object.assign(headers,{'anthropic-version':'2023-06-01','x-api-key':key,'anthropic-dangerous-direct-browser-access':'true'});
    else if (key) headers.Authorization='Bearer '+key;
    const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),100000);
    try {
      const response=await fetch(url,{method:'POST',headers,body,redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',signal:controller.signal});
      result=await response.json().catch(()=>({}));
      if (!response.ok) throw Error('API вернул HTTP '+response.status+'. '+(result.error?.message||'Проверь ключ и модель.'));
    } catch (e) {
      if (e instanceof TypeError) throw Error('API недоступен из браузера. Проверь адрес и CORS или открой настольную версию.');
      if (e.name==='AbortError') throw Error('Модель не ответила за 100 секунд.');
      throw e;
    } finally {clearTimeout(timer);}
  }
  const content=kind==='anthropic' ? result.content : result.choices?.[0]?.message?.content;
  const text=(Array.isArray(content) ? content.filter(b=>b.type==='text').map(b=>b.text).join('\n') : content)?.trim();
  if (!text || text.length>120000) throw Error('Модель вернула пустой или слишком большой ответ.');
  await replyCache(hash,text).catch(()=>{});
  return {text,cached:false};
}

const conversationInstruction = 'Веди обычный диалог на языке пользователя. Отвечай на вопросы, учитывай предыдущие сообщения и приложенные материалы. Если пользователь просит написать текст, напиши его. Обсуждение само по себе ничего не меняет в редакторе.';
const documentInstruction = 'Собери весь итоговый текст для содержания проекта из предоставленной переписки. Включи все согласованные части, даже если они были написаны в разных сообщениях. Учти последние исправления, формат и материалы. Сохрани заголовки и абзацы. Верни только полный готовый текст, без реплик чата, служебных пояснений и повторов старых версий.';
function fontInstruction(session, prompt) {
  const base=session.base;
  const schema='Верни только JSON с полями note (кратко опиши изменения), name (до 70 символов), stretch (от 0.75 до 1.3), slant (тангенс наклона от -0.37 до 0.37). ';
  const glyphs='Дополнительно верни letters: объект изменённых символов. Значение каждого символа {"w":30,"p":[[[0,0],[5,-10],[12,-22],[20,0]]]}. w — шаг в условных единицах, p — штрихи из начальной точки и одной или нескольких троек кубических контрольных точек. Базовая линия y=0, строчные высотой около 22, верх отрицательный. Дай различимые формы букв с фото или описания. Отсутствующие символы продолжат использовать прежние формы. В уточнениях сохраняй уже согласованные изменения.';
  const source=session.proposal || base;
  const samples={};
  if(!base.ttf) {
    for(const c of [...new Set(prompt)].filter(c=>/^[а-яёa-z0-9]$/iu.test(c)).slice(0,12)) {
      const glyph=source.letters[c] || source.glyphs.book[c+'.isol'] || source.glyphs.book[c];
      if(glyph) samples[c]=glyph;
    }
  }
  return 'Ты редактор рукописного шрифта. '+schema+(base.ttf ? 'У шрифта из файла доступны название, ширина и наклон. Сохраняй его глифы.' : glyphs)+
    ' Исходные параметры '+JSON.stringify({name:base.name,stretch:base.stretch,slant:base.slant})+'. Примеры текущих форм '+JSON.stringify(samples)+'. Если требуется уточнение, верни JSON только с полем question.';
}
function readProposal(text, session) {
  const raw=JSON.parse(text.replace(/^\s*```(?:json)?\s*/i,'').replace(/\s*```\s*$/,''));
  if (!isRecord(raw)) throw Error('Ожидается описание почерка.');
  if (typeof raw.question==='string' && raw.question.trim()) return {note:raw.question};
  if (!['name','stretch','slant','letters'].some(k=>raw[k]!==undefined)) throw Error('В ответе нет параметров почерка.');
  const p={...(session.proposal || session.base)};
  for (const k of ['name','stretch','slant']) if(raw[k]!==undefined) p[k]=raw[k];
  if (raw.letters!==undefined) {
    if(p.ttf && Object.keys(raw.letters).length) throw Error('У импортированного шрифта можно изменить ширину и наклон.');
    if(!isRecord(raw.letters)) throw Error('Модель вернула некорректные штрихи.');
    p.letters={...p.letters,...raw.letters};
  }
  return {profile:validateProfile(p),note:String(raw.note || 'Образец готов.')};
}

function paintChat() {
  const doc=chat.mode==='document';
  $('chatTitle').textContent=doc ? 'Чат с ИИ' : (chat.isNew?'Создание почерка через ИИ':'Редактирование через ИИ');
  $('chatFile').accept=doc ? '.txt,.md,.docx' : 'image/png,image/jpeg,image/webp';
  $('attachSource').textContent=doc ? 'Прикрепить текст' : 'Прикрепить фото';
  $('sourceName').textContent=chat.file?.name||'';
  $('clearSource').hidden=!chat.file;
  $('chatPrompt').value=chat.draft;
  const turns=chat.pendingTurn ? [...chat.messages,chat.pendingTurn] : chat.messages;
  $('chatLog').replaceChildren(...turns.map(m=>{
    const row=htmlEl('div'); row.className='chat-message '+m.role;
    row.append(htmlEl('strong',m.role==='user'?'Вы':m.author || 'Модель'),htmlEl('p',m.display||m.content)); return row;
  }));
  if(!doc && chat.proposal) {
    const paper=htmlEl('div'); paper.className='specimen';
    const sample=svg('svg',{'role':'img','aria-label':'Предложенный почерк'});
    fontPreview(sample,chat.proposal,['Слова на бумаге',Object.keys(chat.proposal.letters).slice(-20).join(' ') || 'Аа Бб Вв']);
    paper.append(sample);$('chatLog').append(paper);
  }
  $('chatLog').scrollTop=$('chatLog').scrollHeight;
  $('chatStatus').textContent=chat.status||'';
  $('chatSend').disabled=chat.busy;
  $('attachSource').disabled=$('clearSource').disabled=chat.busy;
  const hasTurns=chat.messages.length>0;
  $('sendToContent').hidden=!project || !hasTurns;
  $('sendToContent').disabled=chat.busy || chat.transferredTo===project?.id;
  $('buildSample').hidden=doc || !hasTurns;
  $('buildSample').disabled=chat.busy;
  $('chatApply').hidden=doc || !chat.ready || chat.applied;
  $('chatApply').disabled=$('modelChoice').disabled=$('editModel').disabled=chat.busy;
  $('chatApply').textContent=chat.isNew ? 'Сохранить новый почерк' : 'Применить к образцу';
  $('newChat').hidden=!chat.messages.length;
  $('newChat').disabled=chat.busy;
}
function openChat(mode, isNew=false) {
  const id=mode==='document' ? project.id : isNew ? 'new' : profileDraft.id;
  const key=mode+'/'+id;
  chat=chatSessions.get(key);
  if (!chat) {
    const base=mode==='font' ? structuredClone(isNew ? {...notebookTemplate,name:'Новый почерк',id:crypto.randomUUID()} : profileDraft) : null;
    chat={key,mode,isNew,base,messages:[],draft:'',busy:false};
    chatSessions.set(key,chat);
  } else if (mode==='font' && !isNew && !sameProfile(chat.base,profileDraft)) {
    chat.base=structuredClone(profileDraft);
    chat.proposal=null;chat.ready=false;
  }
  showModels();paintChat();$('aiDialog').showModal();$('aiDialog').querySelector('.development-cover button').focus();
}
$('aiDocument').onclick=()=>openChat('document');
$('aiEditFont').onclick=()=>openChat('font');
$('createFontAI').onclick=()=>{ $('fontMethod').close();openChat('font',true); };
$('chatPrompt').oninput=()=>{chat.draft=$('chatPrompt').value;};
$('attachSource').onclick=()=>$('chatFile').click();
$('chatFile').onchange=e=>{chat.file=e.target.files[0] || chat.file;e.target.value='';paintChat();};
$('clearSource').onclick=()=>{chat.file=null;paintChat();};
$('newChat').onclick=async()=>{
  if (!await confirmAction('Начать новый диалог? Текущая переписка будет очищена.')) return;
  const {mode,isNew,key}=chat;
  chatSessions.delete(key);$('aiDialog').close();openChat(mode,isNew);
};
async function userTurn(session, prompt) {
  const file=session.file, turn={role:'user',content:prompt,display:prompt};
  if (!file) return turn;
  if (file.size>6e6) throw Error('Вложение должно быть меньше 6 МБ.');
  turn.display+='\n📎 '+file.name;
  if(session.mode==='font') {
    if (!['image/png','image/jpeg','image/webp'].includes(file.type)) throw Error('Выбери PNG, JPEG или WebP.');
    turn.image={mime:file.type,data:await file64(file)};
  } else {
    let source;
    if (/\.docx$/i.test(file.name)) {
      const blocks=localMachine ? await api('docx',{data:await file64(file)}) : await browserDocx(file);
      source=blocks.filter(b=>b.type==='text').map(b=>b.text).join('\n');
    } else if(/\.(txt|md)$/i.test(file.name)) source=await file.text();
    else throw Error('Выбери TXT, Markdown или DOCX.');
    if (!source.trim() || source.length>160000) throw Error('Нужен материал с текстом до 160 000 символов.');
    turn.content+='\n\nМатериал из файла '+file.name+'\n'+source;
  }
  return turn;
}
async function sendChat(action='talk', prompt=$('chatPrompt').value.trim()) {
  const session=chat, target=project, model=activeModel();
  if (session.busy || (!prompt && action==='talk')) return;
  if (action==='document' && !target) {session.status='Для переноса текста открой проект.';paintChat();return;}
  if (action==='font' && session.mode!=='font') {session.status='Образец создаётся в чате редактора почерка.';paintChat();return;}
  if (action!=='talk' && !session.messages.length && !prompt && !session.file) {
    session.status='Сначала напиши сообщение или прикрепи материал.';paintChat();return;
  }
  if(action==='document' && session.transferredTo===target.id && !prompt && !session.file) return;
  if(!model) {openModelForm(null);return;}
  const command = action==='document' ? 'Собери согласованный текст и перенеси в содержание.' : 'Подготовь образец почерка по нашему обсуждению.';
  const previousDraft=session.draft;
  const message=action==='talk' ? prompt : command+(prompt?'\n'+prompt:'');
  try {
    session.busy=true;
    session.pendingTurn={role:'user',content:message,display:message+(session.file?'\n📎 '+session.file.name:'')};
    session.draft='';
    session.status=action==='talk' ? 'Модель отвечает…' : action==='document' ? 'Готовлю текст по переписке…' : 'Готовлю образец…';
    paintChat();
    const turn=await userTurn(session,message);
    const system=action==='talk' ? conversationInstruction+(session.mode==='font'?' Пользователь работает над почерком.':'') :
      action==='document' ? documentInstruction : fontInstruction(session,prompt);
    const answer=await requestReply({...model,url:modelEndpoint(model.kind,model.url),key:sessionKeys.get(keySlot(model))||''},
      system,[...session.messages,turn]);
    const reply={role:'assistant',content:answer.text,author:model.label};
    if (action==='font') {
      const {profile,note}=readProposal(answer.text,session);
      reply.content=note;
      session.ready=Boolean(profile);
      if(profile) session.proposal=profile;
      session.applied=false;
    }
    session.messages.push(turn,reply);session.pendingTurn=null;session.file=null;
    session.transferredTo=null;
    session.status=answer.cached ? 'Ответ из локального кеша.' : '';
    if (action==='document') {
      if (project!==target) {
        session.status='Итоговый текст остался в чате. Для переноса открой исходный проект.';
      } else {
        const previous=session.insertion;
        let start=project.text.length;
        if (previous?.id===target.id && project.text.slice(previous.start)===previous.text) start=previous.start;
        else if(start && !project.text.endsWith('\n')) {project.text+='\n\n';start=project.text.length;}
        project.text=project.text.slice(0,start)+answer.text;
        session.insertion={id:target.id,start,text:answer.text};
        $('text').value=project.text;session.transferredTo=target.id;
        change();refresh();await flush();
        session.status='Итоговый текст добавлен в содержание.';
      }
    }
  } catch(error) {
    if(session.pendingTurn && !session.draft) session.draft=previousDraft;
    session.status=error instanceof SyntaxError && action==='font' ? 'Не удалось прочитать образец. Уточни запрос или выбери другую модель.' : error.message;
  } finally {session.pendingTurn=null;session.busy=false;if(chat===session)paintChat();}
}
$('chatForm').onsubmit=e=>{
  e.preventDefault();
  const prompt=$('chatPrompt').value.trim();
  const command=/^\/(вставить|образец)(?:\s+|$)/iu.exec(prompt);
  if (!command) return sendChat('talk',prompt);
  return sendChat(command[1].toLowerCase()==='вставить'?'document':'font',prompt.slice(command[0].length));
};
$('sendToContent').onclick=()=>sendChat('document');
$('buildSample').onclick=()=>sendChat('font');
$('chatPrompt').onkeydown=e=>{
  if(e.key==='Enter' && !e.shiftKey && !e.isComposing) {e.preventDefault();$('chatForm').requestSubmit();}
};
$('chatApply').onclick=async()=>{
  if (!chat.ready || chat.busy || chat.applied) return;
  const session=chat;
  try {
    session.busy=true;paintChat();
    if(session.isNew) {
      if(hasDraftChanges() && !await confirmAction('Открыть новый почерк без сохранения текущих изменений?')) return;
      const originalDraft=profileDraft;
      const saved=await storeProfile(session.proposal,null);
      chatSessions.delete(session.key);
      session.key='font/'+saved.id;session.isNew=false;
      session.base=structuredClone(saved);chatSessions.set(session.key,session);
      if (profileDraft===originalDraft && document.documentElement.dataset.view==='studio' && chat===session) {
        profileSource=saved;profileDraft=structuredClone(saved);showDraft();
      } else if (document.documentElement.dataset.view==='studio') {
        renderProfileList();
      }
    } else {
      profileDraft=structuredClone(session.proposal);
      session.base=structuredClone(profileDraft);showDraft();
      $('profileStatus').textContent='Образец обновлён. Сохрани изменения почерка.';
    }
    session.applied=true;if(chat===session && $('aiDialog').open) $('aiDialog').close();
  } catch(error){session.status=error.message;}
  finally {session.busy=false;if(chat===session)paintChat();}
};
