$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host "`n[1/5] Building ShutDaCut (TypeScript + Vite + Electron)..." -ForegroundColor Cyan
npm run build
if ($LASTEXITCODE -ne 0) { throw "npm run build failed" }

Write-Host "`n[2/5] Packaging standalone NVIDIA RTX NGX Engine Pack..." -ForegroundColor Cyan
$engineDir = Join-Path $root "engine\ngx"
if (-not (Test-Path (Join-Path $engineDir "run_dlss5.py"))) {
  throw "engine\ngx not found at $engineDir"
}

New-Item -ItemType Directory -Force -Path (Join-Path $root "release") | Out-Null
$ngxZip = Join-Path $root "release\ShutDaCut-NGX-Engine.zip"
if (Test-Path $ngxZip) { Remove-Item $ngxZip -Force }

tar.exe -a -cf $ngxZip `
  --exclude="__pycache__" `
  --exclude="*.pyc" `
  --exclude="*.log" `
  --exclude="scratch" `
  -C (Join-Path $root "engine") ngx

if (-not (Test-Path $ngxZip)) { throw "Failed to create $ngxZip" }
$zipSizeMb = [math]::Round((Get-Item $ngxZip).Length / 1MB, 2)
$zipSha = (Get-FileHash $ngxZip -Algorithm SHA256).Hash
Write-Host "  Created: $ngxZip ($zipSizeMb MB)" -ForegroundColor Green
Write-Host "  SHA-256: $zipSha" -ForegroundColor DarkGray

Write-Host "`n[3/5] Publishing permanent GitHub Release 'ngx-engine-v1'..." -ForegroundColor Cyan
$ngxNotes = @"
## ShutDaCut NVIDIA RTX NGX Engine Pack (v1)

Optional standalone GPU AI runtime for **ShutDaCut** — installs once into ``%APPDATA%\shutdacut\engine\ngx`` and persists across all future ShutDaCut updates.

### Includes
- **NVIDIA RTX Video Super Resolution (VSR v1.1)** — 1×–4× upscaling + RTX TrueHDR
- **NVIDIA DLSS Frame Generation** — 60 / 90 / 120 fps motion interpolation
- **NVIDIA DLSS 5 Neural Remaster** — Natural & Cinematic styles
- Isolated embedded Python 3.13 runtime (zero system Python needed)

### How to Install
- **Automatic (recommended):** Open ShutDaCut v0.1.1+ → select any video clip → **Inspector → AI Upscale & Remaster** → click **Download & Install RTX NGX Pack**.
- **Offline / manual:** Download ``ShutDaCut-NGX-Engine.zip`` below, then click **Import .zip** inside ShutDaCut.

**SHA-256 (``ShutDaCut-NGX-Engine.zip``):** ``$zipSha``
"@

$prevEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
gh release view ngx-engine-v1 --repo theshubzworld/ShutDaCut *> $null
$ngxExists = ($LASTEXITCODE -eq 0)
$ErrorActionPreference = $prevEap

if ($ngxExists) {
  gh release upload ngx-engine-v1 $ngxZip --repo theshubzworld/ShutDaCut --clobber
  gh release edit ngx-engine-v1 --repo theshubzworld/ShutDaCut --notes $ngxNotes
} else {
  gh release create ngx-engine-v1 $ngxZip --repo theshubzworld/ShutDaCut --title "ShutDaCut NVIDIA RTX NGX Engine Pack (v1)" --notes $ngxNotes --latest=false
}
if ($LASTEXITCODE -ne 0) { throw "Failed to publish ngx-engine-v1" }

Write-Host "`n[4/5] Building Windows NSIS Installer (ShutDaCut Setup 0.1.1.exe)..." -ForegroundColor Cyan
npm run package:win
if ($LASTEXITCODE -ne 0) { throw "npm run package:win failed" }

$exePath = Join-Path $root "release\ShutDaCut Setup 0.1.1.exe"
if (-not (Test-Path $exePath)) { throw "Installer not found at $exePath" }
$exeSha = (Get-FileHash $exePath -Algorithm SHA256).Hash
Write-Host "  Installer SHA-256: $exeSha" -ForegroundColor DarkGray

Write-Host "`n[5/5] Committing, pushing main & publishing v0.1.1 Release..." -ForegroundColor Cyan
git add shared/types.ts electron/upscaler.ts electron/main.ts electron/preload.ts src/components/InspectorPanel.tsx src/components/ExportModal.tsx package.json README.md docs/index.html scripts/publish-v011.ps1
git commit -m "feat: add 1-click separate RTX NGX engine installer, zip/folder import & built-in Studio Sharp upscaler (v0.1.1)"
git push origin main

$v011Notes = @"
## ShutDaCut Studio v0.1.1 — 1-Click Separate RTX NGX Pack & Built-in Upscaler

### What's New
- **Built-in Studio Sharp Upscaler (FFmpeg Lanczos + Detail):** Works out of the box on **every** Windows PC (AMD, Intel, or NVIDIA) with zero extra downloads.
- **1-Click Separate NVIDIA RTX NGX Pack Installer:** Click **Download & Install RTX NGX Pack** right inside **Inspector → AI Upscale & Remaster** to stream [``ngx-engine-v1``](https://github.com/theshubzworld/ShutDaCut/releases/tag/ngx-engine-v1) into ``%APPDATA%\shutdacut\engine\ngx`` (persists across all future updates!) with live progress & cancel.
- **Offline Import & Folder Link:** Also supports **Import .zip** or **Locate Folder** if you downloaded ``ShutDaCut-NGX-Engine.zip`` separately.
- **Buy Me a Coffee & External Link Handling:** External links in Quick Guide open directly in your default browser.

**SHA-256 (``ShutDaCut Setup 0.1.1.exe``):** ``$exeSha``
"@

gh release create v0.1.1 $exePath --repo theshubzworld/ShutDaCut --title "ShutDaCut Studio v0.1.1" --notes $v011Notes --latest
if ($LASTEXITCODE -ne 0) { throw "Failed to publish v0.1.1" }

Write-Host "`nALL DONE! Both ngx-engine-v1 and v0.1.1 are live on GitHub." -ForegroundColor Green
