@echo off
cd /d "%~dp0"
set "SANTEC_LAN="
set "SANTEC_PUBLIC_URL="
set /p "SANTEC_PUBLIC_URL=Enter your configured HTTPS address (no trailing slash): "
if /i not "%SANTEC_PUBLIC_URL:~0,8%"=="https://" (echo HTTPS address required.& pause & exit /b 1)
node server.js
pause
