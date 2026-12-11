function letter(profile, c) {
  return !Object.hasOwn(profile.letters,c) && (Object.hasOwn(profile.glyphs.pairs,c) ||
    (Object.hasOwn(profile.glyphs.book,c) && [...c].length === 1));
}
function shapeSymbols(text, profile) {
  const symbols = [...text], chars = [];
  for (let i=0; i<symbols.length; i++) {
    const c = symbols[i], next = symbols[i+1], pair = c + next;
    if (next && Object.hasOwn(profile.glyphs.pairs,pair) &&
        !Object.hasOwn(profile.letters,c) && !Object.hasOwn(profile.letters,next)) {
      chars.push(pair);
      i++;
    } else chars.push(c);
  }
  return chars;
}
const F = n => Number(n.toFixed(2));
const isDigit = c => c !== undefined && c >= '0' && c <= '9';
function isTextMark(profile, chars, i) {
  const {glyphs} = profile;
  const prev = chars[i - 1],
    next = chars[i + 1];
  return Object.hasOwn(glyphs.textMarks, chars[i]) && (letter(profile, prev) || letter(profile, next)) && !isDigit(prev) && !isDigit(next);
}
function choose(profile, chars, i, occurrence, newLine = false, lineEnd = false) {
  const {glyphs, letters} = profile;
  const c = chars[i];
  if (Object.hasOwn(letters,c)) return letters[c];
  if (Object.hasOwn(glyphs.pairs, c)) {
    const next = chars[i + 1];
    const connected = !lineEnd && letter(profile, next) && next === next.toLowerCase();
    return glyphs.pairs[c][Number(connected)];
  }
  if (!letter(profile, c)) {
    if (Object.hasOwn(glyphs.variants, c)) {
      return glyphs.variants[c][occurrence % glyphs.variants[c].length];
    }
    if (isTextMark(profile, chars, i)) return glyphs.textMarks[c];
    return glyphs.marks[c];
  }
  const master = glyphs.book;
  const first = newLine || !letter(profile, chars[i - 1]);
  const last = lineEnd || !letter(profile, chars[i + 1]) || chars[i + 1] !== chars[i + 1].toLowerCase();
  if (c === 'б' && !last && chars[i + 1] === 'в') {
    const form = master[first ? 'б.init.beforeV' : 'б.beforeV'];
    if (form) return form;
  }
  if (c === 'о' && !last && 'млр'.includes(chars[i + 1])) {
    const join = chars[i + 1] === 'р' ? '.low' : '.hook';
    const form = master[(first ? 'о.init' : 'о') + join];
    if (form) return form;
  }
  if (!first && chars[i - 1] === 'о' && 'млр'.includes(c)) {
    const suffix = last ? '.end' : c === 'р' && occurrence % 2 === 1 ? '.var' : '';
    const form = master[c + suffix + '.afterO'];
    if (form) return form;
  }
  if (first && last && master[c + '.isol']) return master[c + '.isol'];
  if (first && master[c + '.init']) return master[c + '.init'];
  if (last && master[c + '.end']) return master[c + '.end'];
  if (occurrence % 2 === 1 && master[c + '.var']) return master[c + '.var'];
  return master[c];
}
// A shuffled group contains each photographed form once. Reflow reuses the choice.
function variation(c, occurrence, seed, count) {
  let hash = Math.imul(seed ^ c.codePointAt(0), 0x45d9f3b) ^ Math.imul(Math.floor(occurrence / count), 0x27d4eb2d);
  hash = Math.imul(hash ^ hash >>> 16, 0x45d9f3b) >>> 0;
  const step = hash & 1 ? 1 : count-1;
  return (hash % count + step * (occurrence % count)) % count;
}
function typeset(input, mm, usable, seed = 0, profile = notebookTemplate) {
  if (profile.ttf) return ttfLines(input,mm,usable,profile);
  const {glyphs} = profile;
  const counters = {},
    factor = mm / (21.5 * 7.5 / 3.5),
    limit = usable / factor,
    lines = [];
  let offset = 0;
  let line = [],
    x = 0;
  const NL = () => {
    lines.push(line);
    line = [];
    x = 0;
  };
  function placeWord(chars) {
    const counts = chars.map(c => {
      const count = counters[c] || 0;
      counters[c] = count + 1;
      if (Object.hasOwn(glyphs.variants, c)) return variation(c, count, seed, glyphs.variants[c].length);
      return count;
    });
    const pad = (i, begin = 0) => i > begin && (isTextMark(profile, chars, i) || !Object.hasOwn(glyphs.capDigits, chars[i]) && (!letter(profile, chars[i]) || chars[i] !== chars[i].toLowerCase())) ? 4 : 0;
    const natural = chars.reduce((w, c, i) => w + pad(i) + (choose(profile, chars, i, counts[i])?.w || 0), 0);
    if (x > 0 && x + natural > limit) NL();
    let begin = 0;
    while (begin < chars.length) {
      let middleWidth = 0,
        stop = begin;
      for (let i = begin; i < chars.length; i++) {
        const gap = pad(i, begin);
        const last = choose(profile, chars, i, counts[i], i === begin, true);
        if (i > begin && x + middleWidth + gap + (last?.w || 0) > limit) break;
        stop = i + 1;
        middleWidth += gap + (choose(profile, chars, i, counts[i], i === begin)?.w || 0);
      }
      if (!line.length) line.startIndex = offset;
      for (let i = begin; i < stop; i++) {
        const c = chars[i],
          g = choose(profile, chars, i, counts[i], i === begin, i === stop - 1);
        offset += c.length;
        if (!g) continue;
        x += pad(i, begin);
        line.push({
          g,
          x,
          c,
          link: i > begin && letter(profile, chars[i - 1]) && letter(profile, c) && c === c.toLowerCase()
        });
        x += g.w;
      }
      begin = stop;
      if (begin < chars.length) NL();
    }
  }
  input.split(/\r?\n/).forEach((l, j) => {
    if (j) { NL(); offset++; }
    for (const t of l.match(/\s+|\S+/gu) || []) {
      if (/^\s/u.test(t)) {
        x += 22 * Array.from(t).length;
        offset += t.length;
        continue;
      }
      placeWord(shapeSymbols(t, profile));
    }
  });
  NL();
  return {
    lines,
    factor
  };
}
function handwriting(input, mm, usable, seed = 0, profile = notebookTemplate) {
  const {
    lines,
    factor
  } = typeset(input, mm, usable, seed, profile);
  return lines.map(line => renderInkRow(line, factor, profile));
}
function renderInkRow(line, factor, profile) {
    if (profile.ttf) return ttfPaths(line,factor,profile);
    let before = null;
    const paths = [];
    for (const {
      g,
      x,
      c,
      link
    } of line) {
      const next = [];
      for (const seg of g.p) {
        let p = seg.map(([u, v]) => [F(u + x), F(v)]);
        const last = before && before[before.length - 1];
        if (link && last && Math.hypot(p[0][0] - last[0], p[0][1] - last[1]) < .08) {
          // Keep a common tangent at the join and preserve the handle lengths.
          const a = before[before.length - 2],
            b = p[1],
            dl = Math.hypot(last[0] - a[0], last[1] - a[1]),
            dr = Math.hypot(b[0] - last[0], b[1] - last[1]);
          if (dl > 0 && dr > 0) {
            let dx = (last[0] - a[0]) / dl + (b[0] - last[0]) / dr,
              dy = (last[1] - a[1]) / dl + (b[1] - last[1]) / dr,
              len = Math.hypot(dx, dy);
            if (len > 1.6) {
              dx /= len;
              dy /= len;
              a[0] = F(last[0] - dx * dl);
              a[1] = F(last[1] - dy * dl);
              b[0] = F(last[0] + dx * dr);
              b[1] = F(last[1] + dy * dr);
            }
          }
          before.push(...p.slice(1));
          next.push(before);
        } else {
          paths.push(p);
          next.push(p);
        }
      }
      before = letter(profile, c) ? next.find(p => {
        const q = p[p.length - 1];
        return Math.hypot(q[0] - (x + g.w), q[1] - (0 + (g.exitY ?? -7))) < .08;
      }) : null;
    }
  return paths.map(path => flatten(path, factor));
}
