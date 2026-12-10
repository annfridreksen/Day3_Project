'use strict';
/*
 * Разовая проверка реального подключения к модели (шаг 3).
 * Запуск: npm run check:model
 * Ключ читается из .env и НИКОГДА не выводится в консоль.
 * Скрипт делает один настоящий запрос к {TRAINING_BASE_URL}/chat/completions.
 */

const { makeConfig, callModel } = require('../server.js');

async function main() {
  const cfg = makeConfig();
  console.log('baseUrl : ' + cfg.baseUrl);
  console.log('model   : ' + cfg.model);
  console.log('ключ    : ' + (cfg.apiKey ? 'задан в .env (значение не выводится)' : 'НЕ ЗАДАН — заполните TRAINING_API_KEY в .env'));

  if (!cfg.apiKey) {
    console.log('Итог    : реальный запрос невозможен без ключа API.');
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
