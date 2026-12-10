'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer, safeJoin, readKind, listKind, restoreProfile, parseLabCsv, compareManual } = require('../server');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-session-tests-'));
let app;
let base;

async function start() {
  app = createServer({ resultsDir: scratch, stub: true, apiKey: '' });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + app.address().port;
}
async function stop() {
  app.closeAllConnections();
  await new Promise((resolve) => app.close(resolve));
}
async function request(url, body, method = body === undefined ? 'GET' : 'POST') {
  const res = await fetch(base + url, body === undefined ? {} : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json(), res };
}
async function session(studentName = 'Иванова Анна Сергеевна') {
  const result = await request('/api/sessions', { studentName, group: 'ИУ4-41Б', timezone: 'Europe/Moscow' });
  assert.equal(result.status, 201);
  return result.data.session;
}
const manual = { a1: '-30', v1: '0,625', a2: '30', v2: '0,625', justification: 'Использовала две известные точки и формулу линейной интерполяции.' };
async function patch(s, body) {
  return request('/api/sessions/' + s.id, body, 'PATCH');
}

test.before(start);
test.after(async () => { await stop(); fs.rmSync(scratch, { recursive: true, force: true }); });

test('страница, стили и скрипт доступны; нет секретов в браузерных файлах', async () => {
  for (const file of ['/', '/app.js', '/styles.css']) {
    const res = await fetch(base + file);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    const text = await res.text();
    assert.ok(text.length > 100);
    assert.ok(!/TRAINING_API_KEY\s*[:=]/.test(text));
    assert.ok(!/(?:localStorage|sessionStorage)\.(?:setItem|\w+)\([^\n]*(?:api.?key|secret|token)/i.test(text));
    if (file === '/') assert.match(text, /<!doctype html>/i);
  }
});

test('status: деморежим виден, ключ и сведения о студентах не выдаются', async () => {
  const { status, data } = await request('/api/status');
  assert.equal(status, 200);
  assert.equal(data.stub, true);
  assert.equal(data.ok, true);
  assert.equal(data.version, '0.4.1');
  assert.equal(data.apiVersion, 2);
  assert.ok(!Object.hasOwn(data, 'apiKey'));
  assert.ok(!Object.hasOwn(data, 'sessions'));
});

test('открытые источники читаются; methodology и обходы пути закрыты', async () => {
  const content = await request('/api/content?kind=theory');
  assert.ok(content.data.items.length >= 3);
  const doc = await request('/api/content/read?kind=theory&file=02-lineynaya-interpolyaciya.md');
  assert.equal(doc.status, 200);
  assert.match(doc.data.text, /интерполяц/i);
  for (const url of ['/methodology', '/methodology/sources.md', '/results', '/.env',
    '/api/content/read?kind=theory&file=..%2F..%2F.env', '/api/content/read?kind=theory&file=sources%2Ffragments.json']) {
    assert.ok((await fetch(base + url)).status >= 400, url);
  }
  const kb = (await request('/api/kb')).data.items;
  assert.ok(kb.every((item) => !item.id.startsWith('methodology/')));
  for (const item of kb.filter((item) => item.kind === 'knowledge')) {
    assert.match(item.id, /^knowledge\/teacher\//);
    assert.equal((await request('/api/content/read?kind=knowledge&file=' + encodeURIComponent(item.file))).status, 200);
  }
});

test('safeJoin запрещает симлинк наружу и чтение скрытого файла', () => {
  const inside = path.join(scratch, 'inside');
  fs.mkdirSync(inside);
  const outside = path.join(scratch, 'private.txt');
  fs.writeFileSync(outside, 'private');
  fs.symlinkSync(outside, path.join(inside, 'link.txt'));
  assert.throws(() => safeJoin(inside, 'link.txt'), /Недопустимое/);
  assert.throws(() => safeJoin(inside, '../private.txt'), /Недопустимое/);
  assert.throws(() => safeJoin(inside, '.env'), /Недопустимое/);
});

test('сессия получает UUID, серверное время и календарную дату выбранного часового пояса', async () => {
  const before = Date.now();
  const { data } = await request('/api/sessions', { studentName: 'Иванова Анна', timezone: 'Europe/Moscow',
    labDate: '1900-01-01', createdAt: '1900-01-01', submittedAt: '1900-01-01', status: 'submitted' });
  const s = data.session;
  assert.match(s.id, /^[a-f0-9-]{36}$/);
  assert.ok(Date.parse(s.createdAt) >= before && Date.parse(s.createdAt) <= Date.now());
  assert.notEqual(s.labDate, '1900-01-01');
  assert.equal(s.submittedAt, null);
  assert.equal(s.status, 'in_progress');
  assert.equal((await request('/api/sessions/' + s.id)).data.session.createdAt, s.createdAt);
  assert.equal((await request('/api/sessions', { studentName: '' })).status, 400);
  assert.equal((await request('/api/sessions', { studentName: 'Анна', timezone: 'invalid' })).status, 400);
});

test('студенты с одинаковыми ФИО не видят чужие материалы, расчёты и журналы', async () => {
  const a = await session('Одинаковые ФИО');
  const b = await session('Одинаковые ФИО');
  await request('/api/knowledge', { sessionId: a.id, title: 'Уникальный материал А', text: 'Текст студента А', source: 'Конспект А' });
  await patch(a, { manual });
  assert.equal((await request('/api/lab/restore', { sessionId: a.id })).status, 200);
  assert.equal((await request('/api/knowledge?sessionId=' + a.id)).data.count, 1);
  assert.equal((await request('/api/knowledge?sessionId=' + b.id)).data.count, 0);
  for (const endpoint of ['/api/knowledge', '/api/results', '/api/journal']) {
    assert.equal((await request(endpoint)).status, 409, endpoint);
  }
  assert.equal((await request('/api/sessions')).status, 404);
  const bypass = await request('/api/lab/restore', { sessionId: b.id, student: a.studentName, manualFixed: true, manual });
  assert.equal(bypass.status, 409);
  const journal = (await request('/api/journal?sessionId=' + b.id)).data.items;
  assert.ok(journal.every((entry) => entry.event !== 'calculation'));
});

test('старый интерфейс без sessionId получает инструкцию начала занятия, некорректный ID — 400', async () => {
  const filesBefore = fs.readdirSync(path.join(scratch, 'sessions')).sort();
  for (const endpoint of ['/api/knowledge', '/api/results', '/api/journal', '/api/journal/export?student=' + encodeURIComponent('Старое ФИО')]) {
    const result = await request(endpoint);
    assert.equal(result.status, 409, endpoint);
    assert.match(result.data.error, /Начать работу/);
    assert.match(result.data.error, /Ctrl\+F5/);
  }
  for (const endpoint of ['/api/knowledge', '/api/results', '/api/journal', '/api/lab/restore', '/api/lab/report']) {
    const result = await request(endpoint, { student: 'Старое ФИО', group: 'ИУ4', manualFixed: true });
    assert.equal(result.status, 409, endpoint);
    assert.match(result.data.error, /Начать работу/);
  }
  assert.equal((await request('/api/knowledge?sessionId=not-a-uuid')).status, 400);
  assert.equal((await request('/api/lab/restore', { sessionId: 0 })).status, 400);
  assert.deepEqual(fs.readdirSync(path.join(scratch, 'sessions')).sort(), filesBefore, 'без UUID новая сессия не создаётся по ФИО');
});

test('материал без источника не сохраняется; неполный ручной ввод остаётся черновиком', async () => {
  const s = await session();
  assert.equal((await request('/api/knowledge', { sessionId: s.id, title: 'Формула', text: 'Текст', source: '' })).status, 400);
  const saved = await patch(s, { manual: { a1: '-30', v1: '0,6' } });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.session.manual.v1, '0,6');
  assert.equal(saved.data.session.manualSavedAt, null);
  assert.equal((await request('/api/lab/restore', { sessionId: s.id })).status, 409);
  const withoutReason = await patch(s, { manual: { ...manual, justification: '   ' } });
  assert.equal(withoutReason.status, 200);
  assert.equal(withoutReason.data.session.manualSavedAt, null);
  const blocked = await request('/api/lab/restore', { sessionId: s.id });
  assert.equal(blocked.status, 409);
  assert.match(blocked.data.error, /обоснование/);
  assert.equal((await fetch(base + '/api/sessions/' + s.id + '/report')).status, 200);
});

test('сдача, HTML с ФИО/датой/диалогом/расчётами и защита от HTML-инъекций', async () => {
  const s = await session('Иванова Анна <script>alert(1)</script>');
  assert.equal((await request('/api/sessions/' + s.id + '/submit', {})).status, 409);
  await patch(s, { manual: { ...manual, v2: '0,6' } });
  await request('/api/lab/restore', { sessionId: s.id });
  assert.equal((await request('/api/sessions/' + s.id + '/submit', {})).status, 409);
  await patch(s, { conclusion: 'Интерполяция отличается от гладкой кривой. <img src=x onerror=alert(1)>' });
  const chat = await request('/api/chat', { sessionId: s.id, mode: 'theory', question: 'Что такое линейная интерполяция?' });
  assert.equal(chat.data.session.dialog.length, 2);
  assert.equal(chat.data.session.dialog[1].provenance.kind, 'offline');
  assert.ok(chat.data.session.materials.length > 0);
  const before = Date.now();
  const sent = await request('/api/sessions/' + s.id + '/submit', {});
  assert.equal(sent.status, 200);
  assert.ok(sent.data.session.revision > chat.data.session.revision);
  assert.ok(Date.parse(sent.data.submittedAt) >= before);
  assert.equal(sent.data.session.calculation.comparison.allCorrect, false);
  const report = await fetch(base + '/api/sessions/' + s.id + '/report');
  const html = await report.text();
  assert.equal(report.status, 200);
  assert.match(report.headers.get('content-disposition'), /filename\*=UTF-8''/);
  assert.ok(decodeURIComponent(report.headers.get('content-disposition')).includes('Иванова_Анна'));
  assert.ok(html.includes('Иванова Анна &lt;script&gt;'));
  assert.ok(html.includes(s.labDate));
  assert.match(html, /Передано ИИ-ассистенту/);
  assert.match(html, /Что такое линейная интерполяция/);
  assert.match(html, /0,625/);
  assert.match(html, /0,125/);
  assert.match(html, /Есть расхождения/);
  assert.match(html, /не означает отправку преподавателю/);
  assert.match(html, /<svg/);
  assert.ok(!/<script\b|<img\b/i.test(html));
  assert.ok(!html.includes('src="http'));
  const repeat = await request('/api/sessions/' + s.id + '/submit', {});
  assert.equal(repeat.data.submittedAt, sent.data.submittedAt);
  assert.equal(repeat.data.session.revision, sent.data.session.revision);
  assert.equal(repeat.data.session.updatedAt, sent.data.session.updatedAt);
  const same = await patch(s, { conclusion: sent.data.session.conclusion });
  assert.equal(same.data.session.submittedAt, sent.data.submittedAt);
  const revision = await patch(s, { conclusion: 'Изменённый вывод' });
  assert.equal(revision.data.session.submittedAt, null);
  assert.equal(revision.data.session.status, 'in_progress');
  assert.equal(revision.data.session.submissions.length, 1);
  assert.match(await (await fetch(base + '/api/sessions/' + s.id + '/report')).text(), /Черновик/);
});

test('JSON восстанавливает работу с новым UUID; поддельные результаты и сдача не принимаются', async () => {
  const s = await session();
  await patch(s, { manual, conclusion: 'Мой вывод' });
  await request('/api/lab/restore', { sessionId: s.id });
  await request('/api/chat', { sessionId: s.id, question: 'Что такое ДН?' });
  await request('/api/sessions/' + s.id + '/submit', {});
  const backup = (await request('/api/sessions/' + s.id + '/export')).data;
  backup.session.calculation.result.points[0].power = 9999;
  backup.session.materials[0].text = 'FAKE_TEACHER_CONTENT';
  const imported = await request('/api/sessions/import', backup);
  assert.equal(imported.status, 201);
  const copy = imported.data.session;
  assert.notEqual(copy.id, s.id);
  assert.equal(copy.submittedAt, null);
  assert.equal(copy.conclusion, 'Мой вывод');
  assert.equal(copy.calculation.result.points[0].power, 0);
  assert.equal(copy.dialog[1].provenance.kind, 'imported');
  assert.ok(copy.materials.every((item) => item.text !== 'FAKE_TEACHER_CONTENT'));
  assert.equal((await request('/api/sessions/import', { session: { schemaVersion: 999 } })).status, 400);
});

test('перезапуск сервера сохраняет сессию по UUID, без склейки по имени', async () => {
  const s = await session();
  await patch(s, { conclusion: 'Сохраняется после перезапуска' });
  await stop();
  await start();
  assert.equal((await request('/api/sessions/' + s.id)).data.session.conclusion, 'Сохраняется после перезапуска');
  const another = await session(s.studentName);
  assert.notEqual(another.id, s.id);
  assert.equal(another.conclusion, '');
});

test('повреждённый JSON, слишком большой запрос и чужой Origin отклоняются корректно', async () => {
  const invalid = await fetch(base + '/api/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad' });
  assert.equal(invalid.status, 400);
  assert.equal((await request('/api/sessions', { studentName: 'X'.repeat(70000) })).status, 413);
  const cross = await fetch(base + '/api/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://other.invalid' }, body: '{}' });
  assert.equal(cross.status, 403);
  assert.equal((await fetch(base + '/%ZZ')).status, 400);
});

