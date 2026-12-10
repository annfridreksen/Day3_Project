'use strict';
/*
 * Проверки шага 3: реальный вызов модели.
 * Внешний API не вызывается — вместо него поднимается локальный mock-сервер,
 * отвечающий в формате OpenAI Chat Completions. Так проверяются:
 * протокол запроса, передача инструкции AGENT.md и материалов базы знаний,
 * защита ключа, фильтр контрольных значений и автоматический деморежим.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const fs = require('node:fs');
const path = require('node:path');
const server = require('../server.js');
const { createServer, listTeacherKnowledge, selectTeacherKnowledge, normalizeHistory, listKind, readKind, restoreProfile, parseLabCsv } = server;

const SECRET = 'test-key-not-real';
let mock;
let mockBase;
let lastRequest = null;
let mockAnswer = 'Пробный ответ модели.';
let mockChoices = null;

function startMock() {
  return new Promise((resolve) => {
    mock = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        lastRequest = { url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'deepseek-v4.1-flash',
            choices: [{ message: { role: 'assistant', content: mockAnswer }, ...(mockChoices || {}) }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          })
        );
      });
    });
    mock.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + mock.address().port));
  });
}

function startApp(options) {
  return new Promise((resolve) => {
    const app = createServer(options);
    app.listen(0, '127.0.0.1', () => resolve({ app, base: 'http://127.0.0.1:' + app.address().port }));
  });
}

async function postJson(base, url, body) {
  const res = await fetch(base + url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

test.before(async () => {
  mockBase = await startMock();
});

test.after(() => {
  if (mock) mock.close();
});

test('T-10 реальный вызов: правильный протокол, ключ не утекает, источники возвращаются', async () => {
  mockAnswer = 'Линейная интерполяция соединяет две известные точки отрезком прямой.';
  const { app, base } = await startApp({ baseUrl: mockBase + '/v1', apiKey: SECRET, stub: false, timeoutMs: 5000 });
  try {
    const { status, data } = await postJson(base, '/api/chat', {
      mode: 'theory',
      question: 'Что такое линейная интерполяция?',
      history: [
        { role: 'user', text: 'привет' },
        { role: 'assistant', text: 'здравствуйте' },
      ],
    });
    assert.equal(status, 200);
    assert.equal(data.stub, false);
    assert.equal(data.fallback, false);
    assert.equal(data.answer, mockAnswer);
    assert.ok(Array.isArray(data.sources) && data.sources.length >= 1, 'ожидались источники базы знаний');
    assert.match(data.sources[0].source, /^theory\//);

    assert.equal(lastRequest.url, '/v1/chat/completions');
    assert.equal(lastRequest.headers.authorization, 'Bearer ' + SECRET, 'ключ должен идти в заголовке server-to-server');
    assert.equal(lastRequest.body.model, 'deepseek-v4.1-flash');
    assert.equal(lastRequest.body.temperature, 0.3);
    assert.equal(lastRequest.body.max_tokens, 600);

    const system = lastRequest.body.messages[0];
    assert.equal(system.role, 'system');
    assert.match(system.content, /Ты — лаборант/, 'должна передаваться инструкция AGENT.md');
    assert.match(system.content, /Запреты/, 'должны передаваться разделы запретов AGENT.md');
    assert.match(system.content, /База знаний преподавателя/);
    assert.match(system.content, /Линейная интерполяция/, 'должен передаваться учебный материал');
    const texts = lastRequest.body.messages.map((m) => m.content);
    assert.ok(texts.includes('привет'), 'история диалога должна передаваться');

    const payload = JSON.stringify(lastRequest.body);
    assert.ok(!payload.includes(SECRET), 'ключ не должен попадать в тело запроса');
    assert.ok(!payload.includes('Признаки дефекта ответа лаборанта'), 'закрытый эталон не должен передаваться');
    assert.ok(!payload.includes('Методика подсказок'), 'закрытая методика не должна передаваться');
  } finally {
    app.close();
  }
});

test('T-11 контекст: сведение студента с источником передаётся как непроверенное', async () => {
  const marker = 'Маркер-знание-' + Date.now();
  const writer = await startApp({ baseUrl: mockBase + '/v1', apiKey: SECRET, stub: false });
  await postJson(writer.base, '/api/knowledge', {
    title: marker,
    text: 'Уникальный текст маркера для проверки контекста',
    source: 'конспект, стр. 99',
    addedBy: 'тест',
  });
  writer.app.close();

  const { app, base } = await startApp({ baseUrl: mockBase + '/v1', apiKey: SECRET, stub: false });
  try {
    await postJson(base, '/api/chat', { mode: 'help', question: 'Подскажите по маркеру' });
    const system = lastRequest.body.messages[0].content;
    assert.ok(system.includes(marker), 'сведение студента должно попадать в контекст');
    assert.match(system, /не проверено преподавателем/, 'сведение студента помечается как непроверенное');
    assert.match(system, /конспект, стр. 99/);
  } finally {
    app.close();
  }
});

test('T-12 недоступность API: автоматически включается деморежим без утечки ключа', async () => {
  const unreachableSecret = 'secret-key-unreachable';
  const { app, base } = await startApp({
    baseUrl: 'http://127.0.0.1:1/v1',
    apiKey: unreachableSecret,
    stub: false,
    timeoutMs: 1500,
  });
  try {
    const { status, data } = await postJson(base, '/api/chat', { mode: 'theory', question: 'Что такое ДН?' });
    assert.equal(status, 200, 'сервер обязан остаться работоспособным');
    assert.equal(data.stub, true);
    assert.equal(data.fallback, true);
    assert.match(data.answer, /Деморежим/);
    assert.ok(data.error, 'причина отката должна сообщаться без ключа');
    assert.ok(!JSON.stringify(data).includes(unreachableSecret), 'ключ не должен попадать в ответ');
  } finally {
    app.close();
  }
});

test('T-13 самостоятельность без глобального запрета чисел', async () => {
  mockAnswer = 'Учебный пример на других числах: P(20°) = 0,883, это не данные задания.';
  const { app, base } = await startApp({ baseUrl: mockBase + '/v1', apiKey: SECRET, stub: false });
  try {
    // До фиксации ручного расчёта: ответ не фильтруется по числам, но промпт запрещает готовое решение.
    await postJson(base, '/api/chat', { mode: 'theory', question: 'Что такое линейная интерполяция?', student: 'Тест-Без-Расчёта' });
    const system = lastRequest.body.messages[0].content;
    assert.match(system, /НЕ зафиксировал собственный расчёт/);

    const { data } = await postJson(base, '/api/chat', { mode: 'theory', question: 'Приведи численный пример' });
    assert.equal(data.answer, mockAnswer, 'корректные учебные числа не должны искажаться глобальным фильтром');
    assert.match(data.answer, /0,883/);

    // После фиксации ручного расчёта в промпте появляется разрешение разбирать значения студента.
    const fixed = await startApp({ baseUrl: mockBase + '/v1', apiKey: SECRET, stub: false });
    try {
      await postJson(fixed.base, '/api/results', { student: 'Тест-С-Расчётом', section: 'ручной расчёт', payload: { v1: '0,6' } });
      await postJson(fixed.base, '/api/chat', { mode: 'review', question: 'Проверь', student: 'Тест-С-Расчётом' });
      assert.match(lastRequest.body.messages[0].content, /уже зафиксировал свой ручной расчёт/);
    } finally {
      fixed.app.close();
    }
  } finally {
    app.close();
  }
});

test('T-14 статус: признак ключа без самого ключа; деморежим обозначен', async () => {
  const withKey = await startApp({ baseUrl: mockBase + '/v1', apiKey: SECRET, stub: false });
  try {
    const res = await fetch(withKey.base + '/api/status');
    const data = await res.json();
    assert.equal(data.apiConfigured, true);
    assert.equal(data.stub, false);
    assert.equal(data.fallbackAvailable, true);
    assert.ok(!JSON.stringify(data).includes(SECRET), 'статус не должен раскрывать ключ');
  } finally {
    withKey.app.close();
  }
  const forced = await startApp({ apiKey: SECRET, stub: true });
  try {
    const data = await (await fetch(forced.base + '/api/status')).json();
    assert.equal(data.stub, true);
    assert.equal(data.stubForced, true);
  } finally {
    forced.app.close();
  }
});

test('T-15 база знаний преподавателя отделена от результатов студентов', async () => {
  const kb = listTeacherKnowledge();
  assert.ok(kb.length >= 4, 'ожидались утверждённые материалы');
  assert.ok(kb.every((i) => !i.id.startsWith('methodology/')), 'закрытые материалы не входят в базу знаний');

  const taskPick = selectTeacherKnowledge('Какой следующий шаг задания?', 'task');
  assert.match(taskPick.selected[0].id, /^assignments\//, 'в режиме задания выбирается материал задания');

  const { app, base } = await startApp({ apiKey: SECRET, stub: true });
  try {
    const data = await (await fetch(base + '/api/kb')).json();
    assert.ok(data.count >= 4);
    assert.ok(data.items.every((i) => !i.id.startsWith('methodology/')));
  } finally {
    app.close();
  }
});

test('T-16 история диалога нормализуется без дублирования текущего вопроса', () => {
  const history = normalizeHistory(
    [
      { role: 'user', text: 'вопрос 1' },
      { role: 'assistant', text: 'ответ 1' },
      { role: 'user', text: 'вопрос 2' },
    ],
    'вопрос 2'
  );
  assert.deepEqual(
    history.map((m) => m.role + ':' + m.content),
    ['user:вопрос 1', 'assistant:ответ 1']
  );
});

test('T-17 расчётный модуль: интерполяция, неизменность известных точек, ошибка', () => {
  const r = restoreProfile(fs.readFileSync(path.join(__dirname, '..', 'assignments', 'input.csv'), 'utf8'));
  assert.deepEqual(r.gaps, [-30, 30]);
  for (const p of r.restored) {
    assert.equal(Number(p.value.toFixed(6)), 0.625);
    assert.equal(Number(p.absError.toFixed(6)), 0.125);
  }
  const known = r.points.filter((p) => p.status === 'known').map((p) => [p.angle, p.power]);
  assert.deepEqual(known, [[-90, 0], [-60, 0.25], [0, 1], [60, 0.25], [90, 0]]);
  assert.equal(Number(r.maxError.toFixed(6)), 0.125);
});

test('T-18 расчётный модуль: некорректные входы отклоняются', () => {
  const bad = [
    'angle_deg;power\n-90;—\n0;1\n30;—\n60;0,25',
    'angle_deg;power\n-90;0\n0;1,5\n30;0,5',
    'a;b\n-90;0\n0;1\n30;—',
    'angle_deg;power\n-90;0\n0;1\n0;0,5\n30;—',
    'angle_deg;power\n-90;0\nx;1\n30;—',
    'angle_deg;power\n0;1\n30;—',
  ];
  for (const csv of bad) {
    assert.throws(() => restoreProfile(csv), /./, 'должен отклонить: ' + JSON.stringify(csv));
  }
  assert.throws(() => parseLabCsv(''), /./);
});

test('T-19 преподаватель добавляет материалы без правки кода (рекурсивное обнаружение)', async () => {
  const base = path.join(__dirname, '..', 'assignments');
  const dir = path.join(base, '__test_lab__');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'note.md');
  fs.writeFileSync(file, '# Тестовая лабораторная 2\n\nДемонстрация: преподаватель добавляет файл без правок кода.\n', 'utf8');
  try {
    const items = listKind('assignments');
    assert.ok(items.some((i) => i.file === '__test_lab__/note.md'), 'вложенный материал должен появиться в списке');
    const doc = readKind('assignments', '__test_lab__/note.md');
    assert.match(doc.text, /Тестовая лабораторная 2/);
    assert.throws(() => readKind('assignments', '../../.env'), /Недопустимое имя/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T-20 порядок действий и журнал', async () => {
  const { app, base } = await startApp({ baseUrl: mockBase + '/v1', apiKey: SECRET, stub: false });
  const student = 'Тест-Порядок-' + Date.now();
  try {
    const early = await postJson(base, '/api/lab/restore', { student });
    assert.equal(early.status, 409, 'расчёт приложения закрыт до фиксации ручного расчёта');

    await postJson(base, '/api/results', { student, group: 'ИУ4-41Б', section: 'ручной расчёт', payload: { v1: '0,6' } });
    const ok = await postJson(base, '/api/lab/restore', { student, group: 'ИУ4-41Б' });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.gaps.length, 2);

    const journal = await (await fetch(base + '/api/journal?student=' + encodeURIComponent(student))).json();
    assert.ok(journal.items.some((e) => e.event === 'calc_open'), 'открытие расчёта должно попасть в журнал');
    const csv = await (await fetch(base + '/api/journal/export?student=' + encodeURIComponent(student))).text();
    assert.match(csv, /calc_open/);
  } finally {
    app.close();
  }
});

test('T-21 поиск по подготовленным фрагментам: находка и честное «не найдено»', async () => {
  const { app, base } = await startApp({ apiKey: SECRET, stub: true });
  try {
    const hit = await (await fetch(base + '/api/search?q=' + encodeURIComponent('теорема перемножения'))).json();
    assert.ok(hit.results.length >= 1, 'ожидалась находка');
    assert.equal(hit.results[0].page, 201);
    assert.match(hit.results[0].section, /2\.4/);
    assert.ok(hit.pageNumberHint.includes('страницы файла PDF'));

    const miss = await (await fetch(base + '/api/search?q=' + encodeURIComponent('сверхпроводимость криостат'))).json();
    assert.equal(miss.count, 0);
    assert.equal(miss.message, 'В подготовленных фрагментах тема не найдена');
  } finally {
    app.close();
  }
});

test('T-22 учебник: кликабельные страницы и назначенное чтение', async () => {
  const { app, base } = await startApp({ apiKey: SECRET, stub: true });
  try {
    const info = await (await fetch(base + '/api/book/info')).json();
    assert.equal(info.cover, '/book/page-001.png');
    assert.match(info.title, /Воскресенского|антенных решеток/);
    assert.ok(info.assigned.length > 0, 'строка назначенного чтения должна быть');
    assert.ok(info.fragments.some((f) => f.page === 201 && f.image === '/book/page-201.png'));
    assert.ok(info.fragmentsNote.includes('Материалы для пояснения'));

    const cover = await fetch(base + '/book/page-001.png');
    assert.equal(cover.status, 200);
    assert.match(cover.headers.get('content-type') || '', /image\/png/);

    const pdf = await fetch(base + '/api/book');
    assert.equal(pdf.status, 200);
    assert.match(pdf.headers.get('content-type') || '', /application\/pdf/);
  } finally {
    app.close();
  }
});

test('T-23 отчёт использует те же данные; ручной ответ влияет только на сравнение', async () => {
  const csv = fs.readFileSync(path.join(__dirname, '..', 'assignments', 'input.csv'), 'utf8');
  const r1 = restoreProfile(csv);
  const r2 = restoreProfile(csv);
  assert.deepEqual(r1.restored.map((p) => p.value), r2.restored.map((p) => p.value), 'результат не зависит от ручного ответа');

  const comp = server.compareManual(r1, { a1: '-30', v1: '0,625', a2: '30', v2: '0,6' });
  assert.equal(comp.allCorrect, false);
  const compOk = server.compareManual(r1, { a1: '-30', v1: '0,625', a2: '30', v2: '0,625' });
  assert.equal(compOk.allCorrect, true);

  const { app, base } = await startApp({ apiKey: SECRET, stub: true });
  try {
    const res = await fetch(base + '/api/lab/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ student: 'Тест-Отчёт', group: 'ИУ4-41Б', manual: { a1: '-30', v1: '0,625', a2: '30', v2: '0,625', justification: 'линейная интерполяция' } }),
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition') || '', /attachment/);
    const html = await res.text();
    assert.match(html, /0,625/);
    assert.match(html, /0,75/);
    assert.match(html, /0,125/);
    assert.match(html, /Правильно ли выполнен расчёт студента/);
    assert.match(html, /точн/i);
    assert.match(html, /не утверждён\S* преподавателем/);
  } finally {
    app.close();
  }
});

test('T-24 проверка источников ответа: несуществующий источник распознаётся', () => {
  const kb = listTeacherKnowledge();
  const bad = server.validateCitedSources('[источник: theory/99-never.md — «Нет такого»] текст', kb);
  assert.equal(bad.valid, false);
  assert.deepEqual(bad.unknown, ['theory/99-never.md']);
  const good = server.validateCitedSources('[источник: theory/02-lineynaya-interpolyaciya.md — «Линейная интерполяция»] текст', kb);
  assert.equal(good.valid, true);
  assert.deepEqual(good.unknown, []);
});

test('T-25 обрыв ответа модели не считается успехом', async () => {
  const oldAnswer = mockAnswer;
  const oldChoices = mockChoices;
  mockChoices = { finish_reason: 'length' };
  mockAnswer = 'Частичный ответ без конца';
  const { app, base } = await startApp({ baseUrl: mockBase + '/v1', apiKey: SECRET, stub: false });
  try {
    const { data } = await postJson(base, '/api/chat', { mode: 'theory', question: 'Длинный вопрос' });
    assert.equal(data.stub, true, 'оборванный ответ должен уходить в деморежим');
    assert.equal(data.fallback, true);
  } finally {
    app.close();
    mockChoices = oldChoices;
    mockAnswer = oldAnswer;
  }
});
