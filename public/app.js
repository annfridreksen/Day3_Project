'use strict';

// В браузере сохраняется только идентификатор занятия. Ключ модели остаётся на сервере.
const SESSION_KEY = 'antenna-lab.session.v2';
const APP_VERSION = '0.4.1';
const API_VERSION = 2;
const UPDATE_HELP = 'Страница и сервер разных версий. Остановите прежний запуск лабораторной через Ctrl+C, снова откройте start-lab.cmd и обновите страницу через Ctrl+F5. Ваши сохранённые результаты останутся в папке проекта.';
const state = { step: 'learn', topic: 'pattern', topics: [], book: null, lab: null, status: null, compatible: false, compatibilityError: '', session: null, sending: false, operation: false, saveJobs: 0, saveTimer: null, savePromise: Promise.resolve(), draft: {}, pending: {}, toastTimer: null };
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number = (v, digits = 4) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v).toLocaleString('ru-RU', {maximumFractionDigits: digits}) : '—';
const localDate = (d) => d ? new Date(d).toLocaleString('ru-RU', {dateStyle:'long', timeStyle:'short', timeZone: state.session?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone}) : '—';
const titleById = (id) => state.topics.find((t) => t.id === id)?.title || 'Диаграмма направленности';
const currentTopic = () => state.topics.find((t) => t.id === state.topic) || state.topics[0];
const post = (body) => ({method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
const patch = (body) => ({...post(body), method:'PATCH'});

function remember(id) { try { if (id) localStorage.setItem(SESSION_KEY, id); else localStorage.removeItem(SESSION_KEY); } catch { /* в приватном режиме можно продолжать в текущей вкладке */ } }
function remembered() { try { return localStorage.getItem(SESSION_KEY); } catch { return null; } }
function safeUrl(value) {
  try { const u = new URL(value, location.origin); return ['http:','https:'].includes(u.protocol) ? u.href : '#'; } catch { return '#'; }
}
function inline(raw) {
  let s = esc(raw);
  s = s.replace(/\[([^\]]+)\]\(([^\s)]+)\)/g, (_,label,url) => '<a href="'+esc(safeUrl(url.replace(/&amp;/g,'&')))+'" target="_blank" rel="noopener noreferrer">'+label+'</a>');
  return s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>');
}
function markdown(src) {
  const lines=String(src||'').split(/\r?\n/); let out='', code=false, list='', table=[];
  const closeList=()=>{if(list){out+='</'+list+'>';list='';}};
  const closeTable=()=>{if(!table.length)return; const rows=table.filter(l=>!/^\s*\|?\s*:?-{2,}/.test(l)); out+='<div class="data-table-wrap"><table class="data-table">'+rows.map((r,i)=>'<tr>'+r.replace(/^\s*\||\|\s*$/g,'').split('|').map(c=>'<'+(i?'td':'th')+'>'+inline(c.trim())+'</'+(i?'td':'th')+'>').join('')+'</tr>').join('')+'</table></div>';table=[];};
  for(const line of lines){
    if(/^\s*```/.test(line)){closeList();closeTable();out+=code?'</pre>':'<pre>';code=!code;continue;}
    if(code){out+=esc(line)+'\n';continue;}
    if(/^\s*\|/.test(line)){closeList();table.push(line);continue;} closeTable();
    const img=line.trim().match(/^!\[([^\]]*)\]\(([^\s)]+)\)$/);
    if(img){closeList();const url=safeUrl(img[2]);if(url.startsWith(location.origin+'/'))out+='<img src="'+esc(url)+'" alt="'+esc(img[1])+'" loading="lazy">';continue;}
    const h=line.match(/^(#{1,6})\s+(.+)/); if(h){closeList();const level=Math.min(4,h[1].length+1);out+='<h'+level+'>'+inline(h[2])+'</h'+level+'>';continue;}
    const li=line.match(/^\s*(?:([-*])\s+|(\d+)\.\s+)(.+)$/);if(li){const wanted=li[2]?'ol':'ul';if(list!==wanted){closeList();out+='<'+wanted+'>';list=wanted;}out+='<li>'+inline(li[3])+'</li>';continue;}closeList();
    if(/^>\s?/.test(line)){out+='<blockquote>'+inline(line.replace(/^>\s?/,''))+'</blockquote>';continue;}
    if(line.trim())out+='<p>'+inline(line)+'</p>';
  }closeList();closeTable();if(code)out+='</pre>';return out;
}
async function api(url, options={}) {
  if(['POST','PATCH'].includes(options.method)&&!state.compatible)throw new Error(state.compatibilityError||(state.status?UPDATE_HELP:'Дождитесь подключения к приложению. Если оно не отвечает, проверьте окно запуска и обновите страницу.'));
  let res;
  try { res=await fetch(url,options); } catch { throw new Error('Нет связи с приложением. Оставьте окно запуска открытым и повторите действие. Введённые данные сохранены на экране.'); }
  let data;try{data=await res.json();}catch{throw new Error('Не удалось прочитать ответ приложения. Повторите действие.');}
  if(!res.ok||data.ok===false){const e=new Error(data.error||'Не удалось выполнить действие.');e.status=res.status;throw e;} return data;
}
function toast(text){const el=$('#toast');el.textContent=text;el.hidden=false;clearTimeout(state.toastTimer);state.toastTimer=setTimeout(()=>{el.hidden=true;},5000);}
function showError(id,message){const el=$(id);if(!el)return;el.textContent=message||'';el.hidden=!message;}
function setOperation(active){
  state.operation=active;
  document.querySelectorAll('#content input,#content textarea').forEach(el=>{el.disabled=active;});
}
function renderSaveState(){
  const s=state.session;if(!s)return;
  $('#save-state').textContent=state.saveJobs||Object.keys(state.pending).length?'Сохраняем изменения…':s.submittedAt?'Передано ассистенту · '+localDate(s.submittedAt):'Занятие сохраняется автоматически';
}
function setSession(s, replace=false) {
  if(!s)return false;
  if(state.session&&!replace){
    if(s.id!==state.session.id)return false;
    if(Number(s.revision)<Number(state.session.revision))return false;
  }
  state.session=s;remember(s.id);$('#identity-card').hidden=true;$('#new-session').hidden=false;
  $('#session-label').textContent=s.studentName;$('#session-label').title=s.studentName+(s.group?' · '+s.group:'');
  renderSaveState();return true;
}
function requireSession(){if(!state.compatible){$('#identity-card').hidden=false;showError('#identity-error',state.status?UPDATE_HELP:'Приложение ещё не подключено. Проверьте окно запуска и обновите страницу.');return false;}if(state.session)return true;$('#identity-card').hidden=false;$('#student-name').focus();$('#identity-card').scrollIntoView({behavior:'smooth',block:'center'});showError('#identity-error','Введите ФИО и нажмите «Начать работу». Это нужно для сохранения вашей сессии.');return false;}
function collectDraft(){
  for(const name of ['taskStatement','justification','v1','v2','conclusion']){const el=$('#field-'+name);if(el)state.draft[name]=el.value;}
}
function draftValue(name,fallback=''){return state.draft[name]!==undefined?state.draft[name]:name==='justification'||name==='v1'||name==='v2'?(state.session?.manual?.[name]??fallback):(state.session?.[name]??fallback);}
function queueSave(fields){
  if(!state.session)return;
  Object.assign(state.pending,fields);
  clearTimeout(state.saveTimer);$('#save-state').textContent='Сохраняем изменения…';
  state.saveTimer=setTimeout(()=>{flushSave().catch(()=>{});},650);
}
async function flushSave(){
  clearTimeout(state.saveTimer);if(!state.session)return;
  const fields={...state.pending};state.pending={};
  if(!Object.keys(fields).length)return state.savePromise;
  const id=state.session.id;state.saveJobs+=1;
  state.savePromise=state.savePromise.catch(()=>{}).then(async()=>{
    try{const r=await api('/api/sessions/'+encodeURIComponent(id),patch(fields));if(state.session?.id===id)setSession(r.session);}
    catch(e){if(state.session?.id===id){Object.assign(state.pending,fields,state.pending);$('#save-state').textContent='Изменения ещё не сохранены';}throw e;}
    finally{state.saveJobs-=1;if(!Object.keys(state.pending).length)renderSaveState();}
  });return state.savePromise;
}
function saveEditable(){collectDraft();queueSave({taskStatement:draftValue('taskStatement'),conclusion:draftValue('conclusion')});}
async function changeStep(step){
  collectDraft();state.step=['learn','solve','report'].includes(step)?step:'learn';
  document.querySelectorAll('[data-step]').forEach(b=>{const active=b.dataset.step===state.step;b.classList.toggle('is-active',active);if(active)b.setAttribute('aria-current','step');else b.removeAttribute('aria-current');});
  renderContent();
  if(innerWidth<780)$('#content').scrollIntoView({behavior:'smooth',block:'start'});
}
function bookCard(){
  const info=state.book;
  if(!info)return '<section class="panel-card"><h2>Учебник</h2><p class="hint">Учебник пока не загрузился. <button class="text-button" data-action="reload-book">Повторить</button></p></section>';
  const link=info.pdfUrl?'<a class="secondary" href="'+esc(safeUrl(info.pdfUrl))+'#page=1" target="_blank" rel="noopener noreferrer">Открыть учебник · PDF ↗</a>':'<p class="hint">PDF пока недоступен. Ниже можно открыть подготовленные страницы.</p>';
  return '<section class="panel-card book-card"><div class="book-row"><span class="book-symbol" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 3h7a3 3 0 0 1 3 3v16a3 3 0 0 0-3-3H4zM14 6a3 3 0 0 1 3-3h4v16h-4a3 3 0 0 0-3 3M7 7h3M7 10h3"/></svg></span><div class="book-text"><h3><a href="'+esc(safeUrl(info.pdfUrl||info.cover))+'#page=1" target="_blank" rel="noopener noreferrer">'+esc(info.title)+'</a></h3><p>Под редакцией Д. И. Воскресенского</p>'+link+'</div></div><p class="assigned-note"><strong>Чтение от преподавателя:</strong> '+esc(info.assigned||'Страницы и разделы уточнит преподаватель')+'</p><details class="fold" id="book-search-fold"><summary>Найти тему в учебнике</summary><form class="search-form" id="book-search-form"><label class="sr-only" for="book-query">Тема для поиска</label><input id="book-query" placeholder="Например: главный лепесток" maxlength="120"><button type="submit" class="secondary">Найти</button></form><p class="hint">Поиск по подготовленным фрагментам, а не по всей книге. Для скана доступно оглавление и просмотр страниц.</p><div id="search-results" aria-live="polite"></div></details></section>';
}
function renderLearn(){
  const t=currentTopic();
  if(!t){return '<section class="panel-card"><h2>Разобраться в задаче</h2><p>Начните с теории диаграммы направленности.</p><button class="secondary" data-action="open-source" data-kind="theory" data-file="01-diagramma-napravlennosti.md">Открыть теорию</button><div class="next-row"><button class="primary" data-step="solve">К заданию →</button></div></section>'+bookCard();}
  const tabs=state.topics.map(topic=>'<button class="topic-tab'+(t.id===topic.id?' is-active':'')+'" data-topic="'+esc(topic.id)+'" aria-pressed="'+(t.id===topic.id)+'">'+esc(topic.title)+'</button>').join('');
  const sources=(t.sources||[]).map(s=>'<a href="'+esc(safeUrl(s.url))+'" target="_blank" rel="noopener noreferrer">'+esc(s.label)+'</a>').join(' · ');
  return '<section class="panel-card"><div class="section-top"><h2>Понять перед расчётом</h2><span class="small-label">4 КОРОТКИЕ ТЕМЫ</span></div><p class="section-note">Выберите понятие. Если что-то осталось неясным — спросите помощника.</p><div class="topic-tabs" aria-label="Темы">'+tabs+'</div><h3 class="topic-title">'+esc(t.title)+'</h3><p class="topic-summary">'+esc(t.summary)+'</p>'+(t.illustration?'<img class="topic-image" src="'+esc(safeUrl(t.illustration))+'" alt="'+esc(t.title)+': поясняющая схема">':'')+(t.formula?'<div class="formula">'+esc(t.formula)+'</div>':'')+'<div class="sources-list">'+sources+'</div><div class="topic-actions"><button class="secondary" data-action="ask-topic">Объяснить эту тему</button><button class="text-button" data-action="open-source" data-kind="theory" data-file="'+esc(t.materialFile)+'">Теория подробнее</button></div><div class="next-row"><button class="primary" data-step="solve">Перейти к заданию →</button></div></section>'+bookCard();
}
function inputTable(){
  if(!state.lab)return '<p class="hint">Данные задания пока недоступны.</p>';
  const pts=[...(state.lab.known||[]).map(p=>({...p,gap:false})),...(state.lab.gaps||[]).map(angle=>({angle,gap:true}))].sort((a,b)=>a.angle-b.angle);
  return '<div class="data-table-wrap"><table class="data-table"><caption class="sr-only">Исходные значения нормированной мощности</caption><thead><tr><th>Угол θ, °</th>'+pts.map(p=>'<th scope="col">'+number(p.angle)+'</th>').join('')+'</tr></thead><tbody><tr><th scope="row">Мощность P</th>'+pts.map(p=>'<td'+(p.gap?' class="gap"':'')+'>'+(p.gap?'?':number(p.power))+'</td>').join('')+'</tr></tbody></table></div>';
}
function graph(result){
  const points=result?.points||state.lab?.known||[];if(!points.length)return '';
  const W=640,H=255,pad=43;const min=Math.min(...points.map(p=>p.angle),...(state.lab?.gaps||[]));const max=Math.max(...points.map(p=>p.angle),...(state.lab?.gaps||[]));
  const x=a=>pad+(a-min)/Math.max(1,max-min)*(W-2*pad),y=p=>H-pad-p*(H-2*pad);
  let s='<svg class="plot" viewBox="0 0 '+W+' '+H+'" role="img" aria-label="График нормированной мощности от угла. '+(result?'Показаны известные, восстановленные точки и эталон.':'Показаны известные точки и пропуски.')+'"><title>Сечение диаграммы направленности</title>';
  for(const n of [0,.25,.5,.75,1])s+='<line x1="'+pad+'" x2="'+(W-pad)+'" y1="'+y(n)+'" y2="'+y(n)+'" stroke="#e1e9e1"/><text x="'+(pad-8)+'" y="'+(y(n)+4)+'" font-size="10" text-anchor="end" fill="#71817a">'+number(n,2)+'</text>';
  const angles=[...new Set([...points.map(p=>p.angle),...(state.lab?.gaps||[])])].sort((a,b)=>a-b);
  angles.forEach(a=>{s+='<text x="'+x(a)+'" y="'+(H-pad+20)+'" font-size="10" text-anchor="middle" fill="#71817a">'+number(a)+'</text>';});
  s+='<text x="'+(W-pad)+'" y="'+(H-7)+'" font-size="10" text-anchor="end" fill="#526a60">Угол θ, °</text><text x="'+pad+'" y="18" font-size="10" fill="#526a60">Нормированная мощность P</text>';
  if(result){
    let ref='';for(let i=0;i<=180;i++){const a=min+(max-min)*i/180;ref+=(i?'L':'M')+x(a).toFixed(2)+' '+y(Math.cos(a*Math.PI/180)**2).toFixed(2)+' ';}
    s+='<path d="'+ref+'" stroke="#a0ad7a" stroke-width="2" stroke-dasharray="5 4" fill="none"/>';
    s+='<polyline points="'+points.map(p=>x(p.angle).toFixed(2)+','+y(p.power).toFixed(2)).join(' ')+'" stroke="#498ca2" stroke-width="1.7" fill="none"/>';
  }
  points.forEach(p=>{s+='<circle cx="'+x(p.angle)+'" cy="'+y(p.power)+'" r="'+(p.status==='restored'?5:4)+'" fill="'+(p.status==='restored'?'#d18b3b':'#176d61')+'"><title>θ = '+number(p.angle)+'°, P = '+number(p.power)+'</title></circle>';});
  if(!result)(state.lab?.gaps||[]).forEach(a=>{s+='<line x1="'+x(a)+'" x2="'+x(a)+'" y1="'+y(0)+'" y2="'+y(.85)+'" stroke="#d5ded2" stroke-dasharray="3 4"/><text x="'+x(a)+'" y="'+y(.45)+'" text-anchor="middle" fill="#ae8144" font-size="20">?</text>';});
  return s+'</svg><div class="plot-legend"><span style="--color:#176d61">Известные точки</span>'+(result?'<span style="--color:#d18b3b">Восстановленные</span><span style="--color:#a0ad7a">Эталон cos²θ</span>':'<span style="--color:#ae8144">? — нужно восстановить</span>')+'</div>';
}
function resultCard(){
  const calc=state.session?.calculation;if(!calc)return '';
  const r=calc.result,comp=calc.comparison||{};if(!r?.points)return '';
  const rows=(r.restored||[]).map(p=>'<tr><td>'+number(p.angle)+'</td><td>'+number(p.value)+'</td><td>'+number(p.reference)+'</td><td>'+number(p.absError)+'</td></tr>').join('');
  return '<section class="panel-card" id="calculation-result"><h2>Ваш результат</h2>'+graph(r)+'<div class="result-summary"><div><small>ПРОВЕРКА ВЫЧИСЛЕНИЙ</small><b>'+(comp.allCorrect?'Расчёт совпадает':'Есть расхождение')+'</b><p>'+(comp.allCorrect?'Ваши значения совпали с линейной интерполяцией.':'Сравните свои значения с таблицей и проверьте подстановку.')+'</p></div><div><small>ТОЧНОСТЬ ВОССТАНОВЛЕНИЯ</small><b>Ошибка '+number(r.maxError)+'</b><p>Отличие от эталона — отдельный результат, а не оценка студента.</p></div></div><div class="data-table-wrap"><table class="data-table"><thead><tr><th>Угол, °</th><th>Интерполяция</th><th>Эталон</th><th>Ошибка</th></tr></thead><tbody>'+rows+'</tbody></table></div><p class="hint">Даже правильно выполненная интерполяция может отличаться от исходной кривой. Объясните это в выводе.</p><div class="next-row"><button class="primary" data-step="report">Записать вывод и сохранить →</button></div></section>';
}
function renderSolve(){
  const gaps=state.lab?.gaps||[-30,30];
  return '<section class="panel-card"><div class="section-top"><h2>Восстановите два пропуска</h2><button class="text-button" data-action="open-source" data-kind="assignments" data-file="assignment-1.md">Полное задание</button></div><p class="section-note">Используйте линейную интерполяцию между соседними известными точками. Сначала запишите собственный расчёт.</p>'+inputTable()+(!state.session?.calculation?graph(): '')+'<details class="fold"><summary>Напомнить формулу и обозначения</summary><div class="formula">P(θ) = P₁ + (P₂ − P₁) · (θ − θ₁) / (θ₂ − θ₁)</div><p class="hint">θ₁ и θ₂ — углы двух известных соседних точек; P₁ и P₂ — их мощности. Угол θ находится между ними.</p><button class="text-button" data-question="Объясните линейную интерполяцию на отдельном примере, не решая моё задание.">Объяснить на другом примере</button></details><form id="calculation-form" class="form-section"><label>Что нужно найти в этой задаче?<textarea id="field-taskStatement" rows="2" maxlength="3000" placeholder="Кратко, своими словами…">'+esc(draftValue('taskStatement'))+'</textarea></label><div class="form-grid form-section"><label>Ваше P('+number(gaps[0])+'°)<input id="field-v1" inputmode="decimal" type="text" autocomplete="off" placeholder="От 0 до 1" value="'+esc(draftValue('v1'))+'" required></label><label>Ваше P('+number(gaps[1])+'°)<input id="field-v2" inputmode="decimal" type="text" autocomplete="off" placeholder="От 0 до 1" value="'+esc(draftValue('v2'))+'" required></label></div><label>Как вы получили эти значения?<textarea id="field-justification" maxlength="6000" rows="3" placeholder="Какие точки вы использовали и что подставили в формулу?" required>'+esc(draftValue('justification'))+'</textarea></label><p class="hint">После нажатия ваши значения сохранятся, а приложение выполнит независимый расчёт.</p><p id="calc-error" class="field-error" role="alert" hidden></p><div class="next-row"><button class="primary" type="submit" id="calculate-button">Проверить мой расчёт</button></div></form></section>'+resultCard()+bookCard();
}
function renderReport(){
  const s=state.session;
  if(!s)return '<section class="panel-card"><h2>Сохранение работы</h2><p>Начните занятие с указания ФИО. Тогда диалог, расчёт и вывод сохранятся в одной сессии.</p><button class="primary" data-action="identify">Ввести ФИО</button></section>';
  const hasManual=!!s.manualSavedAt&&!!s.manual?.justification?.trim(),hasCalc=!!s.calculation,hasConclusion=!!draftValue('conclusion').trim();
  return '<section class="panel-card"><p class="eyebrow">ВАША РАБОТА</p><h2>Один файл — всё занятие</h2><p class="section-note">Отчёт включает ФИО, дату, переписку с помощником, собственный расчёт, график и вывод.</p><div class="report-meta"><div><small>СТУДЕНТ</small><strong>'+esc(s.studentName)+'</strong></div><div><small>НАЧАЛО ЗАНЯТИЯ</small><strong>'+esc(localDate(s.createdAt))+'</strong></div><div><small>ГРУППА</small><strong>'+esc(s.group||'Не указана')+'</strong></div><div><small>СОСТОЯНИЕ</small><strong>'+(s.submittedAt?'Передано ассистенту':'Работа в процессе')+'</strong></div></div><ul class="checklist"><li class="'+(hasManual?'complete':'')+'">Собственные значения и объяснение</li><li class="'+(hasCalc?'complete':'')+'">Проверка расчёта и график</li><li class="'+(hasConclusion?'complete':'')+'">Вывод своими словами</li></ul>'+(!hasCalc?'<div class="notice warning">Сначала выполните расчёт. <button class="text-button" data-step="solve">Перейти к заданию</button></div>':'')+'<label>Ваш вывод<textarea id="field-conclusion" rows="4" maxlength="6000" placeholder="Совпал ли ваш расчёт с программой? Почему восстановленная кривая отличается от эталона?">'+esc(draftValue('conclusion'))+'</textarea></label><p class="hint">Сформулируйте отдельно правильность вычислений и точность восстановления.</p><div class="download-actions"><button class="primary" id="submit-session" data-action="submit">Сдать ассистенту и скачать отчёт ↓</button><button class="text-button" data-action="draft-report">Скачать черновик</button></div><p class="hint">Ассистент фиксирует сдачу в приложении. Чтобы передать работу преподавателю, приложите скачанный HTML-файл к заданию. Оценку выставляет преподаватель.</p><p id="report-error" class="field-error" role="alert" hidden></p>'+(s.submittedAt?'<div class="notice"><strong>Сдача зафиксирована</strong>'+esc(localDate(s.submittedAt))+'. Если скачивание не началось, <button class="text-button" data-action="draft-report">скачайте отчёт ещё раз</button>.</div>':'')+'<details class="fold"><summary>Продолжить работу позже</summary><p class="hint">Скачайте JSON-файл сессии. Его можно загрузить при следующем запуске через «Продолжить из файла сессии». HTML-отчёт предназначен для чтения и сдачи.</p><button class="secondary" data-action="export-json">Скачать сессию (JSON)</button></details><details class="fold"><summary>Добавить свою заметку с источником</summary><p class="hint">Заметка попадёт только в вашу сессию и будет отмечена как не проверенная преподавателем.</p><form id="knowledge-form"><label>Название<input name="title" maxlength="120" required></label><label>Заметка<textarea name="text" maxlength="3000" required></textarea></label><label>Источник<input name="source" placeholder="Учебник, раздел или ссылка" maxlength="300" required></label><div class="next-row"><button class="secondary" type="submit">Добавить заметку</button></div></form><div id="knowledge-note" class="hint" aria-live="polite"></div></details></section>';
}
function renderContent(){
  $('#content').innerHTML=state.step==='solve'?renderSolve():state.step==='report'?renderReport():renderLearn();
  if(state.operation)setOperation(true);
}
function renderMessages(){
  const messages=state.session?.dialog||[];const log=$('#chat-log');
  if(!messages.length){log.innerHTML='<div class="chat-empty"><svg viewBox="0 0 48 48" aria-hidden="true"><path d="M8 11h32v22H22l-9 7v-7H8zM15 19h18M15 25h12"/></svg><p>Начните с вопроса или выберите<br>одну из тем выше.</p></div>';return;}
  log.innerHTML=messages.map((m)=>{
    const user=m.role==='user',prov=m.provenance||{};
    const label=user?'Вы':prov.kind==='model'?'Помощник':'Справка из материалов курса';
    const sources=prov.sources||[];
    const cleaned=String(m.content||m.text||'').replace(/\[источник:\s*[^\]]+\]/gi,'');
    const refs=sources.map(s=>'<button class="source-button" data-source-id="'+esc(s.id)+'">'+esc(s.title||s.id)+'</button>').join('');
    const time=m.at?new Date(m.at).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'}):'';
    return '<article class="message '+(user?'user':'assistant')+'"><div class="message-label"><span>'+label+'</span><span>'+esc(time)+'</span></div><div class="message-bubble">'+markdown(cleaned)+'</div>'+(!user?'<div class="message-sources">'+refs+'</div>':'')+(!user&&prov.kind!=='model'?'<div class="message-badge">'+(prov.kind==='fallback'?'Нейросеть не ответила — показана справка.':prov.kind==='imported'?'Импортированная запись.':'Справочный режим · без ответа нейросети')+'</div>':'')+(!user&&prov.sourcesValid===false?'<div class="message-badge">Ссылки ответа требуют проверки по материалам.</div>':'')+'</article>';
  }).join('');
  if(state.sending)log.innerHTML+='<div class="typing busy-label" role="status">Помощник готовит ответ</div>';
  log.scrollTop=log.scrollHeight;
}
function updateAssistantStatus(reply){
  const s=state.status||{};let text='Подключение ещё не проверено',mode='';
  if(reply){if(reply.stub){text=reply.fallback?'Справочный режим · модель не ответила':'Справочный режим · материалы курса';mode='offline';}else{text='Нейросеть отвечает · материалы курса';mode='live';}}
  else if(s.stub){text='Справочный режим · материалы курса';mode='offline';}
  else if(s.apiConfigured||s.provider==='local'){text='Модель настроена · готова к проверке';}
  $('#assistant-state').textContent=text;$('#status-dot').className='status-dot '+mode;
}
async function sendQuestion(question){
  if(state.sending)return;if(!requireSession())return;
  const text=String(question||$('#chat-input').value).trim();if(!text)return;
  if(question)$('#chat-input').value=text;
  showError('#chat-error','');state.sending=true;$('#chat-send').disabled=true;$('#chat-send').textContent='Отвечает…';
  const id=state.session.id;const before=[...(state.session.dialog||[])];
  state.session.dialog=[...before,{role:'user',content:text,at:new Date().toISOString()}];renderMessages();
  try{
    await flushSave();
    const r=await api('/api/chat',post({sessionId:id,question:text,mode:state.step==='solve'?'help':state.step==='report'?'review':'theory',topic:state.topic}));
    if(r.session)setSession(r.session);else state.session.dialog=[...before,{role:'user',content:text,at:new Date().toISOString()},{role:'assistant',content:r.answer,at:new Date().toISOString(),provenance:{kind:r.stub?(r.fallback?'fallback':'offline'):'model',sources:r.sources,model:r.model,sourcesValid:r.sourcesValid}}];
    if($('#chat-input').value.trim()===text)$('#chat-input').value='';updateAssistantStatus(r);
  }catch(e){if(state.session?.id===id)state.session.dialog=before;showError('#chat-error',e.message);}
  finally{state.sending=false;$('#chat-send').disabled=false;$('#chat-send').innerHTML='Спросить <span aria-hidden="true">↑</span>';renderMessages();}
}
async function openSource(kind,file){
  file=String(file||'');if(file.startsWith(kind+'/'))file=file.slice(kind.length+1);
  $('#material-title').textContent='Учебный материал';$('#material-body').innerHTML='<p>Загружаем…</p>';$('#material-dialog').showModal();
  try{const doc=await api('/api/content/read?kind='+encodeURIComponent(kind)+'&file='+encodeURIComponent(file));$('#material-title').textContent=doc.title;$('#material-body').innerHTML=markdown(doc.text);}
  catch(e){$('#material-body').innerHTML='<div class="notice error">'+esc(e.message)+'</div>';}
}
async function openSourceId(id){
  if(id.startsWith('knowledge/teacher/'))return openSource('knowledge',id.slice('knowledge/teacher/'.length));
  const at=id.indexOf('/');if(at<0)return;return openSource(id.slice(0,at),id.slice(at+1));
}
async function searchBook(){
  const q=$('#book-query')?.value.trim();const box=$('#search-results');if(!box)return;
  if(!q){box.innerHTML='<p class="hint">Введите тему или ключевые слова.</p>';return;}
  box.innerHTML='<p class="hint">Ищем в подготовленных фрагментах…</p>';
  try{const r=await api('/api/search?q='+encodeURIComponent(q));
    if(!r.count){box.innerHTML='<p class="notice">В подготовленных фрагментах тема не найдена. Это не означает, что её нет в книге.</p><a class="secondary" href="/api/book#page=1" target="_blank" rel="noopener noreferrer">Открыть учебник и оглавление ↗</a>';return;}
    box.innerHTML=r.results.map(f=>'<article class="search-result"><h4>'+esc(f.topic)+'</h4><p>'+esc(f.section||'Раздел не уточнён')+' · страница PDF '+number(f.page,0)+(f.printedPage?' · печатная '+number(f.printedPage,0):'')+'</p><p>'+esc(f.snippet)+'</p><div class="search-links"><a href="/api/book#page='+encodeURIComponent(f.page)+'" target="_blank" rel="noopener noreferrer">Страница '+number(f.page,0)+' в PDF ↗</a>'+(f.image?'<a href="'+esc(safeUrl(f.image))+'" target="_blank" rel="noopener noreferrer">Открыть изображение ↗</a>':'')+'</div></article>').join('');
  }catch(e){box.innerHTML='<p class="field-error">'+esc(e.message)+'</p>';}
}
async function calculate(){
  if(state.operation)return;if(!requireSession())return;collectDraft();setOperation(true);showError('#calc-error','');
  const button=$('#calculate-button');const controls=[...$('#calculation-form').elements];controls.forEach(el=>{el.disabled=true;});button.textContent='Проверяем…';
  try{
    await flushSave();const gaps=state.lab.gaps;
    const manual={a1:String(gaps[0]),v1:draftValue('v1'),a2:String(gaps[1]),v2:draftValue('v2'),justification:draftValue('justification')};
    const saved=await api('/api/sessions/'+state.session.id,patch({manual,taskStatement:draftValue('taskStatement')}));setSession(saved.session);
    const r=await api('/api/lab/restore',post({sessionId:state.session.id}));
    if(r.session)setSession(r.session);else state.session.calculation={result:r,comparison:r.comparison};
    renderContent();toast('Расчёт сохранён. Ниже — результат независимой проверки.');
  }catch(e){showError('#calc-error',e.message);button.disabled=false;button.textContent='Проверить мой расчёт';}
  finally{setOperation(false);controls.forEach(el=>{el.disabled=false;});}
}
async function download(url,fallbackName){
  const res=await fetch(url);if(!res.ok){let msg='Не удалось скачать файл.';try{msg=(await res.json()).error||msg;}catch{}throw new Error(msg);}
  const blob=await res.blob();const disposition=res.headers.get('content-disposition')||'';let filename=fallbackName;
  const utf=disposition.match(/filename\*=UTF-8''([^;]+)/i),ascii=disposition.match(/filename="([^"]+)"/i);
  if(utf){try{filename=decodeURIComponent(utf[1]);}catch{}}else if(ascii)filename=ascii[1];
  const href=URL.createObjectURL(blob),a=document.createElement('a');a.href=href;a.download=filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(href),30000);
}
async function saveAndDownload(submit){
  if(state.operation)return;if(state.sending){toast('Дождитесь ответа помощника: он тоже попадёт в отчёт.');return;}if(!requireSession())return;collectDraft();setOperation(true);showError('#report-error','');
  const button=$('#submit-session');if(button){button.disabled=true;button.textContent=submit?'Сохраняем и готовим файл…':'Готовим файл…';}
  try{
    queueSave({conclusion:draftValue('conclusion'),taskStatement:draftValue('taskStatement')});await flushSave();
    if(submit){const r=await api('/api/sessions/'+state.session.id+'/submit',post({}));setSession(r.session);}
    await download('/api/sessions/'+state.session.id+'/report','Лабораторная_ДН.html');
    renderContent();toast(submit?'Сдача ассистенту зафиксирована. Отчёт скачан.':'Черновик отчёта скачан.');
  }catch(e){showError('#report-error',e.message);if(button){button.disabled=false;button.textContent='Сдать ассистенту и скачать отчёт ↓';}}
  finally{setOperation(false);}
}
function help(){
  $('#material-title').textContent='Как пройти лабораторную';
  $('#material-body').innerHTML='<ol><li>Введите ФИО и нажмите «Начать работу».</li><li>На шаге «Разобраться» изучите четыре темы и откройте учебник. Вопросы можно задавать помощнику обычными словами.</li><li>На шаге «Выполнить» запишите свои два значения и объяснение. Нажмите «Проверить мой расчёт».</li><li>На шаге «Сохранить» напишите вывод и нажмите «Сдать ассистенту и скачать отчёт».</li><li>Откройте скачанный HTML-файл. В нём — ФИО, дата, диалог, расчёт, график и вывод. Передайте этот файл преподавателю.</li></ol><div class="notice">Справочный режим работает без нейросети: он показывает подготовленные материалы. Для свободного диалога преподаватель один раз настраивает облачную или локальную модель. Выбирать модель и вводить ключ в интерфейсе студента не требуется.</div><p>Чтобы продолжить занятие на другом компьютере, скачайте JSON на шаге «Сохранить», затем используйте «Продолжить из файла сессии».</p>';
  $('#material-dialog').showModal();
}

// Не подключаем обработчики к старой разметке: её поля имеют другой контракт.
if(document.documentElement.dataset.appVersion===APP_VERSION&&$('#identity-form')&&$('#chat-form')&&$('#import-file')){
$('#identity-form').addEventListener('submit',async e=>{
  e.preventDefault();showError('#identity-error','');const b=$('#start-session');b.disabled=true;
  try{const r=await api('/api/sessions',post({studentName:$('#student-name').value.trim(),group:$('#student-group').value.trim(),topic:state.topic,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone}));setSession(r.session);state.draft={};renderContent();renderMessages();toast('Занятие началось. Ваши результаты будут сохраняться.');}
  catch(err){showError('#identity-error',err.message);}finally{b.disabled=false;}
});
$('#chat-form').addEventListener('submit',e=>{e.preventDefault();sendQuestion();});
$('#chat-input').addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();sendQuestion();}});
$('#new-session').addEventListener('click',async()=>{
  if(state.sending||state.operation){toast('Дождитесь завершения текущего действия.');return;}
  if(!confirm('Начать новое занятие? Текущая сессия останется на этом компьютере. Для переноса сохраните JSON на шаге «Сохранить».'))return;
  state.operation=true;
  try{await flushSave();}catch{toast('Изменения не сохранены. Сначала восстановите связь с приложением.');return;}finally{state.operation=false;}
  state.session=null;state.draft={};state.pending={};remember(null);$('#identity-card').hidden=false;$('#identity-form').reset();$('#new-session').hidden=true;$('#session-label').textContent='Лабораторная № 1';$('#save-state').textContent='Новое занятие';renderMessages();changeStep('learn');$('#student-name').focus();
});
$('#import-session').addEventListener('click',()=>$('#import-file').click());
$('#import-file').addEventListener('change',async()=>{
  const f=$('#import-file').files?.[0];if(!f)return;
  try{if(f.size>2*1024*1024)throw new Error('Файл сессии слишком большой (максимум 2 МБ).');const json=JSON.parse(await f.text());const r=await api('/api/sessions/import',post({session:json.session||json}));setSession(r.session);state.draft={};state.topic=r.session.topic||'pattern';renderMessages();changeStep('report');toast('Сессия восстановлена как новая работа. Проверьте данные перед сдачей.');}
  catch(e){showError('#identity-error',e instanceof SyntaxError?'Файл не является JSON-сессией приложения. Выберите файл с расширением .json.':e.message);}finally{$('#import-file').value='';}
});
$('#close-dialog').addEventListener('click',()=>$('#material-dialog').close());
$('#material-dialog').addEventListener('click',e=>{if(e.target===$('#material-dialog')){const r=$('#material-dialog').getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)$('#material-dialog').close();}});
$('#open-help').addEventListener('click',help);
document.addEventListener('click',async e=>{
  const b=e.target.closest('button');if(!b)return;
  if(state.operation&&(b.dataset.step||b.dataset.topic)){toast('Дождитесь завершения текущего действия.');return;}
  if(b.dataset.step){changeStep(b.dataset.step);return;}
  if(b.dataset.topic){collectDraft();state.topic=b.dataset.topic;if(state.session)queueSave({topic:state.topic});renderContent();return;}
  if(b.dataset.question){sendQuestion(b.dataset.question);return;}
  if(b.dataset.sourceId){openSourceId(b.dataset.sourceId);return;}
  const a=b.dataset.action;if(!a)return;
  if(a==='identify'){requireSession();return;}
  if(a==='open-source'){openSource(b.dataset.kind,b.dataset.file);return;}
  if(a==='ask-topic'){sendQuestion(currentTopic()?.question||'Объясните текущую тему простыми словами.');return;}
  if(a==='reload-book'){try{state.book=await api('/api/book/info');renderContent();}catch(err){toast(err.message);}return;}
  if(a==='submit'){saveAndDownload(true);return;}
  if(a==='draft-report'){saveAndDownload(false);return;}
  if(a==='export-json'){if(state.sending||state.operation){toast('Дождитесь завершения текущего действия.');return;}state.operation=true;try{collectDraft();queueSave({conclusion:draftValue('conclusion'),taskStatement:draftValue('taskStatement')});await flushSave();await download('/api/sessions/'+state.session.id+'/export','Сессия_ДН.json');toast('Файл сессии скачан.');}catch(err){toast(err.message);}finally{state.operation=false;}return;}
});
document.addEventListener('submit',async e=>{
  if(e.target.id==='book-search-form'){e.preventDefault();searchBook();}
  if(e.target.id==='calculation-form'){e.preventDefault();calculate();}
  if(e.target.id==='knowledge-form'){
    e.preventDefault();if(!requireSession())return;const f=e.target;const data=Object.fromEntries(new FormData(f).entries());
    try{const r=await api('/api/knowledge',post({...data,sessionId:state.session.id}));if(r.session)setSession(r.session);f.reset();$('#knowledge-note').textContent='Заметка сохранена только в вашей сессии.';}catch(err){$('#knowledge-note').textContent=err.message;}
  }
});
document.addEventListener('input',e=>{
  if(e.target.id.startsWith('field-')){
    const key=e.target.id.slice(6);state.draft[key]=e.target.value;
    if(['conclusion','taskStatement'].includes(key))queueSave({[key]:e.target.value});
    else if(['v1','v2','justification'].includes(key)&&state.session){
      const gaps=state.lab?.gaps||[-30,30];
      queueSave({manual:{a1:String(gaps[0]),v1:draftValue('v1'),a2:String(gaps[1]),v2:draftValue('v2'),justification:draftValue('justification')}});
      const previous=$('#calculation-result');if(previous){previous.innerHTML='<div class="notice">Вы изменили свой расчёт. Нажмите «Проверить мой расчёт», чтобы обновить результат.</div>';}
    }
  }
});
window.addEventListener('beforeunload',e=>{if(state.sending||state.operation||state.saveJobs||Object.keys(state.pending).length){e.preventDefault();e.returnValue='';}});
async function init(){
  const results=await Promise.allSettled([api('/api/status'),api('/api/topics'),api('/api/book/info'),api('/api/lab')]);
  for(let i=0;i<results.length;i++){const r=results[i];if(r.status!=='fulfilled')continue;if(i===0)state.status=r.value;if(i===1)state.topics=r.value.topics||r.value.items||[];if(i===2)state.book=r.value;if(i===3)state.lab=r.value;}
  state.compatible=state.status?.apiVersion===API_VERSION&&document.documentElement.dataset.appVersion===APP_VERSION;
  $('#start-session').disabled=!state.compatible;$('#import-session').disabled=!state.compatible;$('#chat-send').disabled=!state.compatible;
  if(!state.compatible){
    renderContent();renderMessages();
    showError('#identity-error',state.status?UPDATE_HELP:'Приложение не отвечает. Проверьте, что окно запуска остаётся открытым, и обновите страницу.');
    $('#assistant-state').textContent=state.status?'Обновите приложение по подсказке выше':'Нет связи с приложением';
    return;
  }
  updateAssistantStatus();
  const id=remembered();if(id){try{const r=await api('/api/sessions/'+encodeURIComponent(id));setSession(r.session);state.topic=r.session.topic||state.topic;}catch(e){remember(null);if(e.status!==404)toast('Предыдущее занятие сейчас недоступно. Его можно продолжить из JSON-файла.');}}
  renderContent();renderMessages();
  if(!state.status){showError('#identity-error','Приложение не отвечает. Проверьте, что окно запуска остаётся открытым, и обновите страницу.');$('#assistant-state').textContent='Нет связи с приложением';}
}
init();
}else{
  state.compatibilityError=UPDATE_HELP;
  let banner=$('#identity-error');
  if(!banner){banner=document.createElement('section');banner.id='identity-error';document.body.prepend(banner);}
  banner.hidden=false;banner.setAttribute('role','alert');banner.textContent=UPDATE_HELP;
  Object.assign(banner.style,{padding:'20px',margin:'16px',border:'2px solid #a34919',background:'#fff4e5',color:'#572f18',font:'17px/1.5 system-ui,sans-serif'});
  document.querySelectorAll('button,input,textarea,select').forEach(el=>{el.disabled=true;});
}
