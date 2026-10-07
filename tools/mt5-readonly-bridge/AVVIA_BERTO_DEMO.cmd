@echo off
setlocal
echo BERTO: abilito esclusivamente gli ordini sul conto Axi DEMO associato.
echo LIVE resta bloccato. La piattaforma deve autorizzare separatamente l'avvio.
py -3.12 "%~dp0outbound_client.py" --berto-demo
if errorlevel 1 pause
endlocal
