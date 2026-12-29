@echo off
title Tokenni Cloudflare'ga ulash
cd /d "%~dp0cloudflare"
set WRANGLER_HIDE_BANNER=true
set NAME=BOT_TOKEN
set FILE=..\data\token.txt
if not "%~1"=="" set NAME=%~1
if not "%~2"=="" set FILE=%~2
if not exist "%FILE%" (
  echo Saqlangan token topilmadi. BOSHLASH.bat orqali tokenni kiriting.
  goto end
)
echo Token Cloudflare'ga yuborilmoqda, kuting...
type "%FILE%" | npx.cmd wrangler secret put %NAME%
if errorlevel 1 (
  echo.
  echo XATO: token yuborilmadi. Yuqoridagi yozuvni Claude'ga yuboring.
  goto end
)
if not "%~1"=="" exit /b 0
echo.
echo TAYYOR. Hozir sahifa ochiladi.
ping -n 6 127.0.0.1 >nul
start "" https://ovoz-bot.kopgapirmauz.workers.dev/
:end
pause
