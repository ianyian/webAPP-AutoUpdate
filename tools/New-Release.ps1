<#
.SYNOPSIS
  Build a release package webapp-<version>.zip on the build machine and put it in the share.

.NOTES
  Keep this file ASCII-only: Windows PowerShell 5.1 reads BOM-less UTF-8 as ANSI,
  so non-ASCII text (e.g. Chinese) breaks parsing.

.EXAMPLE
  .\tools\New-Release.ps1 -Version 1.0.3 -Notes "Fix login page" -OutDir \\BUILD-PC\releases

.EXAMPLE
  # Generate 3 fake packages for testing
  1..3 | ForEach-Object { .\tools\New-Release.ps1 -Version "1.0.$_" -Notes "Test package $_" }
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
$root   = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$client = Join-Path $root 'app\client'

# 1. Build the React client (version is baked in via VITE_APP_VERSION)
Push-Location $client
try {
    # Check for vite itself, not just the node_modules folder: a failed
    # npm install can leave a half-filled node_modules behind.
    if (-not (Test-Path 'node_modules\vite\package.json')) {
        Write-Host 'Installing client dependencies (npm ci)...'
        npm ci
        if ($LASTEXITCODE -ne 0) {
            throw 'npm ci failed. Behind a company proxy? See README section "npm SSL error".'
        }
    }
    $env:VITE_APP_VERSION = $Version
    npm run build
    if ($LASTEXITCODE -ne 0) { throw 'npm run build failed' }
}
finally {
    Remove-Item Env:VITE_APP_VERSION -ErrorAction SilentlyContinue
    Pop-Location
}

# 2. Assemble the package: version.json + server\ + client\
$stage = Join-Path ([IO.Path]::GetTempPath()) "webapp-$Version-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Path $stage | Out-Null
try {
    Copy-Item (Join-Path $root 'app\server') (Join-Path $stage 'server') -Recurse
    Copy-Item (Join-Path $client 'dist')     (Join-Path $stage 'client') -Recurse

    $info = [ordered]@{
        version = $Version
        builtAt = (Get-Date).ToString('o')
        builtOn = $env:COMPUTERNAME
        notes   = $Notes
    }
    # Write UTF-8 without BOM so Node can parse the JSON
    [IO.File]::WriteAllText((Join-Path $stage 'version.json'), ($info | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))

    # 3. Zip to a temp name, then rename, so the server never sees a half-written zip
    New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
    $zip = Join-Path (Resolve-Path $OutDir).Path "webapp-$Version.zip"
    $tmpZip = "$zip.partial.zip"
    if (Test-Path $tmpZip) { Remove-Item $tmpZip -Force }
    Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $tmpZip
    Move-Item $tmpZip $zip -Force
    Write-Host "Release package created: $zip" -ForegroundColor Green
}
finally {
    Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
}
