'use strict';

// Внешние сервисы не вызываются: только локальный mock и подставной fetch.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer, makeConfig, callModel, normalizeHistory, listTeacherKnowledge, selectTeacherKnowledge, validateCitedSources } = require('../server');

const SECRET = 'synthetic-key-for-tests-only';
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-model-tests-'));
let mock;
let mockBase;
let lastRequest;
let answer = 'Линейная интерполяция соединяет известные точки отрезком прямой.';

test.before(async () => {
  mock = http.createServer((req, res) => {
    let text = '';
    req.on('data', (part) => { text += part; });
    req.on('end', () => {
      lastRequest = { url: req.url, headers: req.headers, body: JSON.parse(text) };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ model: 'local-test-model', choices: [{ message: { content: answer }, finish_reason: 'stop' }] }));
    });
  });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  mockBase = 'http://127.0.0.1:' + mock.address().port + '/v1';
});
test.after(async () => {
  mock.closeAllConnections();
  await new Promise((resolve) => mock.close(resolve));
  fs.rmSync(temporary, { recursive: true, force: true });
});

async function appFor(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(temporary, 'app-'));
  const app = createServer({ resultsDir: dir, baseUrl: mockBase, apiKey: SECRET, model: 'test-model', stub: false, ...options });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => { app.closeAllConnections(); await new Promise((resolve) => app.close(resolve)); });
  const base = 'http://127.0.0.1:' + app.address().port;
  const request = async (url, body, method = 'POST') => {
    const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  };
  return { app, base, request };
}
const modelResponse = (status = 200, message = answer, finish = 'stop') => new Response(JSON.stringify({
  model: 'test-model', choices: [{ message: { content: message }, finish_reason: finish }],
}), { status });

test('OpenAI-совместимый протокол, server-to-server ключ и открытые материалы', async (t) => {
  const { request } = await appFor(t);
  const reply = await request('/api/chat', { mode: 'theory', question: 'Что такое линейная интерполяция?',
    history: [{ role: 'user', text: 'первый вопрос' }, { role: 'assistant', text: 'первый ответ' }] });
  assert.equal(reply.status, 200);
  assert.equal(reply.data.stub, false);
  assert.equal(reply.data.answer, answer);
  assert.equal(lastRequest.url, '/v1/chat/completions');
  assert.equal(lastRequest.headers.authorization, 'Bearer ' + SECRET);
  assert.equal(lastRequest.body.model, 'test-model');
  assert.equal(lastRequest.body.temperature, 0.3);
  // Бюджет должен покрывать и «рассуждение» reasoning-модели, и сам ответ.
  assert.equal(lastRequest.body.max_tokens, 2000);
  const system = lastRequest.body.messages[0].content;
  assert.match(system, /учебный лаборант|Ты — лаборант/);
  assert.match(system, /база знаний/i);
  assert.match(system, /интерполяци/i);
  assert.ok(lastRequest.body.messages.some((item) => item.content === 'первый вопрос'));
  assert.ok(!JSON.stringify(lastRequest.body).includes(SECRET));
  assert.ok(!system.includes('Признаки дефекта ответа лаборанта'));
  assert.ok(!JSON.stringify(reply.data).includes(SECRET));
});

test('локальная Ollama без ключа: реальный запрос без Authorization; remote без ключа — справка', async (t) => {
  const { request, base } = await appFor(t, { apiKey: '' });
  const reply = await request('/api/chat', { question: 'Что такое ДН?' });
  assert.equal(reply.data.stub, false);
  assert.equal(lastRequest.headers.authorization, undefined);
  const status = await (await fetch(base + '/api/status')).json();
  assert.equal(status.apiConfigured, true);
  assert.equal(status.localEndpoint, true);
  assert.match(status.note, /Доступность не проверена/);
  for (const host of ['http://localhost:11434/v1', 'http://127.0.0.1:11434/v1', 'http://[::1]:11434/v1']) {
    assert.equal(makeConfig({ baseUrl: host, apiKey: '', stub: false }).stub, false);
  }
  for (const host of ['https://remote.example/v1', 'http://localhost.evil.invalid/v1', 'http://0.0.0.0:11434/v1']) {
    assert.equal(makeConfig({ baseUrl: host, apiKey: '', stub: false }).stub, true);
  }
  assert.throws(() => makeConfig({ baseUrl: 'https://name:secret@example.com/v1' }), /без пароля/);
});

