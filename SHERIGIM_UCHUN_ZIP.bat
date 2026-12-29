@echo off
chcp 65001 >nul
title Sherigim uchun toliq zip
cd /d "%~dp0"
node --no-warnings toplash.js --token
if errorlevel 1 goto end
explorer.exe /select,"%~dp0ovoz-bot-TOLIQ.zip"
:end
pause
