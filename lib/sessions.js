'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEFAULT_TOPIC = 'Восстановление сечения диаграммы направленности антенны';

function fail(message, status = 400) {
  const error = new Error(message);
  error.statusCode = status;
  return error;
}

function field(value, name, max = 500, required = false) {
  if (value != null && typeof value !== 'string' && typeof value !== 'number') {
    throw fail('Некорректное поле: ' + name);
  }
  const result = String(value == null ? '' : value).trim();
  if (result.length > max) throw fail('Слишком длинное поле: ' + name);
  if (required && !result) throw fail('Заполните поле: ' + name);
  return result;
}

function timezone(value) {
  const zone = field(value || 'Europe/Moscow', 'часовой пояс', 100);
  try {
    return new Intl.DateTimeFormat('ru', { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    throw fail('Неизвестный часовой пояс');
  }
}

function dateInZone(at, zone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(at));
  const value = (type) => parts.find((p) => p.type === type).value;
  return value('year') + '-' + value('month') + '-' + value('day');
}

function appendEvent(session, event, details = {}) {
  const entry = { at: new Date().toISOString(), event, details };
  session.journal.push(entry);
  return entry;
}

// Идентификатор сессии — случайный токен доступа, а не фамилия студента.
// Файлы никогда не перечисляются клиенту и не доступны как статика.
function createSessionStore(directory) {
  const dir = path.resolve(directory);

  function fileFor(id) {
    if (!ID_RE.test(String(id || ''))) throw fail('Укажите действительный sessionId', 400);
    return path.join(dir, String(id).toLowerCase() + '.json');
  }

  function read(id) {
    const file = fileFor(id);
    try {
      const session = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (session.id !== String(id).toLowerCase() || session.schemaVersion !== 1) {
        throw fail('Файл сессии повреждён', 500);
      }
      return session;
    } catch (error) {
      if (error.code === 'ENOENT') throw fail('Сессия не найдена. Начните новую или импортируйте сохранённый JSON.', 404);
      throw error;
    }
  }

  function write(session) {
    const file = fileFor(session.id);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    session.updatedAt = new Date().toISOString();
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temporary, JSON.stringify(session, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(temporary, file);
    } finally {
      try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return session;
  }

  function create(body = {}) {
    const createdAt = new Date().toISOString();
    const zone = timezone(body.timezone);
    const session = {
      schemaVersion: 1,
      id: randomUUID(),
      studentName: field(body.studentName || body.student, 'ФИО', 200, true),
      group: field(body.group, 'группа', 100),
      topic: field(body.topic || DEFAULT_TOPIC, 'тема', 500),
      timezone: zone,
      labDate: dateInZone(createdAt, zone),
      createdAt,
      updatedAt: createdAt,
      submittedAt: null,
      status: 'in_progress',
      revision: 1,
      manual: null,
      manualSavedAt: null,
      calculation: null,
      conclusion: '',
      taskStatement: '',
      dialog: [],
      knowledge: [],
      materials: [],
      journal: [],
      submissions: [],
      importedFrom: null,
    };
    appendEvent(session, 'session_started');
    return write(session);
  }

  function mutate(id, change, substantive = true) {
    const session = read(id);
    const changed = change(session);
    if (changed === false) return session;
    if (substantive) {
      // После изменения переданный ранее снимок не выдаётся за текущую работу.
      if (session.submittedAt) appendEvent(session, 'session_reopened', { previousSubmittedAt: session.submittedAt });
      session.submittedAt = null;
      session.status = 'in_progress';
    }
    session.revision += 1;
    return write(session);
  }

  return { create, read, write, mutate, directory: dir };
}

function downloadName(session, extension) {
  const name = session.studentName.normalize('NFKC')
    .replace(/[^\p{L}\p{N} _.-]/gu, '_')
    .replace(/\s+/g, '_').replace(/_+/g, '_').replace(/^[. _-]+|[. _-]+$/g, '').slice(0, 100) || 'student';
  return 'Лабораторная_' + name + '_' + session.labDate + '.' + extension;
}

function disposition(session, extension) {
  const utf8 = encodeURIComponent(downloadName(session, extension)).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return 'attachment; filename="lab-session-' + session.labDate + '.' + extension + '"; filename*=UTF-8\'\'' + utf8;
}

module.exports = { createSessionStore, appendEvent, field, fail, dateInZone, timezone, disposition, downloadName, DEFAULT_TOPIC };
