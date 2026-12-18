<#
.SYNOPSIS
  ONE-TIME cleanup of an old Signal Central install, before running
  Install-SignalCentral.ps1 again.

.DESCRIPTION
  Older versions of Install-SignalCentral.ps1 could be told to use
  "Default Web Site" as the Signal Central site. That pointed Default Web Site
  (and every application under it, e.g. BaaNMock, FAReports) at
  ...\iis-signalcentral, changed its app pool and replaced its bindings.

  This script, run once from an elevated Windows PowerShell 5.1 window:
    1. Backs up IIS (applicationHost.config) and the Signal Central settings
       folder (configuration.json etc.) to C:\SignalCentral-backup-<time>.
    2. Stops and removes every Windows service that runs the Signal Central
       launcher (e.g. SignalCentralPortal, SignalCentral).
    3. Puts Default Web Site back to %SystemDrive%\inetpub\wwwroot with
       DefaultAppPool, if it points at iis-signalcentral. Applications under it
       are not touched. If an https certificate is registered on port 443 but
       no site has an https binding, the https binding is added back.
    4. Removes IIS sites whose folder is iis-signalcentral (never Default Web
       Site) and the "Default Web Site" app pool the old script created, if no
       site or application uses it any more.
  Files are NOT deleted. It asks once before changing anything.

  Then install again:  .\tools\Install-SignalCentral.ps1
  (press Enter for site name SignalCentral and folder C:\SignalCentral;
  use another site port, e.g. 8080, because Default Web Site has 80).

  To undo the IIS part: Restore-WebConfiguration -Name <backup name printed below>

.EXAMPLE
  .\tools\Reset-SignalCentral.ps1
#>
#Requires -Version 5.1
#Requires -RunAsAdministrator

[CmdletBinding()]
param(
  # Extra service names to remove even if they are not recognised automatically.
  [string[]]$ServiceName = @('SignalCentralPortal', 'SignalCentral'),
  [string]$BackupRoot = "C:\SignalCentral-backup-$(Get-Date -Format yyyyMMdd-HHmmss)",
  # Skip the confirmation question.
  [switch]$Yes
)

$ErrorActionPreference = 'Stop'
function Write-Step([string]$Text) { Write-Host ''; Write-Host "==> $Text" -ForegroundColor Cyan }
function Write-Ok([string]$Text)   { Write-Host "    OK    $Text" -ForegroundColor Green }
function Write-Info([string]$Text) { Write-Host "          $Text" }
function Write-Warn2([string]$Text) { Write-Host "    WARN  $Text" -ForegroundColor Yellow }

# Stop-Service can wait forever when the service does not answer. Ask it to stop, wait up to
# $Seconds, then kill its process tree (NSSM + node launcher + app).
function Stop-ServiceHard([string]$Name, [int]$Seconds = 30) {
  $svc = Get-Service -Name $Name -ErrorAction SilentlyContinue
  if (-not $svc -or $svc.Status -eq 'Stopped') { return }
  try { $svc.Stop() } catch { }
  try { $svc.WaitForStatus('Stopped', [TimeSpan]::FromSeconds($Seconds)) } catch { }
  $svc.Refresh()
  if ($svc.Status -eq 'Stopped') { return }
  $procId = (Get-CimInstance Win32_Service -Filter ("Name='{0}'" -f $Name.Replace("'", "''"))).ProcessId
  if ($procId) {
    Write-Host "    WARN  Service $Name did not stop in $Seconds s, killing process $procId and its children." -ForegroundColor Yellow
    $ErrorActionPreference = 'Continue'
    & taskkill.exe /F /T /PID $procId 2>&1 | Out-Null
    $ErrorActionPreference = 'Stop'
  }
  try { $svc.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(15)) } catch { }
}

Write-Host 'Signal Central - ONE-TIME CLEANUP' -ForegroundColor Cyan