test('ядро: исходные точки неизменны, последовательные пропуски используют известные границы', () => {
  const r = restoreProfile(fs.readFileSync(path.join(__dirname, '..', 'assignments', 'input.csv'), 'utf8'));
  assert.deepEqual(r.gaps, [-30, 30]);
  assert.deepEqual(r.restored.map((p) => p.value), [0.625, 0.625]);
  assert.ok(Math.abs(r.maxError - 0.125) < 1e-12);
  assert.deepEqual(r.known.map((p) => [p.angle, p.power]), [[-90, 0], [-60, 0.25], [0, 1], [60, 0.25], [90, 0]]);
  const r2 = restoreProfile('angle_deg;power\n0;0\n10;—\n20;—\n30;0,9');
  assert.ok(Math.abs(r2.restored[0].value - 0.3) < 1e-12);
  assert.ok(Math.abs(r2.restored[1].value - 0.6) < 1e-12);
  assert.deepEqual(r2.restored[1].between, [0, 30]);
  assert.doesNotThrow(() => restoreProfile('angle_deg;power\n-90;0\n0;—\n90;0'));
  for (const angle of [-90.01, 90.01, 180]) {
    assert.throws(() => restoreProfile('angle_deg;power\n-90;0\n0;—\n' + angle + ';0'), /вне учебного сектора/);
  }
});

