'use strict';

// Friendly launcher. Copies only a missing config and starts exactly one server.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const VERSION = require('../package.json').version;

function openBrowser(url) {
  let command;
  let args;
  if (process.platform === 'win32') {
    command = 'rundll32.exe';
    args = ['url.dll,FileProtocolHandler', url];
  } else if (process.platform === 'darwin') {
    command = 'open';
    args = [url];
  } else {
    command = 'xdg-open';
    args = [url];
  }
  const child = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true });
  child.once('error', () => console.log('Откройте адрес выше в браузере вручную.'));
  child.once('exit', (code) => {
    if (code && code !== 0) console.log('Откройте адрес выше в браузере вручную.');
  });
  child.unref();
}

function main() {
  if (Number(process.versions.node.split('.')[0]) < 22) {
    console.error('Нужен Node.js 22 или новее. Установите LTS: https://nodejs.org/en/download');
    process.exitCode = 1;
    return;
  }

  const envFile = path.join(ROOT, '.env');
  try {
    fs.copyFileSync(path.join(ROOT, '.env.example'), envFile, fs.constants.COPYFILE_EXCL);
    console.log('Созданы начальные настройки. Подключение модели преподаватель задаёт в .env.');
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }

  // Requiring after the copy lets server.js read the new .env immediately.
  const { createServer, makeConfig } = require('../server.js');
  const cfg = makeConfig();
  const port = cfg.port;
  const host = cfg.host;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('В .env укажите PORT целым числом от 1 до 65535.');
  }
  const browserHost = host === '::1' ? '[::1]' : (host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host);
  const url = new URL('http://' + browserHost + ':' + port + '/').href;
  const server = createServer();
  server.once('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error('Порт ' + port + ' уже занят. Новый сервер этой версии не запущен.');
      console.error('После обновления проекта остановите прежнее окно лабораторной через Ctrl+C и повторите запуск.');
      console.error('Затем обновите страницу через Ctrl+F5. Не завершайте процессы других приложений.');
    } else if (error.code === 'EACCES') {
      console.error('Нет доступа к выбранному порту. Укажите другой PORT в .env.');
    } else {
      console.error('Не удалось запустить приложение (' + (error.code || 'ошибка запуска') + ').');
    }
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    console.log('\nИнтеллектуальный лаборант ' + VERSION + ' запущен.');
    console.log('Папка проекта: ' + ROOT);
    console.log('Откройте: ' + url);
    console.log('Оставьте это окно открытым. Остановка: Ctrl+C.');
    console.log('');
    const noBrowser = process.argv.includes('--no-browser') || /^(1|true|yes)$/i.test(process.env.NO_BROWSER || '');
    if (!noBrowser) openBrowser(url);
  });

  let stopping = false;
  const stop = () => {
    if (stopping) {
      server.closeAllConnections();
      return;
    }
    stopping = true;
    console.log('\nЗавершение работы…');
    server.close();
    server.closeIdleConnections();
    const deadline = setTimeout(() => server.closeAllConnections(), 5000);
    deadline.unref();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

try {
  main();
} catch (error) {
  // No config contents or credentials are printed on startup errors.
  const message = error && error.message;
  if (message && message.startsWith('В .env укажите PORT')) {
    console.error(message);
  } else if (error.code === 'ENOENT') {
    console.error('Не хватает файлов проекта. Распакуйте архив полностью и проверьте наличие .env.example.');
  } else if (error.code === 'EACCES' || error.code === 'EPERM') {
    console.error('Не удалось записать настройки. Выберите папку проекта, в которую разрешена запись.');
  } else {
    const code = String(error.code || error.name || 'START_FAILED').replace(/[^A-Z_a-z0-9]/g, '').slice(0, 60);
    console.error('Не удалось подготовить запуск. Передайте преподавателю код: ' + code + '.');
  }
  process.exitCode = 1;
}
