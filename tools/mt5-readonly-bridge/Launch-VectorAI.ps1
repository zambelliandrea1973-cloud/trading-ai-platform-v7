# Start only the connection. Trading consent remains in the existing controls.
$ErrorActionPreference = 'Stop'
try {
    $state = Join-Path $env:LOCALAPPDATA 'VectorAI\MT5Bridge'
    if (-not (Test-Path -LiteralPath (Join-Path $state 'config.json'))) {
        throw 'Bridge non associato su questo PC. Avvia AVVIA_BRIDGE.cmd per associarlo.'
    }
    $py = Get-Command 'py.exe' -ErrorAction Stop
    & $py.Source -3.12 -c "import sys, MetaTrader5; assert sys.version_info[:2] == (3, 12)" 1>$null 2>$null
    if ($LASTEXITCODE -ne 0) { throw 'Python 3.12 o MetaTrader5 non disponibili. Bridge non avviato.' }
    # Reuse even an older manual bridge; never kill it or start a duplicate.
    # Inspection is owner-scoped and never reads the saved token.
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $running = $false
    $processes = Get-CimInstance Win32_Process -Filter "Name='python.exe' OR Name='pythonw.exe'" -ErrorAction Stop
    foreach ($process in $processes) {
        if ($process.CommandLine -notmatch '(?i)(^|[\\/\s"])outbound_client\.py(["\s]|$)') { continue }
        $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid -ErrorAction Stop
        if ($owner.Sid -eq $sid) { $running = $true; break }
    }
    if (-not $running) {
        # Visible/minimized diagnostics, no extra click and no hidden consent flag.
        $launcher = Join-Path $PSScriptRoot 'AVVIA_BRIDGE.cmd'
        Start-Process -FilePath $env:ComSpec -ArgumentList ('/d /c ""' + $launcher + '""') `
            -WorkingDirectory $PSScriptRoot -WindowStyle Minimized
    }
    $backup = Join-Path $state 'original-vector-ai.lnk'
    if (Test-Path -LiteralPath $backup) {
        Start-Process -FilePath $backup
    } else {
        # Verified public app URL. No dev URL, credentials or account identifiers.
        $url = 'https://trading-ai-platform-v-7.replit.app'
        $browsers = @((Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
            (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'),
            (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe'),
            (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),
            (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe'))
        $browser = $browsers | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
        if ($browser) { Start-Process -FilePath $browser -ArgumentList ('--app=' + $url) }
        else { Start-Process -FilePath $url }
    }
    exit 0
} catch {
    Write-Host $_.Exception.Message
    Write-Host 'Nessun processo e stato arrestato e nessuna autorizzazione di trading modificata.'
    Read-Host 'Premi Invio per chiudere'
    exit 1
}
