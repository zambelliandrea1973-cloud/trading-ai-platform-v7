@echo off
setlocal
call "%~dp0Python-Preflight.cmd"
if errorlevel 1 (
  pause
  exit /b 1
)
echo Diagnostica locale attiva. Modalita' BERTO DEMO mantenuta; LIVE resta bloccato.
"%VECTORAI_PYTHON%" "%~dp0outbound_client.py" --berto-demo --diagnostics
if errorlevel 1 pause
endlocal
