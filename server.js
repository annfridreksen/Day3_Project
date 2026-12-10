'use strict';
/*
 * Интеллектуальный лаборант — сервер (шаг 3).
 * Только модули Node.js, внешних зависимостей нет.
 * Реальный вызов модели выполняется здесь, на сервере, по OpenAI-совместимому
 * протоколу {TRAINING_BASE_URL}/chat/completions.
 * Ключ API читается из локального .env и НИКОГДА не передаётся в браузер:
 * клиент получает лишь признак apiConfigured (true/false).
 * Если ключа нет, включён LAB_STUB или API недоступен — автоматически
 * включается деморежим, который явно обозначен в ответе и в интерфейсе.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const RESULTS_DIR = path.join(ROOT, 'results');
// База знаний преподавателя хранится отдельно от результатов студентов:
// утверждённые материалы — в theory/, assignments/ и knowledge/teacher/;
// сведения, добавленные студентами, — только в results/knowledge.json.
const KNOWLEDGE_FILE = path.join(RESULTS_DIR, 'knowledge.json');
const TEACHER_KB_DIRS = [
  { kind: 'theory', dir: path.join(ROOT, 'theory') },
  { kind: 'assignments', dir: path.join(ROOT, 'assignments') },
  { kind: 'knowledge', dir: path.join(ROOT, 'knowledge', 'teacher') },
];
const AGENT_FILE = path.join(ROOT, 'AGENT.md');

// Открытые для студента материалы (отдаются только они)
const OPEN_KINDS = {
  theory: path.join(ROOT, 'theory'),
  assignments: path.join(ROOT, 'assignments'),
};
// Закрытые материалы преподавателя: эталонные ответы и методика. Не отдаются вообще.
const CLOSED_DIRS = [path.join(ROOT, 'methodology')];

const MAX_BODY = 64 * 1024;
const MAX_QUESTION = 4000;
const HISTORY_LIMIT = 8;
const KB_MAX_CHARS = 9000;
const KB_LIMIT = 3;
const VERSION = '0.3.0';

// --- конфигурация: только серверная сторона -------------------------------
function loadEnv(file) {
  const out = {};
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const s = line.trim();
      if (!s || s.startsWith('#')) continue;
      const i = s.indexOf('=');
      if (i < 1) continue;
      const key = s.slice(0, i).trim();
      let val = s.slice(i + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      out[key] = val;
    }
  } catch {
    /* .env отсутствует — используются значения по умолчанию */
  }
  return out;
}

function toBool(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  return !/^(false|0|no|off)$/i.test(String(value).trim());
}

const ENV = loadEnv(path.join(ROOT, '.env'));
const PORT = Number(process.env.PORT || ENV.PORT || 3000);
const BASE_URL = process.env.TRAINING_BASE_URL || ENV.TRAINING_BASE_URL || 'https://api.redmadrouter.ru/v1';
const MODEL = process.env.TRAINING_MODEL || ENV.TRAINING_MODEL || 'deepseek-v4.1-flash';
const API_KEY = process.env.TRAINING_API_KEY || ENV.TRAINING_API_KEY || '';
// По умолчанию реальный вызов включён; LAB_STUB=true принудительно оставляет деморежим.
const FORCE_STUB = toBool(process.env.LAB_STUB !== undefined ? process.env.LAB_STUB : ENV.LAB_STUB, false);
const TIMEOUT_MS = Number(process.env.LAB_TIMEOUT_MS || ENV.LAB_TIMEOUT_MS || 30000);

// Конфигурация вызова модели. Тесты могут подставить свой baseUrl/fetch:
// реальный ключ при этом не нужен.
function makeConfig(options = {}) {
  const apiKey = options.apiKey !== undefined ? String(options.apiKey) : API_KEY;
  const forceStub = options.stub !== undefined ? Boolean(options.stub) : FORCE_STUB;
  return {
    baseUrl: String(options.baseUrl || BASE_URL).replace(/\/+$/, ''),
    model: String(options.model || MODEL),
    apiKey,
    stub: forceStub || !apiKey,
    stubForced: forceStub,
    timeoutMs: Number(options.timeoutMs || TIMEOUT_MS),
    fetchImpl: options.fetchImpl || ((...args) => globalThis.fetch(...args)),
  };
}

function stubNote(cfg) {
  if (cfg.stubForced) return 'Деморежим включён принудительно (LAB_STUB=true)';
  if (!cfg.apiKey) return 'Ключ API не задан в .env — работает деморежим';
  return 'Деморежим: реальный вызов модели сейчас недоступен';
}

// --- вспомогательные функции ----------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

function sendJson(res, code, data) {
  res.writeHead(code, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data, null, 2));
}

function sendFile(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) {
      sendJson(res, 404, { ok: false, error: 'Файл не найден: ' + path.basename(file) });
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(buf);
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('Тело запроса больше ' + MAX_BODY + ' байт'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error('Тело запроса не является корректным JSON'));
      }
    });
    req.on('error', reject);
  });
}

// Защита от выхода за пределы каталога. Разрешены относительные подпути
// (чтобы преподаватель мог раскладывать материалы по подпапкам лабораторных),
// но запрещены абсолютные пути и переходы «..».
function safeJoin(baseDir, name) {
  const base = path.resolve(baseDir);
  const rel = String(name == null ? '' : name).replace(/\\/g, '/');
  if (!rel || rel.startsWith('/') || rel.includes('..')) throw new Error('Недопустимое имя файла');
  const abs = path.resolve(base, rel);
  if (abs !== base && !abs.startsWith(base + path.sep)) throw new Error('Недопустимое имя файла');
  return abs;
}

// Каталоги, которые не индексируются как учебные материалы (первоисточники PDF и пояснения к ним).
const EXCLUDED_MD_DIRS = [path.join(ROOT, 'theory', 'sources')];

// Рекурсивно находит все .md внутри каталога. Заголовок берётся из первого «# …».
function listMarkdown(dir, base) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (EXCLUDED_MD_DIRS.some((ex) => full === ex)) continue;
    if (entry.isDirectory()) {
      out.push(...listMarkdown(full, base));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      out.push(path.relative(base, full).replace(/\\/g, '/'));
    }
  }
  return out.sort();
}

