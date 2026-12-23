@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
node server\backup.js
pause
