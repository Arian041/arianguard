# Génère les zips prêts à joindre à la release GitHub.
$root = 'C:\Arianguard'
$out = Join-Path $root 'release-assets'
New-Item -ItemType Directory -Force -Path $out | Out-Null
Compress-Archive -Path (Join-Path $root 'dist\arianguard.exe') -DestinationPath (Join-Path $out 'Arianguard-1.0.2-windows-x64-console.zip') -Force
Compress-Archive -Path (Join-Path $root 'app\release\win-unpacked') -DestinationPath (Join-Path $out 'Arianguard-1.0.2-windows-x64-app.zip') -Force
Get-ChildItem $out | ForEach-Object { Write-Host ("{0}  {1} Mo" -f $_.Name, [math]::Round($_.Length/1MB,1)) }
