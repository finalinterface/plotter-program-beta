'use strict';

const handwritingFormat = 'nervana-handwriting/1';
let notebookTemplate;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validGlyph(g) {
  const coordinate = n => Number.isFinite(n) && Math.abs(n) < 300;
  return isRecord(g) && Number.isFinite(g.w) && g.w > 0 && g.w <= 220 &&
    (g.exitY === undefined || coordinate(g.exitY)) &&
    Array.isArray(g.p) && g.p.length > 0 && g.p.length <= 200 &&
    g.p.every(stroke => Array.isArray(stroke) && stroke.length >= 4 &&
      stroke.length <= 16000 && (stroke.length-1)%3 === 0 &&
      stroke.every(point => Array.isArray(point) && point.length === 2 && point.every(coordinate)));
}

function validTable(table, maxKeys, check) {
  return isRecord(table) && Object.keys(table).length <= maxKeys &&
    Object.entries(table).every(([key, value]) => check(key, value));
}

function validateProfile(p, legacyGlyphs) {
  if (!isRecord(p) || typeof p.id !== 'string' || !p.id.trim() ||
      typeof p.name !== 'string' || !p.name.trim() || p.name.length > 70 ||
      !Number.isFinite(p.stretch) || p.stretch < .75 || p.stretch > 1.3 ||
      !Number.isFinite(p.slant) || Math.abs(p.slant) > .37) throw Error('Некорректные параметры почерка.');
  if (typeof p.ttf === 'string') {
    if (!p.ttf.length || p.ttf.length > 32e6) throw Error('Некорректный размер шрифта.');
    return {id:p.id,name:p.name.trim(),stretch:p.stretch,slant:p.slant,ttf:p.ttf,letters:{},glyphs:emptyGlyphs};
  }
  const letters = p.letters === undefined ? {} : p.letters;
  const singleGlyph = (key,g) => [...key].length === 1 && validGlyph(g);
  if (!validTable(letters, 600, singleGlyph)) throw Error('Некорректные штрихи букв.');
  const glyphs = p.glyphs === undefined ? legacyGlyphs : p.glyphs;
  if (!isRecord(glyphs) ||
      !validTable(glyphs.book, 3000, (key,g) => /^(?:[^.\s])(?:\.[a-zA-Z0-9]+)*$/u.test(key) && validGlyph(g)) ||
      !['marks','textMarks','capDigits'].every(k => validTable(glyphs[k], 600, singleGlyph)) ||
      !validTable(glyphs.variants, 600, (key,v) => [...key].length === 1 && Array.isArray(v) && v.length > 0 && v.length <= 32 && v.every(validGlyph)) ||
      !validTable(glyphs.pairs, 600, (key,v) => [...key].length === 2 && Array.isArray(v) && v.length === 2 && v.every(validGlyph))) {
    throw Error('В файле почерка отсутствуют или повреждены формы букв.');
  }
  const hasSymbols = [letters, glyphs.marks, glyphs.variants, glyphs.pairs].some(table => Object.keys(table).length);
  if (!hasSymbols && !Object.keys(glyphs.book).some(key => [...key].length === 1)) {
    throw Error('В почерке нет знаков для письма.');
  }
  return {id:p.id, name:p.name.trim(), stretch:p.stretch, slant:p.slant, letters, glyphs};
}

function readHandwritingFile(doc) {
  if (doc?.format !== handwritingFormat) throw Error('Ожидается файл почерка .nvh версии 1.');
  return validateProfile(doc.profile);
}
function writeHandwritingFile(profile) {
  return JSON.stringify({format:handwritingFormat, profile:validateProfile(profile)});
}
