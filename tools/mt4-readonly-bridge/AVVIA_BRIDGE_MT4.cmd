@echo off
rem VECTOR / AI - bridge MT4 in SOLA LETTURA. Nessun ordine, nessuna porta in ingresso.
setlocal
set "SCRIPT_DIR=%~dp0"
if not exist "%SCRIPT_DIR%mt4_outbound_client.py" (
  echo Pacchetto incompleto o avviato dentro lo ZIP.
  echo Usa Estrai tutto e avvia questo file dalla cartella estratta.
  pause
  exit /b 1
)
if not defined LOCALAPPDATA (
  echo Cartella LOCALAPPDATA di Windows non disponibile.
  pause
  exit /b 1
)
set "VECTORAI_PY="
where py >nul 2>&1 && set "VECTORAI_PY=py -3"
if not defined VECTORAI_PY (
  where python >nul 2>&1 && set "VECTORAI_PY=python"
)
if not defined VECTORAI_PY (
  echo Python 3 non trovato. Installalo da https://www.python.org/downloads/ e riprova.
  pause
  exit /b 1
)
if not exist "%LOCALAPPDATA%\VectorAI\MT4Bridge" mkdir "%LOCALAPPDATA%\VectorAI\MT4Bridge" >nul 2>&1
%VECTORAI_PY% "%SCRIPT_DIR%mt4_outbound_client.py"
if errorlevel 1 (
  echo Il bridge MT4 si e' fermato. Leggi il messaggio qui sopra.
  pause
)
endlocal
