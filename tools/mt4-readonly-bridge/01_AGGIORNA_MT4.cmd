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
set "EXISTING_MATCHES=0"
set "TARGET_DIR="
set "LAST_TARGET="
set "EXISTING_TARGET="
for /d %%T in ("%TERMINAL_ROOT%\*") do (
  if exist "%%~fT\MQL4\Experts" (
    set /a MATCHES+=1
    set "LAST_TARGET=%%~fT\MQL4\Experts"
    echo Terminale MT4 trovato: %%~fT
    if exist "%%~fT\MQL4\Experts\VectorAI_MT4_Bridge.mq4" (
      set /a EXISTING_MATCHES+=1
      set "EXISTING_TARGET=%%~fT\MQL4\Experts"
    )
  )
)

if "!MATCHES!" EQU "0" (
  echo Non trovo la cartella dati di MT4. Non ho modificato file.
  pause
  exit /b 1
)
if "!EXISTING_MATCHES!" EQU "1" (
  set "TARGET_DIR=!EXISTING_TARGET!"
  echo Aggiornamento dell'Expert Advisor esistente.
)
if !EXISTING_MATCHES! GTR 1 (
  echo Trovate piu installazioni con VectorAI_MT4_Bridge. Non ho modificato file.
  pause
  exit /b 1
)
if "!EXISTING_MATCHES!" EQU "0" if "!MATCHES!" EQU "1" (
  set "TARGET_DIR=!LAST_TARGET!"
  echo Prima installazione del bridge MT4.
)
if "!EXISTING_MATCHES!" EQU "0" if !MATCHES! GTR 1 (
  echo Trovati piu terminali MT4 senza bridge. Per sicurezza non ho scelto quale usare.
  pause
  exit /b 1
)

set "BACKUP_NEEDED=0"
if exist "!TARGET_DIR!\VectorAI_MT4_Bridge.mq4" set "BACKUP_NEEDED=1"
if exist "!TARGET_DIR!\VectorAI_MT4_Bridge.ex4" set "BACKUP_NEEDED=1"
set "BACKUP_DIR="
if "!BACKUP_NEEDED!" EQU "1" (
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
  if exist "!TARGET_DIR!\VectorAI_MT4_Bridge.mq4" (
    copy /b "!TARGET_DIR!\VectorAI_MT4_Bridge.mq4" "!BACKUP_DIR!\VectorAI_MT4_Bridge.mq4" >nul
    if errorlevel 1 goto backup_failed
    fc /b "!TARGET_DIR!\VectorAI_MT4_Bridge.mq4" "!BACKUP_DIR!\VectorAI_MT4_Bridge.mq4" >nul
    if errorlevel 1 goto backup_failed
  )
  echo Backup verificato in:
  echo !BACKUP_DIR!
)
if exist "!TARGET_DIR!\VectorAI_MT4_Bridge.ex4" (
  if "!BACKUP_NEEDED!" EQU "1" (
    copy /b "!TARGET_DIR!\VectorAI_MT4_Bridge.ex4" "!BACKUP_DIR!\VectorAI_MT4_Bridge.ex4" >nul
    if errorlevel 1 goto backup_failed
    fc /b "!TARGET_DIR!\VectorAI_MT4_Bridge.ex4" "!BACKUP_DIR!\VectorAI_MT4_Bridge.ex4" >nul
    if errorlevel 1 goto backup_failed
  )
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
  if exist "!BACKUP_DIR!\VectorAI_MT4_Bridge.mq4" (
    copy /b "!BACKUP_DIR!\VectorAI_MT4_Bridge.mq4" "!TARGET_DIR!\VectorAI_MT4_Bridge.mq4" >nul
    echo Verifica del file aggiornato non riuscita: ho ripristinato la sorgente precedente.
  ) else (
    del "!TARGET_DIR!\VectorAI_MT4_Bridge.mq4" >nul 2>&1
    echo Verifica del file aggiornato non riuscita: ho rimosso la sorgente incompleta.
  )
  pause
  exit /b 1
)

if "!BACKUP_NEEDED!" EQU "0" echo Prima installazione completata; non esisteva una versione precedente da salvare.
if "!BACKUP_NEEDED!" EQU "1" echo Aggiornamento completato; copia di sicurezza verificata.
if defined BACKUP_DIR echo Backup conservato in: !BACKUP_DIR!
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