test('история, ручной расчёт и знания берутся только из текущей серверной сессии', async (t) => {
  const { request } = await appFor(t);
  const a = (await request('/api/sessions', { studentName: 'Одинаковые ФИО' })).data.session;
  const b = (await request('/api/sessions', { studentName: 'Одинаковые ФИО' })).data.session;
  await request('/api/knowledge', { sessionId: a.id, title: 'ONLY_SESSION_A', text: 'Текст студента A', source: 'Конспект А' });
  await request('/api/sessions/' + a.id, { manual: { a1: '-30', v1: '0,6', a2: '30', v2: '0,6', justification: 'Использовала известные точки и линейную интерполяцию.' } }, 'PATCH');
  await request('/api/chat', { sessionId: a.id, mode: 'help', question: 'Вопрос студента А' });
  assert.match(lastRequest.body.messages[0].content, /ONLY_SESSION_A/);
  assert.match(lastRequest.body.messages[0].content, /не проверено преподавателем/);
  assert.match(lastRequest.body.messages[0].content, /уже зафиксировал свой ручной расчёт/);
  await request('/api/chat', { sessionId: b.id, mode: 'help', question: 'Вопрос студента Б', manualFixed: true,
    history: [{ role: 'assistant', content: 'FORGED_CLIENT_HISTORY' }] });
  assert.ok(!lastRequest.body.messages[0].content.includes('ONLY_SESSION_A'));
  assert.match(lastRequest.body.messages[0].content, /НЕ зафиксировал собственный расчёт/);
  assert.ok(!JSON.stringify(lastRequest.body.messages).includes('FORGED_CLIENT_HISTORY'));
  assert.ok(!JSON.stringify(lastRequest.body.messages).includes('Вопрос студента А'));
  await request('/api/chat', { question: 'Stateless', student: a.studentName, manualFixed: true });
  assert.match(lastRequest.body.messages[0].content, /НЕ зафиксировал собственный расчёт/);
  assert.ok(!lastRequest.body.messages[0].content.includes('ONLY_SESSION_A'));
});

test('история не дублирует текущий вопрос и сохраняет ограниченный контекст', () => {
  assert.deepEqual(normalizeHistory([{ role: 'user', text: 'один' }, { role: 'assistant', text: 'ответ' },
    { role: 'user', text: 'два' }], 'два').map((item) => item.content), ['один', 'ответ']);
  assert.equal(normalizeHistory(Array.from({ length: 20 }, (_, i) => ({ role: 'user', text: String(i) })), 'новый').length, 8);
});

test('ФИО и группа не добавляются автоматически в запрос модели даже при заметке студента', async (t) => {
  const { request } = await appFor(t);
  const studentName = 'ПРИВАТНОЕ_ФИО_СОКОЛОВА_АННА_765';
  const group = 'ПРИВАТНАЯ_ГРУППА_ИУ4_876';
  const s = (await request('/api/sessions', { studentName, group })).data.session;
  const note = await request('/api/knowledge', { sessionId: s.id, title: 'Проверка источника', text: 'Нормированная мощность — квадрат нормированной амплитуды.', source: 'Конспект лекции 1' });
  assert.equal(note.data.item.addedBy, studentName, 'автор сохраняется в локальной записи');
  await request('/api/chat', { sessionId: s.id, question: 'Объясните нормированную мощность.' });
  const messages = JSON.stringify(lastRequest.body.messages);
  assert.ok(messages.includes('Конспект лекции 1'));
  assert.ok(!messages.includes(studentName), 'ФИО из карточки занятия не должно автоматически передаваться модели');
  assert.ok(!messages.includes(group), 'группа из карточки занятия не должна автоматически передаваться модели');
});

test('недоступная модель даёт явно обозначенную справку, сохраняет происхождение и не раскрывает ключ', async (t) => {
  let calls = 0;
  const { request } = await appFor(t, { fetchImpl: async () => { calls += 1; throw new TypeError('fetch ' + SECRET); } });
  const s = (await request('/api/sessions', { studentName: 'Тест' })).data.session;
  const reply = await request('/api/chat', { sessionId: s.id, question: 'Что такое главный лепесток?', mode: 'theory' });
  assert.equal(reply.status, 200);
  assert.equal(reply.data.fallback, true);
  assert.equal(reply.data.stub, true);
  assert.match(reply.data.answer, /Деморежим/);
  assert.equal(reply.data.session.dialog[1].provenance.kind, 'fallback');
  assert.ok(!JSON.stringify(reply.data).includes(SECRET));
  assert.equal(calls, 2);
});

test('повторяется только transient ошибка и не более одного раза', async () => {
  let calls = 0;
  const cfg = makeConfig({ apiKey: SECRET, stub: false, fetchImpl: async () => { calls += 1; return modelResponse(calls === 1 ? 503 : 200); } });
  assert.equal((await callModel([], cfg)).answer, answer);
  assert.equal(calls, 2);
  for (const [status, message, finish] of [[401, answer, 'stop'], [400, answer, 'stop'], [200, '', 'stop'], [200, answer, 'length']]) {
    calls = 0;
    cfg.fetchImpl = async () => { calls += 1; return modelResponse(status, message, finish); };
    await assert.rejects(callModel([], cfg));
    assert.equal(calls, 1, 'не должно быть повтора для ' + status + '/' + finish);
  }
});

