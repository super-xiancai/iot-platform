@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
if exist "data\platform.db" (
  echo stop>"data\stop.request"
  echo 已向本机默认实例请求停止服务。
  timeout /t 2 >nul
)
