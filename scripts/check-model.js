'use strict';
/*
 * Разовая проверка реального подключения к модели (шаг 3).
 * Запуск: npm run check:model
 * Ключ читается из .env и НИКОГДА не выводится в консоль.
 * Скрипт делает один настоящий запрос к {TRAINING_BASE_URL}/chat/completions.
 */

const { makeConfig, callModel } = require('../server.js');

async function main() {
  const cfg = makeConfig({ maxRetries: 0 });
  console.log('baseUrl : ' + cfg.baseUrl);
  console.log('model   : ' + cfg.model);
  console.log('режим   : ' + (cfg.localEndpoint ? 'локальная модель (ключ необязателен)' : 'удалённая модель'));
  console.log('ключ    : ' + (cfg.apiKey ? 'задан (значение не выводится)' : 'не задан'));

  if (cfg.stub) {
    console.log('Итог    : ' + (cfg.stubForced ? 'включён LAB_STUB=true. Для проверки модели задайте LAB_STUB=false.'
      : 'для удалённого сервиса нужен ключ на сервере; локальная Ollama работает без ключа.'));
    process.exitCode = 2;
    return;
  }

  const messages = [
    { role: 'system', content: 'Ты учебный лаборант. Отвечай по-русски, кратко, без чисел из задания.' },
    { role: 'user', content: 'Одним предложением: что такое линейная интерполяция?' },
  ];

  try {
    const result = await callModel(messages, cfg);
    console.log('статус  : OK');
    console.log('модель  : ' + result.model);
    console.log('токены  : ' + JSON.stringify(result.usage || null));
    console.log('время   : ' + result.elapsedMs + ' мс');
    console.log('ответ   : ' + result.answer.slice(0, 300));
  } catch (err) {
    console.log('статус  : ОШИБКА');
    console.log('причина : ' + ((err && err.message) || err));
    process.exitCode = 1;
  }
}

main();
