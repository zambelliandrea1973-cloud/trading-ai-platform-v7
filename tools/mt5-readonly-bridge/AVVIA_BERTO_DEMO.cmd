@echo off
setlocal
call "%~dp0Python-Preflight.cmd"
if errorlevel 1 (
  pause
  exit /b 1
)
echo BERTO: abilito esclusivamente gli ordini sul conto Axi DEMO associato.
echo LIVE resta bloccato. La piattaforma deve autorizzare separatamente l'avvio.
"%VECTORAI_PYTHON%" "%~dp0outbound_client.py" --berto-demo
if errorlevel 1 pause
endlocal
