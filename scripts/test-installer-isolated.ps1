# Isolated installer integration test. Never touches the production AppId or user data dir.
# Verifies:
#   1. Missing WebView2 (simulated) aborts setup non-zero before files/registry are written.
#   2. Clean install lays down loose wwwroot/scripts/Licenses (20 TTFs included).
#   3. Upgrade removes stale content-hashed JS/CSS and obsolete scripts/licenses.
#   4. Uninstall removes test install and test registry entry, leaves external user data alone.
#   5. Production uninstall registry entry is unchanged.

param(
    [string]$InnoSetupPath = "",
    [int]$VersionTimeoutSec = 180
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$desktopDir = Join-Path $repoRoot "desktop"
$issPath = Join-Path $desktopDir "installer.iss"
$publishWww = Join-Path $desktopDir "dist\publish\wwwroot"

if (-not $InnoSetupPath) {
    $candidates = @(
        "$env:LOCALAPPDATA\Programs\Inno Setup 7\ISCC.exe",
        "${env:ProgramFiles(x86)}\Inno Setup 7\ISCC.exe",
        "${env:ProgramFiles}\Inno Setup 7\ISCC.exe"
    )
    $InnoSetupPath = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
}
if (-not $InnoSetupPath -or -not (Test-Path $InnoSetupPath)) {
    throw "ISCC.exe not found; pass -InnoSetupPath"
}

function Quote-Win32Arg([string]$Arg) {
    if ($null -eq $Arg) { return '""' }
    if ($Arg -notmatch '[\s"]' -and $Arg.Length -gt 0) { return $Arg }
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append('"')
    $backslashes = 0
    foreach ($ch in $Arg.ToCharArray()) {
        if ($ch -eq '\') { $backslashes++ }
        elseif ($ch -eq '"') {
            [void]$sb.Append(('\' * ($backslashes * 2 + 1)))
            [void]$sb.Append('"')
            $backslashes = 0
        } else {
            if ($backslashes -gt 0) { [void]$sb.Append(('\' * $backslashes)); $backslashes = 0 }
            [void]$sb.Append($ch)
        }
    }
    if ($backslashes -gt 0) { [void]$sb.Append(('\' * ($backslashes * 2))) }
    [void]$sb.Append('"')
    return $sb.ToString()
}

function Invoke-NativeProcess([string]$FilePath, [string[]]$Arguments, [int]$TimeoutSec = 180, [switch]$ShowOutput) {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $FilePath
    $psi.Arguments = (($Arguments | ForEach-Object { Quote-Win32Arg $_ }) -join ' ')
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $enc = [System.Text.Encoding]::UTF8
    $psi.StandardOutputEncoding = $enc
    $psi.StandardErrorEncoding = $enc
    $p = [System.Diagnostics.Process]::Start($psi)
    $soTask = $p.StandardOutput.ReadToEndAsync()
    $seTask = $p.StandardError.ReadToEndAsync()
    if (-not $p.WaitForExit($TimeoutSec * 1000)) {
        try { $p.Kill() } catch {}
        throw "Process timed out after ${TimeoutSec}s: $FilePath $($Arguments -join ' ')"
    }
    $so = $soTask.Result
    $se = $seTask.Result
    if ($ShowOutput) {
        if ($so) { Write-Host $so }
        if ($se) { Write-Host $se }
    }
    return [pscustomobject]@{ ExitCode = $p.ExitCode; StdOut = $so; StdErr = $se }
}

$prodKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{6DD9C354-9133-49C3-914B-A44819FF96A1}_is1'
function Get-UninstallSnapshot([string]$Path) {
    if (-not (Test-Path $Path)) { return "<absent>" }
    $p = Get-ItemProperty -LiteralPath $Path
    return (@($p.DisplayVersion, $p.InstallLocation, $p.UninstallString, $p.URLInfoAbout, $p.HelpLink, $p.URLUpdateInfo) -join "|")
}
$prodBefore = Get-UninstallSnapshot $prodKey

$testGuid = ([guid]::NewGuid().ToString().ToUpperInvariant())
$testKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{$testGuid}_is1"
$tempRoot = Join-Path $env:TEMP "chatdemo-installer-test-$testGuid"
$buildOut = Join-Path $tempRoot "build"
$abortDir = Join-Path $tempRoot "abort-install"
$installDir = Join-Path $tempRoot "installed"
$externalData = Join-Path $tempRoot "external-user-data"
New-Item -ItemType Directory -Force -Path $buildOut, $externalData | Out-Null
$sentinel = Join-Path $externalData "user-data-sentinel.txt"
Set-Content -Path $sentinel -Value "must-survive" -Encoding ascii

function Assert-InstalledTree() {
    $srcRoot = (Resolve-Path $publishWww).Path
    $srcCount = (Get-ChildItem -Recurse -File $publishWww).Count
    $instWww = Join-Path $installDir "wwwroot"
    $instFiles = Get-ChildItem -Recurse -File $instWww
    if ($instFiles.Count -ne $srcCount) {
        throw "Installed wwwroot file count $($instFiles.Count) != source $srcCount"
    }
    $ttfs = Get-ChildItem -File (Join-Path $instWww "static\media\*.ttf") -ErrorAction SilentlyContinue
    if ($ttfs.Count -ne 20) { throw "Expected 20 loose TTF files in installed wwwroot, got $($ttfs.Count)" }
    foreach ($n in @("LICENSE", "THIRD_PARTY_NOTICES")) {
        if (-not (Test-Path (Join-Path $installDir "Licenses\$n"))) { throw "Installed Licenses missing $n" }
    }
    if (-not (Test-Path (Join-Path $installDir "ChatDemo.exe"))) { throw "Installed ChatDemo.exe missing" }
    $srcRels = Get-ChildItem -Recurse -File $publishWww | ForEach-Object { $_.FullName.Substring($srcRoot.Length) }
    foreach ($rel in $srcRels) {
        if (-not (Test-Path (Join-Path $instWww $rel))) { throw "Missing asset after install/upgrade: $rel" }
    }
}

try {
    Write-Host "Compiling test installer for isolated AppId {$testGuid} ..."
    $rcc = Invoke-NativeProcess $InnoSetupPath @("-o$buildOut", "-dMyAppIdFull={{$testGuid}", $issPath) 120 $true
    if ($rcc.ExitCode -ne 0) { throw "Test ISCC compile failed exit $($rcc.ExitCode)`nSTDOUT:`n$($rcc.StdOut)`nSTDERR:`n$($rcc.StdErr)" }
    $issContent = Get-Content $issPath -Raw
    if ($issContent -notmatch '#define MyAppVersion "([^"]+)"') { throw "Cannot read MyAppVersion" }
    $ver = $Matches[1]
    $testSetup = Join-Path $buildOut "ChatDemo-Setup-v$ver.exe"
    if (-not (Test-Path $testSetup)) { throw "Test setup EXE missing: $testSetup" }

    # 1. Missing WebView2 must abort non-zero and write nothing.
    $rAbort = Invoke-NativeProcess $testSetup @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCANCEL', "/DIR=$abortDir", '/NOICONS', '/SimulateMissingWebView2') 60
    if ($rAbort.ExitCode -eq 0) { throw "Expected non-zero exit for simulated missing WebView2, got 0" }
    if (Test-Path (Join-Path $abortDir "ChatDemo.exe")) { throw "Files were written despite missing WebView2 abort" }
    if (Test-Path $testKey) { throw "Uninstall registry written despite missing WebView2 abort" }
    Write-Host "PASS: Missing WebView2 aborts installation (exit code $($rAbort.ExitCode))."

    # 2. Clean install.
    $r1 = Invoke-NativeProcess $testSetup @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/DIR=$installDir", '/NOICONS') $VersionTimeoutSec
    if ($r1.ExitCode -ne 0) { throw "Initial test install failed exit $($r1.ExitCode): $($r1.StdOut) $($r1.StdErr)" }
    Assert-InstalledTree
    if (-not (Test-Path $testKey)) { throw "Test uninstall key missing: $testKey" }
    $up = Get-ItemProperty -LiteralPath $testKey
    if ($up.DisplayVersion -ne $ver) { throw "Uninstall DisplayVersion $($up.DisplayVersion) != $ver" }
    if ($up.URLInfoAbout -ne 'https://github.com/ShaHeqing/DS_Chat-Demo') { throw "Unexpected URLInfoAbout: $($up.URLInfoAbout)" }
    if ($up.UninstallString -like '*DS_Chat-Demo_M*' -or $up.URLInfoAbout -like '*_M*') { throw "Stale _M URL found in uninstall entry" }
    Write-Host "PASS: Clean isolated install (version $ver, loose TTFs and Licenses present)."

    # 3. Simulate old hashed bundle leftovers then upgrade.
    $staleJs = Join-Path $installDir "wwwroot\static\js\main.stale000000.js"
    $staleCss = Join-Path $installDir "wwwroot\static\css\main.stale000000.css"
    $staleScript = Join-Path $installDir "scripts\obsolete_injected_old.js"
    $staleLic = Join-Path $installDir "Licenses\OLD_LICENSE.txt"
    Set-Content $staleJs "stale" -Encoding ascii
    Set-Content $staleCss "stale" -Encoding ascii
    Set-Content $staleScript "stale" -Encoding ascii
    Set-Content $staleLic "stale" -Encoding ascii
    $r2 = Invoke-NativeProcess $testSetup @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/DIR=$installDir", '/NOICONS') $VersionTimeoutSec
    if ($r2.ExitCode -ne 0) { throw "Upgrade test install failed exit $($r2.ExitCode)" }
    foreach ($f in @($staleJs, $staleCss, $staleScript, $staleLic)) {
        if (Test-Path $f) { throw "Stale file survived upgrade: $f" }
    }
    Assert-InstalledTree
    Write-Host "PASS: Upgrade removed all stale JS/CSS/scripts/Licenses and preserved current tree."

    # 4. Uninstall test app; external data must survive, production key unchanged.
    $unins = Join-Path $installDir "unins000.exe"
    if (-not (Test-Path $unins)) { throw "unins000.exe missing before uninstall" }
    $rU = Invoke-NativeProcess $unins @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART') 60
    $deadline = (Get-Date).AddSeconds(60)
    while ((Test-Path $testKey) -and ((Get-Date) -lt $deadline)) {
        Start-Sleep -Milliseconds 500
    }
    if (Test-Path $testKey) { throw "Test uninstall registry key still present after uninstall (exit $($rU.ExitCode))" }
    if (-not (Test-Path $sentinel)) { throw "External user data sentinel was deleted by uninstaller!" }
    $prodAfter = Get-UninstallSnapshot $prodKey
    if ($prodBefore -ne $prodAfter) { throw "Production uninstall registry changed! Before='$prodBefore' After='$prodAfter'" }
    Write-Host "PASS: Uninstall removed only test app; external data and production entry untouched."
    Write-Output "ALL ISOLATED INSTALLER TESTS PASSED (AppId {$testGuid})"
    $global:LASTEXITCODE = 0
    exit 0
}
finally {
    try {
        $u = Join-Path $installDir "unins000.exe"
        if (Test-Path $u) { $null = Invoke-NativeProcess $u @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART') 30 }
    } catch {}
    Start-Sleep -Seconds 1
    if (Test-Path $testKey) { Remove-Item -LiteralPath $testKey -Recurse -Force -ErrorAction SilentlyContinue }
    if (Test-Path $tempRoot) { Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue }
}
