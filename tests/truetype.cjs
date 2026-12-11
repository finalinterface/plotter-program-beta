const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ui = path.join(__dirname,'..','ui');
const ctx = vm.createContext({assert, TextDecoder, TextEncoder, atob, btoa,
  opentype:require(path.join(ui,'opentype.min.js')),
  original:Uint8Array.from(fs.readFileSync(path.join(ui,'MoyPocherk-Tetrad.ttf'))),
  notebook:Uint8Array.from(fs.readFileSync(path.join(ui,'Notebook.ttf')))});
for (const name of ['handwriting','layout','truetype']) vm.runInContext(fs.readFileSync(path.join(ui,name+'.js'),'utf8'),ctx);
vm.runInContext(`
const standard = {name:'Moy Pocherk Tetrad',ttf:fontBase64(original),stretch:1,slant:0};
assert.equal(fontBase64(exportTrueType(standard)),standard.ttf);
const next = exportTrueType({...standard,name:'Проверка',stretch:1.15,slant:.15});
assert.equal(checksum(next),0xb1b0afba);
const parsed = opentype.parse(next.buffer);
const old = opentype.parse(original.buffer);
assert.equal(parsed.names.fontFamily.en,'Проверка');
assert.equal(parsed.numGlyphs,old.numGlyphs);
assert.equal(parsed.charToGlyph('т').advanceWidth,Math.round(old.charToGlyph('т').advanceWidth*1.15));
assert.equal(fontBase64(fontTables(original).get('GSUB')),fontBase64(fontTables(next).get('GSUB')));
assert(!fontTables(next).has('Pltr'));
const tables=fontTables(notebook), profile=readHandwritingFile(JSON.parse(new TextDecoder().decode(tables.get('Pltr'))));
const exported = exportTrueType({...profile,name:'Запись'});
assert.equal(checksum(exported),0xb1b0afba);
assert(opentype.parse(exported.buffer).charToGlyph('я').path.commands.length>8);
const curve = new opentype.Path();
curve.moveTo(10,0); curve.curveTo(20,200,170,200,200,0); curve.close();
const otf=new opentype.Font({familyName:'Curve',styleName:'Regular',unitsPerEm:1000,ascender:800,descender:-200,
  glyphs:[new opentype.Glyph({name:'.notdef',advanceWidth:500,path:new opentype.Path()}),
    new opentype.Glyph({name:'a',unicode:97,advanceWidth:230,path:curve})]});
const cffProfile={name:'Curve',ttf:fontBase64(new Uint8Array(otf.toArrayBuffer())),stretch:1,slant:0};
assert.equal(fontBase64(exportTrueType(cffProfile)),cffProfile.ttf);
assert(isOpenType(exportTrueType({...cffProfile,name:'Renamed'})));
const converted=exportTrueType({...cffProfile,stretch:1.2});
assert(!isOpenType(converted));
assert.equal(checksum(converted),0xb1b0afba);
assert(opentype.parse(converted.buffer).charToGlyph('a').path.commands.length>6);
assert.throws(()=>fontTables(new Uint8Array(100)));
`,ctx);
console.log('TTF byte-for-byte export, name, changed outlines and metrics, GSUB, stroke-font export and checksums passed.');