# ---------------------------------------------------------------- find what to clean
# Services: given names, plus any NSSM service whose parameters start launcher.js / config.signalcentral.json.
$services = @()
foreach ($svc in Get-CimInstance Win32_Service) {
  $params = ''
  $key = "HKLM:\SYSTEM\CurrentControlSet\Services\$($svc.Name)\Parameters"
  if (Test-Path $key) {
    $p = Get-ItemProperty -Path $key -ErrorAction SilentlyContinue
    if ($p -and $p.PSObject.Properties['AppParameters']) { $params = [string]$p.AppParameters }
    if ($p -and $p.PSObject.Properties['AppDirectory']) { $dir = [string]$p.AppDirectory } else { $dir = '' }
  } else { $dir = '' }
  $byName = $ServiceName -contains $svc.Name
  $byLauncher = ($params -match 'launcher\.js' -and $params -match 'signalcentral') -or ($svc.Name -like '*-ShareCheck' -and $params -match 'check-share')
  if ($byName -or $byLauncher) {
    $services += [pscustomobject]@{ Name = $svc.Name; State = $svc.State; Params = $params; Dir = $dir }
  }
}

# Settings folders to back up: <AppDirectory>\runtime\data, or dataDir from its config.
$dataDirs = @()
foreach ($s in $services) {
  if (-not $s.Dir) { continue }
  $cfgFile = Join-Path $s.Dir 'config.signalcentral.json'
  $d = Join-Path $s.Dir 'runtime\data'
  if (Test-Path -LiteralPath $cfgFile) {
    try {
      $cfg = Get-Content -Raw -LiteralPath $cfgFile | ConvertFrom-Json
      if ($cfg.PSObject.Properties['dataDir'] -and $cfg.dataDir) {
        $d = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($s.Dir, [string]$cfg.dataDir))
      } elseif ($cfg.PSObject.Properties['runtimeDir'] -and $cfg.runtimeDir) {
        $d = Join-Path ([System.IO.Path]::GetFullPath([System.IO.Path]::Combine($s.Dir, [string]$cfg.runtimeDir))) 'data'
      }
    } catch { Write-Warn2 "Could not read $cfgFile ($($_.Exception.Message))." }
  }
  if ((Test-Path -LiteralPath $d) -and ($dataDirs -notcontains $d)) { $dataDirs += $d }
}

Import-Module WebAdministration
$dws = Get-Item 'IIS:\Sites\Default Web Site' -ErrorAction SilentlyContinue
$dwsTaken = $dws -and ($dws.physicalPath -match 'iis-signalcentral')
$scSites = @(Get-Website | Where-Object { $_.Name -ne 'Default Web Site' -and $_.physicalPath -match 'iis-signalcentral' })

Write-Host ''
Write-Host 'This will:' -ForegroundColor Cyan
Write-Info "Back up IIS config and settings to $BackupRoot"
if ($services) { foreach ($s in $services) { Write-Info "Remove service $($s.Name) ($($s.State))  $($s.Dir)" } }
else { Write-Info 'No Signal Central service found.' }
foreach ($d in $dataDirs) { Write-Info "Back up settings folder $d" }
if ($dwsTaken) { Write-Info "Restore Default Web Site: folder $($dws.physicalPath) -> %SystemDrive%\inetpub\wwwroot, app pool $($dws.applicationPool) -> DefaultAppPool" }
elseif ($dws) { Write-Info "Default Web Site is fine ($($dws.physicalPath)), not changed." }
foreach ($s in $scSites) { Write-Info "Remove IIS site $($s.Name) ($($s.physicalPath))" }
Write-Info 'No files are deleted.'
if (-not $Yes) {
  $go = Read-Host 'Continue? [Y/n]'
  if ($go -and ($go.Trim() -notmatch '^(y|yes)$')) { Write-Host 'Cancelled.'; return }
}

# ---------------------------------------------------------------- 1. backup
Write-Step 'Backup'
New-Item -ItemType Directory -Force -Path $BackupRoot | Out-Null
$iisBackup = "BeforeSignalCentralCleanup-$(Get-Date -Format yyyyMMdd-HHmmss)"
Backup-WebConfiguration -Name $iisBackup | Out-Null
Copy-Item -Force -LiteralPath "$env:windir\System32\inetsrv\config\applicationHost.config" -Destination "$BackupRoot\applicationHost.config"
Write-Ok "IIS config backed up (Restore-WebConfiguration -Name $iisBackup to undo)."
$i = 0
foreach ($d in $dataDirs) {
  $i++
  $dest = "$BackupRoot\data$i"
  Copy-Item -Recurse -Force -LiteralPath $d -Destination $dest
  Write-Ok "Settings $d -> $dest"
}