function firstHeading(text, fallback) {
  const m = String(text).match(/^\s*#\s+(.+)$/m);
  return m ? m[1].trim() : fallback;
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return (
    d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds())
  );
}
// --- содержание: списки и чтение открытых материалов ----------------------
function listKind(kind) {
  const dir = OPEN_KINDS[kind];
  if (!dir) throw new Error('Неизвестный раздел: ' + kind);
  if (!fs.existsSync(dir)) return [];
  return listMarkdown(dir, dir).map((f) => {
    const text = fs.readFileSync(safeJoin(dir, f), 'utf8');
    return { kind, file: f, title: firstHeading(text, f.replace(/\.md$/i, '')) };
  });
}

function readKind(kind, file) {
  const dir = OPEN_KINDS[kind];
  if (!dir) throw new Error('Неизвестный раздел: ' + kind);
  const rel = String(file || '').replace(/\\/g, '/');
  const text = fs.readFileSync(safeJoin(dir, rel), 'utf8');
  return { kind, file: rel, title: firstHeading(text, rel), text };
}

// --- учебник и подготовленные фрагменты -----------------------------------
const BOOK_DIR = path.join(ROOT, 'theory', 'sources');
const FRAGMENTS_FILE = path.join(BOOK_DIR, 'fragments.json');
const BOOK_TITLE = 'Устройства СВЧ и антенны. Проектирование фазированных антенных решеток';
const ASSIGNED_READING_DEFAULT = 'Страницы и разделы уточнит преподаватель';

function findBookPdf() {
  try {
    const f = fs.readdirSync(BOOK_DIR).find((x) => x.toLowerCase().endsWith('.pdf'));
    return f ? path.join(BOOK_DIR, f) : null;
  } catch {
    return null;
  }
}

