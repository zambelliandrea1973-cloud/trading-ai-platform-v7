@echo off
setlocal
echo Configuro il collegamento VECTOR AI sul desktop per aprire anche il bridge.
echo Non attivo BERTO, non cambio il PC operativo e non autorizzo LIVE.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-VectorAI.ps1"
if errorlevel 1 (
  echo Configurazione non completata. Leggere il messaggio sopra.
  pause
  exit /b 1
)
echo Da ora apri VECTOR AI dal collegamento VECTOR AI - automatico sul desktop.
pause
endlocal
