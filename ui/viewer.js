'use strict';

let sheetHandleClick = false;
const viewport = $('viewPort'), largeSheet = $('largeSheet');
const pointers = new Map();
let zoom = 1, panX = 0, panY = 0;

function positionSheet() {
  const ratio = (project.settings.w * 5 + 8) / (project.settings.h * 5 + 8);
  const height = Math.min(viewport.clientHeight, viewport.clientWidth / ratio) * zoom;
  const width = height * ratio;
  const limitX = zoom === 1 ? 0 : Math.abs(width - viewport.clientWidth) / 2;
  const limitY = zoom === 1 ? 0 : Math.abs(height - viewport.clientHeight) / 2;
  panX = Math.min(limitX, Math.max(-limitX, panX));
  panY = Math.min(limitY, Math.max(-limitY, panY));
  largeSheet.style.width = width + 'px';
  largeSheet.style.height = height + 'px';
  largeSheet.style.transform = 'translate(' + (panX - width/2) + 'px,' + (panY - height/2) + 'px)';
  $('zoomValue').value = Math.round(zoom * 100) + '%';
  $('zoomIn').disabled = zoom >= 12;
  $('zoomOut').disabled = zoom <= 1;
}
function scaleAt(next, clientX, clientY) {
  const rect = viewport.getBoundingClientRect();
  const x = clientX == null ? 0 : clientX - rect.left - rect.width / 2;
  const y = clientY == null ? 0 : clientY - rect.top - rect.height / 2;
  next = Math.max(1, Math.min(12, next));
  panX = x - (x - panX) * next / zoom;
  panY = y - (y - panY) * next / zoom;
  zoom = next;
  positionSheet();
}
function openViewer() {
  if (!pages[current] || $('viewer').open) return;
  zoom = 1; panX = panY = 0;
  $('viewerTitle').textContent = 'Лист ' + (current + 1) + ' из ' + pages.length;
  $('viewer').showModal();
  positionSheet();
  largeSheet.replaceChildren();
  drawPaper(largeSheet, current, false, false);
  viewport.focus();
}
function insideSheetPreview(event) {
  const page = pages[current], matrix = $('sheet').querySelector('g')?.getScreenCTM();
  if (!page || !matrix) return false;
  const p = new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());
  const m = page.margins, s = project.settings, guard = CELL / 2;
  return p.x >= m.ml*CELL+guard && p.x <= (s.w-m.mr)*CELL-guard &&
    p.y >= m.mt*CELL+guard && p.y <= (s.h-m.mb)*CELL-guard;
}
$('sheet').onclick = event => {
  if (!sheetHandleClick && insideSheetPreview(event)) openViewer();
};
$('sheet').onkeydown = event => {
  if (['Enter',' '].includes(event.key)) { event.preventDefault(); openViewer(); }
};
$('zoomIn').onclick = () => scaleAt(zoom * 1.5);
$('zoomOut').onclick = () => scaleAt(zoom / 1.5);
$('zoomFit').onclick = () => scaleAt(1);
viewport.addEventListener('wheel', event => {
  event.preventDefault();
  const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1);
  scaleAt(zoom * Math.exp(-Math.max(-200, Math.min(200, delta)) * .004), event.clientX, event.clientY);
}, {passive:false});
viewport.ondblclick = e => scaleAt(zoom < 3 ? 3 : 1, e.clientX, e.clientY);
viewport.onpointerdown = e => {
  if (e.button !== 0 || pointers.size >= 2) return;
  viewport.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, [e.clientX, e.clientY]);
};
viewport.onpointermove = e => {
  const old = pointers.get(e.pointerId);
  if (!old) return;
  const other = [...pointers].find(([id]) => id !== e.pointerId)?.[1];
  if (other) {
    const distance = Math.hypot(old[0]-other[0], old[1]-other[1]);
    if (distance > 1) scaleAt(zoom * Math.hypot(e.clientX-other[0], e.clientY-other[1]) / distance,
      (old[0]+other[0])/2, (old[1]+other[1])/2);
  }
  panX += (e.clientX - old[0]) / pointers.size;
  panY += (e.clientY - old[1]) / pointers.size;
  pointers.set(e.pointerId, [e.clientX, e.clientY]);
  positionSheet();
};
viewport.onlostpointercapture = e => pointers.delete(e.pointerId);
viewport.onkeydown = e => {
  const step = 60;
  if (e.key === '+' || e.key === '=') scaleAt(zoom * 1.5);
  else if (e.key === '-') scaleAt(zoom / 1.5);
  else if (e.key === '0') scaleAt(1);
  else if (e.key === 'ArrowLeft') panX += step;
  else if (e.key === 'ArrowRight') panX -= step;
  else if (e.key === 'ArrowUp') panY += step;
  else if (e.key === 'ArrowDown') panY -= step;
  else return;
  e.preventDefault(); positionSheet();
};
$('viewer').onclose = () => pointers.clear();
new ResizeObserver(() => { if ($('viewer').open) positionSheet(); }).observe(viewport);
