@echo off
chcp 65001 >nul
title 台灣小小生活王 - 遊戲中控台伺服器
cd /d "%~dp0"
echo 正在啟動【台灣小小生活王】遊戲伺服器...
start "" "http://localhost:8080/console"
python server.py
pause
