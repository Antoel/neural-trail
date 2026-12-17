@echo off
rem Neural Trail: starts the local model and opens the page.  Close this window to stop it.
rem   start.cmd --cpu   runs the model on the processor instead of the graphics card
title Neural Trail
cd /d "%~dp0"
set OPEN=--open
:again
".venv\Scripts\python.exe" server.py %OPEN% %*
if %errorlevel%==3 (
  echo Restarting after a graphics card error...
  set OPEN=
  timeout /t 3 /nobreak >nul
  goto again
)
if not %errorlevel%==0 pause
