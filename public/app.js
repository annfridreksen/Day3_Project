'use strict';
/*
 * Интерфейс «Интеллектуального лаборанта» (шаг 2).
 * Только встроенные средства браузера: без фреймворков и сборки.
 * Ключ API сюда не попадает: интерфейс получает лишь признак apiConfigured.
 */

const state = {
  section: 'theory',
  messages: [],
  manual: { a1: '', v1: '', a2: '', v2: '', justification: '' },
  manualFixed: false,
};

const ROUTE = [
  { n: 1, label: '1. Разобраться', target: 'theory', goal: 'Понять задачу, физический смысл и метод.' },
  { n: 2, label: '2. Выполнить', target: 'check', goal: 'Сделать расчёт и сравнить с эталоном.' },
  { n: 3, label: '3. Сохранить результат', target: 'results', goal: 'Сохранить работу и скачать отчёт.' },
];
const SECTION_STEP = { theory: 1, assignment: 1, help: 2, check: 2, knowledge: 3, results: 3 };
const SECTION_NEXT = {
  theory: 'Дальше: раздел «Задание».',
  assignment: 'Дальше: «Помощь в решении» или «Проверка расчёта».',
  help: 'Дальше: «Проверка расчёта».',
  check: 'Дальше: «Результаты и отчёт».',
  knowledge: 'Дальше: «Результаты и отчёт».',
  results: 'Финал: скачайте отчёт.',
};

function renderRoute(name) {
  const active = SECTION_STEP[name] || 1;
  const info = ROUTE[active - 1];
  const steps = ROUTE.map((r) => '<button class="route-step' + (r.n === active ? ' is-active' : '') + '" data-go="' + r.target + '">' + r.label + '</button>').join('');
  return '<div class="route">' + steps + '<div class="route-info"><b>Цель:</b> ' + info.goal + ' <b>Сейчас:</b> работа в этом разделе. ' + (SECTION_NEXT[name] || '') + '</div></div>';
}

