'use strict';

// Zhang–Suen thinning on a white-padded mask, then walk every skeleton edge once.
function rasterLines(rgba, w, h, font = false) {
  const stride = w + 2,
    mask = new Uint8Array((h + 2) * stride),
    hist = new Uint32Array(256),
    gray = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) {
    const a = rgba[4 * i + 3] / 255;
    gray[i] = Math.round((.299 * rgba[4 * i] + .587 * rgba[4 * i + 1] + .114 * rgba[4 * i + 2]) * a + 255 * (1 - a));
    hist[gray[i]]++;
  }
  let sum = 0,
    weight = 0,
    total = 0,
    best = 0,
    cut = 100;
  hist.forEach((n, i) => total += n * i);
  for (let k = 0; k < 255; k++) {
    weight += hist[k];
    sum += k * hist[k];
    if (!weight || weight === gray.length) continue;
    const score = weight * (gray.length - weight) * (sum / weight - (total - sum) / (gray.length - weight)) ** 2;
    if (score > best) {
      best = score;
      cut = k;
    }
  }
  let dark = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (gray[y * w + x] <= Math.min(cut, 210)) {
    mask[(y + 1) * stride + x + 1] = 1;
    dark++;
  }
  if (!dark || (!font && dark > gray.length * .48)) throw Error('Для рисунка нужна тёмная штриховая схема на светлом фоне.');
  const d = [-stride, 1 - stride, 1, 1 + stride, stride, stride - 1, -1, -1 - stride];
  let changed;
  do {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      const dead = [];
      for (let y = 1; y <= h; y++) for (let x = 1; x <= w; x++) {
        const p = y * stride + x;
        if (!mask[p]) continue;
        let count = 0,
          turns = 0;
        for (let j = 0; j < 8; j++) {
          const n = mask[p + d[j]];
          count += n;
          if (!n && mask[p + d[(j + 1) % 8]]) turns++;
        }
        if (count < 2 || count > 6 || turns !== 1) continue;
        const n = mask[p - stride],
          e = mask[p + 1],
          s = mask[p + stride],
          ww = mask[p - 1];
        if (pass ? n * e * ww || n * s * ww : n * e * s || e * s * ww) continue;
        dead.push(p);
      }
      if (dead.length) changed = true;
      for (const p of dead) mask[p] = 0;
    }
  } while (changed);
  const graph = new Uint8Array(mask.length),
    seen = new Uint8Array(mask.length),
    deg = new Uint8Array(mask.length),
    paths = [];
  const xy = p => [p % stride - 1, Math.floor(p / stride) - 1];
  for (let p = stride + 1; p < mask.length - stride; p++) if (mask[p]) {
    for (let j = 0; j < 8; j++) if (mask[p + d[j]] && (!(j % 2) || !mask[p + d[j - 1]] && !mask[p + d[(j + 1) % 8]])) {
      graph[p] |= 1 << j;
      deg[p]++;
    }
  }
  function trace(p, j) {
    const path = [xy(p)];
    while (true) {
      seen[p] |= 1 << j;
      p += d[j];
      seen[p] |= 1 << (j + 4) % 8;
      const q = xy(p),
        a = path.at(-2),
        b = path.at(-1);
      if (a && (b[0] - a[0]) * (q[1] - b[1]) === (b[1] - a[1]) * (q[0] - b[0])) path.pop();
      path.push(q);
      if (deg[p] !== 2) break;
      const free = graph[p] & ~seen[p];
      if (!free) break;
      j = Math.log2(free & -free);
    }
    paths.push(path);
  }
  for (let pass = 0; pass < 2; pass++) for (let p = 0; p < mask.length; p++) if (mask[p]) {
    if (!pass && deg[p] === 0) {
      const [x, y] = xy(p);
      paths.push([[x, y], [x + .25, y]]);
      continue;
    }
    if (!pass && deg[p] === 2) continue;
    for (let j = 0; j < 8; j++) if (graph[p] & 1 << j && !(seen[p] & 1 << j)) trace(p, j);
  }
  if (!paths.length || paths.length > 20000) throw Error('Слишком сложный растровый рисунок. Импортируй осевые линии в SVG.');
  return paths;
}
async function imageFigure(data, type) {
  const blob = new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], {
      type
    }),
    url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 1000 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return checkFigure({
      width: 18,
      paths: rasterLines(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}
