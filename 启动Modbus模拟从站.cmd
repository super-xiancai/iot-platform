@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title Modbus TCP 模拟从站
set MODBUS_TEST_PORT=1502
node examples\modbus-slave.js
if errorlevel 1 pause
