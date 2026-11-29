#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Installs (or upgrades) RustDeck on this Windows machine.

.DESCRIPTION
  - Copies RustDeck to C:\Program Files\RustDeck (or -InstallDir).
  - Registers the "RustDeck" scheduled task: starts at boot as SYSTEM, and restarts if it stops.
  - Adds a "RustDeck" shortcut to the desktop and Start menu, then opens the dashboard.
  Upgrading keeps all your settings, accounts and server files. A running Rust server keeps
  running while RustDeck is upgraded, and RustDeck re-attaches to it.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install.ps1
#>
param(
  [string]$InstallDir = (Join-Path $env:ProgramFiles 'RustDeck'),
  [int]$Port = 8080,
  [switch]$NoService,
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$TaskName = 'RustDeck'
$src = $PSScriptRoot
$InstallDir = [IO.Path]::GetFullPath($InstallDir)

function Step($text) { Write-Host "  > $text" -ForegroundColor Cyan }

Write-Host ''
Write-Host "RustDeck installer" -ForegroundColor White
Write-Host "  From: $src"
Write-Host "  To:   $InstallDir"
Write-Host ''

if (-not (Test-Path (Join-Path $src 'node\node.exe'))) {
  throw "This doesn't look like a RustDeck release folder (node\node.exe is missing). Unzip the whole release first."
}

# 1. Stop the RustDeck that's running now (the game server is a separate process and keeps running).
$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existing) {
  Step 'Stopping the running RustDeck (your Rust server keeps running)'
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
}
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($InstallDir, [StringComparison]::OrdinalIgnoreCase) } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 2

# 2. Copy the program files. Settings and data live elsewhere (C:\ProgramData\RustDeck and the
#    data folder chosen in the setup wizard), so replacing these is safe.
if ($src.TrimEnd('\') -ne $InstallDir.TrimEnd('\')) {
  Step 'Copying files'
  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  foreach ($dir in 'node', 'backend', 'frontend') {
    $target = Join-Path $InstallDir $dir
    if (Test-Path $target) { Remove-Item $target -Recurse -Force }
    Copy-Item (Join-Path $src $dir) $target -Recurse -Force
  }
  foreach ($file in 'RustDeck.cmd', 'uninstall.ps1', 'install.ps1', 'README.txt', 'LICENSE-node.txt') {
    $from = Join-Path $src $file
    if (Test-Path $from) { Copy-Item $from $InstallDir -Force }
  }
}

$envFile = Join-Path $InstallDir '.env'
if (-not (Test-Path $envFile) -or $PSBoundParameters.ContainsKey('Port')) {
  "PORT=$Port" | Set-Content -Encoding ascii $envFile
}
$Port = [int]((Get-Content $envFile | Where-Object { $_ -match '^PORT=\d+' } | Select-Object -First 1) -replace 'PORT=', '')
$url = "http://localhost:$Port"

# 3. Start at boot, as SYSTEM, restarting if it ever stops.
$node = Join-Path $InstallDir 'node\node.exe'
$entry = Join-Path $InstallDir 'backend\dist\index.js'
if (-not $NoService) {
  Step 'Registering the boot task'
  $action = New-ScheduledTaskAction -Execute $node -Argument "`"$entry`"" -WorkingDirectory $InstallDir
  $trigger = New-ScheduledTaskTrigger -AtStartup
  $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal `
    -Settings $settings -Description 'RustDeck: dashboard for the Rust dedicated server' -Force | Out-Null
  Step 'Starting RustDeck'
  Start-ScheduledTask -TaskName $TaskName
}

# 4. Shortcuts (they just open the dashboard in the browser).
$shortcut = "[InternetShortcut]`r`nURL=$url/`r`n"
foreach ($dir in (Join-Path $env:PUBLIC 'Desktop'), (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs')) {
  if (Test-Path $dir) { Set-Content -Path (Join-Path $dir 'RustDeck.url') -Value $shortcut -Encoding ascii }
}

# 5. Wait until it answers.
$health = $null
if (-not $NoService) {
  Step 'Waiting for the dashboard'
  for ($i = 0; $i -lt 40 -and -not $health; $i++) {
    try { $health = Invoke-RestMethod "$url/api/health" -TimeoutSec 2 } catch { Start-Sleep -Seconds 1 }
  }
}

Write-Host ''
if ($health) {
  Write-Host "RustDeck $($health.version) is running." -ForegroundColor Green
  Write-Host "  Dashboard (on this machine): $url"
  Write-Host '  It starts automatically when Windows boots.'
  Write-Host "  Log file: $env:ProgramData\RustDeck\rustdeck.log"
  if (-not $NoBrowser) { Start-Process "$url/" }
} elseif ($NoService) {
  Write-Host 'Files installed. Start RustDeck with RustDeck.cmd in the install folder.' -ForegroundColor Green
} else {
  Write-Host 'RustDeck was installed but did not answer yet.' -ForegroundColor Yellow
  Write-Host "  Check the log: $env:ProgramData\RustDeck\rustdeck.log"
  Write-Host "  Or run it by hand to see errors: `"$InstallDir\RustDeck.cmd`""
}
Write-Host ''
