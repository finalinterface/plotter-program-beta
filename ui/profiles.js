'use strict';

function getProfiles() {
  return personal.profiles;
}

async function storeProfile(profile, previous) {
  const clean = validateProfile(profile);
  const {profile:saved} = await api('save-profile', {profile:clean, ...(localMachine && !clean.ttf ? {fontData:fontBase64(exportTrueType(clean))} : {}), expectedRev:previous ? previous.rev || 0 : null});
  personal.profiles = [...personal.profiles.filter(p => p.id !== saved.id), saved];
  return saved;
}

function sameProfile(a,b) {
  if(a.name!==b.name || a.slant!==b.slant || a.stretch!==b.stretch || a.ttf!==b.ttf) return false;
  if(a.ttf) return true;
  return JSON.stringify(a.letters)===JSON.stringify(b.letters) &&
    Object.keys(a.glyphs).every(key=>JSON.stringify(a.glyphs[key])===JSON.stringify(b.glyphs[key]));
}

async function addImportedProfile(profile) {
  const existing = getProfiles().find(p => p.id === profile.id);
  if (!existing) return storeProfile(profile, null);
  if (sameProfile(existing, profile)) return existing;
  const copy = {...profile, id:crypto.randomUUID(), name:profile.name.slice(0,62) + ' (копия)'};
  const previousCopy = getProfiles().find(p => sameProfile(p, copy));
  return previousCopy || storeProfile(copy, null);
}

let choiceCatalog, choiceSnapshot;
function updateFontChoice() {
  const choice = $('fontChoice');
  if (choiceCatalog === personal.profiles && choiceSnapshot === project.profile) return;
  choiceCatalog = personal.profiles;
  choiceSnapshot = project.profile;
  const snapshot = project.profile;
  const all = getProfiles();
  const entry = snapshot && all.find(p => p.id === snapshot.id);
  const archived = snapshot && (!entry || !sameProfile(entry,snapshot));
  const options = all.map(p => new Option(p.name, p.id));
  if (archived) options.unshift(new Option(snapshot.name + ' · версия проекта', ''));
  choice.replaceChildren(...options);
  choice.value = archived ? '' : snapshot?.id || notebookTemplate.id;
}
$('fontChoice').onchange = () => {
  const selected = getProfiles().find(p => p.id === $('fontChoice').value);
  if (!selected) return;
  project.profile = validateProfile(selected);
  project.settings.fontId = selected.id;
  change();
  refresh();
};

function fontPreview(el, profile, samples) {
  const strokes = [];
  function addLine(sample, index) {
    if (profile.ttf) sample = [...sample].filter(c => /\s/u.test(c) || fontCache.get(profile.ttf).font.charToGlyphIndex(c)).join('');
    const row = handwriting(sample, 7.5, 400, 0, profile)[0];
    strokes.push(...row.map(st => st.map(([x,y]) => [x * profile.stretch - y * profile.slant, y + index * 18])));
  }
  samples.forEach(addLine);
  if (!strokes.length) {
    const symbols = Object.keys({...profile.glyphs.book,...profile.glyphs.marks,...profile.glyphs.variants,...profile.letters});
    if(profile.ttf) symbols.push(...Object.keys(fontCache.get(profile.ttf).font.tables.cmap.glyphIndexMap).slice(0,64).map(n=>String.fromCodePoint(+n)));
    addLine([...symbols.filter(c => [...c].length === 1), ...Object.keys(profile.glyphs.pairs)].slice(0,16).join(' '), 0);
  }
  const b = bounds(strokes);
  const left = Math.min(-3, b.l - 2), top = Math.min(-11, b.t - 2);
  const right = Math.max(samples.length > 1 ? 128 : 16, b.r + 2);
  el.setAttribute('viewBox', [left, top, right - left, Math.max(b.b + 2, 6) - top].join(' '));
  el.replaceChildren(inkPath(strokes));
}
function renderShelf(limit=5) {
  const cards = getProfiles().slice(0,limit).map(p => {
    const card = htmlEl('button');
    card.className = 'profile-card';
    card.setAttribute('aria-label', 'Открыть почерк «' + p.name + '»');
    const sample = svg('svg', {'aria-hidden':true});
    fontPreview(sample, p, ['Аа']);

    const caption = htmlEl('span');
    caption.append(htmlEl('strong', p.name));
    card.append(sample, caption);
    card.onclick = () => openStudio(p.id);
    return card;
  });
  if(getProfiles().length>limit) {
    const more=htmlEl('button','Показать ещё');more.className='show-more';more.onclick=()=>renderShelf(limit+5);cards.push(more);
  }
  $('profileShelf').replaceChildren(...cards);
}

