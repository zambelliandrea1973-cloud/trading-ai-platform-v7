@echo off
setlocal
set "SCRIPT_DIR=%~dp0"
if not defined LOCALAPPDATA (
  echo Windows LOCALAPPDATA non disponibile.
  pause
  exit /b 1
)
call "%SCRIPT_DIR%Python-Preflight.cmd"
if errorlevel 1 (
  pause
  exit /b 1
)
if not exist "%LOCALAPPDATA%\VectorAI\MT5Bridge" mkdir "%LOCALAPPDATA%\VectorAI\MT5Bridge" >nul 2>&1
if exist "%LOCALAPPDATA%\VectorAI\MT5Bridge\config.json" (
  "%VECTORAI_PYTHON%" "%SCRIPT_DIR%outbound_client.py" 1>>"%LOCALAPPDATA%\VectorAI\MT5Bridge\client.log" 2>&1
) else (
  rem Keep the first-run prompts visible; client messages are deliberately sanitized.
  "%VECTORAI_PYTHON%" "%SCRIPT_DIR%outbound_client.py"
)
if errorlevel 1 (
  echo Il client MT5 non e' partito o si e' arrestato. Consultare il log locale: %LOCALAPPDATA%\VectorAI\MT5Bridge\client.log
  pause
)
endlocal