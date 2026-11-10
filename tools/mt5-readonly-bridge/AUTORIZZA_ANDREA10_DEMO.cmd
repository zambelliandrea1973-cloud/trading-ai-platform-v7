@echo off
setlocal
cd /d "%~dp0"
call "%~dp0Python-Preflight.cmd"
if errorlevel 1 goto end
"%VECTORAI_PYTHON%" "%~dp0andrea10_consent.py"
:end
pause
