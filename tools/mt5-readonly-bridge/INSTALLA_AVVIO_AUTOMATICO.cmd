@echo off
setlocal
set "SCRIPT_DIR=%~dp0"
call "%SCRIPT_DIR%Python-Preflight.cmd"
if errorlevel 1 (
  pause
  exit /b 1
)
"%VECTORAI_PYTHON%" "%SCRIPT_DIR%outbound_client.py" --install-startup-task
if errorlevel 1 pause
endlocal