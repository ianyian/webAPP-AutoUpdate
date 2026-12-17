<#
.SYNOPSIS
  Build a Signal Central release package signalcentral-<version>.zip and put it in the release share.

.NOTES
  Keep this file ASCII-only: Windows PowerShell 5.1 reads BOM-less UTF-8 as ANSI,
  so non-ASCII text (e.g. Chinese) breaks parsing.

  The API and the React client run in one Node process (server.mjs serves dist\),
  so the launcher starts a single entry and there is nothing else to start.

  Package layout (what the launcher expects):
    version.json      {"version":"1.0.3","entry":"server.mjs",...}
    server.mjs, *.mjs, *.ps1, package.json, package-lock.json
    dist\             built React client
    node_modules\     runtime dependencies only (npm ci --omit=dev)

.EXAMPLE
  .\tools\New-SignalCentralRelease.ps1 -Version 1.0.3 -Notes "Fix overdue tiles" -OutDir \\BUILD-PC\releases

.EXAMPLE
  # Generate 3 fake packages for testing
  0..2 | ForEach-Object { .\tools\New-SignalCentralRelease.ps1 -Version "1.0.$_" -Notes "Test package 1.0.$_" }

.EXAMPLE
  # Same thing from SuTing\SignalCentralPortal
  npm run release -- -Version 1.0.3 -Notes "Fix overdue tiles"
#>
param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^\d+\.\d+\.\d+$')]
    [string]$Version,

    # Output folder (the release share). Defaults to sample-releases in this repo
    [string]$OutDir = (Join-Path $PSScriptRoot '..\sample-releases'),

    [string]$Notes = ''
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$app  = Join-Path $root 'SuTing\SignalCentralPortal'

# 1. Build the React client
Push-Location $app
try {
    # Check for vite itself, not just the node_modules folder: a failed
    # npm install can leave a half-filled node_modules behind.
    if (-not (Test-Path 'node_modules\vite\package.json')) {
        Write-Host 'Installing dependencies (npm ci)...'
        npm ci --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw 'npm ci failed. Behind a company proxy? See README section "npm SSL error".' }
    }
    $env:VITE_APP_VERSION = $Version
    npm run build
    if ($LASTEXITCODE -ne 0) { throw 'npm run build failed' }
}
finally {
    Remove-Item Env:VITE_APP_VERSION -ErrorAction SilentlyContinue
    Pop-Location
}

# 2. Assemble the package
$stage = Join-Path ([IO.Path]::GetTempPath()) "signalcentral-$Version-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Path $stage | Out-Null
try {
    Get-ChildItem -Path $app -File |
        Where-Object { ($_.Extension -in '.mjs', '.ps1' -and $_.Name -notlike '*.test.mjs' -and $_.Name -notlike '.*') -or
                       $_.Name -in 'package.json', 'package-lock.json' } |
        Copy-Item -Destination $stage
    Copy-Item (Join-Path $app 'dist') (Join-Path $stage 'dist') -Recurse

    # Runtime dependencies only (express, csv-parse, parse5, saxes); build tools stay out of the package
    Push-Location $stage
    try {
        npm ci --omit=dev --ignore-scripts --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw 'npm ci --omit=dev failed' }
    }
    finally { Pop-Location }

    $info = [ordered]@{
        version = $Version
        entry   = 'server.mjs'
        builtAt = (Get-Date).ToString('o')
        builtOn = $env:COMPUTERNAME
        notes   = $Notes
    }
    # Write UTF-8 without BOM so Node can parse the JSON
    [IO.File]::WriteAllText((Join-Path $stage 'version.json'), ($info | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))

    # 3. Zip to a temp name, then rename, so the server never sees a half-written zip
    New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
    $zip = Join-Path (Resolve-Path $OutDir).Path "signalcentral-$Version.zip"
    $tmpZip = "$zip.partial.zip"
    if (Test-Path $tmpZip) { Remove-Item $tmpZip -Force }
    $tar = if ($env:SystemRoot) { Join-Path $env:SystemRoot 'System32\tar.exe' } else { $null }
    if ($tar -and (Test-Path $tar)) {
        # tar.exe (Windows 10 / Server 2019+) is much faster than Compress-Archive for node_modules
        & $tar -a -c -f $tmpZip -C $stage .
        if ($LASTEXITCODE -ne 0) { throw 'tar failed to create the zip' }
    }
    else {
        Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $tmpZip
    }
    Move-Item $tmpZip $zip -Force
    Write-Host "Release package created: $zip" -ForegroundColor Green
}
finally {
    Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
}