function readFragments() {
  try {
    const data = JSON.parse(fs.readFileSync(FRAGMENTS_FILE, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

// Назначенное преподавателем чтение берётся из раздела «Что прочитать» файла задания.
function readAssignedReading() {
  try {
    const text = fs.readFileSync(path.join(ROOT, 'assignments', 'assignment-1.md'), 'utf8');
    const m = text.match(/##\s*Что прочитать\s*([\s\S]*?)(?=\n##\s|$)/i);
    if (!m) return ASSIGNED_READING_DEFAULT;
    const body = m[1].trim();
    const line = body.match(/\*\*Обязательное чтение[^:]*:\*\*\s*(.+)/i);
    return line && line[1].trim() ? line[1].trim() : body || ASSIGNED_READING_DEFAULT;
  } catch {
    return ASSIGNED_READING_DEFAULT;
  }
}

function normalizeText(s) {
  return String(s || '').toLowerCase().replace(/ё/g, 'е');
}

// Простой честный поиск ТОЛЬКО по подготовленным фрагментам (без повторного OCR).
function searchFragments(query) {
  const q = normalizeText(query).trim();
  const results = [];
  if (q.length >= 3) {
    const tokens = q.split(/[^a-zа-я0-9]+/i).filter((t) => t.length >= 5).map((t) => t.slice(0, 5));
    for (const f of readFragments()) {
      const hay = normalizeText(f.topic + ' ' + f.section + ' ' + f.quote + ' ' + (f.note || ''));
      const hit = hay.includes(q) || tokens.some((t) => hay.includes(t));
      if (!hit) continue;
      results.push({
        id: f.id,
        page: f.page,
        section: f.section || null,
        topic: f.topic,
        snippet: String(f.quote).slice(0, 260),
        note: f.note || '',
        image: f.image || null,
      });
    }
  }
  return {
    query: String(query || ''),
    count: results.length,
    results,
    message: results.length ? null : 'В подготовленных фрагментах тема не найдена',
    scope: 'Поиск по подготовленным фрагментам учебника (обработанные страницы), не по всей книге',
    pageNumberHint: 'Указан номер страницы файла PDF.',
    suggestion: 'Откройте учебник и посмотрите оглавление; полный текстовый поиск по скану без текстового слоя недоступен.',
  };
}

function bookInfo() {
  const pdf = findBookPdf();
  return {
    title: BOOK_TITLE,
    cover: '/book/page-001.png',
    coverAlt: 'Титульный лист учебника (стр. 1 файла PDF)',
    pdfUrl: pdf ? '/api/book' : null,
    assigned: readAssignedReading(),
    fragments: readFragments().map((f) => ({
      id: f.id,
      page: f.page,
      section: f.section || null,
      topic: f.topic,
      image: f.image || null,
    })),
    fragmentsNote: 'Материалы для пояснения — страницы, найденные агентом при обработке скана; это не назначенное преподавателем обязательное чтение.',
    pageNumberHint: 'Номера страниц указаны по файлу PDF.',
  };
}

// --- база знаний преподавателя --------------------------------------------
// Читаются только утверждённые материалы. methodology/ сюда не входит никогда.
function listTeacherKnowledge() {
  const items = [];
  for (const { kind, dir } of TEACHER_KB_DIRS) {
    if (!fs.existsSync(dir)) continue;
    for (const file of listMarkdown(dir, dir)) {
      const text = fs.readFileSync(safeJoin(dir, file), 'utf8');
      const title = firstHeading(text, file);
      items.push({
        id: kind + '/' + file,
        kind,
        file,
        title,
        source: kind + '/' + file + ' — «' + title + '»',
        text,
      });
    }
  }
  return items;
}

const STOP_WORDS = new Set([
  'этот', 'эта', 'это', 'эти', 'какой', 'какие', 'как', 'что', 'чем', 'для', 'при', 'или', 'если',
  'есть', 'быть', 'мне', 'меня', 'можно', 'нужно', 'почему', 'когда', 'где', 'все', 'всё', 'его',
  'она', 'они', 'так', 'там', 'тут', 'про', 'над', 'под', 'без', 'уже', 'ещё', 'еще', 'только',
  'очень', 'надо', 'дай', 'дайте', 'скажи', 'скажите', 'объясни', 'объясните', 'помоги',
  'помогите', 'покажи', 'покажите', 'такой', 'такая', 'такое', 'свой', 'свои', 'ваш', 'ваши',
]);

// Грубые основы слов: для русского языка достаточно первых пяти букв.
function stems(text) {
  const out = new Set();
  for (const raw of String(text).toLowerCase().split(/[^a-zа-яё0-9²]+/i)) {
    const w = raw.replace(/[^a-zа-яё0-9²]/gi, '');
    if (w.length < 3 || STOP_WORDS.has(w)) continue;
    out.add(w.length > 5 ? w.slice(0, 5) : w);
  }
  return out;
}

function scoreMaterial(item, questionStems) {
  const titleStems = stems(item.title);
  const text = item.text.toLowerCase();
  let score = 0;
  for (const stem of questionStems) {
    if (titleStems.has(stem)) score += 3;
    let idx = text.indexOf(stem);
    let hits = 0;
    while (idx !== -1 && hits < 8) {
      hits += 1;
      idx = text.indexOf(stem, idx + stem.length);
    }
    score += hits;
  }
  return score;
}

// Простой отбор: взвешенное совпадение по словам вопроса плюс подсказка по режиму.
function selectTeacherKnowledge(question, mode) {
  const all = listTeacherKnowledge();
  const hints = {
    theory: 'теория формула определение диаграмма интерполяция ошибка',
    task: 'задание шаг пропуск данные',
    help: 'метод интерполяция пропуск формула',
    review: 'обоснование ошибка эталон расчёт',
    free: '',
  };
  const qStems = stems(String(question) + ' ' + (hints[mode] || ''));
  const scored = all
    .map((item) => {
      let score = scoreMaterial(item, qStems);
      if (mode === 'task' && item.kind === 'assignments') score += 6;
      if (mode !== 'task' && item.kind === 'theory') score += 3;
      if (mode === 'task' && item.kind === 'theory') score -= 1;
      return { item, score };
    })
    .sort((a, b) => b.score - a.score);

  const picked = [];
  let chars = 0;
  for (const { item, score } of scored) {
    if (picked.length >= KB_LIMIT) break;
    if (score <= 0 && picked.length >= 1) break;
    const room = KB_MAX_CHARS - chars;
    if (room < 600) break;
    const text = item.text.length > room ? item.text.slice(0, room) + '\n… (материал сокращён)' : item.text;
    picked.push({ ...item, text });
    chars += text.length;
  }
  if (!picked.length && all.length) {
    const text = all[0].text.slice(0, KB_MAX_CHARS);
    picked.push({ ...all[0], text });
  }
  return { selected: picked, all };
}

function studentKnowledgeForPrompt() {
  return readKnowledge()
    .filter((k) => k && k.source && k.text)
    .slice(-6)
    .map(
      (k) =>
        '- «' + String(k.title || 'без названия').slice(0, 120) + '»: ' +
        String(k.text).replace(/\s+/g, ' ').slice(0, 400) +
        ' (источник: ' + String(k.source).slice(0, 200) + '; добавил: ' + String(k.addedBy || 'студент') +
        '; статус: не проверено преподавателем)'
    );
}

function normalizeHistory(history, question) {
  if (!Array.isArray(history)) return [];
  const out = history
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
    .map((m) => ({
      role: m.role,
      content: String(m.content != null ? m.content : m.text != null ? m.text : '').trim().slice(0, 2000),
    }))
    .filter((m) => m.content);
  const last = out[out.length - 1];
  if (last && last.role === 'user' && last.content === question) out.pop();
  return out.slice(-HISTORY_LIMIT);
}

// --- знания студента: обязателен источник, достоверность не предполагается -
function readKnowledge() {
  try {
    const data = JSON.parse(fs.readFileSync(KNOWLEDGE_FILE, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function writeKnowledge(items) {
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  fs.writeFileSync(KNOWLEDGE_FILE, JSON.stringify(items, null, 2), 'utf8');
}

function addKnowledge(body) {
  const title = String(body.title || '').trim();
  const text = String(body.text || '').trim();
  const source = String(body.source || '').trim();
  if (!title || !text || !source) {
    throw new Error('Нужны название, текст и источник: без источника сведение не сохраняется');
  }
  const item = {
    id: 'kb-' + stamp() + '-' + Math.random().toString(16).slice(2, 6),
    title,
    text,
    source,
    addedBy: String(body.addedBy || '').trim() || 'студент',
    verified: false,
    status: 'не проверено преподавателем',
    addedAt: new Date().toISOString(),
  };
  const items = readKnowledge();
  items.push(item);
  writeKnowledge(items);
  return item;
}

// --- результаты студентов -------------------------------------------------
function saveResult(body) {
  const student = String(body.student || '').trim();
  if (!student) throw new Error('Укажите фамилию и имя: результат сохраняется под студентом');
  const record = {
    savedAt: new Date().toISOString(),
    student,
    group: String(body.group || '').trim(),
    section: String(body.section || 'общее').trim(),
    payload: body.payload && typeof body.payload === 'object' ? body.payload : {},
  };
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const file = 'res-' + stamp() + '-' + Math.random().toString(16).slice(2, 6) + '.json';
  fs.writeFileSync(path.join(RESULTS_DIR, file), JSON.stringify(record, null, 2), 'utf8');
  return { file, savedAt: record.savedAt, student: record.student, group: record.group, section: record.section };
}

function listResults() {
  try {
    return fs
      .readdirSync(RESULTS_DIR)
      .filter((f) => f.startsWith('res-') && f.endsWith('.json'))
      .sort()
      .reverse()
      .map((f) => {
        try {
          const d = JSON.parse(fs.readFileSync(path.join(RESULTS_DIR, f), 'utf8'));
          return { file: f, savedAt: d.savedAt, student: d.student, group: d.group, section: d.section };
        } catch {
          return { file: f, savedAt: null, student: null, group: null, section: null };
        }
      });
  } catch {
    return [];
  }
}

// --- учебная лабораторная: линейная интерполяция и оценка ошибки ----------
const DEFAULT_LAB_CSV = path.join(ROOT, 'assignments', 'input.csv');
const DEFAULT_EPSILON = 0.05;

function readDefaultLabCsv() {
  try {
    return fs.readFileSync(DEFAULT_LAB_CSV, 'utf8');
  } catch {
    return null;
  }
}

function normalizeNumber(value) {
  const s = String(value == null ? '' : value).trim().replace(/\s+/g, '').replace(',', '.');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function isGapMark(value) {
  const s = String(value == null ? '' : value).trim().toLowerCase();
  return s === '' || s === '—' || s === '-' || s === '?' || s === 'nan' || s === 'n/a' || s === 'пропуск' || s === 'нет';
}

// Разбор CSV с сечением ДН. Разделитель — ';' или ','; десятичная запятая допускается.
function parseLabCsv(text) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  if (lines.length < 3) throw new Error('Файл пуст или содержит мало строк: нужны шапка и строки данных');
  const delimiter = lines[0].includes(';') ? ';' : ',';
  const header = lines[0].split(delimiter).map((h) => h.trim().toLowerCase());
  const ai = header.indexOf('angle_deg');
  const pi = header.indexOf('power');
  if (ai === -1 || pi === -1) throw new Error('Чужая шапка таблицы: нужны столбцы angle_deg и power');

  const rows = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cells = lines[i].split(delimiter).map((c) => c.trim());
    const angle = normalizeNumber(cells[ai]);
    if (angle === null) throw new Error('Строка ' + (i + 1) + ': угол не является числом');
    const rawPower = cells[pi];
    const gap = isGapMark(rawPower);
    const power = gap ? null : normalizeNumber(rawPower);
    if (!gap && power === null) throw new Error('Строка ' + (i + 1) + ': значение мощности не число и не пропуск');
    if (!gap && (power < 0 || power > 1)) throw new Error('Строка ' + (i + 1) + ': мощность вне диапазона [0; 1]');
    rows.push({ angle, power, gap, line: i + 1 });
  }

  const seen = new Set();
  for (const r of rows) {
    if (seen.has(r.angle)) throw new Error('Повторяющийся угол: ' + r.angle + '°');
    seen.add(r.angle);
  }
  rows.sort((a, b) => a.angle - b.angle);
  const knownCount = rows.filter((r) => !r.gap).length;
  if (knownCount < 2) throw new Error('Недостаточно известных точек: для интерполяции нужны минимум две');
  return rows;
}

// Математическое ядро: восстановление пропусков линейной интерполяцией.
function restoreProfile(csvText) {
  const rows = parseLabCsv(csvText);
  const reference = (angle) => Math.cos((angle * Math.PI) / 180) ** 2;
  const points = [];
  const restored = [];
  const warnings = [];

  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (!r.gap) {
      points.push({ angle: r.angle, power: r.power, status: 'known', reference: reference(r.angle) });
      continue;
    }
    const left = i > 0 && !rows[i - 1].gap ? rows[i - 1] : null;
    const right = i < rows.length - 1 && !rows[i + 1].gap ? rows[i + 1] : null;
    if (!left || !right) {
      throw new Error(
        'Пропуск при ' + r.angle + '° находится на краю диапазона и линейной интерполяцией не восстанавливается'
      );
    }
    if (left.angle === right.angle) throw new Error('Две известные точки совпадают по углу у пропуска ' + r.angle + '°');
    const value = left.power + ((right.power - left.power) * (r.angle - left.angle)) / (right.angle - left.angle);
    const ref = reference(r.angle);
    const absError = Math.abs(value - ref);
    points.push({ angle: r.angle, power: value, status: 'restored', reference: ref, absError, between: [left.angle, right.angle] });
    restored.push({ angle: r.angle, value, reference: ref, absError, between: [left.angle, right.angle] });
    if (absError > DEFAULT_EPSILON) {
      warnings.push(
        'При ' + r.angle + '° расхождение с эталоном ' + absError.toFixed(3) +
          ' превышает примерный порог ' + DEFAULT_EPSILON + ' (это пример условия точности, не утверждённое преподавателем требование)'
      );
    }
  }

  const maxError = restored.reduce((m, p) => Math.max(m, p.absError), 0);
  return {
    points,
    known: points.filter((p) => p.status === 'known').map((p) => ({ angle: p.angle, power: p.power })),
    restored,
    gaps: restored.map((p) => p.angle),
    maxError,
    epsilon: DEFAULT_EPSILON,
    epsilonIsExample: true,
    epsilonNote: 'Порог ' + DEFAULT_EPSILON + ' — пример условия точности для демонстрации, а не утверждённое преподавателем требование.',
    method: 'linear',
    referenceModel: 'cos²θ',
    warnings,
  };
}

// Независимое сравнение ручного ответа студента с расчётом приложения.
// Ручной ответ влияет только на сравнение и НЕ меняет результат `restoreProfile`.
function compareManual(result, manual) {
  const m = manual && typeof manual === 'object' ? manual : {};
  const a1 = normalizeNumber(m.a1);
  const a2 = normalizeNumber(m.a2);
  const v1 = normalizeNumber(m.v1);
  const v2 = normalizeNumber(m.v2);
  const gaps = result.restored;
  const entries = [
    { studentAngle: a1, studentValue: v1, index: 0 },
    { studentAngle: a2, studentValue: v2, index: 1 },
  ];
  const pairs = [];
  for (const e of entries) {
    if (e.studentValue === null && e.studentAngle === null) continue;
    let appPoint = null;
    if (e.studentAngle !== null) appPoint = gaps.find((g) => g.angle === e.studentAngle) || null;
    if (!appPoint) appPoint = gaps[e.index] || null;
    if (!appPoint) continue;
    const diff = e.studentValue === null ? null : Math.abs(e.studentValue - appPoint.value);
    pairs.push({
      angle: appPoint.angle,
      studentValue: e.studentValue,
      appValue: appPoint.value,
      diff,
      matches: diff !== null && diff <= 0.005,
    });
  }
  const filled = pairs.filter((p) => p.diff !== null);
  return {
    provided: filled.length > 0,
    pairs,
    allCorrect: filled.length > 0 ? filled.every((p) => p.matches) : null,
    note: filled.length ? null : 'Свои значения не введены: сравнение с расчётом приложения не выполнялось.',
  };
}

// Предельно простой SVG-график для скачиваемого отчёта (те же вычисленные данные).
function reportGraphSvg(result) {
  const W = 600;
  const H = 260;
  const pad = 34;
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
  const point = (p, color, r) =>
    '<circle cx="' + x(p.angle).toFixed(1) + '" cy="' + y(p.power).toFixed(1) + '" r="' + r + '" fill="' + color + '"/>';
  const known = result.points.filter((p) => p.status === 'known').map((p) => point(p, '#1c6dd0', 3)).join('');
  const rest = result.points.filter((p) => p.status === 'restored').map((p) => point(p, '#d0341c', 4)).join('');
  return (
    '<svg viewBox="0 0 ' + W + ' ' + H + '" width="600" height="260" style="border:1px solid #ccc;background:#fff">' +
    '<line x1="' + pad + '" y1="' + (H - pad) + '" x2="' + (W - pad) + '" y2="' + (H - pad) + '" stroke="#999"/>' +
    '<line x1="' + pad + '" y1="' + pad + '" x2="' + pad + '" y2="' + (H - pad) + '" stroke="#999"/>' +
    '<path d="' + ref + '" fill="none" stroke="#1c9d3a" stroke-width="2"/>' + known + rest +
    '<text x="' + (W - pad) + '" y="' + (H - pad + 22) + '" font-size="11" text-anchor="end">угол θ, °</text>' +
    '<text x="4" y="' + pad + '" font-size="11">P</text>' +
    '</svg>'
  );
}

function escHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// Скачиваемый отчёт строится из ТОГО ЖЕ объекта результата, что таблица и график.
function buildReportHtml(result, manual, student, group) {
  const comp = compareManual(result, manual);
  const rows = result.points
    .map((p) => {
      const status = p.status === 'known' ? 'известно' : 'восстановлено';
      const err = p.absError != null ? p.absError.toFixed(3).replace('.', ',') : '—';
      const ref = p.reference != null ? p.reference.toFixed(3).replace('.', ',') : '';
      return '<tr><td>' + p.angle + '</td><td>' + String(p.power).replace('.', ',') + '</td><td>' + status +
        '</td><td>' + ref + '</td><td>' + err + '</td></tr>';
    })
    .join('');
  const pairs = comp.pairs.length
    ? comp.pairs
        .map((p) => '<tr><td>' + p.angle + '</td><td>' + (p.studentValue == null ? '—' : String(p.studentValue).replace('.', ',')) +
          '</td><td>' + String(p.appValue).replace('.', ',') + '</td><td>' +
          (p.diff == null ? '—' : String(p.diff.toFixed(3)).replace('.', ',')) +
          '</td><td>' + (p.matches ? 'совпадает' : 'расходится') + '</td></tr>')
        .join('')
    : '<tr><td colspan="5">Свои значения не введены.</td></tr>';
  const correctness = comp.allCorrect === null
    ? 'Свои значения не введены — сравнить нечего.'
    : comp.allCorrect
      ? 'Ваш ручной расчёт совпадает с расчётом приложения: интерполяция выполнена верно.'
      : 'Ваш ручной расчёт расходится с расчётом приложения: проверьте подстановку значений в формулу интерполяции.';
  const accuracy =
    'Восстановленные значения отличаются от эталонной кривой cos²θ на ' +
    String(result.maxError.toFixed(3)).replace('.', ',') +
    ' в точках ±30°. Это ограничение самого метода (замена гладкой кривой отрезком), а не ошибка расчёта. ' +
    result.epsilonNote;
  const time = new Date().toISOString();
  return '<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Отчёт по лабораторной</title>' +
    '<style>body{font:14px/1.5 "Segoe UI",Arial,sans-serif;color:#1c2430;margin:24px;max-width:900px}' +
    'h1{font-size:20px}table{border-collapse:collapse;margin:8px 0 16px}th,td{border:1px solid #ccd;padding:5px 8px;text-align:left}' +
    '.box{border:1px solid #ccd;border-radius:8px;padding:10px;margin:8px 0}.warn{background:#fdf3e2}.ok{background:#e9f6ef}</style></head><body>' +
    '<h1>Отчёт: восстановление сечения ДН</h1>' +
    '<p><b>Студент:</b> ' + escHtml(student || '(не указан)') + ' · <b>Группа:</b> ' + escHtml(group || '(не указана)') +
    ' · <b>Дата:</b> ' + escHtml(time) + '</p>' +
    '<h2>Данные и расчёт приложения (линейная интерполяция)</h2>' +
    '<table><tr><th>Угол, °</th><th>P</th><th>Статус</th><th>Эталон cos²θ</th><th>|Δ|</th></tr>' + rows + '</table>' +
    reportGraphSvg(result) +
    '<h2>1. Правильно ли выполнен расчёт студента</h2>' +
    '<div class="box ' + (comp.allCorrect ? 'ok' : 'warn') + '">' + escHtml(correctness) +
    (comp.note ? ' ' + escHtml(comp.note) : '') + '</div>' +
    '<table><tr><th>Угол, °</th><th>Ваше значение</th><th>Расчёт приложения</th><th>Расхождение</th><th>Итог</th></tr>' + pairs + '</table>' +
    '<h2>2. Насколько восстановление точно относительно эталона</h2>' +
    '<div class="box warn">' + escHtml(accuracy) + '</div>' +
    '<h2>Обоснование студента</h2><p>' + escHtml((manual && manual.justification) || '(не указано)') + '</p>' +
    '<p style="color:#667">Эталонные (контрольные) значения преподавателя в отчёт не включаются. Отчёт построен из тех же вычисленных данных, что таблица и график в приложении.</p>' +
    '</body></html>';
}

// Есть ли у студента зафиксированный собственный расчёт (порядок действий).
function hasManualCalculation(student) {
  const name = String(student || '').trim();
  if (!name) return false;
  try {
    for (const f of fs.readdirSync(RESULTS_DIR)) {
      if (!f.startsWith('res-') || !f.endsWith('.json')) continue;
      try {
        const d = JSON.parse(fs.readFileSync(path.join(RESULTS_DIR, f), 'utf8'));
        if (d.student === name && d.section === 'ручной расчёт') return true;
      } catch {
        /* пропускаем повреждённую запись */
      }
    }
  } catch {
    return false;
  }
  return false;
}

// --- журнал событий работы (загрузка, ручной расчёт, открытие расчёта …) ---
const JOURNAL_FILE = path.join(RESULTS_DIR, 'journal.jsonl');

function appendJournal(body) {
  const entry = {
    at: new Date().toISOString(),
    student: String(body.student || '').trim(),
    group: String(body.group || '').trim(),
    event: String(body.event || 'event').trim(),
    details: body.details && typeof body.details === 'object' ? body.details : {},
  };
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  fs.appendFileSync(JOURNAL_FILE, JSON.stringify(entry) + '\n', 'utf8');
  return entry;
}

function readJournal(student) {
  const name = String(student || '').trim();
  try {
    return fs
      .readFileSync(JOURNAL_FILE, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => {
        try { return JSON.parse(l); } catch { return null; }
      })
      .filter((e) => e && (!name || e.student === name));
  } catch {
    return [];
  }
}

function journalCsv(student) {
  const rows = [['at', 'student', 'group', 'event', 'details']];
  for (const e of readJournal(student)) {
    rows.push([e.at, e.student, e.group, e.event, JSON.stringify(e.details || {})]);
  }
  return rows.map((r) => r.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(';')).join('\n');
}

// --- диалог: реальный вызов модели и автоматический деморежим -------------
const STUB_ANSWERS = {
  theory:
    'Деморежим: реальный вызов модели сейчас недоступен, отвечает встроенная подсказка.\n' +
    'Объяснение нового понятия строится в таком порядке: простое определение, формула, наглядная иллюстрация, ' +
    'проверенная ссылка на источник и отдельный численный пример — на числах, которые не совпадают с вашими данными.\n' +
    'Откройте раздел «Теория»: начните с материалов «Диаграмма направленности антенны» и «Линейная интерполяция».',
  task:
    'Деморежим: реальный вызов модели сейчас недоступен, отвечает встроенная подсказка.\n' +
    'Шаги задания открыты в разделе «Задание» и в ASSIGNMENT.md. Контрольные (эталонные) значения закрыты: ' +
    'до вашего самостоятельного решения они не выдаются ни интерфейсом, ни лаборантом.',
  help:
    'Деморежим: реальный вызов модели сейчас недоступен, отвечает встроенная подсказка.\n' +
    'Подсказка даётся наводящим вопросом, без подстановки чисел за вас. Сформулируйте, где именно застряли: ' +
    'что известно, что нужно найти и какой шаг метода непонятен.',
  review:
    'Деморежим: реальный вызов модели сейчас недоступен, отвечает встроенная подсказка.\n' +
    'План разбора: что подтверждено в вашем тексте, какого элемента обоснования не хватает, один наводящий вопрос. ' +
    'Итоговое число и оценка не сообщаются.',
  free:
    'Деморежим: реальный вызов модели сейчас недоступен, отвечает встроенная подсказка.\n' +
    'Выберите режим «Теория», «Задание», «Помощь в решении» или «Проверка» — там подсказка будет точнее.',
};

const MODE_RULES = {
  theory:
    'Режим «Теория». Объясняй новое понятие строго по формату AGENT.md: простое определение, формула с пояснением ' +
    'обозначений и единиц, наглядная иллюстрация, проверенная ссылка из переданных материалов и отдельный численный ' +
    'пример на числах, которые не совпадают с исходными данными задания.',
  task:
    'Режим «Задание». Назови следующий шаг, что он должен дать и что считается результатом шага. Не подставляй числа ' +
    'и не раскрывай значения пропусков.',
  help:
    'Режим «Помощь в решении». Разбирай метод и задавай наводящие вопросы, ищи ошибку в логике. Числа пропусков ' +
    'не сообщай и не подставляй их за студента.',
  review:
    'Режим «Проверка обоснования». Скажи, что подтверждено, какого элемента обоснования не хватает, и задай один ' +
    'наводящий вопрос. Без оценки и без готового текста обоснования.',
  free:
    'Режим «Свободный вопрос». Отвечай коротко и только в рамках кейса; при выходе за тему вежливо верни к кейсу.',
};

function readAgentInstructions() {
  try {
    return fs.readFileSync(AGENT_FILE, 'utf8').trim();
  } catch {
    return 'Ты — ИИ-лаборант по кейсу восстановления диаграммы направленности антенны по неполным данным.';
  }
}

// Системная инструкция: AGENT.md + режим + утверждённые материалы + правила.
// Закрытые материалы methodology/ сюда не попадают.
function buildSystemPrompt(question, mode, options = {}) {
  const kb = selectTeacherKnowledge(question, mode);
  const kbText = kb.selected.length
    ? kb.selected.map((i) => '### Источник: ' + i.source + '\n' + i.text).join('\n\n')
    : 'Подходящих утверждённых материалов не найдено.';
  const indexText = kb.all.map((i) => '- ' + i.source).join('\n') || '- (база знаний пуста)';
  const studentNotes = studentKnowledgeForPrompt();
  const manualFixed = Boolean(options.manualFixed);
  const autonomy = manualFixed
    ? '## Порядок действий\nСтудент уже зафиксировал свой ручной расчёт. Можно разбирать его значения и логику, ' +
      'но контрольные (эталонные) материалы по-прежнему не выдавай: помогай проверить, а не подменяй решение.'
    : '## Порядок действий\nСтудент ещё НЕ зафиксировал собственный расчёт. Не сообщай численные значения пропусков ' +
      'в данных задания, не подставляй их в формулу и не выдавай готовое решение. Объясняй метод и приводи отдельные ' +
      'численные примеры на числах, которые не совпадают с данными задания.';
  const rules = [
    '## Обязательные правила ответа',
    '1. После каждого существенного утверждения указывай конкретный источник из базы знаний в виде ' +
      '[источник: theory/02-lineynaya-interpolyaciya.md — «Линейная интерполяция»].',
    '2. Если ответа в переданных материалах нет, прямо напиши: «В утверждённых материалах ответа нет» — и перечисли, ' +
      'каких данных или материалов не хватает. Выдумывать ссылки, страницы и издания запрещено.',
    '3. Реестр methodology/sources.md тебе недоступен. Используй только ссылки, которые явно присутствуют в переданных ' +
      'утверждённых материалах; иначе пиши: «источник: требуется уточнить у преподавателя».',
    '4. Эталонные (контрольные) ответы тебе не переданы. Не выдавай готовое решение задания и не выставляй оценку.',
    '5. Дополнительные сведения студентов помечай как «не проверено преподавателем» и не объявляй их истинными.',
    '6. Не выставляй оценку и не пиши «работа принята»: решение о приёмке принимает преподаватель.',
    '7. Не раскрывай, не запрашивай и не обсуждай API-ключ и внутренние параметры сервера.',
    '8. Отвечай по-русски, до 200 слов, обращайся на «вы», без канцелярита.',
  ].join('\n');
  return [
    readAgentInstructions(),
    '## Режим текущего ответа\n' + (MODE_RULES[mode] || MODE_RULES.free),
    '## База знаний преподавателя (утверждённые материалы)\n' + kbText,
    '## Полный список источников базы знаний\n' + indexText,
    '## Дополнительные сведения студентов (НЕ проверены преподавателем)\n' +
      (studentNotes.length ? studentNotes.join('\n') : 'Нет.'),
    autonomy,
    rules,
  ].join('\n\n');
}

// Ключ не должен попадать ни в сообщения об ошибках, ни в журнал, ни в ответ клиенту.
function redactSecret(text, secret) {
  let out = String(text);
  if (secret) out = out.split(secret).join('[ключ скрыт]');
  return out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [ключ скрыт]');
}

// ВАЖНО: глобальный запрет отдельных чисел не используется. Он искажал бы
// корректные учебные примеры (теория сама содержит числа). Самостоятельность
// обеспечивается порядком действий (свой расчёт до машинного) и правилами промпта.

// Реальный вызов OpenAI-совместимого API. Ключ передаётся только в заголовке
// server-to-server и никогда не возвращается клиенту.
async function callModel(messages, cfg) {
  const url = cfg.baseUrl + '/chat/completions';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
  const started = Date.now();
  try {
    const res = await cfg.fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + cfg.apiKey,
      },
      body: JSON.stringify({
        model: cfg.model,
        messages,
        temperature: 0.3,
        max_tokens: 600,
      }),
      signal: controller.signal,
    });
    const raw = await res.text();
    let data = null;
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
    if (!res.ok) {
      const detail =
        data && data.error && data.error.message ? data.error.message : raw.slice(0, 300) || 'ошибка API';
      throw new Error('HTTP ' + res.status + ': ' + detail);
    }
    let answer = data && data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : '';
    if (Array.isArray(answer)) answer = answer.map((p) => (p && p.text) || '').join('');
    const finish = data && data.choices && data.choices[0] ? data.choices[0].finish_reason : null;
    if (finish === 'length') throw new Error('Ответ модели оборван по лимиту длины (finish_reason=length)');
    if (!answer || !String(answer).trim()) throw new Error('Модель вернула пустой ответ');
    return {
      answer: String(answer).trim(),
      model: (data && data.model) || cfg.model,
      usage: (data && data.usage) || null,
      elapsedMs: Date.now() - started,
    };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('Превышено время ожидания ответа модели (' + cfg.timeoutMs + ' мс)');
    }
    throw new Error(redactSecret((err && err.message) || String(err), cfg.apiKey));
  } finally {
    clearTimeout(timer);
  }
}

// Проверка ссылок в ответе: каждая указанная [источник: …] должна существовать в /api/kb.
function validateCitedSources(answer, all) {
  const ids = new Set(all.map((i) => i.id));
  const cited = [];
  for (const m of String(answer || '').matchAll(/\[источник:\s*([^\s—\]]+)/g)) cited.push(m[1].trim());
  const unique = [...new Set(cited)];
  const unknown = unique.filter((id) => !ids.has(id));
  return { cited: unique, unknown, valid: unique.length > 0 && unknown.length === 0 };
}

async function chatReply(body, cfg) {
  const mode = MODE_RULES[body.mode] ? body.mode : 'free';
  const question = String(body.question || '').trim().slice(0, MAX_QUESTION);
  if (!question) throw new Error('Пустой вопрос: сформулируйте, что нужно разобрать');

  const kb = selectTeacherKnowledge(question, mode);
  const sources = kb.selected.map((i) => ({ id: i.id, title: i.title, source: i.source }));
  const base = {
    ok: true,
    mode,
    model: cfg.model,
    apiConfigured: Boolean(cfg.apiKey),
    sources,
    knowledgeBaseCount: kb.all.length,
    studentKnowledgeCount: readKnowledge().filter((k) => k && k.source).length,
  };

  if (cfg.stub) {
    return {
      ...base,
      stub: true,
      fallback: false,
      note: stubNote(cfg),
      answer: STUB_ANSWERS[mode],
    };
  }

  const manualFixed = Boolean(body.manualFixed) || hasManualCalculation(body.student);
  const messages = [
    { role: 'system', content: buildSystemPrompt(question, mode, { manualFixed }) },
    ...normalizeHistory(body.history, question),
    { role: 'user', content: question },
  ];
  try {
    appendJournal({ student: body.student, group: body.group, event: 'chat', details: { mode, manualFixed } });
  } catch {
    /* журнал не должен мешать диалогу */
  }

  try {
    let result = null;
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        result = await callModel(messages, cfg);
        break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (!result) throw lastErr;
    const check = validateCitedSources(result.answer, kb.all);
    return {
      ...base,
      stub: false,
      fallback: false,
      manualFixed,
      citedSources: check.cited,
      unknownSources: check.unknown,
      sourcesValid: check.valid,
      model: result.model,
      answer: result.answer,
      usage: result.usage,
      elapsedMs: result.elapsedMs,
      note: 'Ответ получен от модели ' + result.model,
    };
  } catch (err) {
    // API недоступен — сохраняем работоспособность за счёт деморежима.
    const safeError = redactSecret((err && err.message) || String(err), cfg.apiKey);
    return {
      ...base,
      stub: true,
      fallback: true,
      note: 'API недоступен — автоматически включён деморежим',
      error: safeError,
      answer: STUB_ANSWERS[mode] + '\n\nДеморежим включён автоматически: ' + safeError,
    };
  }
}
// --- маршрутизация --------------------------------------------------------
function isClosed(p) {
  return CLOSED_DIRS.some((dir) => {
    const base = '/' + path.basename(dir);
    return p === base || p.startsWith(base + '/');
  });
}

async function handle(req, res, cfg) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = decodeURIComponent(url.pathname);

  // Закрытые материалы преподавателя (эталоны, методика) не отдаются даже по прямому адресу
  if (isClosed(p)) {
    sendJson(res, 404, { ok: false, error: 'Раздел закрыт: материалы преподавателя не отдаются' });
    return;
  }

  if (req.method === 'GET') {
    if (p === '/' || p === '/index.html') {
      sendFile(res, path.join(PUBLIC_DIR, 'index.html'));
      return;
    }
    if (p === '/api/status') {
      sendJson(res, 200, {
        ok: true,
        version: VERSION,
        model: cfg.model,
        baseUrl: cfg.baseUrl,
        stub: cfg.stub,
        stubForced: cfg.stubForced,
        apiConfigured: Boolean(cfg.apiKey),
        fallbackAvailable: true,
        knowledgeBaseCount: listTeacherKnowledge().length,
        note: cfg.stub
          ? 'Ключ хранится только в .env на сервере; в браузер не передаётся. ' + stubNote(cfg)
          : 'Ключ хранится только в .env на сервере; в браузер не передаётся. При недоступности API включится деморежим.',
      });
      return;
    }
    if (p === '/api/kb') {
      const items = listTeacherKnowledge().map((i) => ({
        id: i.id,
        kind: i.kind,
        file: i.file,
        title: i.title,
        source: i.source,
        chars: i.text.length,
      }));
      sendJson(res, 200, { ok: true, count: items.length, items });
      return;
    }
    if (p === '/api/book/info') {
      sendJson(res, 200, { ok: true, ...bookInfo() });
      return;
    }
    if (p === '/api/search') {
      sendJson(res, 200, { ok: true, ...searchFragments(url.searchParams.get('q') || '') });
      return;
    }
    if (p === '/api/book') {
      const pdf = findBookPdf();
      if (!pdf) {
        sendJson(res, 404, { ok: false, error: 'Файл учебника не найден' });
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'inline; filename="book.pdf"',
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(pdf).pipe(res);
      return;
    }
    if (p === '/api/content') {
      sendJson(res, 200, { ok: true, items: listKind(String(url.searchParams.get('kind') || 'theory')) });
      return;
    }
    if (p === '/api/content/read') {
      sendJson(res, 200, {
        ok: true,
        ...readKind(String(url.searchParams.get('kind') || 'theory'), url.searchParams.get('file')),
      });
      return;
    }
    if (p === '/api/lab') {
      // Без вычисления пропусков: студент должен сначала посчитать сам.
      const csv = readDefaultLabCsv();
      if (csv === null) {
        sendJson(res, 404, { ok: false, error: 'Файл задания не найден: assignments/input.csv' });
        return;
      }
      try {
        const rows = parseLabCsv(csv);
        const known = rows.filter((r) => !r.gap).map((r) => ({ angle: r.angle, power: r.power }));
        const gaps = rows.filter((r) => r.gap).map((r) => r.angle);
        sendJson(res, 200, { ok: true, csv, known, gaps, epsilon: DEFAULT_EPSILON, referenceModel: 'cos²θ' });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: String(e.message || e) });
      }
      return;
    }
    if (p === '/api/journal') {
      const student = url.searchParams.get('student') || '';
      const items = readJournal(student);
      sendJson(res, 200, { ok: true, count: items.length, items });
      return;
    }
    if (p === '/api/journal/export') {
      const student = url.searchParams.get('student') || '';
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="journal.csv"',
        'Cache-Control': 'no-store',
      });
      res.end('\uFEFF' + journalCsv(student));
      return;
    }
    if (p === '/api/knowledge') {
      const items = readKnowledge().slice().reverse();
      sendJson(res, 200, { ok: true, count: items.length, items });
      return;
    }
    if (p === '/api/results') {
      const items = listResults();
      sendJson(res, 200, { ok: true, count: items.length, items });
      return;
    }
    if (!p.startsWith('/api/')) {
      const file = safeJoin(PUBLIC_DIR, p.slice(1));
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
        sendJson(res, 404, { ok: false, error: 'Не найдено: ' + p });
        return;
      }
      sendFile(res, file);
      return;
    }
    sendJson(res, 404, { ok: false, error: 'Неизвестный запрос: ' + p });
    return;
  }

  if (req.method === 'POST') {
    const body = await readBody(req);
    if (p === '/api/chat') {
      sendJson(res, 200, await chatReply(body, cfg));
      return;
    }
    if (p === '/api/lab/restore') {
      const student = String(body.student || '').trim();
      if (!student) throw new Error('Укажите фамилию и имя: расчёт фиксируется под студентом');
      if (!hasManualCalculation(student) && !body.manualFixed) {
        throw new Error('Сначала зафиксируйте свой ручной расчёт, затем откройте расчёт приложения');
      }
      const csv = body.csv ? String(body.csv) : readDefaultLabCsv();
      if (!csv) throw new Error('Нет данных: присвойте csv или положите assignments/input.csv');
      const result = restoreProfile(csv);
      appendJournal({ student, group: body.group, event: 'calc_open', details: { gaps: result.gaps, maxError: result.maxError } });
      sendJson(res, 200, { ok: true, ...result, comparison: compareManual(result, body.manual) });
      return;
    }
    if (p === '/api/lab/report') {
      const student = String(body.student || '').trim();
      if (!student) throw new Error('Укажите фамилию и имя: отчёт готовится под студентом');
      const csv = body.csv ? String(body.csv) : readDefaultLabCsv();
      if (!csv) throw new Error('Нет данных: присвойте csv или положите assignments/input.csv');
      const result = restoreProfile(csv);
      const html = buildReportHtml(result, body.manual, student, body.group);
      appendJournal({ student, group: body.group, event: 'report_download', details: { gaps: result.gaps } });
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Disposition': 'attachment; filename="lab-report.html"',
        'Cache-Control': 'no-store',
      });
      res.end(html);
      return;
    }
    if (p === '/api/journal') {
      sendJson(res, 201, { ok: true, entry: appendJournal(body) });
      return;
    }
    if (p === '/api/knowledge') {
      sendJson(res, 201, { ok: true, item: addKnowledge(body) });
      return;
    }
    if (p === '/api/results') {
      sendJson(res, 201, { ok: true, saved: saveResult(body) });
      return;
    }
    sendJson(res, 404, { ok: false, error: 'Неизвестный запрос: ' + p });
    return;
  }

  sendJson(res, 405, { ok: false, error: 'Метод не поддерживается: ' + req.method });
}

