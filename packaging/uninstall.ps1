#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Removes RustDeck (the dashboard). Your Rust server, its saves and backups are NOT deleted.

.PARAMETER RemoveSettings
  Also delete RustDeck's settings in C:\ProgramData\RustDeck (accounts, certificate, keys, log).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File "C:\Program Files\RustDeck\uninstall.ps1"
#>
param(
  [string]$InstallDir = (Join-Path $env:ProgramFiles 'RustDeck'),
  [switch]$RemoveSettings
)

$ErrorActionPreference = 'Stop'
$TaskName = 'RustDeck'
$InstallDir = [IO.Path]::GetFullPath($InstallDir)
$config = Join-Path $env:ProgramData 'RustDeck'

# Where the server files are (so we can tell the user, never to delete them).
$dataFolder = $null
try { $dataFolder = (Get-Content (Join-Path $config 'rustdeck.json') -Raw | ConvertFrom-Json).home } catch {}

Write-Host ''
Write-Host 'Removing RustDeck...' -ForegroundColor White

# Unregister without ending the task: ending it could also end processes it started (the Rust
# server). RustDeck's own node.exe is stopped by path below.
if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-Host '  > Boot task removed'
}
Unregister-ScheduledTask -TaskName 'RustDeck-Update' -Confirm:$false -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($InstallDir, [StringComparison]::OrdinalIgnoreCase) } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

foreach ($dir in (Join-Path $env:PUBLIC 'Desktop'), (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs')) {
  Remove-Item (Join-Path $dir 'RustDeck.url') -Force -ErrorAction SilentlyContinue
}

Set-Location $env:TEMP # can't delete the folder we're standing in
if (Test-Path $InstallDir) {
  Start-Sleep -Seconds 2
  Remove-Item $InstallDir -Recurse -Force
  Write-Host "  > Removed $InstallDir"
}

if ($RemoveSettings -and (Test-Path $config)) {
  Remove-Item $config -Recurse -Force
  Write-Host "  > Removed settings in $config"
}

Write-Host ''
Write-Host 'RustDeck is removed.' -ForegroundColor Green
if (Get-Process RustDedicated -ErrorAction SilentlyContinue) {
  Write-Host '  Note: the Rust server is still running. Stop it with Task Manager if you want it off.' -ForegroundColor Yellow
}
if ($dataFolder) {
  Write-Host "  Your server files, saves and backups are still in: $dataFolder"
  Write-Host '  Delete that folder yourself if you no longer need them.'
}
Write-Host '  Windows Firewall rules named "RustDeck - ..." were left in place (remove them in Windows Defender Firewall if you like).'
Write-Host ''