let profileSource, profileDraft, profileSaving = false;
function hasDraftChanges() {
  if (!profileDraft || document.documentElement.dataset.view !== 'studio') return false;
  const initial = profileSource || {...bundledHandwriting, name:'Новый почерк'};
  return ['name','stretch','slant'].some(k => profileDraft[k] !== initial[k]) ||
    JSON.stringify(profileDraft.letters) !== JSON.stringify(initial.letters);
}
async function mayLeaveStudio() {
  return !profileSaving && (!hasDraftChanges() || await confirmAction('Выйти без сохранения изменений почерка?'));
}
function renderProfileList() {
  const items = getProfiles().map(p => {
    const item = htmlEl('button', p.name);
    item.type = 'button';
    if (p.id === profileSource?.id) item.setAttribute('aria-current', 'true');
    item.onclick = () => openStudio(p.id);
    return item;
  });
  $('profileList').replaceChildren(...items);
}
function showDraft() {
  $('deleteProfile').hidden=!profileSource;
  $('profileTitle').textContent = profileSource ? 'Образец письма' : 'Новый почерк';
  $('profileName').value = profileDraft.name;
  $('profileStretch').value = Math.round(profileDraft.stretch * 100);
  $('profileSlant').value = (Math.atan(profileDraft.slant) * 180 / Math.PI).toFixed(1);
  $('profileStatus').textContent = '';
  renderProfileList();
  refreshProfileForm();
}
function refreshProfileForm() {
  $('stretchValue').value = $('profileStretch').value + ' %';
  $('slantValue').value = Number($('profileSlant').value).toLocaleString('ru-RU') + '°';
  $('saveProfile').disabled = profileSaving || !profileDraft.name.trim() || (profileSource && !hasDraftChanges());
  const sourceOTF = profileDraft.ttf?.startsWith('T1RU');
  $('exportProfile').textContent = 'Экспорт .' + (sourceOTF && profileDraft.stretch === 1 && profileDraft.slant === 0 ? 'otf' : 'ttf');
  $('exportProfile').disabled = profileSaving || !profileDraft.name.trim();
  fontPreview($('profilePreview'), profileDraft, ['Слова на бумаге', 'Аа Бб Вв  0123456789']);
}
async function openStudio(id = bundledHandwriting.id) {
  if (document.documentElement.dataset.view === 'studio' && profileSource?.id === id && id !== null) return;
  if (!await mayLeaveStudio()) return;
  await flush();
  $('studioBack').textContent = project ? '← К проекту' : '← В главное меню';
  switchView('studio');
  profileSource = id === null ? null : getProfiles().find(p => p.id === id) || getProfiles()[0];
  profileDraft = profileSource ? structuredClone(profileSource) : {...bundledHandwriting, id:crypto.randomUUID(), name:'Новый почерк'};
  showDraft();
  if (!profileSource) {
    $('profileName').focus();
    $('profileName').select();
  }
}
$('studioBack').onclick = async () => {
  if (!project) return home();
  if (!await mayLeaveStudio()) return;
  switchView('project');
  refresh(false);
};
$('openProfiles').onclick = () => openStudio();
$('editProjectProfile').onclick = () => openStudio(project.profile.id);
$('addProfile').onclick = () => $('fontMethod').showModal();
$('exportProfile').onclick = () => {
  if (!profileDraft || !profileDraft.name.trim()) return;
  const name = profileDraft.name.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_');
  try {
    const bytes=exportTrueType(profileDraft), ext=isOpenType(bytes) ? 'otf' : 'ttf';
    download(bytes, name + '.' + ext, 'font/'+ext);
  } catch (error) { $('profileStatus').textContent=error.message; }
};
$('loadFont').onclick = () => { $('fontMethod').close(); $('profileFile').click(); };
$('profileFile').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file || profileSaving) return;
  profileSaving = true;
  $('profileForm').inert = true;
  try {
    if (file.size > 24e6) throw Error('Файл почерка должен быть меньше 24 МБ.');
    const imported = /\.nvh$/i.test(file.name) ? readHandwritingFile(JSON.parse(await file.text())) : await importTrueType(new Uint8Array(await file.arrayBuffer()),file.name);
    if (hasDraftChanges() && !await confirmAction('Открыть почерк из файла без сохранения текущих изменений?')) return;
    profileSource = await addImportedProfile(imported);
    profileDraft = structuredClone(profileSource);
    showDraft();
    $('profileStatus').textContent = 'Почерк открыт';
  } catch (error) {
    $('profileStatus').textContent = error instanceof SyntaxError ? 'Файл почерка повреждён.' : error.message;
  } finally {
    profileSaving = false;
    $('profileForm').inert = false;
    refreshProfileForm();
  }
};
$('profileForm').oninput = e => {
  if (e.target.id === 'profileName') profileDraft.name = e.target.value;
  if (e.target.id === 'profileStretch') profileDraft.stretch = +e.target.value / 100;
  if (e.target.id === 'profileSlant') profileDraft.slant = Math.tan(+e.target.value * Math.PI / 180);
  $('profileStatus').textContent = 'Есть изменения';
  refreshProfileForm();
};
$('profileForm').onsubmit = async e => {
  e.preventDefault();
  if (profileSaving || !$('profileForm').reportValidity()) return;
  const profile = {...profileDraft, name:profileDraft.name.trim()};
  profileSaving = true;
  $('profileForm').inert = true;
  try {
    const saved = await storeProfile(profile, profileSource);
    profileSource = saved;
    profileDraft = structuredClone(saved);
    showDraft();
    $('profileStatus').textContent = 'Почерк сохранён';
  } catch (error) {
    $('profileStatus').textContent = error.message;
  } finally {
    profileSaving = false;
    $('profileForm').inert = false;
    refreshProfileForm();
  }
};

$('deleteProfile').onclick=async()=>{
  const selected=profileSource;
  if (!selected || profileSaving || !await confirmAction('Вы действительно хотите удалить почерк «'+selected.name+'»?')) return;
  await api('delete-profile',{id:selected.id,expectedRev:selected.rev || 0});
  personal.profiles=getProfiles().filter(p=>p.id!==selected.id);
  profileSource=getProfiles()[0] || null;
  profileDraft=structuredClone(profileSource || {...bundledHandwriting,id:crypto.randomUUID(),name:'Новый почерк'});
  showDraft();
};
