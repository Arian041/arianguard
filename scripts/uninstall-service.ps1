# Removes Arianguard auto-start (NSSM service or scheduled task).
# Administrator PowerShell:  .\scripts\uninstall-service.ps1
$TaskName = 'Arianguard'
if (Get-Service $TaskName -ErrorAction SilentlyContinue) {
  Stop-Service $TaskName -Force -ErrorAction SilentlyContinue
  & sc.exe delete $TaskName | Out-Null
  Write-Host "OK: service $TaskName removed."
}
schtasks /query /tn $TaskName | Out-Null
if ($LASTEXITCODE -eq 0) {
  schtasks /delete /tn $TaskName /f | Out-Null
  Write-Host "OK: scheduled task $TaskName removed."
} else {
  Write-Host "No scheduled task $TaskName found."
}