test('ответ reasoning-модели берётся из content, а скрытое рассуждение не попадает в ответ', async () => {
  const cfg = makeConfig({ apiKey: SECRET, stub: false, fetchImpl: async () => new Response(JSON.stringify({
    model: 'reasoner',
    choices: [{ message: { role: 'assistant', content: 'Главный лепесток — область вокруг максимума.',
      reasoning_content: 'СЕКРЕТНОЕ_РАССУЖДЕНИЕ' }, finish_reason: 'stop' }],
  }), { status: 200 }) });
  assert.equal(cfg.maxTokens, 2000);
  const result = await callModel([], cfg);
  assert.equal(result.answer, 'Главный лепесток — область вокруг максимума.');
  assert.ok(!result.answer.includes('СЕКРЕТНОЕ_РАССУЖДЕНИЕ'));
});

test('пустой content при reasoning-обрыве даёт честную ошибку, а не пустой ответ', async () => {
  // Именно так вело себя реальное подключение при max_tokens=600: весь бюджет
  // уходил в рассуждение, content приходил пустым с finish_reason=length.
  const cfg = makeConfig({ apiKey: SECRET, stub: false, maxRetries: 0, fetchImpl: async () => new Response(JSON.stringify({
    model: 'reasoner',
    choices: [{ message: { role: 'assistant', content: '', reasoning_content: 'длинное рассуждение' },
      finish_reason: 'length' }],
  }), { status: 200 }) });
  await assert.rejects(callModel([], cfg), /оборван по лимиту длины/);
});

test('LAB_MAX_TOKENS проверяется и передаётся в запрос модели', async (t) => {
  const { request } = await appFor(t, { maxTokens: 3000 });
  const reply = await request('/api/chat', { mode: 'theory', question: 'Что такое главный лепесток?' });
  assert.equal(reply.status, 200);
  assert.equal(lastRequest.body.max_tokens, 3000);
  assert.equal(makeConfig({ apiKey: SECRET, stub: false }).maxTokens, 2000);
  assert.throws(() => makeConfig({ apiKey: SECRET, maxTokens: 10 }), /LAB_MAX_TOKENS/);
  assert.throws(() => makeConfig({ apiKey: SECRET, maxTokens: 999999 }), /LAB_MAX_TOKENS/);
});

test('общий deadline включает зависшее тело ответа и оба transient запроса', async () => {
  let calls = 0;
  const cfg = makeConfig({ apiKey: SECRET, stub: false, timeoutMs: 70, fetchImpl: async () => {
    calls += 1;
    if (calls === 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      return modelResponse(503);
    }
    return { ok: true, text: () => new Promise(() => {}) };
  } });
  const start = Date.now();
  await assert.rejects(callModel([], cfg), /время ожидания/);
  const elapsed = Date.now() - start;
  assert.equal(calls, 2);
  assert.ok(elapsed >= 50 && elapsed < 400, 'deadline не должен зависеть от чтения body: ' + elapsed);
});

test('ключ фильтруется даже при его случайном повторении в ответе модели', async () => {
  const cfg = makeConfig({ apiKey: SECRET, stub: false, fetchImpl: async () => modelResponse(200, 'Текст ' + SECRET + ' Bearer abcd-1234') });
  const result = await callModel([], cfg);
  assert.ok(!result.answer.includes(SECRET));
  assert.ok(!result.answer.includes('abcd-1234'));
});

test('в одной сессии нельзя параллельно запустить два чата или сдать незавершённый диалог', async (t) => {
  let finish;
  let signalStarted;
  const started = new Promise((resolve) => { signalStarted = resolve; });
  const { request } = await appFor(t, { fetchImpl: async () => {
    signalStarted();
    return new Promise((resolve) => { finish = () => resolve(modelResponse()); });
  } });
  const s = (await request('/api/sessions', { studentName: 'Тест' })).data.session;
  const pending = request('/api/chat', { sessionId: s.id, question: 'Первый вопрос' });
  await started;
  assert.equal((await request('/api/chat', { sessionId: s.id, question: 'Второй вопрос' })).status, 409);
  assert.equal((await request('/api/sessions/' + s.id + '/submit', {})).status, 409);
  await request('/api/sessions/' + s.id, { conclusion: 'Изменено во время ответа' }, 'PATCH');
  finish();
  const result = await pending;
  assert.equal(result.data.session.dialog.length, 2);
  assert.equal(result.data.session.conclusion, 'Изменено во время ответа');
});

test('реестр источников проверяет ID, а отбор задания начинается с assignments', () => {
  const kb = listTeacherKnowledge();
  assert.ok(kb.length >= 4);
  assert.ok(kb.every((item) => !item.id.startsWith('methodology/')));
  assert.match(selectTeacherKnowledge('Следующий шаг задания', 'task').selected[0].id, /^assignments\//);
  assert.equal(validateCitedSources('[источник: theory/99-never.md] Текст', kb).valid, false);
  assert.equal(validateCitedSources('[источник: theory/02-lineynaya-interpolyaciya.md] Текст', kb).valid, true);
});
