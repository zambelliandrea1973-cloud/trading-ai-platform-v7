@echo off
setlocal EnableExtensions EnableDelayedExpansion
rem Aggiornamento del solo Expert Advisor MT4. Nessun ordine, nessun token toccato.
set "PACKAGE_DIR=%~dp0"
set "SOURCE=%PACKAGE_DIR%VectorAI_MT4_Bridge.mq4"

if not exist "%SOURCE%" (
  echo File del pacchetto non trovato. Estrai prima tutto lo ZIP.
  pause
  exit /b 1
)
if not defined APPDATA (
  echo Cartella AppData di Windows non disponibile.
  pause
  exit /b 1
)
if not defined LOCALAPPDATA (
  echo Cartella locale di Windows non disponibile.
  pause
  exit /b 1
)

set "TERMINAL_ROOT=%APPDATA%\MetaQuotes\Terminal"
set "MATCHES=0"
set "TARGET_DIR="
for /d %%T in ("%TERMINAL_ROOT%\*") do (
  if exist "%%~fT\MQL4\Experts\VectorAI_MT4_Bridge.mq4" (
    set /a MATCHES+=1
    if !MATCHES! EQU 1 set "TARGET_DIR=%%~fT\MQL4\Experts"
    echo Installazione MT4 trovata: %%~fT\MQL4\Experts
  )
)

if "!MATCHES!" EQU "0" (
  echo Non trovo l'Expert Advisor installato. Non ho modificato file.
  pause
  exit /b 1
)
if !MATCHES! GTR 1 (
  echo Trovate piu installazioni MT4. Per sicurezza non ho modificato file.
  pause
  exit /b 1
)

set "STAMP="
for /f %%T in ('powershell.exe -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmmss" 2^>nul') do set "STAMP=%%T"
if not defined STAMP (
  echo Non riesco a creare una data di backup. Non ho modificato file.
  pause
  exit /b 1
)

set "BACKUP_DIR=%LOCALAPPDATA%\VectorAI\MT4Bridge\backups\MT4-EA-!STAMP!"
mkdir "!BACKUP_DIR!" >nul 2>&1
if errorlevel 1 (
  echo Non riesco a creare il backup. Non ho modificato file.
  pause
  exit /b 1
)

copy /b "!TARGET_DIR!\VectorAI_MT4_Bridge.mq4" "!BACKUP_DIR!\VectorAI_MT4_Bridge.mq4" >nul
if errorlevel 1 goto backup_failed
fc /b "!TARGET_DIR!\VectorAI_MT4_Bridge.mq4" "!BACKUP_DIR!\VectorAI_MT4_Bridge.mq4" >nul
if errorlevel 1 goto backup_failed
if exist "!TARGET_DIR!\VectorAI_MT4_Bridge.ex4" (
  copy /b "!TARGET_DIR!\VectorAI_MT4_Bridge.ex4" "!BACKUP_DIR!\VectorAI_MT4_Bridge.ex4" >nul
  if errorlevel 1 goto backup_failed
  fc /b "!TARGET_DIR!\VectorAI_MT4_Bridge.ex4" "!BACKUP_DIR!\VectorAI_MT4_Bridge.ex4" >nul
  if errorlevel 1 goto backup_failed
)

set "TEMP_TARGET=!TARGET_DIR!\VectorAI_MT4_Bridge.mq4.new"
copy /b "%SOURCE%" "!TEMP_TARGET!" >nul
if errorlevel 1 goto install_failed
fc /b "%SOURCE%" "!TEMP_TARGET!" >nul
if errorlevel 1 goto install_failed
move /y "!TEMP_TARGET!" "!TARGET_DIR!\VectorAI_MT4_Bridge.mq4" >nul
if errorlevel 1 goto install_failed
fc /b "%SOURCE%" "!TARGET_DIR!\VectorAI_MT4_Bridge.mq4" >nul
if errorlevel 1 (
  copy /b "!BACKUP_DIR!\VectorAI_MT4_Bridge.mq4" "!TARGET_DIR!\VectorAI_MT4_Bridge.mq4" >nul
  echo Verifica del file aggiornato non riuscita: ho ripristinato la sorgente precedente.
  pause
  exit /b 1
)

echo Aggiornamento completato. Backup verificato in:
echo !BACKUP_DIR!
echo Si apre MetaEditor con il file aggiornato. Premi F7 per compilarlo.
start "" "!TARGET_DIR!\VectorAI_MT4_Bridge.mq4"
pause
exit /b 0

:backup_failed
echo Backup non verificato. Non ho sostituito il file.
pause
exit /b 1

:install_failed
if exist "!TEMP_TARGET!" del "!TEMP_TARGET!" >nul 2>&1
echo Copia o verifica non riuscita. La sorgente precedente e' rimasta invariata.
pause
exit /b 1
