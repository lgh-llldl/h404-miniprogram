@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
node -e "process.exit(+process.versions.node.split('.')[0]>=24?0:1)" || goto fail
if errorlevel 1 goto fail
if errorlevel 1 goto fail
node -e "require('./container/backend/db/node_modules/pg');require('./container/backend/mock/node_modules/sharp')" || goto fail
node loopback.js start || goto fail
pause
exit /b 0
:fail
echo TEST failed. Check Node 24, npm, PG_BIN, test AppID and local port.
pause
exit /b 1
