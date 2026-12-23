@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title 物联网平台
where node.exe >nul 2>&1
if errorlevel 1 (
  echo 请安装 Node.js 24 并将其加入 PATH。
  pause
  exit /b 1
)
if not exist "node_modules\express\package.json" (
  call npm.cmd ci
  if errorlevel 1 goto fail
)
if not exist "dist\index.html" (
  call npm.cmd run build
  if errorlevel 1 goto fail
)
node server\launcher.js
if errorlevel 1 goto fail
exit /b 0
:fail
echo 启动失败，请查看上方错误信息。
pause
exit /b 1
