# One-time setup: installs Node packages, llama.cpp, then makes a Desktop shortcut.
# Safe to run again: finished parts are skipped and half-finished downloads continue.
param([ValidateSet('auto', 'cuda', 'vulkan')][string]$Backend = 'auto', [switch]$NoShortcut)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$dl = Join-Path $root 'downloads'
$bin = Join-Path $root 'bin'
$models = Join-Path $root 'models'

function Get-Checked($url, $file, $sha) {
  $done = (Test-Path -LiteralPath $file) -and ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -eq $sha)
  if ($done) { return }
  $part = "$file.part"
  Write-Host "Downloading $(Split-Path -Leaf $file) ..."
  & curl.exe -L --fail --retry 5 -C - -o $part $url
  if ($LASTEXITCODE -ne 0) { throw "Download failed: $url  (run setup again to continue it)" }
  if ((Get-FileHash -LiteralPath $part -Algorithm SHA256).Hash -ne $sha) {
    Remove-Item -LiteralPath $part
    throw "$(Split-Path -Leaf $file) arrived damaged. Run setup again."
  }
  Move-Item -LiteralPath $part -Destination $file -Force
}

New-Item -ItemType Directory -Force $dl, $bin, $models | Out-Null

# 1. Node.js + Electron
if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
  Write-Host 'Node.js is missing, installing it with winget ...'
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { throw 'Install Node.js LTS from https://nodejs.org, then run setup again.' }
  & winget install --id OpenJS.NodeJS.LTS -e
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
  if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) { throw 'Node.js was installed. Close this window and run setup again.' }
}
Push-Location -LiteralPath $root
try { & npm.cmd ci --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { throw 'npm ci failed.' }
  # Electron no longer downloads its program during npm install
  & node.exe node_modules\electron\install.js; if ($LASTEXITCODE -ne 0) { throw 'Electron download failed. Run setup again.' }
} finally { Pop-Location }

# 2. llama.cpp (runs the model)
if (-not (Test-Path -LiteralPath (Join-Path $bin 'llama-server.exe'))) {
  if ($Backend -eq 'auto') { $Backend = if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) { 'cuda' } else { 'vulkan' } }
  Write-Host "Graphics backend: $Backend"
  $base = 'https://github.com/ggml-org/llama.cpp/releases/download/b12823/'
  $zips = if ($Backend -eq 'cuda') {
    @(@('cudart-llama-bin-win-cuda-12.4-x64.zip', '8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6'),
      @('llama-b12823-bin-win-cuda-12.4-x64.zip', '5e850de49760bf246dd6a080a3a8a6cbc5d230ba0fda315a97a0570312b6f1d8'))
  } else {
    , @('llama-b12823-bin-win-vulkan-x64.zip', '57f0d96e28222142112cd47e49b6c3519b0df692caa837e2f7239456f1781110')
  }
  # llama-server.exe comes from the last zip, so its presence means everything was extracted
  foreach ($z in $zips) {
    $f = Join-Path $dl $z[0]
    Get-Checked ($base + $z[0]) $f $z[1]
    Expand-Archive -LiteralPath $f -DestinationPath $bin -Force
    Remove-Item -LiteralPath $f
  }
  if (-not (Test-Path -LiteralPath (Join-Path $bin 'llama-server.exe'))) { throw 'llama-server.exe was not in the download.' }
}

# 3. Shortcut
if (-not $NoShortcut) { & (Join-Path $root 'make-shortcut.ps1') }
if (-not (Get-ChildItem -LiteralPath $models -Filter *.gguf)) { Write-Host "`nNext: put a .gguf model file in $models (see README)." -ForegroundColor Yellow }
Write-Host "`nDone. Open Bob from the Desktop shortcut." -ForegroundColor Green
