@echo off
cd /d "%~dp0"
set "SANTEC_LAN=1"
set "SANTEC_PUBLIC_URL="
echo Starting Santec V8 for private office Wi-Fi / LAN testing...
echo Run "ipconfig" to find your IPv4 address, then open http://YOUR-PC-IP:4173 on your phone.
echo Do NOT expose TCP port 4173 on your internet router.
start "Santec LAN server" cmd /k node server.js
timeout /t 2 /nobreak >nul
start "" http://127.0.0.1:4173
