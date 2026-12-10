'use strict';
/*
 * Проверки каркаса (шаг 2): сервер поднимается на свободном порту,
 * запросы идут по HTTP. Реальный API модели не вызывается.
 * Запуск: npm test
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Тесты каркаса не должны обращаться к внешнему API: принудительный деморежим.
process.env.LAB_STUB = 'true';

const { createServer } = require('../server.js');

let server;
let base;

test.before(async () => {
  server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});

test.after(() => {
  if (server) server.close();
});

async function getJson(url) {
  const res = await fetch(base + url);
  return { status: res.status, data: await res.json() };
}

async function postJson(url, body) {
  const res = await fetch(base + url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

test('T-01 главная страница отдаётся', async () => {
  const res = await fetch(base + '/');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Интеллектуальный лаборант/);
  assert.match(html, /Помощник рядом/);
  assert.match(html, /Дополнение знаний/);
  assert.match(html, /1\. Разобраться/);
});

test('T-02 стили и скрипт доступны', async () => {
  for (const f of ['/styles.css', '/app.js']) {
    const res = await fetch(base + f);
    assert.equal(res.status, 200, 'не отдан ' + f);
  }
});

test('T-03 статус сообщает модель, деморежим и наличие ключа, но не сам ключ', async () => {
  const { status, data } = await getJson('/api/status');
  assert.equal(status, 200);
  assert.equal(data.ok, true);
  assert.equal(data.model, 'deepseek-v4.1-flash');
  assert.match(data.baseUrl, /^https:\/\//);
  assert.equal(typeof data.apiConfigured, 'boolean');
  const text = JSON.stringify(data);
  assert.ok(!/TRAINING_API_KEY\s*=/.test(text), 'в ответе не должно быть содержимого ключа');
  assert.ok(!/sk-/.test(text), 'в ответе не должно быть похожего на ключ значения');
});

test('T-04 открытые разделы перечисляются, закрытая методика не отдаётся', async () => {
  const theory = await getJson('/api/content?kind=theory');
  assert.equal(theory.status, 200);
  assert.ok(theory.data.items.length >= 3, 'ожидались материалы теории');
  const assign = await getJson('/api/content?kind=assignments');
  assert.ok(assign.data.items.length >= 1, 'ожидалось задание');

  for (const p of ['/methodology/reference-answers.md', '/methodology/sources.md', '/methodology']) {
    const res = await fetch(base + p);
    assert.equal(res.status, 404, 'закрытый адрес открыт: ' + p);
  }
});

test('T-05 материал читается по имени, попытка выйти из каталога отклоняется', async () => {
  const ok = await getJson('/api/content/read?kind=theory&file=02-lineynaya-interpolyaciya.md');
  assert.equal(ok.status, 200);
  assert.match(ok.data.text, /Интерполяция/);

  const bad = await fetch(base + '/api/content/read?kind=theory&file=..%2F..%2F.env');
  assert.ok(bad.status >= 400, 'запрос вне каталога должен быть отклонён');
});

test('T-06 диалог отвечает в деморежиме и не раскрывает значения', async () => {
  const { status, data } = await postJson('/api/chat', { mode: 'theory', question: 'Что такое ДН?' });
  assert.equal(status, 200);
  assert.equal(data.stub, true);
  assert.match(data.answer, /Деморежим/);
  assert.ok(!data.answer.includes('0,625'), 'в ответе не должно быть контрольного значения');

  const review = await postJson('/api/chat', { mode: 'review', question: 'Проверь обоснование' });
  assert.equal(review.data.mode, 'review');
  const unknown = await postJson('/api/chat', { mode: 'нечто', question: 'x' });
  assert.equal(unknown.data.mode, 'free');
});

test('T-07 сведение сохраняется только с источником', async () => {
  const bad = await postJson('/api/knowledge', { title: 'Формула', text: 'P=cos2', source: '' });
  assert.equal(bad.status, 400, 'без источника сведение не должно сохраняться');

  const good = await postJson('/api/knowledge', {
    title: 'Проверка формулы',
    text: 'Нормировка делит на максимум',
    source: 'конспект, стр. 12',
    addedBy: 'тест',
  });
  assert.equal(good.status, 201);
  assert.equal(good.data.item.verified, false);
  assert.match(good.data.item.status, /не проверено/);
  const list = await getJson('/api/knowledge');
  assert.ok(list.data.count >= 1);
});

test('T-08 результат сохраняется в файл и попадает в список', async () => {
  const bad = await postJson('/api/results', { student: '', payload: {} });
  assert.equal(bad.status, 400, 'без фамилии результат не сохраняется');

  const good = await postJson('/api/results', {
    student: 'Тестовый Студент',
    group: 'ИУ4-41Б',
    section: 'ручной расчёт',
    payload: { v1: 'проверка' },
  });
  assert.equal(good.status, 201);
  assert.match(good.data.saved.file, /^res-\d{8}-\d{6}-[0-9a-f]{4}\.json$/);
  const saved = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'results', good.data.saved.file), 'utf8'));
  assert.equal(saved.student, 'Тестовый Студент');
  const list = await getJson('/api/results');
  assert.ok(list.data.count >= 1);
});

test('T-09 ключа нет ни в одном отдаваемом браузеру файле', async () => {
  for (const f of ['/app.js', '/index.html', '/styles.css']) {
    const res = await fetch(base + f);
    const text = await res.text();
    assert.ok(!/TRAINING_API_KEY/.test(text), 'упоминание секрета в ' + f);
    assert.ok(!/sessionStorage/.test(text), 'sessionStorage использовать запрещено: ' + f);
    assert.ok(!/localStorage/.test(text), 'localStorage использовать запрещено: ' + f);
  }
});
