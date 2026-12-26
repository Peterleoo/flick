@echo off
chcp 65001 >nul
title Flick daemon
setlocal

echo ============================================================
echo   Flick daemon 启动脚本
echo ============================================================

if not exist "%~dp0..\daemon" (
  echo [错误] 未找到 daemon 目录：%~dp0..\daemon
  echo 请确认已完整解压压缩包，并保持 flick\daemon 与 flick\deploy 同级。
  pause
  exit /b 1
)

cd /d "%~dp0..\daemon"

where node >nul 2>&1
if errorlevel 1 (
  echo [错误] 未检测到 Node.js。
  echo 请先安装 Node.js 22 或更高版本：
  echo   https://nodejs.org
  echo 安装完成后重新双击本脚本启动。
  pause
  exit /b 1
)

if not exist "node_modules\koffi" (
  echo [提示] 首次运行，正在安装依赖 koffi（需联网）...
  call npm install --omit=dev
  if errorlevel 1 (
    echo [错误] 依赖安装失败，请检查网络连接后重试。
    pause
    exit /b 1
  )
)

echo.
echo [提示] 正在启动 Flick daemon...
echo [提示] 启动后请将下方显示的配对 Token 发给 Muse；按 Esc 可急停；关闭此窗口即停止 daemon。
echo.

node src\main.mjs
set "EXIT_CODE=%ERRORLEVEL%"

echo.
echo [提示] Flick daemon 已退出（退出码：%EXIT_CODE%）。
pause
exit /b %EXIT_CODE%
