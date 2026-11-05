@echo off
setlocal
set "SCRIPT_DIR=%~dp0"
call "%SCRIPT_DIR%Python-Preflight.cmd"
if errorlevel 1 (
  pause
  exit /b 1
)
echo Diagnostica locale attiva. Modalita' BERTO DEMO mantenuta; LIVE resta bloccato.
"%VECTORAI_PYTHON%" "%SCRIPT_DIR%outbound_client.py" --berto-demo --diagnostics
if errorlevel 1 pause
endlocal
