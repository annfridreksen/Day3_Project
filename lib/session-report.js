'use strict';

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function buildSessionReport(session, graph) {
  const e = escapeHtml;
  const time = (at) => at ? new Intl.DateTimeFormat('ru-RU', {
    timeZone: session.timezone, dateStyle: 'long', timeStyle: 'medium',
  }).format(new Date(at)) : '—';
  const n = (value) => typeof value === 'number' && Number.isFinite(value)
    ? Number(value.toFixed(6)).toLocaleString('ru-RU', { maximumFractionDigits: 6 }) : '—';
  const paragraph = (value, fallback = 'Не заполнено.') => '<div class="text">' + e(value || fallback) + '</div>';
  const section = (heading, text) => '<section><h2>' + e(heading) + '</h2>' + text + '</section>';
  const manual = session.manual;
  const calc = session.calculation;
  const submitted = Boolean(session.submittedAt);
  const exportedAt = new Date().toISOString();

  let content = '<header><p class="eyebrow">ИИ-лаборант · протокол сессии</p><h1>Лабораторная работа</h1>' +
    '<p class="badge">' + (submitted ? 'Передано ИИ-ассистенту' : 'Черновик · не передано ассистенту') + '</p>' +
    '<dl><dt>ФИО</dt><dd>' + e(session.studentName) + '</dd><dt>Группа</dt><dd>' + e(session.group || 'Не указана') +
    '</dd><dt>Тема</dt><dd>' + e(session.topic) + '</dd><dt>Дата прохождения</dt><dd>' + e(session.labDate) +
    '</dd><dt>Начало сессии</dt><dd>' + e(time(session.createdAt)) + '</dd><dt>Передано ассистенту</dt><dd>' +
    e(submitted ? time(session.submittedAt) : 'Ещё не передано') + '</dd><dt>Файл сформирован</dt><dd>' +
    e(time(exportedAt)) + '</dd><dt>Часовой пояс</dt><dd>' + e(session.timezone) + '</dd></dl>' +
    '<p class="note">Время начала и передачи зафиксировано сервером. Передача приложению не означает отправку преподавателю, ' +
    'выставление оценки или принятие работы преподавателем.</p></header>';

  if (session.importedFrom) {
    content += section('Восстановление из файла', '<p>Эта сессия создана из резервного JSON ' +
      e(time(session.importedFrom.importedAt)) + '. Данные из файла не являются подтверждённой сервером сдачей.</p>' +
      '<p>Дата исходной сессии, указанная в файле: ' + e(session.importedFrom.labDate || 'не указана') + '.</p>');
  }
  content += section('Постановка задачи', paragraph(session.taskStatement,
    'Восстановить пропуски в одном сечении диаграммы направленности методом линейной интерполяции. ' +
    'Сначала выполнить собственный расчёт, затем сравнить его с расчётом приложения и отдельно оценить точность восстановления.'));

  let manualHtml = '<p>Ручной расчёт ещё не зафиксирован.</p>';
  if (manual) {
    manualHtml = '<p class="note">Зафиксировано: ' + e(time(session.manualSavedAt)) + '</p>' +
      '<table><thead><tr><th>Угол, °</th><th>Значение студента</th></tr></thead><tbody>' +
      [[manual.a1, manual.v1], [manual.a2, manual.v2]].map((p) =>
        '<tr><td>' + e(p[0]) + '</td><td>' + e(p[1]) + '</td></tr>').join('') + '</tbody></table>' +
      '<h3>Обоснование студента</h3>' + paragraph(manual.justification);
  }
  content += section('1. Самостоятельный расчёт', manualHtml);

  let calculationHtml = '<p>Расчёт приложения ещё не запущен. Численные ответы в черновик не добавляются.</p>';
  if (calc) {
    const r = calc.result;
    const comparison = calc.comparison;
    const rows = r.points.map((p) => '<tr><td>' + n(p.angle) + '</td><td>' + n(p.power) + '</td><td>' +
      (p.status === 'known' ? 'Известно' : 'Восстановлено') + '</td><td>' + n(p.reference) + '</td><td>' +
      n(p.absError) + '</td></tr>').join('');
    const pairs = comparison.pairs.map((p) => '<tr><td>' + n(p.angle) + '</td><td>' + n(p.studentValue) +
      '</td><td>' + n(p.appValue) + '</td><td>' + n(p.diff) + '</td><td>' +
      e(p.error || (p.matches ? 'Совпадает' : 'Расходится')) + '</td></tr>').join('');
    const comparisonText = comparison.allCorrect === true
      ? 'Все введённые значения совпадают с расчётом приложения в пределах допуска 0,005. Это проверка вычислений по выбранному методу.'
      : 'Есть расхождения или неполные данные ручного расчёта. Сохранены именно ответы студента; приложение их не исправляло.';
    calculationHtml = '<p class="note">Выполнено: ' + e(time(calc.at)) + '. Метод: линейная интерполяция.</p>' +
      '<h3>Исходные данные</h3><pre>' + e(calc.inputCsv) + '</pre>' +
      '<table><thead><tr><th>Угол, °</th><th>Мощность P</th><th>Статус</th><th>Модель cos²θ</th><th>Абсолютная ошибка</th></tr></thead><tbody>' +
      rows + '</tbody></table><figure>' + graph(r) +
      '<figcaption>Синие точки — исходные данные, красные — восстановленные значения, зелёная линия — синтетическая модель cos²θ.</figcaption></figure>' +
      '<h3>Правильно ли выполнен расчёт студента</h3>' + paragraph(comparisonText) +
      '<table><thead><tr><th>Угол, °</th><th>Значение студента</th><th>Расчёт приложения</th><th>Расхождение</th><th>Сравнение</th></tr></thead><tbody>' +
      pairs + '</tbody></table><h3>Насколько точно восстановлена кривая</h3>' +
      '<p>Максимальная абсолютная ошибка в восстановленных точках относительно синтетической модели cos²θ: <strong>' +
      n(r.maxError) + '</strong>. Совпадение ручного расчёта с приложением само по себе не подтверждает точность метода.</p>' +
      paragraph(r.epsilonNote) + '<p class="note">Это вычисления по открытым данным задания. Закрытые материалы преподавателя не использованы.</p>';
  }
  content += section('2. Расчёт приложения и проверка', calculationHtml);
  content += section('3. Вывод студента', paragraph(session.conclusion));

  const labels = { model: 'Ответ модели', offline: 'Встроенная подсказка · деморежим', fallback: 'Встроенная подсказка после ошибки модели', imported: 'Сообщение из импортированного файла' };
  const dialog = session.dialog.map((message) => {
    const provenance = message.provenance || {};
    const sources = Array.isArray(provenance.sources) ? provenance.sources : [];
    return '<article class="message"><h3>' + (message.role === 'user' ? 'Студент' : 'ИИ-ассистент') +
      ' <small>' + e(time(message.at)) + '</small></h3>' +
      (message.role === 'assistant' ? '<p class="note">' + e(labels[provenance.kind] || 'Источник ответа не указан') +
        (provenance.model ? ' · ' + e(provenance.model) : '') + '</p>' : '') +
      paragraph(message.content) + (sources.length ? '<p class="note">Материалы контекста: ' +
        sources.map((source) => e(source.source || source.title || source.id)).join('; ') + '.</p>' : '') +
      (provenance.sourcesValid === false ? '<p class="note">Ссылки ответа не подтверждены автоматически; содержание требует проверки.</p>' : '') + '</article>';
  }).join('');
  content += section('4. Диалог с ассистентом', dialog || '<p>Сообщений пока нет.</p>');

  const materials = session.materials.map((item) => '<article class="material"><h3>' + e(item.title) + '</h3><p class="note">' +
    e(item.source) + '</p><pre>' + e(item.text) + '</pre></article>').join('');
  content += section('5. Учебные материалы, использованные в диалоге',
    '<p class="note">Текстовые снимки материалов включены в этот файл и доступны без интернета.</p>' +
    (materials || '<p>В диалоге материалы ещё не использовались.</p>'));

  const notes = session.knowledge.map((item) => '<article class="material"><h3>' + e(item.title) + '</h3>' + paragraph(item.text) +
    '<p class="note">Источник: ' + e(item.source) + '. Статус: не проверено преподавателем.</p></article>').join('');
  content += section('6. Дополнительные материалы студента', notes || '<p>Не добавлялись.</p>');

  const eventLabels = { session_started: 'Начало сессии', manual_saved: 'Сохранён ручной расчёт', calculation: 'Выполнен расчёт приложения',
    calc_open: 'Открыт расчёт приложения', chat: 'Диалог', knowledge_added: 'Добавлен материал студента', topic_changed: 'Изменена тема',
    session_updated: 'Обновлена работа', submitted: 'Передано ИИ-ассистенту', session_reopened: 'Работа изменена после передачи', imported: 'Восстановлено из JSON' };
  content += section('7. Журнал сессии', '<table><thead><tr><th>Время</th><th>Событие</th><th>Подробности</th></tr></thead><tbody>' +
    session.journal.map((event) => '<tr><td>' + e(time(event.at)) + '</td><td>' + e(eventLabels[event.event] || event.event) +
      '</td><td>' + e(Object.keys(event.details || {}).length ? JSON.stringify(event.details) : '—') + '</td></tr>').join('') + '</tbody></table>');

  return '<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\'">' +
    '<title>Лабораторная — ' + e(session.studentName) + ' — ' + e(session.labDate) + '</title><style>' +
    '*{box-sizing:border-box}body{font:16px/1.6 system-ui,Arial,sans-serif;color:#142c39;background:#fff;margin:0 auto;padding:36px 24px;max-width:980px}' +
    'header{border-bottom:3px solid #167d8d;padding-bottom:24px}h1{font-size:34px;margin:6px 0}h2{font-size:23px;margin:0 0 16px}h3{font-size:17px;margin:16px 0 8px}' +
    'section{padding:28px 0;border-bottom:1px solid #d5e0e4}.eyebrow,.note,small,figcaption{color:#48616b;font-size:13px}.eyebrow{text-transform:uppercase;letter-spacing:1px}' +
    '.badge{display:inline-block;background:#e7f3f5;border:1px solid #a8cdd3;padding:6px 12px;border-radius:6px}dl{display:grid;grid-template-columns:190px 1fr;gap:8px 18px}' +
    'dt{font-weight:600}dd{margin:0;overflow-wrap:anywhere}table{width:100%;border-collapse:collapse;font-size:14px;margin:16px 0;table-layout:auto}' +
    'th,td{text-align:left;padding:9px 10px;border:1px solid #d5e0e4;overflow-wrap:anywhere}th{background:#edf4f6}.text,pre{white-space:pre-wrap;overflow-wrap:anywhere}' +
    'pre{font:13px/1.6 ui-monospace,monospace;padding:14px;background:#f2f6f7;border-radius:6px}.message,.material{padding:8px 0 20px;border-bottom:1px dashed #d5e0e4}' +
    'figure{margin:20px 0}svg{display:block;width:100%;height:auto;max-width:650px}small{font-weight:400;display:block}' +
    '@media(max-width:600px){body{padding:20px 12px}dl{grid-template-columns:1fr;gap:2px}dd{margin-bottom:10px}table{font-size:11px}th,td{padding:5px}}' +
    '@media print{body{padding:0;max-width:none;font-size:11pt}section{break-inside:auto}tr,.message{break-inside:avoid}header{break-after:avoid}.note{font-size:9pt}}' +
    '</style></head><body>' + content + '<footer><p class="note">Автоматически составленный протокол. ' +
    'Ручной расчёт, обоснование и вывод сохранены со слов студента. Ответы ИИ могут содержать ошибки.</p></footer></body></html>';
}

module.exports = { buildSessionReport, escapeHtml };
