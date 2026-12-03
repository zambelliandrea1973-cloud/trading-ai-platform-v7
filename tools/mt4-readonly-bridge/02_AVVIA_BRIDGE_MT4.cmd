@echo off
setlocal
if not exist "%~dp0AVVIA_BRIDGE_MT4.cmd" (
  echo File di avvio non trovato. Estrai tutto lo ZIP prima di continuare.
  pause
  exit /b 1
)
call "%~dp0AVVIA_BRIDGE_MT4.cmd"
endlocal
