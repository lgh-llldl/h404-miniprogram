@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
node loopback.js diagnose
set "result=%errorlevel%"
pause
exit /b %result%
