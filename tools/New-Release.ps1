<#
.SYNOPSIS
  在打包机上生成一个发布包 webapp-<版本>.zip，并放到共享目录。

.EXAMPLE
  .\tools\New-Release.ps1 -Version 1.0.3 -Notes "修复登录页" -OutDir \\BUILD-PC\releases

.EXAMPLE
  # 一次生成 3 个假发布包用于测试
  1..3 | ForEach-Object { .\tools\New-Release.ps1 -Version "1.0.$_" -Notes "测试包 $_" }
#>
param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^\d+\.\d+\.\d+$')]
    [string]$Version,

    # 发布包输出目录（共享目录），默认是仓库里的 sample-releases
    [string]$OutDir = (Join-Path $PSScriptRoot '..\sample-releases'),

    [string]$Notes = ''
)

$ErrorActionPreference = 'Stop'
$root   = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$client = Join-Path $root 'app\client'

# 1. 构建 React 前端（版本号通过环境变量写进前端代码）
Push-Location $client
try {
    if (-not (Test-Path 'node_modules')) {
        npm install
        if ($LASTEXITCODE -ne 0) { throw 'npm install 失败' }
    }
    $env:VITE_APP_VERSION = $Version
    npm run build
    if ($LASTEXITCODE -ne 0) { throw 'npm run build 失败' }
}
finally {
    Remove-Item Env:VITE_APP_VERSION -ErrorAction SilentlyContinue
    Pop-Location
}

# 2. 组装发布包目录: version.json + server\ + client\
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
    # 写无 BOM 的 UTF-8，避免 JSON 解析问题
    [IO.File]::WriteAllText((Join-Path $stage 'version.json'), ($info | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))

    # 3. 压缩。先写临时文件再改名，避免服务器读到写了一半的 zip
    New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
    $zip = Join-Path (Resolve-Path $OutDir).Path "webapp-$Version.zip"
    $tmpZip = "$zip.partial.zip"
    if (Test-Path $tmpZip) { Remove-Item $tmpZip -Force }
    Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $tmpZip
    Move-Item $tmpZip $zip -Force
    Write-Host "已生成发布包: $zip" -ForegroundColor Green
}
finally {
    Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
}
