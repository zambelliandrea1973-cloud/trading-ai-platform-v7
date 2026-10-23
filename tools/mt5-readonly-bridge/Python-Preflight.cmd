@echo off
rem Shared, read-only prerequisite check. No installer, pairing or trading calls.
setlocal
set "VECTORAI_PYTHON="
set "VECTORAI_PYTHON_STATUS=MISSING"
rem Inline PowerShell uses normal command execution, not ExecutionPolicy Bypass.
rem BEGIN PYTHON DISCOVERY
for /f "tokens=1,* delims=|" %%A in ('powershell.exe -NoLogo -NoProfile -NonInteractive -Command ^
 "$ErrorActionPreference = 'Stop';" ^
 "$paths = @(); $store = $false; $missingModule = $null;" ^
 "foreach ($name in @('py.exe', 'python.exe', 'python3.exe', 'python3.12.exe')) {" ^
 "  foreach ($command in @(Get-Command $name -CommandType Application -All -ErrorAction SilentlyContinue)) {" ^
 "    $path = $command.Source;" ^
 "    if ($name -eq 'py.exe') {" ^
 "      try { $resolved = @(& $path -3.12 -c 'import sys; print(sys.executable)' 2>$null); if ($LASTEXITCODE -eq 0) { $paths += $resolved } } catch {}" ^
  "      continue" ^
  "    }" ^
  "    if ($path -like '*\Microsoft\WindowsApps\*') { $store = $true; continue }" ^
  "    $paths += $path" ^
 "  }" ^
 "}" ^
 "foreach ($key in @('HKCU:\Software\Python\PythonCore\3.12\InstallPath', 'HKLM:\Software\Python\PythonCore\3.12\InstallPath')) {" ^
 "  $entry = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue;" ^
 "  if ($entry -and $entry.'(default)') { $paths += Join-Path $entry.'(default)' 'python.exe' }" ^
 "}" ^
 "foreach ($base in @($env:LOCALAPPDATA, $env:ProgramFiles)) {" ^
 "  if (-not $base) { continue }" ^
 "  $paths += Join-Path $base 'Programs\Python\Python312\python.exe';" ^
 "  $paths += Join-Path $base 'Python312\python.exe';" ^
 "}" ^
 "foreach ($path in ($paths | Select-Object -Unique)) {" ^
 "  $version = $null;" ^
 "  if (-not $path) { continue }" ^
 "  if ($path -like '*\Microsoft\WindowsApps\*') { $store = $true; continue }" ^
 "  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { continue }" ^
 "  try {" ^
 "    $version = @(& $path -c 'import sys,struct; print(31264 if sys.version_info[:2] == (3,12) and struct.calcsize(''P'') == 8 and sys.platform == ''win32'' else 0)' 2>$null);" ^
 "    if ($LASTEXITCODE -ne 0 -or $version.Count -ne 1 -or $version[0] -ne '31264') { continue }" ^
 "    & $path -c 'import MetaTrader5' 1>$null 2>$null;" ^
 "    if ($LASTEXITCODE -eq 0) { Write-Output ('OK|' + $path); exit 0 }" ^
 "    if (-not $missingModule) { $missingModule = $path }" ^
 "  } catch { if ($version -and $version.Count -eq 1 -and $version[0] -eq '31264' -and -not $missingModule) { $missingModule = $path } }" ^
 "}" ^
 "if ($missingModule) { Write-Output ('MT5|' + $missingModule) } elseif ($store) { Write-Output 'STORE|none' } else { Write-Output 'MISSING|none' }"') do (
  set "VECTORAI_PYTHON_STATUS=%%A"
  set "VECTORAI_PYTHON=%%B"
)
rem END PYTHON DISCOVERY
if "%VECTORAI_PYTHON_STATUS%"=="OK" (
  endlocal & set "VECTORAI_PYTHON=%VECTORAI_PYTHON%" & exit /b 0
)
if "%VECTORAI_PYTHON_STATUS%"=="MT5" (
  echo Python 3.12 a 64 bit trovato, ma il pacchetto MetaTrader5 manca o non si carica. 1>&2
  echo Nessuna dipendenza viene installata automaticamente. 1>&2
  echo Per installarla, esegui questo solo comando nel Prompt dei comandi: 1>&2
  echo "%VECTORAI_PYTHON%" -m pip install MetaTrader5 1>&2
  exit /b 1
)
if "%VECTORAI_PYTHON_STATUS%"=="STORE" (
  echo Il comando Python rimanda a Microsoft Store, non a Python 3.12 a 64 bit utilizzabile. 1>&2
) else (
  echo Python 3.12 a 64 bit non trovato o non utilizzabile su questo PC. 1>&2
)
echo Il bridge non e' stato avviato. Associazione e autorizzazioni restano invariate. 1>&2
choice /C AN /N /M "Aprire la pagina ufficiale di Python 3.12? [A=Apri / N=No] " 1>&2
if errorlevel 2 exit /b 1
if errorlevel 1 (
  start "" "https://www.python.org/downloads/release/python-31210/"
  echo Nella pagina scegli Windows installer ^(64-bit^). Nessuna installazione e' stata avviata. 1>&2
)
exit /b 1
