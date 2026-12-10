@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Не найден Node.js. Установите Node.js LTS 22 или новее:
  echo https://nodejs.org/en/download
  echo Затем снова откройте этот файл.
  pause
  exit /b 1
)
node "scripts\start-lab.js" %*
if errorlevel 1 (
  pause
  exit /b 1
)
endlocal
