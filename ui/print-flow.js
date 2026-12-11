'use strict';

let printSession=null,queuedPreview;
const phaseWithJob=phase=>['ready','printing','paused','pausing'].includes(phase);
const printSteps=['Разработать перо','Рабочий ноль','Печать'];
function printStep(n) {
  const s=printSession;if(!s || !n) return;
  s.step=n;
  if (localMachine) renderMachine(deviceState); else renderPrintStep(deviceState);
}
function showManualStep(s) {
  const n=s.step;
  $('connectionPanel').hidden=$('status').hidden=$('zeroStep').hidden=$('penStep').hidden=true;
  $('jobStep').hidden=n!==3;
  $('jobExport').hidden=n!==3;
  $('printSummary').hidden=n!==3;
  $('progress').hidden=true;
  $('hint').textContent=[
    '', 'Проверь подачу чернил на пробном листе с помощью панели плоттера.',
    'Установи рабочий ноль на плоттере и подними перо.',
    'Скачай файлы для этих листов и открой их в сетевом интерфейсе плоттера.'
  ][n];
  $('printSummary').textContent='Листов для печати: '+s.labels.length;
  $('stepNext').disabled=false;
}
function updateJobSummary(st) {
  const active=st.labels?.[st.index];
  const summary=$('printSummary');
  summary.hidden=!st.total;
  if(st.total) summary.textContent=st.phase==='done' ? 'Готово · '+st.total+' из '+st.total :
    'Лист '+active+' · '+(st.index+1)+' из '+st.total;
  for(const [i,tile] of [...$('printFilm').children].entries()) {
    const current=i===st.index && st.phase!=='done';
    if(current && !tile.classList.contains('current')) tile.scrollIntoView({block:'nearest',inline:'nearest'});
    tile.classList.toggle('current',current);
    tile.classList.toggle('done',i<st.index || st.phase==='done');
    if(current) tile.setAttribute('aria-current','step');else tile.removeAttribute('aria-current');
  }
}
function renderPrintStep(st) {
  const s=printSession;
  if(!s) return;
  if(s.preparingQueue && st.phase==='ready' && st.jobid===s.preparingQueue) {
    queuedPreview={jobid:st.jobid,thumbs:s.thumbs};
    s.preparingQueue=null;s.reached=3;s.step=3;
  }
  if(localMachine && s.step===3 && st.phase==='idle' && !st.total) {
    s.step=2;s.reached=2;
    printThumbnails(s.thumbs,s.labels);
  }
  const n=s.step,working=['busy','printing','pausing','paused'].includes(st.phase);
  $('deviceTitle').textContent=n ? printSteps[n-1] : 'Подготовка файлов';
  $('preparing').hidden=!!n;$('printSteps').hidden=!n;
  $('connectionPanel').hidden=!n || n!==1 && !['offline','fault','alarm','interlocked'].includes(st.phase);
  $('penStep').hidden=n!==1;$('zeroStep').hidden=n!==2;$('jobStep').hidden=n!==3;
  $('status').hidden=$('hint').hidden=!n;
  $('stop').hidden=!localMachine || $('stop').disabled;
  if (n===2 && st.phase==='unzeroed') $('hint').textContent='Подведи поднятое перо к выбранному началу координат и нажми «Назначить здесь ноль XY».';
  if(n===1 && !['offline','fault','alarm','interlocked'].includes(st.phase)) $('hint').textContent='Подложи черновик. Опусти перо и слегка протяни бумагу, чтобы проверить штрих. Затем подними перо.';
  if(n===2 && ['idle','done','ready'].includes(st.phase)) $('hint').textContent='Рабочий ноль задан. Можно перейти к выбранным листам.';
  if(n===2) $('calibration').open=true;
  const nav=$('printSteps');
  for(const [i,b] of [...nav.children].entries()) {
    b.setAttribute('aria-current',i+1===n?'step':'false');b.disabled=working || i+1>s.reached || !n;
  }
  $('stepBack').hidden=n<=1 || working;$('stepNext').hidden=!n || n===3;
  $('stepNext').disabled=working || (n===1 && !['idle','done','ready','unzeroed'].includes(st.phase)) ||
    (n===2 && !['idle','done','ready'].includes(st.phase));
  $('prep').hidden=true;
  $('connectHome').hidden=true;
  if(n===1 && ['alarm','interlocked'].includes(st.phase)) {
    $('zeroStep').hidden=false;$('calibration').open=true;
  }
  if(n===3 && !phaseWithJob(st.phase) && st.phase!=='busy' && st.phase!=='done') $('hint').textContent='Вернись к установке рабочего нуля.';
  if(n===3 && st.phase==='ready' && !st.index) $('hint').textContent='Уложи лист '+st.labels[0]+' и нажми «Начать печать».';
  if(n===3 && st.phase==='done') $('hint').textContent='Все листы отпечатаны.';
  if(n===3 && st.phase==='ready' && st.index) $('hint').textContent='Замени бумагу. Следующий лист — '+st.labels[st.index]+'.';
  if (!localMachine) showManualStep(s);
  else if (n===3) updateJobSummary(st);
  else $('printSummary').hidden=true;
}
function printThumbnails(thumbs,labels) {
  const items=labels.map((n,i)=>{
    const tile=htmlEl('div');const preview=thumbs?.[i];
    if(preview) {const paper=svg('svg',{viewBox:preview.view,'aria-hidden':true});paper.append(svg('path',{d:preview.ink,fill:'none',stroke:'#222','stroke-width':1}));tile.append(paper);}
    tile.append(htmlEl('span','Лист '+n));return tile;
  });
  $('printFilm').replaceChildren(...items);
}
async function preparePrintPage(page, settings, session) {
  const origin=placement(settings), result=[];
  let deadline=performance.now()+16;
  for(const path of page.paths) {
    const points=[];
    for(const point of path) {
      points.push(machinePoint(point,origin));
      if ((points.length===1 || points.length%512===0) && performance.now()>=deadline) {
        await new Promise(resolve=>setTimeout(resolve,0));
        if (printSession!==session) return;
        deadline=performance.now()+16;
      }
    }
    result.push(points);
  }
  return result;
}
async function startPrintFlow() {
  const choices=selection();if(!choices.length) return;
  const s={step:0,reached:1,thumbs:[],labels:choices.map(x=>x.n),name:project.name,speed:project.settings.speed,paths:[]};
  printSession=s;
  $('device').classList.add('wizard');
  $('device').classList.toggle('manual-wizard',!localMachine);
  $('deviceError').hidden=true;
  $('printSteps').replaceChildren(...printSteps.map((label,i)=>{
    const b=htmlEl('button',(i+1)+'. '+label);b.onclick=()=>printStep(i+1);return b;
  }));
  $('preparing').classList.remove('slow');
  const dialog=$('device');if(!dialog.open) dialog.showModal();
  renderPrintStep(deviceState);
  const timer=setTimeout(()=>{if(printSession===s && !s.step) $('preparing').classList.add('slow');},1500);
  try {
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    for(const {page} of choices) {
      if(printSession!==s) return;
      if(localMachine) {
        const paths=await preparePrintPage(page,project.settings,s);
        if(printSession!==s) return;
        s.paths.push(paths);
      }
      s.thumbs.push(pagePreview([page],project.settings));
      await new Promise(resolve=>setTimeout(resolve,0));
    }
    if(!localMachine) {
      printThumbnails(s.thumbs,s.labels);printStep(1);return;
    }
    await showDevice();
    if(printSession!==s) return;
    if(phaseWithJob(deviceState.phase)) {
      const job=deviceState.jobid;
      const thumbs=queuedPreview?.jobid===job ? queuedPreview.thumbs : (await api('job-preview',{jobid:job})).thumbs;
      if(printSession!==s) return;
      s.reached=3;printThumbnails(thumbs,deviceState.labels);
      printStep(3);
    } else {printThumbnails(s.thumbs,s.labels);printStep(1);$('connectionPanel').open=['offline','fault'].includes(deviceState.phase);}
  } catch(error) {if(printSession===s){printStep(1);msg(error);}}
  finally {clearTimeout(timer);}
}
$('print').onclick=startPrintFlow;
$('stepBack').onclick=()=>printStep(printSession.step-1);
$('stepNext').onclick=async()=>{
  const s=printSession;if(!s) return;
  if(s.step===1) {s.reached=Math.max(s.reached,2);printStep(2);return;}
  if(s.step!==2 || controlPending) return;
  if(!localMachine) {s.reached=3;printStep(3);return;}
  if(!phaseWithJob(deviceState.phase)) {
    await control('prepare',{name:s.name,labels:s.labels,pages:s.paths,speed:s.speed});
    if(deviceState.phase==='busy' && deviceState.jobid) {
      s.preparingQueue=deviceState.jobid;return;
    }
    if(deviceState.phase!=='ready') return;
    queuedPreview={jobid:deviceState.jobid,thumbs:s.thumbs};
  }
  if(printSession===s) {s.reached=3;printStep(3);}
};
$('jobExport').onclick=()=>$('export').onclick();
$('device').addEventListener('close',()=>{
  $('device').classList.remove('wizard','manual-wizard');
  $('stop').hidden=false;
  printSession=null;$('deviceTitle').textContent='Управление плоттером';
  for(const id of ['prep','connectHome','status','hint','connectionPanel','zeroStep','penStep','jobStep']) $(id).hidden=false;
  for(const id of ['preparing','printSteps','stepNext','stepBack','printSummary','jobExport']) $(id).hidden=true;
  $('printFilm').replaceChildren();
});
