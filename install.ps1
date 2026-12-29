# PinoBot one-line installer for Windows (PowerShell)
# Usage:
#   irm https://raw.githubusercontent.com/Miseat/PinoBot/main/install.ps1 | iex
# Optional env vars:
#   PINOBOT_VERSION   (e.g. v0.1.0; defaults to latest release including pre-release)
#   PINOBOT_HOME      (defaults to $HOME\.pinobot)
#   PINOBOT_NO_PATH=1 (skip updating User PATH)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Repo = "Miseat/PinoBot"
$DefaultVersion = "v0.1.0"
$InstallHome = if ($env:PINOBOT_HOME) { $env:PINOBOT_HOME } else { Join-Path $HOME ".pinobot" }
$AppDir = Join-Path $InstallHome "app"
$BinDir = Join-Path $InstallHome "bin"
$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("pinobot-install-" + [Guid]::NewGuid().ToString("N"))

Write-Host "==> PinoBot installer (Windows)" -ForegroundColor Cyan

# 1. Verify Node.js >= 22.5.0
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    throw "Node.js is required (>= 22.5.0). Install it from https://nodejs.org/ and re-run this script."
}
$nodeVerRaw = (& node -v).Trim()
$parts = $nodeVerRaw.TrimStart("v").Split(".")
$nodeMajor = [int]$parts[0]
$nodeMinor = if ($parts.Length -gt 1) { [int]$parts[1] } else { 0 }
if ($nodeMajor -lt 22 -or ($nodeMajor -eq 22 -and $nodeMinor -lt 5)) {
    throw "Node.js $nodeVerRaw is too old. PinoBot requires Node.js >= 22.5.0."
}
Write-Host "    Node.js $nodeVerRaw OK"

# 2. Resolve target version (supports pre-releases via /releases?per_page=1)
$Version = $env:PINOBOT_VERSION
if (-not $Version) {
    try {
        $headers = @{ "User-Agent" = "PinoBot-Installer" }
        $releases = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases?per_page=1" -Headers $headers -TimeoutSec 15
        if ($releases -and $releases[0].tag_name) {
            $Version = [string]$releases[0].tag_name
        }
    } catch {
        Write-Host "    Could not query latest release API, falling back to $DefaultVersion" -ForegroundColor Yellow
    }
}
if (-not $Version) {
    $Version = $DefaultVersion
}
if (-not $Version.StartsWith("v")) {
    $Version = "v$Version"
}

$ArchiveName = "pinobot-$Version-runtime.zip"
$BaseUrl = "https://github.com/$Repo/releases/download/$Version"
$ZipUrl = "$BaseUrl/$ArchiveName"
$SumsUrl = "$BaseUrl/SHA256SUMS.txt"

Write-Host "    Target version: $Version"
Write-Host "    Install home  : $InstallHome"

New-Item -ItemType Directory -Force -Path $TempDir | Out-Null
try {
    $ZipPath = Join-Path $TempDir $ArchiveName
    $SumsPath = Join-Path $TempDir "SHA256SUMS.txt"
    $ExtractDir = Join-Path $TempDir "extract"

    Write-Host "==> Downloading $ArchiveName ..."
    Invoke-WebRequest -Uri $ZipUrl -OutFile $ZipPath -UseBasicParsing
    Invoke-WebRequest -Uri $SumsUrl -OutFile $SumsPath -UseBasicParsing

    # 3. Verify SHA-256
    $expectedHash = $null
    foreach ($line in (Get-Content -Path $SumsPath)) {
        if ($line -match "^\s*([0-9a-fA-F]{64})\s+\*?$([regex]::Escape($ArchiveName))\s*$") {
            $expectedHash = $Matches[1].ToLowerInvariant()
            break
        }
    }
    if (-not $expectedHash) {
        throw "SHA256 entry for $ArchiveName not found in SHA256SUMS.txt"
    }
    $actualHash = (Get-FileHash -Path $ZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -ne $expectedHash) {
        throw "SHA256 mismatch! Expected $expectedHash, got $actualHash"
    }
    Write-Host "    SHA256 verified OK"

    # 4. Extract and replace ONLY app dir (preserve data/secrets/user-plugins)
    New-Item -ItemType Directory -Force -Path $ExtractDir | Out-Null
    Expand-Archive -Path $ZipPath -DestinationPath $ExtractDir -Force
    $RuntimeSrc = Join-Path $ExtractDir "pinobot-runtime"
    if (-not (Test-Path (Join-Path $RuntimeSrc "bin\pinobot.js"))) {
        throw "Invalid runtime archive layout: missing pinobot-runtime\bin\pinobot.js"
    }

    New-Item -ItemType Directory -Force -Path $InstallHome | Out-Null
    if (Test-Path $AppDir) {
        Remove-Item -Recurse -Force $AppDir
    }
    Move-Item -Path $RuntimeSrc -Destination $AppDir

    # 5. Create CLI shim pinobot.cmd
    New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
    $ShimPath = Join-Path $BinDir "pinobot.cmd"
    $ShimContent = "@echo off`r`nnode --no-warnings `"%~dp0..\app\bin\pinobot.js`" %*`r`n"
    [System.IO.File]::WriteAllText($ShimPath, $ShimContent, [System.Text.Encoding]::ASCII)

    # 6. Update User PATH idempotently unless skipped
    if ($env:PINOBOT_NO_PATH -ne "1") {
        $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
        $entries = @()
        if ($userPath) {
            $entries = $userPath.Split(";") | Where-Object { $_ -and $_.Trim() -ne "" }
        }
        $normalizedBin = $BinDir.TrimEnd("\")
        $alreadyPresent = $entries | Where-Object { $_.TrimEnd("\") -ieq $normalizedBin }
        if (-not $alreadyPresent) {
            $newUserPath = (@($entries) + $BinDir) -join ";"
            [Environment]::SetEnvironmentVariable("Path", $newUserPath, "User")
            Write-Host "    Added $BinDir to User PATH"
        }
        $procEntries = ($env:PATH -split ";") | Where-Object { $_ -and $_.TrimEnd("\") -ieq $normalizedBin }
        if (-not $procEntries) {
            $env:PATH = "$BinDir;$env:PATH"
        }
    }

    Write-Host ""
    Write-Host "PinoBot $Version installed successfully!" -ForegroundColor Green
    Write-Host "Run these commands to get started:"
    Write-Host "  pinobot                 # Start console at http://127.0.0.1:3210"
    Write-Host "  pinobot --port 5140     # Start on custom port"
    Write-Host "  pinobot doctor          # Check environment"
    Write-Host "  pinobot --version       # Print version"
    Write-Host "(Open a new terminal if 'pinobot' is not recognized yet.)"
} finally {
    if (Test-Path $TempDir) {
        Remove-Item -Recurse -Force $TempDir -ErrorAction SilentlyContinue
    }
}
