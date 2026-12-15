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
    [string]$Iscc = "C:\Program Files (x86)\Inno Setup 6\ISCC.exe",
    [string]$Python = "python"   # interpreter that has nuitka + runtime deps
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root
$t0 = Get-Date

function Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }

# --- progress bar helpers ---------------------------------------------------
function Format-Bar([int]$done, [int]$total, [int]$width = 28) {
    if ($total -lt 1) { $total = 1 }
    $pct = [int][math]::Floor([math]::Min(100.0, $done * 100.0 / $total))
    $fill = [int][math]::Floor($width * $pct / 100.0)
    return ("[{0}{1}] {2,3}%" -f ("#" * $fill), ("-" * ($width - $fill)), $pct)
}

function Show-Bar([int]$done, [int]$total, [string]$suffix = "") {
    $line = "    " + (Format-Bar $done $total)
    if ($suffix) { $line += "  " + $suffix }
    Write-Host ("`r" + $line.PadRight(78)) -NoNewline
}

# Run Nuitka in the background while polling the generated object files so the
# console shows a live compile progress bar instead of a wall of scons output.
function Run-Nuitka([string]$outLog, [string]$errLog) {
    $watch = Join-Path $root "build\nuitka\app.build"
    $start = Get-Date
    $spin = @("|", "/", "-", "\")
    $i = 0
    $argsList = @(
        "-m", "nuitka", "--standalone", "--assume-yes-for-downloads",
        "--windows-console-mode=disable",
        "--windows-icon-from-ico=assets\icon.ico",
        "--include-data-dir=web=web", "--include-data-dir=assets=assets",
        "--include-module=backend.quickopen",
        "--output-dir=build\nuitka", "--output-filename=WindLite.exe",
        "--company-name=WindLite", "--product-name=WindLite",
        "--file-version=1.0.1", "--product-version=1.0.1",
        "--file-description=WindLite", "app.py"
    )
    # Start-Process loses ExitCode when it does the redirection itself (and with
    # -NoNewWindow), so let a tiny .cmd wrapper redirect inside the child and
    # keep the process handle here for the exit code.
    $bat = Join-Path $env:TEMP "windlite_nuitka_run.cmd"
    $quotedArgs = ($argsList | ForEach-Object { if ($_ -match '\s') { '"{0}"' -f $_ } else { $_ } }) -join " "
    Set-Content -Path $bat -Encoding ASCII -Value @(
        "@echo off",
        ('"{0}" {1} 1>"{2}" 2>"{3}"' -f $script:Python, $quotedArgs, $outLog, $errLog)
    )
    Remove-Item $outLog, $errLog -ErrorAction SilentlyContinue
    $p = Start-Process -FilePath $bat -PassThru -WindowStyle Hidden
    while ($true) {
        Start-Sleep -Milliseconds 400
        $p.Refresh()
        $cs = @(); $objs = @()
        if (Test-Path $watch) {
            $cs = [System.IO.Directory]::GetFiles($watch, "*.c")
            $objs = [System.IO.Directory]::GetFiles($watch, "*.o")
        }
        if ($cs.Count -gt 0) {
            $done = 0
            foreach ($f in $objs) {
                try { if ([System.IO.File]::GetLastWriteTime($f) -ge $start) { $done++ } } catch { }
            }
            $el = (Get-Date) - $start
            Show-Bar $done $cs.Count ("{0}:{1:00} elapsed" -f [int]$el.TotalMinutes, $el.Seconds)
        } else {
            Write-Host ("`r    analysing / generating C code " + $spin[$i % 4] + "   ") -NoNewline
            $i++
        }
        if ($p.HasExited) { break }
    }
    Show-Bar 1 1 ("done in {0:N0}s" -f ((Get-Date) - $start).TotalSeconds)
    Write-Host ""
    $p.WaitForExit()
    $code = $p.ExitCode
    Remove-Item $bat -ErrorAction SilentlyContinue
    $built = Join-Path $root "build\nuitka\app.dist\WindLite.exe"
    if ($null -eq $code) {
        # some hosts do not expose the exit code at all: trust the artifact
        $fresh = (Test-Path $built) -and ((Get-Item $built).LastWriteTime -ge $start)
        if ($fresh) { return }
        $code = "unknown"
    }
    if ($code -ne 0) {
        Write-Host "`nNuitka failed (exit $code). Last output lines:" -ForegroundColor Red
        if (Test-Path $outLog) { Get-Content $outLog -Tail 60 | Write-Host }
        if (Test-Path $errLog) { Get-Content $errLog -Tail 30 | Write-Host }
        throw "Nuitka failed (exit $code)"
    }
}

$dist = Join-Path $root "dist\WindLite"

if (-not $SkipExe) {
    if ($Backend -eq "nuitka") {
        Step "[1/3] Nuitka (compile to C) -> build\nuitka\app.dist"
        $outLog = Join-Path $env:TEMP "windlite_nuitka_stdout.log"
        $errLog = Join-Path $env:TEMP "windlite_nuitka_stderr.log"
        Run-Nuitka $outLog $errLog
        $src = Join-Path $root "build\nuitka\app.dist"
    } else {
        Step "[1/3] PyInstaller -> dist\WindLite"
        & $Python -m PyInstaller --noconfirm --clean packaging\WindLite.spec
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
Step "[2/3] Smoke test (start, /api/ping, --quit)"
$env:WLITE_NO_WINDOW = "1"
$env:WLITE_NO_TRAY = "1"
# Isolate the test from a WindLite the builder may be running right now: a
# throw-away home means a separate runtime.json / sessions.json, and
# --no-handoff stops the exe from exiting when the live instance answers on
# the default port (that used to make the smoke test fail on dev machines).
$prevUp = $env:USERPROFILE; $prevHome = $env:HOME
$testHome = Join-Path $env:TEMP "windlite_smoke_home"
Remove-Item $testHome -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $testHome | Out-Null
$env:USERPROFILE = $testHome
$env:HOME = $testHome
$state = Join-Path $testHome ".windterm-lite\runtime.json"
try {
    $p = Start-Process $exe -ArgumentList "--resident", "--no-handoff" -PassThru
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
} finally {
    $env:USERPROFILE = $prevUp
    $env:HOME = $prevHome
    Remove-Item $testHome -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Host "     smoke ok" -ForegroundColor Green

if (-not (Test-Path $Iscc)) { throw "Inno Setup compiler not found: $Iscc" }
Step "[3/3] Inno Setup -> installer (Chinese UI)"
& $Iscc "installer\windlite.iss"
if ($LASTEXITCODE -ne 0) { throw "ISCC failed (exit $LASTEXITCODE)" }

$setup = Get-ChildItem "dist\WindLite-*-setup.exe" | Sort-Object LastWriteTime | Select-Object -Last 1
$size = [math]::Round($setup.Length / 1MB, 1)
$files = (Get-ChildItem $dist -Recurse -File).Count
$bytes = [math]::Round((Get-ChildItem $dist -Recurse -File | Measure-Object Length -Sum).Sum / 1MB, 1)
Write-Host "`nDone ($Backend):" -ForegroundColor Green
Write-Host ("  portable   {0}  ({1:N0} files, {2} MB)" -f $dist, $files, $bytes)
Write-Host ("  installer  {0}  ({1} MB)" -f $setup.FullName, $size)
Write-Host ("  elapsed    {0:N0}s" -f ((Get-Date) - $t0).TotalSeconds)
