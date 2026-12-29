@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
node -e "process.exit(+process.versions.node.split('.')[0]>=24?0:1)" || goto fail
if not exist "container\backend\db\node_modules\pg\package.json" call npm ci --prefix "container\backend\db" --omit=dev --include=optional --ignore-scripts --no-audit --no-fund
if errorlevel 1 goto fail
if not exist "container\backend\mock\node_modules\sharp\package.json" call npm ci --prefix "container\backend\mock" --omit=dev --include=optional --ignore-scripts --no-audit --no-fund
if errorlevel 1 goto fail
node -e "require('./container/backend/db/node_modules/pg');require('./container/backend/mock/node_modules/sharp')" || goto fail
node lan.js start || goto fail
pause
exit /b 0
:fail
echo TEST failed. Check Node 24, npm, PG_BIN, Private network and test logs.
pause
exit /b 1
