@echo off
setlocal
set "SCRIPT_DIR=%~dp0"
py -3.12 "%SCRIPT_DIR%outbound_client.py" --install-startup-task
if errorlevel 1 pause
endlocal