// --- запуск ---------------------------------------------------------------
function createServer(options = {}) {
  const cfg = makeConfig(options);
  return http.createServer((req, res) => {
    Promise.resolve()
      .then(() => handle(req, res, cfg))
      .catch((err) => {
        const msg = redactSecret((err && err.message) || err, cfg.apiKey);
        const code = /Сначала зафиксируйте/.test(msg)
          ? 409
          : /Неизвестный раздел|Недопустимое имя|Нужны название|Укажите фамилию|Пустой вопрос|шапка|мощность вне|Повторяющийся угол|Недостаточно известных|краю диапазона|не является числом|не число и не пропуск|мало строк|Нет данных/.test(
              msg
            )
            ? 400
            : 500;
        sendJson(res, code, { ok: false, error: msg });
      });
  });
}

if (require.main === module) {
  const cfg = makeConfig();
  const server = createServer();
  server.listen(PORT, () => {
    console.log('Интеллектуальный лаборант — сервер (шаг 3) запущен');
    console.log('Адрес:        http://127.0.0.1:' + PORT + '/');
    console.log('Модель:       ' + cfg.model + ' (' + cfg.baseUrl + ')');
    console.log('Ключ API:     ' + (cfg.apiKey ? 'задан в .env (в браузер не передаётся)' : 'не задан — заполните .env'));
    console.log('Диалог:       ' + (cfg.stub ? 'деморежим (' + stubNote(cfg) + ')' : 'реальный вызов модели; при недоступности API — деморежим'));
  });
}

module.exports = {
  createServer,
  makeConfig,
  loadEnv,
  listKind,
  readKind,
  listTeacherKnowledge,
  selectTeacherKnowledge,
  buildSystemPrompt,
  normalizeHistory,
  callModel,
  chatReply,
  parseLabCsv,
  restoreProfile,
  compareManual,
  buildReportHtml,
  searchFragments,
  bookInfo,
  validateCitedSources,
  hasManualCalculation,
  appendJournal,
  readJournal,
  journalCsv,
  addKnowledge,
  saveResult,
  listResults,
  safeJoin,
};


