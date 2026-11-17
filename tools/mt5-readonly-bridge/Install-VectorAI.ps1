# Per-user installation. Copies public program files, never pairing or journals.
$ErrorActionPreference = 'Stop'
$backupPath = $null
$backupVerified = $false
try {
    if (-not $env:LOCALAPPDATA) { throw 'Questa configurazione richiede Windows.' }
    $state = Join-Path $env:LOCALAPPDATA 'VectorAI\MT5Bridge'
    if (-not (Test-Path -LiteralPath (Join-Path $state 'config.json'))) {
        throw 'Prima associa il bridge a questo PC con AVVIA_BRIDGE.cmd.'
    }
    $preflight = Join-Path $PSScriptRoot 'Python-Preflight.cmd'
    & $env:ComSpec /d /c ('call "' + $preflight + '"')
    if ($LASTEXITCODE -ne 0) {
        throw 'Controllo Python non completato. Il collegamento non e stato modificato.'
    }
    $program = Join-Path $state 'program'
    $files = @('bridge.py', 'outbound_client.py', 'outbound_diagnostics.py', 'bridge_release.py', 'berto_demo.py',
        'andrea10_demo.py', 'andrea10_consent.py', 'AUTORIZZA_ANDREA10_DEMO.cmd',
        'AVVIA_BRIDGE.cmd', 'AVVIA_BERTO_DEMO.cmd', 'AVVIA_BERTO_DEMO_DIAGNOSTICA.cmd',
        '03_CONFIGURA_BERTO3_DAX.cmd',
        'INSTALLA_AVVIO_AUTOMATICO.cmd', 'Python-Preflight.cmd',
        'simulation_data.py', 'position_margins.py', 'statistical_data.py', 'statistical_swap.py', 'market_broadcast.py', 'account_cash_flows.py',
        'ATTIVA_APERTURA_VECTOR_AI.cmd', 'Install-VectorAI.ps1', 'Launch-VectorAI.ps1', 'LEGGIMI.txt')
    # Check the entire package before touching the local program.
    foreach ($name in $files) {
        if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot $name) -PathType Leaf)) {
            throw 'Pacchetto incompleto. Estrarre il nuovo ZIP prima di configurare il collegamento.'
        }
    }
    if (Test-Path -LiteralPath $program -PathType Container) {
        $backupRoot = Join-Path $state 'backups'
        New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null
        $backupStamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
        $backupPath = Join-Path $backupRoot ('program-' + $backupStamp)
        if (Test-Path -LiteralPath $backupPath) {
            $backupPath += '-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)
        }
        New-Item -ItemType Directory -Path $backupPath | Out-Null
        foreach ($item in (Get-ChildItem -LiteralPath $program -Force)) {
            Copy-Item -LiteralPath $item.FullName -Destination $backupPath -Recurse -Force
        }

        $sourceFiles = @(Get-ChildItem -LiteralPath $program -File -Recurse -Force)
        $backupFiles = @(Get-ChildItem -LiteralPath $backupPath -File -Recurse -Force)
        if ($sourceFiles.Count -ne $backupFiles.Count) {
            throw 'Backup del programma incompleto: il programma esistente non e stato sostituito.'
        }
        $programPrefix = [IO.Path]::GetFullPath($program)
        $separator = [string][IO.Path]::DirectorySeparatorChar
        if (-not $programPrefix.EndsWith($separator)) { $programPrefix += $separator }
        foreach ($sourceFile in $sourceFiles) {
            $relativePath = $sourceFile.FullName.Substring($programPrefix.Length)
            $backupFile = Join-Path $backupPath $relativePath
            if (-not (Test-Path -LiteralPath $backupFile -PathType Leaf)) {
                throw 'Verifica del backup non riuscita: il programma esistente non e stato sostituito.'
            }
            $sourceHash = (Get-FileHash -LiteralPath $sourceFile.FullName -Algorithm SHA256).Hash
            $backupHash = (Get-FileHash -LiteralPath $backupFile -Algorithm SHA256).Hash
            if ($sourceHash -ne $backupHash) {
                throw 'Verifica SHA-256 del backup non riuscita: il programma esistente non e stato sostituito.'
            }
        }
        $backupVerified = $true
    }
    New-Item -ItemType Directory -Path $program -Force | Out-Null
    foreach ($name in $files) {
        $from = Join-Path $PSScriptRoot $name
        $to = Join-Path $program $name
        if ([IO.Path]::GetFullPath($from) -ne [IO.Path]::GetFullPath($to)) {
            Copy-Item -LiteralPath $from -Destination $to -Force
        }
    }
    $shell = New-Object -ComObject WScript.Shell
    $desktop = [Environment]::GetFolderPath('Desktop')
    if (-not $desktop) { throw 'Desktop Windows non disponibile.' }
    $backup = Join-Path $state 'original-vector-ai.lnk'
    $original = $null
    # Prefer the already installed PWA. Do not overwrite its shortcut.
    if (-not (Test-Path -LiteralPath $backup)) {
        $folders = @($desktop, [Environment]::GetFolderPath('Programs'),
            [Environment]::GetFolderPath('CommonPrograms'))
        foreach ($folder in $folders) {
            if (-not $folder -or -not (Test-Path -LiteralPath $folder)) { continue }
            foreach ($link in (Get-ChildItem -LiteralPath $folder -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue)) {
                if ($link.Name -notmatch '(?i)vector.*ai' -or $link.Name -match '(?i)automatico') { continue }
                $candidate = $shell.CreateShortcut($link.FullName)
                if ($candidate.TargetPath -match '(?i)(chrome|msedge)(_proxy)?\.exe$' -and
                    $candidate.Arguments -match '--app-(id|url)=|--app=') {
                    $original = $link.FullName
                    break
                }
            }
            if ($original) { break }
        }
        if ($original) { Copy-Item -LiteralPath $original -Destination $backup }
    }
    $link = $shell.CreateShortcut((Join-Path $desktop 'VECTOR AI - automatico.lnk'))
    $link.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $script = Join-Path $program 'Launch-VectorAI.ps1'
    $link.Arguments = '-NoLogo -NoProfile -ExecutionPolicy Bypass -File "' + $script + '"'
    $link.WorkingDirectory = $program
    $link.Description = 'Apre VECTOR AI e il bridge associato. Nessuna nuova autorizzazione di trading.'
    $link.WindowStyle = 7
    if (Test-Path -LiteralPath $backup) {
        $link.IconLocation = $shell.CreateShortcut($backup).IconLocation
    }
    $link.Save()
    if ($backupVerified) {
        Write-Host "Backup automatico verificato: $backupPath"
    } else {
        Write-Host 'Nessuna versione precedente da salvare.'
    }
    Write-Host 'Collegamento VECTOR AI - automatico creato sul desktop. Associazione esistente conservata.'
    exit 0
} catch {
    Write-Host $_.Exception.Message
    if ($backupPath) {
        if ($backupVerified) {
            Write-Host "Backup verificato disponibile: $backupPath"
        } else {
            Write-Host "Backup incompleto: $backupPath. Il programma esistente non e stato sostituito se la verifica e fallita."
        }
    }
    exit 1
}
