@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
node -e "process.exit(+process.versions.node.split('.')[0]>=24?0:1)" || goto fail
node loopback.js stop || goto fail
pause
exit /b 0
:fail
echo TEST failed. Check Node 24, npm, PG_BIN, Private network and test logs.
pause
exit /b 1
