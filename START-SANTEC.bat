@echo off
cd /d "%~dp0"
set "SANTEC_LAN="
set "SANTEC_PUBLIC_URL="
start "Santec server" cmd /k node server.js
timeout /t 2 /nobreak >nul
start "" http://127.0.0.1:4173
