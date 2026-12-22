param([string]$VencordPath = "$HOME\Vencord")
$ErrorActionPreference = "Stop"
if (-not (Test-Path "$VencordPath\package.json")) {
    Write-Host "Could not find Vencord at $VencordPath" -ForegroundColor Red
    Write-Host "Clone it first: git clone https://github.com/Vendicated/Vencord.git"
    exit 1
}
$dest = "$VencordPath\src\userplugins\orbit"
New-Item -ItemType Directory -Force $dest | Out-Null
Copy-Item -Force "$PSScriptRoot\src\userplugins\orbit\index.tsx" "$dest\index.tsx"
Write-Host "Orbit copied to $dest" -ForegroundColor Green
Push-Location $VencordPath
try {
    pnpm install
    if ($LASTEXITCODE -ne 0) { throw "pnpm install failed" }
    pnpm build
    if ($LASTEXITCODE -ne 0) { throw "pnpm build failed" }
} finally { Pop-Location }
Write-Host ""
Write-Host "Done. Fully restart Discord, then enable Orbit in Settings > Vencord > Plugins." -ForegroundColor Cyan
