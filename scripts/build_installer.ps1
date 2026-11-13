<#
.SYNOPSIS
    Build WindLite: portable folder + Windows installer (Chinese wizard).

.DESCRIPTION
    Outputs:
      dist\WindLite\WindLite.exe               portable build (whole folder can be copied)
      dist\WindLite-<version>-setup.exe        installer (Chinese UI, English fallback)

.PARAMETER Backend
    nuitka      compiled to C (fastest start-up, longer build)   [default]
    pyinstaller byte-code bundle (faster build)

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\build_installer.ps1
    powershell -ExecutionPolicy Bypass -File scripts\build_installer.ps1 -Backend pyinstaller
    powershell -ExecutionPolicy Bypass -File scripts\build_installer.ps1 -SkipExe
#>
param(
    [ValidateSet("nuitka", "pyinstaller")]
    [string]$Backend = "nuitka",
    [switch]$SkipExe,       # reuse an existing dist\WindLite (skip the exe build)
    [string]$Iscc = "C:\Program Files (x86)\Inno Setup 6\ISCC.exe"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

function Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }

$dist = Join-Path $root "dist\WindLite"

if (-not $SkipExe) {
    if ($Backend -eq "nuitka") {
        Step "Nuitka (compile to C) -> build\nuitka\app.dist"
        python -m nuitka --standalone --assume-yes-for-downloads `
            --windows-console-mode=disable `
            --windows-icon-from-ico="assets\icon.ico" `
            --include-data-dir="web=web" --include-data-dir="assets=assets" `
            --include-module=backend.quickopen `
            --output-dir="build\nuitka" --output-filename=WindLite.exe `
            --company-name=WindLite --product-name=WindLite `
            --file-version=1.0.0 --product-version=1.0.0 `
            --file-description="WindLite" app.py
        if ($LASTEXITCODE -ne 0) { throw "Nuitka failed (exit $LASTEXITCODE)" }
        $src = Join-Path $root "build\nuitka\app.dist"
    } else {
        Step "PyInstaller -> dist\WindLite"
        python -m PyInstaller --noconfirm --clean packaging\WindLite.spec
        if ($LASTEXITCODE -ne 0) { throw "PyInstaller failed (exit $LASTEXITCODE)" }
        $src = $dist
    }

    if ($src -ne $dist) {
        if (Test-Path $dist) { Remove-Item $dist -Recurse -Force }
        Copy-Item $src $dist -Recurse
        Write-Host "     copied $src -> $dist"
    }
}

$exe = Join-Path $dist "WindLite.exe"
if (-not (Test-Path $exe)) { throw "missing $exe (drop -SkipExe)" }

# smoke test: start -> /api/ping -> local tab -> --quit
Step "Smoke test (start, /api/ping, --quit)"
$env:WLITE_NO_WINDOW = "1"
$env:WLITE_NO_TRAY = "1"
$state = Join-Path $env:USERPROFILE ".windterm-lite\runtime.json"
Remove-Item $state -ErrorAction SilentlyContinue
$p = Start-Process $exe -ArgumentList "--resident" -PassThru
$ok = $false
$port = 0
for ($i = 0; $i -lt 150; $i++) {
    Start-Sleep -Milliseconds 200
    if (Test-Path $state) {
        try {
            $port = (Get-Content $state -Raw | ConvertFrom-Json).port
            $r = Invoke-WebRequest "http://127.0.0.1:$port/api/ping" -UseBasicParsing -TimeoutSec 2
            if ($r.Content -match "windlite") { $ok = $true; break }
        } catch { }
    }
}
if (-not $ok) { throw "smoke test failed: /api/ping did not answer" }
$r = Invoke-WebRequest "http://127.0.0.1:$port/" -UseBasicParsing -TimeoutSec 5
if ($r.Content -notmatch "WindLite") { throw "smoke test failed: index.html not served" }
& $exe --quit | Out-Null
Start-Sleep -Milliseconds 800
if (-not $p.HasExited) { $p.Kill() }
Remove-Item $state -ErrorAction SilentlyContinue
Write-Host "     smoke ok" -ForegroundColor Green

if (-not (Test-Path $Iscc)) { throw "Inno Setup compiler not found: $Iscc" }
Step "Inno Setup -> installer (Chinese UI)"
& $Iscc "installer\windlite.iss"
if ($LASTEXITCODE -ne 0) { throw "ISCC failed (exit $LASTEXITCODE)" }

$setup = Get-ChildItem "dist\WindLite-*-setup.exe" | Sort-Object LastWriteTime | Select-Object -Last 1
$size = [math]::Round($setup.Length / 1MB, 1)
$files = (Get-ChildItem $dist -Recurse -File).Count
$bytes = [math]::Round((Get-ChildItem $dist -Recurse -File | Measure-Object Length -Sum).Sum / 1MB, 1)
Write-Host "`nDone ($Backend):" -ForegroundColor Green
Write-Host ("  portable   {0}  ({1:N0} files, {2} MB)" -f $dist, $files, $bytes)
Write-Host ("  installer  {0}  ({1} MB)" -f $setup.FullName, $size)
