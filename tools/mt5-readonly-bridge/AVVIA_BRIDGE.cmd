@echo off
cd /d "%~dp0"
py -3.12 launcher.py
if errorlevel 1 (
  echo.
  echo Avvio non riuscito. Fotografa il messaggio di errore, non la chiave.
)
pause