# ---------------------------------------------------------------- 2. services
Write-Step 'Windows services'
foreach ($s in $services) {
  $svc = Get-Service -Name $s.Name -ErrorAction SilentlyContinue
  if (-not $svc) { continue }
  Stop-ServiceHard $s.Name
  $ErrorActionPreference = 'Continue'
  $out = & sc.exe delete $s.Name 2>&1
  $code = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  if ($code -eq 0) { Write-Ok "Removed service $($s.Name)." }
  else { Write-Warn2 "sc.exe delete $($s.Name) failed: $(($out | Out-String).Trim())" }
}
# Let node.exe started by the old service exit before files are touched again.
Start-Sleep -Seconds 2

# ---------------------------------------------------------------- 3. Default Web Site
Write-Step 'Default Web Site'
if ($dwsTaken) {
  if (-not (Test-Path 'IIS:\AppPools\DefaultAppPool')) { New-WebAppPool -Name 'DefaultAppPool' | Out-Null; Write-Ok 'Created DefaultAppPool.' }
  Set-ItemProperty 'IIS:\Sites\Default Web Site' -Name physicalPath -Value '%SystemDrive%\inetpub\wwwroot'
  Set-ItemProperty 'IIS:\Sites\Default Web Site' -Name applicationPool -Value 'DefaultAppPool'
  Write-Ok 'Folder and app pool restored. Applications under it were not changed.'

  # The old script replaced all bindings with http *:80. Re-add https if a certificate is still registered on 443.
  $hasHttps = @(Get-WebBinding -Protocol https | Where-Object { $_.bindingInformation -match ':443:' }).Count -gt 0
  $sslOn443 = @(Get-ChildItem IIS:\SslBindings -ErrorAction SilentlyContinue | Where-Object { $_.Port -eq 443 })
  if (-not $hasHttps -and $sslOn443.Count -gt 0) {
    New-WebBinding -Name 'Default Web Site' -Protocol https -Port 443 -IPAddress '*' | Out-Null
    Write-Ok 'Added https *:443 back (certificate on port 443 found).'
  }
  Start-Website -Name 'Default Web Site' -ErrorAction SilentlyContinue
} else {
  Write-Info 'Nothing to restore.'
}
Write-Info 'Current bindings of Default Web Site (compare with a server that was never changed):'
Get-WebBinding -Name 'Default Web Site' | ForEach-Object { Write-Info ("  {0}  {1}" -f $_.protocol, $_.bindingInformation) }

# ---------------------------------------------------------------- 4. leftover Signal Central sites / pool
Write-Step 'Leftover Signal Central IIS sites'
foreach ($s in $scSites) {
  $pool = $s.applicationPool
  Remove-Website -Name $s.Name
  Write-Ok "Removed site $($s.Name)."
  $inUse = @(Get-WebApplication | Where-Object { $_.applicationPool -eq $pool }).Count + @(Get-Website | Where-Object { $_.applicationPool -eq $pool }).Count
  if ($pool -and $pool -ne 'DefaultAppPool' -and $inUse -eq 0 -and (Test-Path "IIS:\AppPools\$pool")) { Remove-WebAppPool -Name $pool; Write-Ok "Removed app pool $pool." }
}
$oldPool = 'Default Web Site'
if (Test-Path "IIS:\AppPools\$oldPool") {
  $inUse = @(Get-WebApplication | Where-Object { $_.applicationPool -eq $oldPool }).Count + @(Get-Website | Where-Object { $_.applicationPool -eq $oldPool }).Count
  if ($inUse -eq 0) { Remove-WebAppPool -Name $oldPool; Write-Ok "Removed unused app pool '$oldPool'." }
  else { Write-Info "App pool '$oldPool' is still used by $inUse site(s)/application(s), kept." }
}

Write-Host ''
Write-Host 'Cleanup finished.' -ForegroundColor Green
Write-Host "Backup  $BackupRoot"
Write-Host 'Next:   check that BaaNMock, FAReports etc. open, then run  .\tools\Install-SignalCentral.ps1'
Write-Host '        (Enter for site name SignalCentral and folder C:\SignalCentral; site port e.g. 8080).'
if ($dataDirs) {
  Write-Host "After install: copy $BackupRoot\data1\configuration.json to C:\SignalCentral\runtime\data\ and Restart-Service SignalCentral."
}
Write-Host 'The old folder (e.g. C:\inetpub\wwwroot\SignalCentralPortal) can be deleted afterwards.'
