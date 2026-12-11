const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const root = path.join(__dirname, '..');
const bytes = fs.readFileSync(path.join(root,'ui','Notebook.ttf'));
const pos = Array.from({length:bytes.readUInt16BE(4)},(_,i)=>12+i*16).find(i=>bytes.toString('ascii',i,i+4)==='Pltr');
const pkg = bytes.toString('utf8',bytes.readUInt32BE(pos+8),bytes.readUInt32BE(pos+8)+bytes.readUInt32BE(pos+12));
const ctx = vm.createContext({assert, pkg, sha256:value => require('node:crypto').createHash('sha256').update(value).digest('hex')});
for (const file of ['handwriting', 'shape', 'layout', 'import']) {
  vm.runInContext(fs.readFileSync(path.join(root, 'ui', file + '.js'), 'utf8'), ctx);
}
ctx.sample = fs.readFileSync(path.join(root, 'examples', 'Проба.txt'), 'utf8');
vm.runInContext(`
notebookTemplate = readHandwritingFile(JSON.parse(pkg));
const glyphs = notebookTemplate.glyphs;
for (const [key, height] of Object.entries(bodyHeight)) {
  const settings = validateSettings({...BASE, size: key, ml: 1.5});
  const doc = {text: sample, settings, figs:{}};
  const pages = layout(doc);
  assert(pages.every(p => bounds(p.paths).l === 10));
  assert.deepEqual(layout({...doc,id:'restored'}), pages);
  for (const page of pages) {
    const coords = machinePage(page,settings);
    const lines = gcode(page,settings);
    for (const p of coords) for (const [x,y] of p) assert(lines.includes('X'+x+' Y'+y));
  }
  const row = text => layout({...doc,text})[0].paths;
  const one = row('о');
  const baseline = bounds(one).b - bounds(handwriting('о', height * 7.5 / 3.5, 100)[0]).b;
  assert.equal(baseline % 5, 0);
  const last = text => bounds(row(text).slice(one.length)).b;
  assert.equal(last('о\\n\\nо')-last('о\\nо'),10);
}
for (const c of '0123456789xynmfabz()[]{}αβ') {
  const forms = typeset(c.repeat(3), 7.5, 180).lines[0].map(item => item.g);
  assert.equal(new Set(forms).size,3);
  assert(forms.every(g=>g.p.every(s=>(s.length-1)%3===0)));
}
for (const pair of Object.keys(glyphs.pairs)) {
  const solo = typeset(pair, 7.5, 150).lines[0];
  assert.equal(solo.length,1);
  assert.equal(solo[0].g, glyphs.pairs[pair][0]);
  assert.equal(typeset(pair+'а', 7.5, 150).lines[0][0].g,glyphs.pairs[pair][1]);
}
assert(Math.abs(bounds(handwriting('И',7.5,100)[0]).b)<.02);
`,ctx);
console.log('Grid, paragraph gaps, four sizes, pair shaping, photo variants and G-code match.');
vm.runInContext(`
const text = 'о'.repeat(220), config = {...BASE,w:18,h:10,ml:1,mr:1,mt:1,mb:1};
const pagesA = layout({text,figs:{},settings:config,pageMargins:[marginCopy(config),{...marginCopy(config),ml:5}]});
assert(pagesA.length>2);
assert.equal(pagesA[0].margins.ml,1);
assert.equal(pagesA[1].margins.ml,5);
for(const pg of pagesA) assert(bounds(pg.paths).l>=pg.margins.ml*5-.0001);
const same=layout({text,figs:{},settings:{...config,shared:true},pageMargins:[null,{ml:8}]});
assert(same.every(pg=>pg.margins.ml===1));
const isolated = '1 '.repeat(180);
const testProfile = {letters:{'1':{w:12,p:[[[0,-20],[0,-12],[0,-4],[0,0]]]}}};
function digitCount(margins) {
  const doc = {text:isolated,figs:{},settings:config,profile:testProfile,pageMargins:margins};
  return layout(doc).reduce((n,pg)=>n+pg.paths.length,0);
}
assert.equal(digitCount([]),180);
assert.equal(digitCount([marginCopy(config),{...marginCopy(config),mr:5},{...marginCopy(config),ml:4}]),180);
assert.deepEqual(placement({...BASE,left:2,bottom:3}),{x:10,y:15,w:180,h:270});
const p1=layout({text:'Привет',settings:config,figs:{}})[0];
const p2=layout({text:'Привет',settings:{...config,paper:'dots'},figs:{}})[0];
assert.deepEqual(p1.paths,p2.paths);
assert(bounds(layout({text:'Привет',settings:config,figs:{},profile:{stretch:1.2}})[0].paths).w>bounds(p1.paths).w);
`,ctx);
console.log('Mixed page widths, content conservation, inherited margins, shared mode, paper and handwriting verified.');
vm.runInContext(`
const independent = {settings:{...config}, text:text.repeat(3), figs:{}, pageMargins:[]};
function reflowPages() {
  const sheets = layout(independent);
  if (!independent.settings.shared) independent.pageMargins = sheets.map(page => marginCopy(page.margins));
  return sheets;
}
const count = reflowPages().length;
assert(count > 3);
setPageMargin(independent, 1, 'mr', 3);
assert.equal(marginsFor(independent, 0).mr, 1);
assert.equal(marginsFor(independent, 2).mr, 1);
setPageMargin(independent, count-1, 'mt', 2);
independent.text += text;
assert(reflowPages().length > count);
assert.equal(independent.pageMargins.at(-1).mt, 2);
setMarginMode(independent, 1, true);
assert(reflowPages().every(page => page.margins.mr === 3));
setPageMargin(independent, 2, 'ml', 4);
assert(reflowPages().every(page => page.margins.ml === 4));
setMarginMode(independent, 2, false);
reflowPages();
setPageMargin(independent, 0, 'ml', 2);
assert.equal(reflowPages()[1].margins.ml, 4);
assert.deepEqual(placement({...BASE,anchor:'tr',right:1,top:2,left:50,bottom:50}),{x:25,y:20,w:180,h:270});
for(const paper of ['grid','dots','plain']) assert.equal(gcode(p1,{...config,paper}),gcode(p1,config));
`,ctx);
console.log('Page-local edits, propagation, new-page inheritance and anchor offsets verified.');
vm.runInContext(`
const portable = readHandwritingFile(JSON.parse(writeHandwritingFile(notebookTemplate)));
const sampleText = sample+'\\nИз Эф Им Он Ос ом ор ол бв 0123456789';
for (const [size,expected] of [
  ['classic','3e1a08c4e32beca6d0c23e649362584bd020314ac175e653cb1f2aa7b3512695'],
  ['minimum','6b2de28136d38b70ef95eda7b149fe96b027f81e37d782e5cd14053942603a98'],
]) {
  const settings = {...BASE,size};
  const sheets = layout({text:sampleText,settings,figs:{},profile:portable});
  assert.equal(sha256(sheets.map(p => gcode(p,settings)).join('')),expected);
}
const custom = JSON.parse(writeHandwritingFile(portable));
custom.profile.glyphs.book['о'].p[0][0][0] += 1;
custom.profile.glyphs.pairs['Ая'] = custom.profile.glyphs.pairs['Им'];
const imported = readHandwritingFile(custom);
assert.notDeepEqual(imported.glyphs.book['о'], portable.glyphs.book['о']);
assert.equal(typeset('Ая',7.5,120,0,imported).lines[0][0].g, imported.glyphs.pairs['Ая'][0]);
assert.equal(typeset('Ая',7.5,120,0,portable).lines[0].length,2);
assert.throws(() => readHandwritingFile({format:handwritingFormat,profile:{...portable,glyphs:null}}));
assert.throws(() => readHandwritingFile({format:'nervana-project/1',profile:portable}));
custom.profile.glyphs.book['о'].p[0][0]=[0,'bad'];
assert.throws(() => readHandwritingFile(custom));
`,ctx);
console.log('Portable handwriting preserves original machine output, isolates glyph sets and rejects damaged files.');
vm.runInContext(`
for (const flow of ['alone','left','right','both']) {
  const block = {type:'figure', name:'Схема', widthCells:7, flow,
    padding:{top:1,bottom:1,left:1,right:1}, paths:[[[0,0],[1,1]]]};
  const data = parseDoc({format:'nervana/1',blocks:[block,{type:'text',text:'1 '.repeat(380)}]});
  assert.equal(data.figs[1].name,'Схема');
  const sheets=layout({...data,settings:BASE,profile:testProfile});
  const figure=sheets[0].figs[0];
  assert.equal(figure.flow,flow);
  assert.equal(figure.x-figure.l,CELL);
  assert.equal(figure.b-figure.y-figure.h,CELL);
  const beside=sheets[0].paths.slice(1).map(path=>bounds([path])).filter(b=>b.b>figure.t && b.t<figure.b);
  const left=beside.some(b=>b.r<=figure.l), right=beside.some(b=>b.l>=figure.r);
  assert.equal(left,flow==='left' || flow==='both');
  assert.equal(right,flow==='right' || flow==='both');
  assert(beside.every(b=>b.r<=figure.l || b.l>=figure.r));
  assert.equal(sheets.reduce((sum,page)=>sum+page.paths.length,0),381);
  data.figs[1].position={page:1,x:37,y:24};
  const moved=layout({...data,settings:BASE,profile:testProfile});
  assert.equal(moved[0].figs.length,0);
  assert.equal(moved[1].figs[0].x,37);
  assert.equal(moved[1].figs[0].y,24);
}
`,ctx);
console.log('All four drawing layouts, individual padding, imported names, preserved text and page placement passed.');