const $ = (sel) => document.querySelector(sel);
const content = () => $('#content');

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function inline(s) {
  return s
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`(.+?)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
}

// Мини-разметка Markdown: заголовки, списки, код, таблицы как монотекст
function md(src) {
  const lines = esc(src).split(/\r?\n/);
  const out = [];
  let inPre = false;
  let table = [];
  const flushTable = () => {
    if (table.length) {
      out.push('<pre>' + table.join('\n') + '</pre>');
      table = [];
    }
  };
  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      flushTable();
      inPre = !inPre;
      out.push(inPre ? '<pre>' : '</pre>');
      continue;
    }
    if (inPre) {
      out.push(line);
      continue;
    }
    if (line.trim().startsWith('|')) {
      table.push(line);
      continue;
    }
    flushTable();
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const lvl = Math.min(h[1].length + 1, 4);
      out.push('<h' + lvl + '>' + inline(h[2]) + '</h' + lvl + '>');
      continue;
    }
    const li = line.match(/^\s*[-*]\s+(.*)$/);
    if (li) {
      out.push('<ul><li>' + inline(li[1]) + '</li></ul>');
      continue;
    }
    if (!line.trim()) {
      out.push('');
      continue;
    }
    out.push('<p>' + inline(line.replace(/^\s+/, '')) + '</p>');
  }
  flushTable();
  if (inPre) out.push('</pre>');
  return out.join('\n').replace(/<\/ul>\s*<ul>/g, '');
}

async function api(path, options) {
  const res = await fetch(path, options);
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error('Ответ сервера не удалось прочитать как JSON');
  }
  if (!res.ok || data.ok === false) throw new Error(data.error || 'Ошибка сервера: ' + res.status);
  return data;
}

async function loadStatus() {
  try {
    const s = await api('/api/status');
    $('#badge-model').textContent = 'модель: ' + s.model;
    const stubLabel = s.stubForced
      ? 'режим: демонстрационный (включён вручную)'
      : s.apiConfigured
        ? 'режим: демонстрационный (резерв)'
        : 'режим: демонстрационный (нет ключа)';
    $('#badge-stub').textContent = s.stub ? stubLabel : 'режим: реальный вызов модели';
    $('#badge-stub').className = 'badge ' + (s.stub ? 'warn' : 'ok');
    $('#badge-key').textContent = s.apiConfigured ? 'ключ: задан в .env' : 'ключ: не задан';
    $('#badge-key').className = 'badge ' + (s.apiConfigured ? 'ok' : 'warn');
    $('#chat-note').textContent = s.note;
  } catch (e) {
    $('#badge-model').textContent = 'сервер недоступен';
    $('#chat-note').textContent = 'Сервер не отвечает: ' + e.message;
  }
}

// --- учебник и поиск ------------------------------------------------------
async function renderBookBlock() {
  try {
    const info = await api('/api/book/info');
    const frs = (info.fragments || [])
      .map((f) => '<li>' + (f.section ? esc(f.section) + ' — ' : '') +
        '<a href="' + esc(f.image || info.cover) + '" target="_blank" rel="noopener">стр. ' + f.page + ' файла PDF</a>: ' + esc(f.topic) + '</li>')
      .join('');
    return '<div class="book">' +
      '<h3>Учебник</h3>' +
      '<p><a href="' + esc(info.cover) + '" target="_blank" rel="noopener">' + esc(info.title) + '</a>, под ред. Д. И. Воскресенского' +
      (info.pdfUrl ? ' · <a href="' + esc(info.pdfUrl) + '#page=1" target="_blank" rel="noopener">PDF</a>' : '') + '</p>' +
      '<div class="box assigned"><b>Назначено преподавателем:</b> ' + esc(info.assigned || 'Страницы и разделы уточнит преподаватель') + '</div>' +
      '<div class="box explain"><b>Материалы для пояснения</b> — страницы, найденные агентом при обработке скана; это не назначенное преподавателем обязательное чтение.' +
      '<ul>' + (frs || '<li>пока нет</li>') + '</ul>' +
      '<span class="hint">' + esc(info.pageNumberHint || 'Номера страниц указаны по файлу PDF.') + '</span></div>' +
      '</div>';
  } catch (e) {
    return '<div class="box warn">Учебник недоступен: ' + esc(e.message) + '</div>';
  }
}

function renderSearchBlock() {
  return '<div class="search"><h3>Поиск по подготовленным фрагментам учебника</h3>' +
    '<p class="hint">Ищет только по уже обработанным страницам. Указан номер страницы файла PDF. Полный текстовый поиск по скану без текстового слоя недоступен — откройте учебник и посмотрите оглавление.</p>' +
    '<input id="book-q" type="text" placeholder="Например: теорема перемножения">' +
    '<div class="row"><button id="book-search">Найти тему</button>' +
    '<button id="book-open" class="ghost">Открыть учебник</button></div>' +
    '<div id="book-results"></div></div>';
}

async function searchBook() {
  const q = $('#book-q').value.trim();
  const box = $('#book-results');
  if (!q) {
    box.innerHTML = '<p class="hint">Введите тему для поиска.</p>';
    return;
  }
  box.innerHTML = '<p class="hint">Поиск…</p>';
  try {
    const r = await api('/api/search?q=' + encodeURIComponent(q));
    if (!r.count) {
      box.innerHTML = '<div class="box warn">' + esc(r.message) + '</div><p class="hint">' + esc(r.suggestion) + '</p>';
      return;
    }
    box.innerHTML = r.results
      .map((f) => '<div class="search-result">' +
        '<div><b>' + esc(f.topic) + '</b></div>' +
        '<div class="hint">' + (f.section ? esc(f.section) : 'Раздел не установлен') + ' · стр. ' + f.page + ' файла PDF</div>' +
        '<blockquote>' + esc(f.snippet) + '…</blockquote>' +
        '<div class="hint">' + esc(f.note) + '</div>' +
        '<a href="' + esc(f.image) + '" target="_blank" rel="noopener">Открыть страницу ' + f.page + ' (изображение)</a>' +
        '</div>')
      .join('');
  } catch (e) {
    box.innerHTML = '<div class="box warn">' + esc(e.message) + '</div>';
  }
}

// --- разделы --------------------------------------------------------------
async function renderTheory(kind) {
  const sectionName = kind === 'theory' ? 'Теория' : 'Задание';
  const data = await api('/api/content?kind=' + encodeURIComponent(kind));
  const items = data.items || [];
  const list = items
    .map((it, i) => '<div class="doc-item" data-file="' + esc(it.file) + '">' + (i + 1) + '. ' + esc(it.title) + '</div>')
    .join('');
  const book = await renderBookBlock();
  content().innerHTML =
    '<h2>' + sectionName + '</h2>' + book +
    (kind === 'theory' ? renderSearchBlock() : '') +
    (items.length ? '<p class="hint">Выберите материал — он раскроется под списком.</p>' + list : '<p class="hint">Материалы ещё не добавлены.</p>') +
    '<div class="doc-body" id="doc-body"></div>' +
    (kind === 'assignments' ? '<h3>Неполное сечение (input.csv)</h3><div id="lab-table" class="hint">Загрузка…</div>' : '');
  content().querySelectorAll('.doc-item').forEach((el) => {
    el.addEventListener('click', async () => {
      const doc = await api('/api/content/read?kind=' + encodeURIComponent(kind) + '&file=' + encodeURIComponent(el.dataset.file));
      $('#doc-body').innerHTML = '<details class="doc-fold" open><summary>' + esc(doc.title) + '</summary>' + md(doc.text) + '</details>';
      content().scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
  });
  if (kind === 'theory') {
    $('#book-search').addEventListener('click', searchBook);
    $('#book-open').addEventListener('click', () => window.open('/book/page-001.png', '_blank'));
    $('#book-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') searchBook(); });
  }
  if (kind === 'assignments') {
    try {
      const lab = await api('/api/lab');
      $('#lab-table').innerHTML = knownTable(lab.known, lab.gaps) +
        '<p class="hint">Пропуски отмечены «—». Значения пропусков не показываются: их нужно получить самостоятельно.</p>';
    } catch (e) {
      $('#lab-table').textContent = 'Не удалось прочитать input.csv: ' + e.message;
    }
  }
}

function knownTable(known, gaps) {
  const rows = [];
  const all = known.map((k) => ({ angle: k.angle, power: String(k.power).replace('.', ',') }))
    .concat((gaps || []).map((g) => ({ angle: g, power: '—' })))
    .sort((a, b) => a.angle - b.angle);
  for (const r of all) rows.push('<tr><td>' + r.angle + '</td><td>' + r.power + '</td></tr>');
  return '<table><tr><th>Угол, °</th><th>Мощность</th></tr>' + rows.join('') + '</table>';
}
// --- помощь в решении ------------------------------------------------------
function renderHelp() {
  content().innerHTML =
    '<h2>Помощь в решении</h2>' +
    '<div class="box warn"><strong>Правила помощи.</strong> Лаборант даёт подсказки наводящими вопросами и разбором ' +
    'метода, но не подставляет числа и не раскрывает контрольные значения до вашего самостоятельного решения. ' +
    'Сначала попробуйте сформулировать, что известно, что нужно найти и где возникла остановка.</div>' +
    '<h3>Что стоит уточнить в вопросе</h3>' +
    '<ul><li>что дано в ваших исходных данных;</li><li>какой шаг метода вы уже выполнили;</li>' +
    '<li>что именно не сходится: результат, размерность, знак, порядок действий.</li></ul>' +
    '<label>Где вы остановились<textarea id="help-text" rows="4" placeholder="Коротко опишите затруднение"></textarea></label>' +
    '<div class="row"><button id="help-ask">Спросить подсказку</button>' +
    '<span class="hint">Вопрос уйдёт в диалог в режиме «Помощь в решении».</span></div>' +
    '<div class="box ok"><strong>Проверка расчёта отдельным модулем</strong> появится на шаге 5: ' +
    'программный модуль сравнит ваши значения с результатом расчёта и покажет расхождение, не сообщая контрольный ответ.</div>';
  $('#help-ask').addEventListener('click', () => {
    const text = $('#help-text').value.trim();
    if (!text) {
      alert('Опишите, где вы остановились: без этого подсказка будет бесполезной.');
      return;
    }
    $('#chat-mode').value = 'help';
    sendChat(text);
  });
}

// --- проверка и фиксация ручного расчёта -----------------------------------
function renderCheck() {
  const m = state.manual;
  content().innerHTML =
    '<h2>Проверка</h2>' +
    '<div class="box warn">Сначала запишите <strong>свои</strong> значения и обоснование: они сохраняются под вашим именем ' +
    'до того, как вы увидите результат расчёта. Контрольные значения закрыты.</div>' +
    '<h3>Мой ручной расчёт</h3>' +
    '<div class="grid2">' +
    '<label>Угол 1, градусы<input id="m-a1" type="text" value="' + esc(m.a1) + '"></label>' +
    '<label>Моё значение P1<input id="m-v1" type="text" value="' + esc(m.v1) + '"></label>' +
    '<label>Угол 2, градусы<input id="m-a2" type="text" value="' + esc(m.a2) + '"></label>' +
    '<label>Моё значение P2<input id="m-v2" type="text" value="' + esc(m.v2) + '"></label>' +
    '</div>' +
    '<label>Обоснование метода<textarea id="m-just" rows="4" placeholder="Почему выбран этот метод и как получены значения">' +
    esc(m.justification) + '</textarea></label>' +
    '<div class="row"><button id="m-save">Зафиксировать ручной расчёт</button>' +
    '<button id="m-review" class="ghost">Спросить проверку обоснования</button></div>' +
    '<p class="hint" id="m-note"></p>' +
    '<hr>' +
    '<div class="box warn"><strong>Порядок действий.</strong> Кнопка «Проверить мой расчёт» откроется только после ' +
    'фиксации вашего расчёта. Приложение сохранит в журнал момент открытия — так видно, считали ли вы сами.</div>' +
    '<div class="row"><button id="m-calc">Проверить мой расчёт</button>' +
    '<span class="hint" id="m-calc-note">Заблокировано до фиксации ручного расчёта.</span></div>' +
    '<label>Свой CSV (необязательно, для проверки некорректных входов)<textarea id="m-csv" rows="3" ' +
    'placeholder="angle_deg;power&#10;-90;0&#10;..."></textarea></label>' +
    '<div id="lab-result"></div>';
  const read = () => {
    state.manual = {
      a1: $('#m-a1').value.trim(),
      v1: $('#m-v1').value.trim(),
      a2: $('#m-a2').value.trim(),
      v2: $('#m-v2').value.trim(),
      justification: $('#m-just').value.trim(),
    };
    return state.manual;
  };
  $('#m-save').addEventListener('click', async () => {
    const m2 = read();
    if (!m2.v1 || !m2.v2 || !m2.justification) {
      $('#m-note').textContent = 'Нужны оба значения и обоснование: иначе фиксировать нечего.';
      return;
    }
    try {
      const r = await api('/api/results', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ student: studentName(), group: studentGroup(), section: 'ручной расчёт', payload: m2 }),
      });
      state.manualFixed = true;
      $('#m-calc').disabled = false;
      $('#m-calc-note').textContent = 'Расчёт можно открыть.';
      $('#m-note').textContent = 'Зафиксировано: ' + r.saved.file + ' (момент фиксации записан в журнал)';
      logEvent('manual_fix', { v1: m2.v1, v2: m2.v2 });
    } catch (e) {
      $('#m-note').textContent = e.message;
    }
  });
  $('#m-calc').disabled = !state.manualFixed;
  $('#m-calc').addEventListener('click', async () => {
    const csv = $('#m-csv').value.trim();
    $('#m-calc-note').textContent = 'Расчёт выполняется…';
    try {
      const body = { student: studentName(), group: studentGroup(), manualFixed: state.manualFixed, manual: read() };
      if (csv) body.csv = csv;
      const r = await api('/api/lab/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      state.manualFixed = true;
      renderLabResult(r);
      $('#m-calc-note').textContent = 'Расчёт открыт и записан в журнал.';
    } catch (e) {
      $('#lab-result').innerHTML = '<div class="box warn">Расчёт не выполнен: ' + esc(e.message) + '</div>';
      $('#m-calc-note').textContent = 'Исправьте данные и повторите.';
    }
  });
  $('#m-review').addEventListener('click', () => {
    const m2 = read();
    if (!m2.justification) {
      $('#m-note').textContent = 'Сначала напишите обоснование — его и будет разбирать лаборант.';
      return;
    }
    $('#chat-mode').value = 'review';
    sendChat('Обоснование метода: ' + m2.justification);
  });
}
// График без внешних библиотек: SVG с эталоном cos²θ, известными и восстановленными точками.
function drawGraph(result) {
  const W = 640;
  const H = 320;
  const pad = 40;
  const xs = result.points.map((p) => p.angle);
  const minA = Math.min(...xs);
  const maxA = Math.max(...xs);
  const x = (a) => pad + ((a - minA) / (maxA - minA)) * (W - 2 * pad);
  const y = (v) => H - pad - v * (H - 2 * pad);
  let ref = '';
  for (let a = minA; a <= maxA; a += 2) {
    const v = Math.cos((a * Math.PI) / 180) ** 2;
    ref += (a === minA ? 'M' : 'L') + x(a).toFixed(1) + ' ' + y(v).toFixed(1) + ' ';
  }
  const known = result.points.filter((p) => p.status === 'known');
  const rest = result.points.filter((p) => p.status === 'restored');
  const circles = known.map((p) => '<circle cx="' + x(p.angle).toFixed(1) + '" cy="' + y(p.power).toFixed(1) + '" r="4" fill="#1c6dd0"/>').join('') +
    rest.map((p) => '<circle cx="' + x(p.angle).toFixed(1) + '" cy="' + y(p.power).toFixed(1) + '" r="5" fill="#d0341c"/>').join('');
  const labels = known.concat(rest).map((p) => '<text x="' + x(p.angle).toFixed(1) + '" y="' + (H - pad + 16) + '" font-size="11" text-anchor="middle">' + p.angle + '</text>').join('');
  return '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" style="max-width:680px;border:1px solid #ddd;background:#fff">' +
    '<line x1="' + pad + '" y1="' + (H - pad) + '" x2="' + (W - pad) + '" y2="' + (H - pad) + '" stroke="#888"/>' +
    '<line x1="' + pad + '" y1="' + pad + '" x2="' + pad + '" y2="' + (H - pad) + '" stroke="#888"/>' +
    '<text x="' + (W - pad) + '" y="' + (H - pad + 30) + '" font-size="11" text-anchor="end">угол θ, °</text>' +
    '<text x="6" y="' + pad + '" font-size="11">P, норм.</text>' +
    '<path d="' + ref + '" fill="none" stroke="#1c9d3a" stroke-width="2"/>' +
    circles + labels +
    '<text x="' + pad + '" y="18" font-size="11">зелёная линия — эталон cos²θ · синие точки — известные · красные — восстановленные</text>' +
    '</svg>';
}

// События пишутся в локальный журнал на сервере (results/journal.jsonl).
function logEvent(event, details) {
  let student = '';
  let group = '';
  try { student = $('#student-name').value.trim(); } catch { /* нет поля */ }
  try { group = $('#student-group').value.trim(); } catch { /* нет поля */ }
  api('/api/journal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ student, group, event, details: details || {} }),
  }).catch(() => { /* журнал не должен мешать работе */ });
}

function renderLabResult(r) {
  const rows = r.points.map((p) => {
    const status = p.status === 'known' ? 'известно' : 'восстановлено';
    const val = String(p.power).replace('.', ',');
    const ref = p.reference != null ? String(p.reference.toFixed(3)).replace('.', ',') : '';
    const err = p.absError != null ? String(p.absError.toFixed(3)).replace('.', ',') : '—';
    return '<tr><td>' + p.angle + '</td><td>' + val + '</td><td>' + status + '</td><td>' + ref + '</td><td>' + err + '</td></tr>';
  }).join('');
  const comp = r.comparison || { provided: false, pairs: [], allCorrect: null };
  const correctness = comp.allCorrect === null
    ? 'Свои значения не введены — сравнить нечего.'
    : comp.allCorrect
      ? 'Ваш ручной расчёт совпадает с расчётом приложения: интерполяция выполнена верно.'
      : 'Ваш ручной расчёт расходится с расчётом приложения: проверьте подстановку значений в формулу.';
  const pairs = comp.pairs && comp.pairs.length
    ? '<table><tr><th>Угол, °</th><th>Ваше значение</th><th>Расчёт приложения</th><th>Расхождение</th><th>Итог</th></tr>' +
      comp.pairs.map((p) => '<tr><td>' + p.angle + '</td><td>' + (p.studentValue == null ? '—' : esc(String(p.studentValue))) +
        '</td><td>' + esc(String(p.appValue)) + '</td><td>' + (p.diff == null ? '—' : esc(String(p.diff.toFixed(3)))) +
        '</td><td>' + (p.matches ? 'совпадает' : 'расходится') + '</td></tr>').join('') + '</table>'
    : '';
  const accuracy =
    'Восстановленные значения отличаются от эталонной кривой cos²θ на ' + String(r.maxError.toFixed(3)).replace('.', ',') +
    ' в точках ±30°. Это ограничение метода (замена гладкой кривой отрезком), а не ошибка расчёта. ' +
    'Порог ε = 0,05 показан как пример условия точности и не утверждён преподавателем как обязательный критерий.';
  $('#lab-result').innerHTML =
    '<h3>Расчёт приложения (линейная интерполяция)</h3>' +
    '<table><tr><th>Угол, °</th><th>P</th><th>Статус</th><th>Эталон cos²θ</th><th>|Δ|</th></tr>' + rows + '</table>' +
    drawGraph(r) +
    '<div class="box ' + (comp.allCorrect ? 'ok' : 'warn') + '"><b>1. Правильно ли вы выполнили интерполяцию.</b> ' + esc(correctness) + '</div>' +
    pairs +
    '<div class="box warn"><b>2. Насколько восстановление точное относительно эталона.</b> ' + esc(accuracy) + '</div>' +
    '<div class="row"><button id="lab-save">Сохранить расчёт</button>' +
    '<button id="lab-report" class="ghost">Скачать отчёт</button>' +
    '<span class="hint" id="lab-save-note"></span></div>' +
    '<p class="hint">Расчёт приложения не зависит от ваших значений: меняется только сравнение.</p>';
  $('#lab-save').addEventListener('click', async () => {
    try {
      const saved = await api('/api/results', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          student: studentName(),
          group: studentGroup(),
          section: 'расчёт приложения',
          payload: { restored: r.restored, maxError: r.maxError, known: r.known, manual: state.manual, comparison: comp },
        }),
      });
      $('#lab-save-note').textContent = 'Сохранено: ' + saved.saved.file;
    } catch (e) {
      $('#lab-save-note').textContent = e.message;
    }
  });
  $('#lab-report').addEventListener('click', async () => {
    try {
      const res = await fetch('/api/lab/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ student: studentName(), group: studentGroup(), manual: state.manual }),
      });
      if (!res.ok) throw new Error('Не удалось подготовить отчёт');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'lab-report.html';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      $('#lab-save-note').textContent = 'Отчёт скачан: lab-report.html';
    } catch (e) {
      $('#lab-save-note').textContent = e.message;
    }
  });
}

// --- дополнение знаний -----------------------------------------------------
async function renderKnowledge() {
  content().innerHTML =
    '<h2>Дополнение знаний</h2>' +
    '<div class="box warn">Дополнительные сведения сохраняются <strong>вместе с источником</strong> и помечаются как ' +
    'непроверенные. Лаборант не считает их достоверными автоматически и обязан указывать источник в ответе.</div>' +
    '<label>Название<input id="k-title" type="text" placeholder="Например: конспект лекции 7"></label>' +
    '<label>Текст сведения<textarea id="k-text" rows="4" placeholder="Формулировка, формула, замечание"></textarea></label>' +
    '<div class="grid2">' +
    '<label>Источник (обязательно)<input id="k-source" type="text" placeholder="учебник и страница, ссылка или «конспект, стр. 12»"></label>' +
    '<label>Кто добавил<input id="k-by" type="text" placeholder="студент или преподаватель"></label>' +
    '</div>' +
    '<div class="row"><button id="k-add">Добавить сведение</button><span class="hint" id="k-note"></span></div>' +
    '<h3>Сохранённые сведения</h3><div id="k-list" class="hint">Загрузка…</div>';
  $('#k-add').addEventListener('click', async () => {
    try {
      const r = await api('/api/knowledge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: $('#k-title').value,
          text: $('#k-text').value,
          source: $('#k-source').value,
          addedBy: $('#k-by').value,
        }),
      });
      $('#k-note').textContent = 'Добавлено: ' + r.item.title + ' (источник: ' + r.item.source + ')';
      $('#k-title').value = '';
      $('#k-text').value = '';
      $('#k-source').value = '';
      loadKnowledgeList();
    } catch (e) {
      $('#k-note').textContent = e.message;
    }
  });
  loadKnowledgeList();
}

async function loadKnowledgeList() {
  try {
    const data = await api('/api/knowledge');
    const items = data.items || [];
    if (!items.length) {
      $('#k-list').textContent = 'Пока ничего не добавлено.';
      return;
    }
    $('#k-list').innerHTML = items
      .map(
        (it) =>
          '<div class="doc-item"><strong>' + esc(it.title) + '</strong> ' +
          '<span class="tag">' + esc(it.status || 'не проверено') + '</span><br>' +
          '<span class="hint">источник: ' + esc(it.source) + ' · добавил: ' + esc(it.addedBy) + '</span></div>'
      )
      .join('');
  } catch (e) {
    $('#k-list').textContent = 'Не удалось получить список: ' + e.message;
  }
}

// --- результаты ------------------------------------------------------------
async function renderResults() {
  content().innerHTML =
    '<h2>Результаты</h2>' +
    '<div class="box">Здесь сохраняются диалог и состояние работы. Файлы лежат на сервере в папке <code>results/</code> ' +
    '(она исключена из Git). Ключ API в них не попадает.</div>' +
    '<div class="row"><button id="r-save">Сохранить диалог и состояние</button>' +
    '<button id="r-journal" class="ghost">Скачать журнал</button>' +
    '<span class="hint" id="r-note"></span></div>' +
    '<h3>Сохранённые записи</h3><div id="r-list" class="hint">Загрузка…</div>';
  $('#r-journal').addEventListener('click', () => {
    const student = studentNameSafe();
    window.open('/api/journal/export' + (student ? '?student=' + encodeURIComponent(student) : ''), '_blank');
  });
  $('#r-save').addEventListener('click', async () => {
    try {
      const r = await api('/api/results', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          student: studentName(),
          group: studentGroup(),
          section: 'диалог и состояние',
          payload: { messages: state.messages, manual: state.manual, savedAt: new Date().toISOString() },
        }),
      });
      $('#r-note').textContent = 'Сохранено: ' + r.saved.file;
      loadResultsList();
    } catch (e) {
      $('#r-note').textContent = e.message;
    }
  });
  loadResultsList();
}

async function loadResultsList() {
  try {
    const data = await api('/api/results');
    const items = data.items || [];
    if (!items.length) {
      $('#r-list').textContent = 'Записей пока нет.';
      return;
    }
    $('#r-list').innerHTML =
      '<table><tr><th>Файл</th><th>Студент</th><th>Группа</th><th>Раздел</th><th>Сохранено</th></tr>' +
      items
        .map(
          (it) =>
            '<tr><td>' + esc(it.file) + '</td><td>' + esc(it.student || '') + '</td><td>' + esc(it.group || '') +
            '</td><td>' + esc(it.section || '') + '</td><td>' + esc(it.savedAt || '') + '</td></tr>'
        )
        .join('') +
      '</table>';
  } catch (e) {
    $('#r-list').textContent = 'Не удалось получить список: ' + e.message;
  }
}
// --- диалог ---------------------------------------------------------------
function addMessage(role, text, tag) {
  const log = $('#chat-log');
  const div = document.createElement('div');
  div.className = 'msg ' + role;
  div.innerHTML =
    '<div class="who">' + (role === 'user' ? 'Вы' : 'ИИ-лаборант') + (tag ? ' · <span class="tag">' + esc(tag) + '</span>' : '') + '</div>' +
    '<div class="body">' + esc(text) + '</div>';
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}

async function sendChat(presetText) {
  const input = $('#chat-input');
  const send = $('#chat-send');
  const question = String(presetText != null ? presetText : input.value).trim();
  if (!question) {
    return;
  }
  const mode = $('#chat-mode').value;
  state.messages.push({ role: 'user', mode, text: question, at: new Date().toISOString() });
  addMessage('user', question);
  send.disabled = true;
  addMessage('assistant', 'Отправляю запрос модели… Обычно ответ приходит за 2–5 секунд.');
  const msgEl = $('#chat-log').lastElementChild;
  msgEl.classList.add('pending');
  const placeholder = msgEl.querySelector('.body');
  try {
    const r = await api('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode,
        question,
        history: state.messages.slice(-6),
        student: studentNameSafe(),
        group: studentGroupSafe(),
        manualFixed: state.manualFixed,
      }),
    });
    msgEl.classList.remove('pending');
    placeholder.textContent = r.answer;
    const tag = r.stub ? 'Демонстрационный режим' : 'модель · ' + (r.model || '');
    const who = msgEl.querySelector('.who');
    who.innerHTML = 'ИИ-лаборант · <span class="tag' + (r.stub ? '' : ' ok') + '">' + esc(tag) + '</span>';
    if (Array.isArray(r.sources) && r.sources.length) {
      const src = document.createElement('div');
      src.className = 'hint';
      src.textContent = 'Источники базы знаний: ' + r.sources.map((s) => s.source).join('; ');
      msgEl.appendChild(src);
    }
    if (!r.stub && Array.isArray(r.unknownSources) && r.unknownSources.length) {
      const warn = document.createElement('div');
      warn.className = 'warnline';
      warn.textContent = 'Внимание: ответ ссылается на источник вне базы знаний: ' + r.unknownSources.join(', ');
      msgEl.appendChild(warn);
    }
    if (r.fallback) {
      const retry = document.createElement('button');
      retry.className = 'ghost';
      retry.textContent = 'Повторить запрос';
      retry.addEventListener('click', () => sendChat(question));
      msgEl.appendChild(retry);
      logEvent('chat_error', { mode, error: r.error || '' });
    }
    if (presetText == null) input.value = '';
    state.messages.push({
      role: 'assistant',
      mode,
      text: r.answer,
      stub: r.stub,
      fallback: Boolean(r.fallback),
      sources: (r.sources || []).map((s) => s.source),
      at: new Date().toISOString(),
    });
  } catch (e) {
    msgEl.classList.remove('pending');
    placeholder.textContent = 'Не удалось получить ответ: ' + e.message;
    const retry = document.createElement('button');
    retry.className = 'ghost';
    retry.textContent = 'Повторить запрос';
    retry.addEventListener('click', () => sendChat(question));
    msgEl.appendChild(retry);
    // Вопрос не теряется: если он не был предустановлен, оставляем его в поле ввода.
    if (presetText == null && !input.value.trim()) input.value = question;
    logEvent('chat_error', { mode, error: e.message });
  } finally {
    send.disabled = false;
  }
}

// --- прочее ---------------------------------------------------------------
function studentName() {
  const v = $('#student-name').value.trim();
  if (!v) {
    throw new Error('Укажите фамилию и имя в левой панели — запись сохраняется под студентом');
  }
  return v;
}

function studentGroup() {
  return $('#student-group').value.trim();
}

function studentNameSafe() {
  try { return $('#student-name').value.trim(); } catch { return ''; }
}

function studentGroupSafe() {
  try { return $('#student-group').value.trim(); } catch { return ''; }
}

const RENDERERS = {
  theory: () => renderTheory('theory'),
  assignment: () => renderTheory('assignments'),
  help: renderHelp,
  check: renderCheck,
  knowledge: renderKnowledge,
  results: renderResults,
};

async function openSection(name) {
  state.section = name;
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('is-active', b.dataset.section === name));
  content().innerHTML = '<p class="hint">Загрузка раздела…</p>';
  try {
    await RENDERERS[name]();
    content().insertAdjacentHTML('afterbegin', renderRoute(name));
    content().querySelectorAll('.route-step').forEach((b) => {
      b.addEventListener('click', () => openSection(b.dataset.go));
    });
    logEvent('section', { name });
  } catch (e) {
    content().innerHTML = '<h2>Раздел недоступен</h2><p class="hint">' + esc(e.message) + '</p>';
  }
}

function init() {
  document.querySelectorAll('.nav-btn').forEach((b) => b.addEventListener('click', () => openSection(b.dataset.section)));
  $('#chat-send').addEventListener('click', () => sendChat());
  $('#chat-simple').addEventListener('click', () => {
    $('#chat-mode').value = 'theory';
    const topic = $('#chat-input').value.trim();
    sendChat('Объясни проще' + (topic ? ': ' + topic : ' основной метод — линейную интерполяцию'));
  });
  $('#chat-find').addEventListener('click', () => {
    openSection('theory');
    setTimeout(() => {
      const q = $('#book-q');
      if (q) {
        q.focus();
        q.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }, 300);
  });
  $('#chat-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      sendChat();
    }
  });
  addMessage(
    'assistant',
    'Здравствуйте. Я лаборант по этому кейсу: объясняю теорию, выдаю шаги задания, помогаю разобраться и проверяю ' +
      'ваше обоснование. Готовых чисел и контрольных значений я не сообщаю — расчёт остаётся за вами. Выберите режим справа и задайте вопрос.'
  );
  loadStatus();
  openSection('theory');
  logEvent('load', { ua: navigator.userAgent.slice(0, 80) });
}

document.addEventListener('DOMContentLoaded', init);

