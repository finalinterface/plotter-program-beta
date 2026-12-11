const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const storage = new Map(), elements = new Map(), sent = [];
const context = vm.createContext({
  $, assert, URL, Blob, TextEncoder, AbortController, setTimeout, clearTimeout,
  crypto: require('node:crypto').webcrypto, localMachine:false,
  localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)},
  fetch: async (url, options) => {
    sent.push({url,headers:options.headers,payload:JSON.parse(options.body)});
    return {ok:true,json:async()=>({choices:[{message:{content:'Черновик'}}]})};
  },
  sent, storage, personal:{}, project:{id:'project',text:'Начало'},
  remember(key,value) {context.personal[key]=value;},
  Option:class {constructor(label,value){this.label=label;this.value=value;}},
  change(){}, refresh(){}, flush:async()=>{}
});
function $(id) {
  if (!elements.has(id)) elements.set(id,{value:'',showModal(){this.open=true;},close(){this.open=false;},focus(){},replaceChildren(){}});
  return elements.get(id);
}
for (const name of ['handwriting','ai']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','ui',name+'.js'),'utf8'),context);
}
vm.runInContext(`
(async()=>{
  const settings={kind:'openai',model:'test',key:'test-secret',url:modelEndpoint('openai','http://localhost:9000/v1/')};
  const source={name:'notes.md',size:4,text:async()=>'Материал'};
  const message=await userTurn({file:source,mode:'document'},'Составь конспект');
  assert.match(message.content,/Материал/);
  const generate=(config,turn)=>requestReply(config,documentInstruction,[turn]);
  assert.equal((await generate(settings,message)).cached,false);
  assert.equal((await generate(settings,message)).cached,true);
  assert.equal(sent.length,1);
  assert.equal(sent[0].headers.Authorization,'Bearer test-secret');
  assert(!JSON.stringify([...storage]).includes(settings.key));
  for (const config of [{...settings,model:'other'},{...settings,key:'different'}]) {
    assert.equal((await generate(config,message)).cached,false);
  }
  assert.equal((await generate(settings,{...message,content:'Новый материал'})).cached,false);
  const photo={role:'user',content:'фото',image:{mime:'image/png',data:'AA=='}};
  const anthropic=modelPayload('anthropic','model','system',[photo]);
  assert.equal(anthropic.messages[0].content[1].source.data,'AA==');
  assert.equal(modelPayload('openai','model','system',[photo]).messages[1].content[1].image_url.url,'data:image/png;base64,AA==');
  assert.throws(()=>modelEndpoint('openai','http://example.org/v1'));
  personal.models={selected:'openai',openai:{model:'old',url:'https://example.test/v1'}};
  assert.equal(activeModel().model,'old');
  for(const name of ['First','Second']) {
    openModelForm(null);
    $('modelLabel').value=name;
    $('modelName').value='same-provider';
    $('modelKey').value='key-'+name;
    $('modelForm').onsubmit({preventDefault(){}});
    assert.equal(activeModel().label,name);
  }
  assert.equal(personal.models.items.length,3);
  assert(!JSON.stringify(personal.models).includes('key-'));
  $('modelChoice').value=personal.models.items[1].id;
  $('modelChoice').onchange();
  assert.equal(sessionKeys.get(keySlot(activeModel())),'key-First');
  paintChat=()=>{};
  const calls=[];
  let finalText='Первая часть и вторая часть.';
  requestReply=async(config,system,messages)=>{
    calls.push({system,messages});
    return {text:system===documentInstruction ? finalText : 'Обсудим подробнее.'};
  };
  const submit=prompt=>{ $('chatPrompt').value=prompt;return $('chatForm').onsubmit({preventDefault(){}}); };
  chat={mode:'document',messages:[],draft:''};
  await submit('Первая часть');
  await submit('Вторая часть');
  assert.equal(project.text,'Начало');
  assert.equal(calls[0].system,conversationInstruction);
  await submit('/вставить');
  assert.equal(calls.at(-1).system,documentInstruction);
  assert(calls.at(-1).messages.some(m=>m.content==='Первая часть'));
  assert(calls.at(-1).messages.some(m=>m.content==='Вторая часть'));
  const prefix=['Начало','',''].join(String.fromCharCode(10));
  assert.equal(project.text,prefix+finalText);
  await submit('/вставить');
  assert.equal(calls.length,3);
  await submit('Уточни вторую часть.');
  finalText='Исправленный текст.';
  await submit('/вставить');
  assert.equal(project.text,prefix+finalText);
  const documentBeforeFontChat=project.text;
  chat={mode:'font',messages:[],draft:'',base:{name:'Образец',stretch:1,slant:0,ttf:'x'}};
  await submit('Обсудим наклон');
  assert(!calls.at(-1).system.includes('Верни только JSON'));
  assert.equal(chat.proposal,undefined);
  requestReply=async(config,system)=>{assert(system.includes('Верни только JSON'));return {text:JSON.stringify({question:'Какой наклон нужен?'})};};
  await submit('/образец');
  assert.equal(chat.messages.at(-1).content,'Какой наклон нужен?');
  assert.equal(project.text,documentBeforeFontChat);
})()`,context).then(()=>console.log('AI attachments, adapters, cache, model selection, conversation and explicit transfer passed.')).catch(error=>{
  console.error(error);process.exitCode=1;
});
