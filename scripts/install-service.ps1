# Installs Arianguard to start automatically at boot.
# A plain .exe cannot be registered with sc.exe (error 1053), so this script
# uses NSSM when available, otherwise a built-in scheduled task (SYSTEM).
# Run in an administrator PowerShell:
#   .\scripts\install-service.ps1 [-ExePath "C:\Arianguard\dist\arianguard.exe"]
param(
  [string]$ExePath = "$PSScriptRoot\..\dist\arianguard.exe"
)
$ErrorActionPreference = 'Stop'
$ExePath = (Resolve-Path $ExePath).Path
$TaskName = 'Arianguard'

# Clean up any previous attempt (broken sc.exe service or old task)
if (Get-Service 'Arianguard' -ErrorAction SilentlyContinue) {
  Stop-Service 'Arianguard' -Force -ErrorAction SilentlyContinue
  & sc.exe delete 'Arianguard' | Out-Null
  Start-Sleep -Seconds 1
}
schtasks /query /tn $TaskName | Out-Null
if ($LASTEXITCODE -eq 0) { schtasks /delete /tn $TaskName /f | Out-Null }

$nssm = Get-Command nssm -ErrorAction SilentlyContinue
if ($nssm) {
  Write-Host "Installing with NSSM (service wrapper)..."
  & nssm install Arianguard $ExePath | Out-Null
  & nssm set Arianguard AppDirectory (Split-Path $ExePath) | Out-Null
  & nssm set Arianguard Start SERVICE_AUTO_START | Out-Null
  & nssm start Arianguard | Out-Null
  Write-Host "OK: service 'Arianguard' installed via NSSM and started."
} else {
  Write-Host "NSSM not found: using a built-in scheduled task at boot (SYSTEM)..."
  schtasks /create /tn $TaskName /sc onstart /delay 0000:30 /ru SYSTEM /rl HIGHEST /tr "'$ExePath'" /f | Out-Null
  schtasks /run /tn $TaskName | Out-Null
  Write-Host "OK: scheduled task '$TaskName' created and started."
  Write-Host "   Tip: install NSSM (choco install nssm) for a real service with auto-restart."
}
Write-Host "   Dashboard: http://127.0.0.1:3000  (initial password in data\credentials.txt next to the exe)"
Write-Host "   Remove:    .\scripts\uninstall-service.ps1"