test('ядро отклоняет края, дубликаты, hex, Infinity и повреждённые строки', () => {
  for (const csv of ['', 'a;b\n0;0\n1;1', 'angle_deg;power\n0;—\n10;0,2\n20;1',
    'angle_deg;power\n0;0\n0;1', 'angle_deg;power\n0x10;0\n20;1', 'angle_deg;power\n0;Infinity\n20;1',
    'angle_deg;power\n0;0\n20;1,5', 'angle_deg;power\n0;0;extra\n20;1', 'angle_deg;power\n0;0\n20']) {
    assert.throws(() => restoreProfile(csv), /./, csv);
  }
  assert.throws(() => parseLabCsv('angle_deg;power\n0;0\nx;1'), /угол/);
});

test('сравнение не принимает один ответ, повтор или неизвестный угол за полный правильный расчёт', () => {
  const r = restoreProfile(fs.readFileSync(path.join(__dirname, '..', 'assignments', 'input.csv'), 'utf8'));
  assert.equal(compareManual(r, manual).allCorrect, true);
  assert.equal(compareManual(r, { a1: '-30', v1: '0,625' }).allCorrect, false);
  assert.equal(compareManual(r, { ...manual, a2: '-30' }).allCorrect, false);
  assert.equal(compareManual(r, { ...manual, a2: '25' }).allCorrect, false);
  assert.equal(compareManual(r, { ...manual, v2: '0x1' }).allCorrect, false);
  assert.equal(compareManual(r, null).allCorrect, null);
});

test('поиск, учебник и темы доступны без закрытой methodology', async () => {
  const hit = (await request('/api/search?q=' + encodeURIComponent('теорема перемножения'))).data;
  assert.ok(hit.results.length >= 1);
  assert.equal(hit.results[0].page, 201);
  assert.equal((await request('/api/search?q=' + encodeURIComponent('криостат сверхпроводимость'))).data.count, 0);
  const book = (await request('/api/book/info')).data;
  assert.match(book.title, /антенн/i);
  assert.equal((await fetch(base + book.cover)).status, 200);
  if (book.pdfUrl) assert.equal((await fetch(base + book.pdfUrl)).status, 200);
  assert.ok(Array.isArray((await request('/api/topics')).data.topics));
  assert.ok(listKind('theory').every((item) => item.file.endsWith('.md')));
  assert.throws(() => readKind('theory', '../../.env'), /Недопустимое/);
});
