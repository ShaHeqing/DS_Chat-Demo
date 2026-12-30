# Builds the desktop shell and (unless -SkipInstaller) compiles the Inno Setup installer.
#
#   powershell -ExecutionPolicy Bypass -File desktop\build.ps1
#
# Requires the .NET SDK version pinned in global.json and, for the installer, Inno Setup.

param(
    [string]$Configuration = "Release",
    [string]$Runtime = "win-x64",
    [string]$DotnetPath = "",
    [string]$InnoSetupPath = "",
    [switch]$SkipInstaller
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent $root
$project = Join-Path $root "ChatDemo.Desktop\ChatDemo.Desktop.csproj"
$publishDir = Join-Path $root "dist\publish"
$globalJson = Get-Content (Join-Path $repoRoot "global.json") -Raw | ConvertFrom-Json
$expectedSdk = [string]$globalJson.sdk.version

# Locate a dotnet executable that resolves the pinned SDK in global.json. This avoids
# accidentally picking an older system-wide .NET SDK when a newer user-level SDK exists.
$candidates = @()
if ($DotnetPath) { $candidates += $DotnetPath }
if ($env:DOTNET_ROOT) { $candidates += (Join-Path $env:DOTNET_ROOT "dotnet.exe") }
$cmdDotnet = Get-Command dotnet.exe -ErrorAction SilentlyContinue
if ($cmdDotnet) { $candidates += $cmdDotnet.Source }
if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA "dotnet\dotnet.exe") }

$dotnet = $null
foreach ($candidate in ($candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique)) {
    Push-Location $repoRoot
    try { $ver = (& $candidate --version 2>$null | Out-String).Trim() } catch { $ver = "" } finally { Pop-Location }
    if ($ver -eq $expectedSdk) { $dotnet = (Resolve-Path $candidate).Path; break }
}
if (-not $dotnet) {
    throw ".NET SDK $expectedSdk (pinned in global.json) was not found. Install it or pass -DotnetPath <path-to-dotnet.exe>."
}

$dotnetRootDir = Split-Path -Parent $dotnet
$env:DOTNET_ROOT = $dotnetRootDir
$env:PATH = $dotnetRootDir + ";" + $env:PATH
$env:DOTNET_CLI_TELEMETRY_OPTOUT = "1"
$env:DOTNET_NOLOGO = "1"
Write-Host "Using .NET SDK $expectedSdk at $dotnet"

# Always publish into a clean directory so removed hashed chunks are never repackaged.
if (Test-Path $publishDir) {
    Remove-Item -LiteralPath $publishDir -Recurse -Force
}

& $dotnet restore $project -r $Runtime --locked-mode
if ($LASTEXITCODE -ne 0) { throw "dotnet restore (locked mode) failed" }

& $dotnet publish $project -c $Configuration -r $Runtime --no-restore --self-contained true `
    -p:PublishSingleFile=true `
    -p:IncludeNativeLibrariesForSelfExtract=true `
    -p:EnableCompressionInSingleFile=true `
    -p:DebugType=none -p:DebugSymbols=false `
    -o $publishDir
if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed" }

# Bundle root license and verbatim third-party notices inside the desktop payload.
$licensesOut = Join-Path $publishDir "Licenses"
New-Item -ItemType Directory -Force -Path $licensesOut | Out-Null
foreach ($name in @("LICENSE", "THIRD_PARTY_NOTICES")) {
    $src = Join-Path $repoRoot $name
    if (-not (Test-Path $src)) { throw "Missing required license file: $src" }
    Copy-Item -LiteralPath $src -Destination (Join-Path $licensesOut $name) -Force
}

if ($SkipInstaller) {
    Write-Host "Skipped installer. Payload is in $publishDir"
    exit 0
}

$isccCandidates = @()
if ($InnoSetupPath) { $isccCandidates += $InnoSetupPath }
if ($env:ISCC_PATH) { $isccCandidates += $env:ISCC_PATH }
$isccCandidates += @(
    "$env:LOCALAPPDATA\Programs\Inno Setup 7\ISCC.exe",
    "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
    "${env:ProgramFiles(x86)}\Inno Setup 7\ISCC.exe",
    "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
    "${env:ProgramFiles}\Inno Setup 7\ISCC.exe",
    "${env:ProgramFiles}\Inno Setup 6\ISCC.exe"
)
$iscc = $isccCandidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $iscc) {
    $cmd = Get-Command ISCC.exe -ErrorAction SilentlyContinue
    if ($cmd) { $iscc = $cmd.Source }
}
if (-not $iscc) {
    Write-Warning "ISCC.exe (Inno Setup) not found; skipping installer. Payload is in $publishDir"
    exit 0
}

& $iscc (Join-Path $root "installer.iss")
if ($LASTEXITCODE -ne 0) { throw "ISCC failed" }
Write-Host "Installer written to $(Join-Path $root 'dist')"
