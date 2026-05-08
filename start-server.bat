@echo off
title PeppersGhostServer
cd /d C:\peppersghost-4spots
:loop
echo [%date% %time%] Starting server... >> server.log
node server.js >> server.log 2>&1
echo [%date% %time%] Server exited, restarting in 3 seconds... >> server.log
timeout /t 3 /nobreak >nul
goto loop
