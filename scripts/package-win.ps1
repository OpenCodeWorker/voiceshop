# VoiceShop — build & package for Windows
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\package-win.ps1
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host "==> Installing dependencies (npm ci, falls back to npm install)" -ForegroundColor Cyan
if (Test-Path package-lock.json) {
  npm ci
} else {
  npm install
}
if ($LASTEXITCODE -ne 0) { throw "npm install failed" }

Write-Host "==> Type-checking and building renderer" -ForegroundColor Cyan
npm run build
if ($LASTEXITCODE -ne 0) { throw "renderer build failed" }

Write-Host "==> Packaging Windows installers (electron-builder)" -ForegroundColor Cyan
npm run dist
if ($LASTEXITCODE -ne 0) { throw "electron-builder failed" }

Write-Host "==> Zipping release artifacts" -ForegroundColor Cyan
$release = Join-Path $root 'release'
$zip = Join-Path $release 'VoiceShop-1.0.0-win-x64.zip'
if (Test-Path $zip) { Remove-Item $zip -Force }
$artifacts = Get-ChildItem $release -Filter *.exe -File
if (-not $artifacts) { throw "No .exe artifacts found in $release" }
Compress-Archive -Path $artifacts.FullName -DestinationPath $zip -CompressionLevel Optimal

Write-Host ""
Write-Host "Done. Artifacts:" -ForegroundColor Green
Get-ChildItem $release -File | Select-Object Name, @{N='MB';E={[math]::Round($_.Length/1MB,1)}} | Format-Table -AutoSize
