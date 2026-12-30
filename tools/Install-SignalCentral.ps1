<#
.SYNOPSIS
  One-time production install of Signal Central on a Windows IIS server.

.DESCRIPTION
  Run once, from an elevated Windows PowerShell 5.1 window, on the IIS server.
  It asks for each setting (Enter keeps the default shown in [ ]), shows which
  account must be given read access to the release share, then does everything
  that used to be done by hand:

    1. Checks Node.js (18+); installs it from -OfflineDir if a node msi is there.
    2. Checks IIS, Windows Authentication, HTTP Tracing, ASP.NET 4.x, URL Rewrite
       and ARR (installs missing IIS role services/modules), enables the ARR proxy
       and allows the identity forwarding server variable.
    3. Copies launcher\launcher.js and iis-signalcentral\ to -InstallDir and
       writes config.signalcentral.json (releaseShare = -ReleaseShare, or the
       local folder <InstallDir>\releases when no share is given).
    4. Gets NSSM (uses -NssmPath, nssm.exe on PATH, or downloads it).
    5. Tests, AS THE SERVICE ACCOUNT, that the release share can be read, and
       says exactly which account to grant if it cannot.
    6. Installs the launcher as an auto-start Windows service under the chosen
       account (the password is asked for in a secure prompt, never typed on
       the command line).
    7. Creates the IIS application pool (.NET CLR v4.0, Integrated) + site that
       reverse-proxies to the Node port; App_Code\ForwardIdentityModule.cs
       forwards the Windows-authenticated user as X-IIS-User.
    8. Starts the service and verifies /api/version directly and through IIS;
       if identity forwarding fails, captures a one-request IIS rewrite trace.

  The script is idempotent: running it again updates the existing service,
  config and site instead of failing. Settings and data under the data
  directory are never touched.

  Uninstall:  .\Install-SignalCentral.ps1 -Uninstall
  asks for the Windows service and IIS site names, then removes that service,
  site and same-named app pool. Files and data are kept.

.EXAMPLE
  .\tools\Install-SignalCentral.ps1
  Asks for every setting.

.EXAMPLE
  .\tools\Install-SignalCentral.ps1 -ReleaseShare \\BUILD-PC\releases -ServiceAccount CORP\svc-signalcentral

.EXAMPLE
  .\tools\Install-SignalCentral.ps1 -ReleaseShare \\BUILD-PC\releases -ServiceAccount CORP\svc-signalcentral -InstallDir D:\SignalCentral -SitePort 8088

.EXAMPLE
  .\tools\Install-SignalCentral.ps1 -Uninstall

.EXAMPLE
  .\tools\Install-SignalCentral.ps1 -Uninstall -ServiceName SignalCentralTest -SiteName SignalCentralTest -AcceptDefaults
#>
#Requires -Version 5.1
#Requires -RunAsAdministrator

[CmdletBinding()]
param(
  # Folder with the signalcentral-x.y.z.zip packages: normally the build machine's share, e.g. \\BUILD-PC\releases.
  # Optional: when empty, a local folder <InstallDir>\releases is created; copy packages into it by hand.
  [string]$ReleaseShare = '',

  # Windows account the service runs as, e.g. CORP\svc-signalcentral or .\localuser.
  # Leave empty to run as LocalSystem (then network shares are accessed as the computer account DOMAIN\SERVER$).
  # Group managed service accounts (ending in $) need no password.
  [string]$ServiceAccount = '',

  # Optional: pass a credential object instead of being prompted (for automation).
  [System.Management.Automation.PSCredential]$ServiceCredential,

  [string]$InstallDir = 'C:\SignalCentral',
  [string]$ServiceName = 'SignalCentral',
  [int]$Port = 3002,

  [string]$SiteName = 'SignalCentral',
  # IIS site port. 8099 by default because 80 usually belongs to Default Web Site.
  [int]$SitePort = 8099,
  # Optional host name binding, e.g. signalcentral.corp.local. Empty = all host names.
  [string]$HostName = '',
  # Stop "Default Web Site" if it already uses the same port with no host name.
  [switch]$StopDefaultSite,

  # Optional: separate data folder. Default is <InstallDir>\runtime\data.
  [string]$DataDir = '',
  [int]$KeepVersions = 5,
  [int]$HealthTimeoutSeconds = 60,

  # Path to nssm.exe. If empty: <InstallDir>\tools\nssm.exe, then PATH, then download.
  [string]$NssmPath = '',
  [string]$NssmUrl = 'https://nssm.cc/ci/nssm-2.24-101-g897c7ad.zip',

  # Folder with installers for servers that cannot download (corporate proxy / no internet).
  # Any of: rewrite_amd64*.msi, requestRouter_amd64*.msi, nssm.exe or nssm*.zip, node-v*-x64.msi
  [string]$OfflineDir = '',
  # Optional local copies of the IIS module installers (alternative to -OfflineDir).
  [string]$UrlRewriteMsi = '',
  [string]$ArrMsi = '',
  [string]$UrlRewriteUrl = 'https://download.microsoft.com/download/1/2/8/128E2E22-C1B9-44A4-BE2A-5859ED1D4592/rewrite_amd64_en-US.msi',
  [string]$ArrUrl = 'https://download.microsoft.com/download/E/9/8/E9849D6A-020E-47E4-9FD0-A023E99B54EB/requestRouter_amd64.msi',

  # Only install / update the service, do not touch IIS.
  [switch]$SkipIis,

  # Do not ask questions; use the command-line values and defaults (for automation).
  [switch]$AcceptDefaults,

  # Remove the service, IIS site and app pool (files are kept).
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2

# Returns the first file in -OfflineDir matching the pattern, or ''.
function Find-Offline([string]$Pattern) {
  if (-not $OfflineDir) { return '' }
  if (-not (Test-Path -LiteralPath $OfflineDir)) { throw "-OfflineDir '$OfflineDir' does not exist." }
  $f = Get-ChildItem -LiteralPath $OfflineDir -Filter $Pattern -File -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
  if ($f) { return $f.FullName } else { return '' }
}

$script:StepNo = 0
function Write-Step([string]$Text) {
  $script:StepNo++
  Write-Host ''
  Write-Host ("[{0}] {1}" -f $script:StepNo, $Text) -ForegroundColor Cyan
}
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
function Stop-WithError([string]$Text) {
  Write-Host ''
  Write-Host "    ERROR $Text" -ForegroundColor Red
  throw $Text
}

# Downloads a file. Uses TLS 1.2 (PS 5.1 default is too old for most sites) and the system proxy.
function Get-Download([string]$Url, [string]$OutFile) {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $wc = New-Object System.Net.WebClient
  $wc.Proxy = [System.Net.WebRequest]::GetSystemWebProxy()
  $wc.Proxy.Credentials = [System.Net.CredentialCache]::DefaultNetworkCredentials
  $wc.DownloadFile($Url, $OutFile)
}

# GET http://127.0.0.1:<port><path> without any proxy, optional Host header. Returns parsed JSON or $null.
function Get-LocalJson([int]$P, [string]$Path, [string]$HostHeader, [bool]$UseDefaultCredentials = $false) {
  try {
    $req = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:$P$Path")
    $req.Proxy = $null
    $req.Timeout = 5000
    if ($UseDefaultCredentials) { $req.UseDefaultCredentials = $true }
    if ($HostHeader) { $req.Host = $HostHeader }
    $resp = $req.GetResponse()
    try {
      $reader = New-Object System.IO.StreamReader($resp.GetResponseStream())
      $body = $reader.ReadToEnd()
    } finally { $resp.Close() }
    return ($body | ConvertFrom-Json)
  } catch {
    $script:LastHttpError = $_.Exception.Message
    $webResp = $null
    if ($_.Exception.InnerException -and $_.Exception.InnerException.PSObject.Properties['Response']) { $webResp = $_.Exception.InnerException.Response }
    if ($webResp) {
      $script:LastHttpError = "HTTP $([int]$webResp.StatusCode) $($webResp.StatusDescription)"
      try {
        $r = New-Object System.IO.StreamReader($webResp.GetResponseStream())
        $text = $r.ReadToEnd()
        # IIS detailed error pages name the module and sub-status, e.g. "502.3" or "500.19".
        $m = [regex]::Match($text, 'HTTP Error [0-9.]+ - [^<]+')
        if ($m.Success) { $script:LastHttpError = $m.Value.Trim() }
      } catch { }
      $webResp.Close()
    }
    return $null
  }
}

# Verify the IIS-to-Node Windows identity forwarding without displaying the account name.
function Test-IisIdentityForwarding([int]$P, [string]$HostHeader) {
  $script:LastHttpError = ''
  try {
    $req = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:$P/api/access")
    $req.Proxy = $null
    $req.Timeout = 5000
    $req.UseDefaultCredentials = $true
    if ($HostHeader) { $req.Host = $HostHeader }
    $resp = $req.GetResponse()
    try {
      $reader = New-Object System.IO.StreamReader($resp.GetResponseStream())
      try { $access = $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
    } finally { $resp.Close() }
    if (-not $access.adUser) {
      $script:LastHttpError = 'IIS returned /api/access without an authenticated identity.'
      return $false
    }
    return $true
  } catch {
    $script:LastHttpError = $_.Exception.Message
    return $false
  }
}

# Capture one narrowly scoped Failed Request Tracing event and remove the rule afterward.
function Invoke-IisIdentityTrace([int]$P, [string]$HostHeader) {
  $rulePath = 'api/access'
  $traceFilter = 'system.webServer/tracing/traceFailedRequests'
  $siteTraceFilter = "system.applicationHost/sites/site[@name='$SiteName']/traceFailedRequestsLogging"
  $traceRuleAdded = $false
  $originalTraceEnabled = $false
  $traceEnabledRead = $false
  $traceFile = ''
  try {
    $traceRules = Get-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Location $SiteName -Filter $traceFilter -Name '.' -ErrorAction Stop
    if (@($traceRules.Collection | Where-Object { $_.GetAttributeValue('path') -eq $rulePath }).Count -gt 0) {
      return [pscustomobject]@{ Captured = $false; TraceFile = ''; IdentityForwarded = $false; Message = "An IIS trace rule already exists for '$rulePath'; it was left unchanged." }
    }

    $enabledSetting = Get-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Filter $siteTraceFilter -Name 'enabled' -ErrorAction Stop
    $originalTraceEnabled = [bool]$enabledSetting.Value
    $traceEnabledRead = $true
    $site = Get-Website -Name $SiteName -ErrorAction Stop
    $traceDirectory = Join-Path "$env:SystemDrive\inetpub\logs\FailedReqLogFiles" "W3SVC$($site.Id)"
    $existingTraceFiles = @{}
    if (Test-Path -LiteralPath $traceDirectory) {
      Get-ChildItem -LiteralPath $traceDirectory -Filter 'fr*.xml' -File -ErrorAction SilentlyContinue | ForEach-Object { $existingTraceFiles[$_.FullName] = $true }
    }

    Add-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Location $SiteName -Filter $traceFilter -Name '.' -Value @{ path = $rulePath } -ErrorAction Stop
    $traceRuleAdded = $true
    $ruleFilter = "$traceFilter/add[@path='$rulePath']"
    Set-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Location $SiteName -Filter "$ruleFilter/failureDefinitions" -Name 'statusCodes' -Value '200' -ErrorAction Stop
    Add-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Location $SiteName -Filter "$ruleFilter/traceAreas" -Name '.' -Value @{
      provider = 'WWW Server'
      areas = 'Rewrite,RequestRouting'
      verbosity = 'Verbose'
    } -ErrorAction Stop
    Set-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Filter $siteTraceFilter -Name 'enabled' -Value $true -ErrorAction Stop

    $forwarded = Test-IisIdentityForwarding $P $HostHeader
    for ($attempt = 0; $attempt -lt 20 -and -not $traceFile; $attempt++) {
      if (Test-Path -LiteralPath $traceDirectory) {
        $newTrace = Get-ChildItem -LiteralPath $traceDirectory -Filter 'fr*.xml' -File -ErrorAction SilentlyContinue |
          Where-Object { -not $existingTraceFiles.ContainsKey($_.FullName) } |
          Sort-Object LastWriteTime -Descending |
          Select-Object -First 1
        if ($newTrace) { $traceFile = $newTrace.FullName }
      }
      if (-not $traceFile) { Start-Sleep -Milliseconds 250 }
    }
    return [pscustomobject]@{
      Captured = [bool]$traceFile
      TraceFile = $traceFile
      IdentityForwarded = $forwarded
      Message = if ($traceFile) { 'A one-request IIS rewrite trace was captured.' } else { 'The identity probe ran, but IIS did not create a Failed Request Tracing file.' }
    }
  } catch {
    return [pscustomobject]@{ Captured = $false; TraceFile = ''; IdentityForwarded = $false; Message = "Unable to capture an IIS identity trace: $($_.Exception.Message)" }
  } finally {
    if ($traceRuleAdded) {
      try {
        Remove-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Location $SiteName -Filter $traceFilter -Name '.' -AtElement @{ path = $rulePath } -ErrorAction Stop
      } catch {
        Write-Warn2 "Could not remove the temporary IIS identity trace rule: $($_.Exception.Message)"
      }
    }
    if ($traceEnabledRead) {
      try {
        Set-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Filter $siteTraceFilter -Name 'enabled' -Value $originalTraceEnabled -ErrorAction Stop
      } catch {
        Write-Warn2 "Could not restore the IIS Failed Request Tracing enabled setting: $($_.Exception.Message)"
      }
    }
  }
}

function Get-Nssm {
  $candidates = @()
  if ($NssmPath) { $candidates += $NssmPath }
  $candidates += (Join-Path $InstallDir 'tools\nssm.exe')
  $off = Find-Offline 'nssm.exe'
  if ($off) { $candidates += $off }
  $onPath = Get-Command nssm.exe -ErrorAction SilentlyContinue
  if ($onPath) { $candidates += $onPath.Source }
  foreach ($c in $candidates) {
    if ($c -and (Test-Path -LiteralPath $c)) { return (Resolve-Path -LiteralPath $c).Path }
  }
  if ($NssmPath) { Stop-WithError "NSSM not found at -NssmPath '$NssmPath'." }
  return $null
}

function Invoke-Nssm {
  param([Parameter(ValueFromRemainingArguments = $true)][string[]]$NssmArgs)
  # PS 5.1 turns native stderr into errors when ErrorActionPreference is Stop; check the exit code instead.
  $ErrorActionPreference = 'Continue'
  $out = & $script:Nssm @NssmArgs 2>&1
  if ($LASTEXITCODE -ne 0) {
    Stop-WithError ("nssm {0} failed (exit {1}): {2}" -f ($NssmArgs[0..1] -join ' '), $LASTEXITCODE, (($out | Out-String).Trim()))
  }
}

function Test-ServiceExists([string]$Name) {
  return [bool](Get-Service -Name $Name -ErrorAction SilentlyContinue)
}

# Interactive: ask for settings not given on the command line; Enter keeps the default.
$script:BoundNames = @($PSBoundParameters.Keys)
function Read-Setting([string]$Name, [string]$Label, [string]$Current, [string]$Hint) {
  if (($script:BoundNames -contains $Name) -or $AcceptDefaults) { return $Current }
  $shown = if ($Current) { $Current } else { $Hint }
  $answer = Read-Host ("  {0} [{1}]" -f $Label, $shown)
  if ([string]::IsNullOrWhiteSpace($answer)) { return $Current }
  return $answer.Trim()
}

# ---------------------------------------------------------------- uninstall
if ($Uninstall) {
  Write-Host "Signal Central - UNINSTALL" -ForegroundColor Cyan
  if (-not $AcceptDefaults) {
    Write-Host 'Enter the installed names, or press Enter to keep the default shown in [ ].' -ForegroundColor Cyan
  }
  $ServiceName = Read-Setting 'ServiceName' 'Windows service name to remove' $ServiceName ''
  if (-not $SkipIis) {
    $SiteName = Read-Setting 'SiteName' 'IIS site and app pool name to remove' $SiteName ''
  }
  if ([string]::IsNullOrWhiteSpace($ServiceName) -or $ServiceName -match '[\*\?\[\]\\/]') {
    Stop-WithError 'Specify an exact Windows service name without wildcard or path characters.'
  }
  if (-not $SkipIis -and ([string]::IsNullOrWhiteSpace($SiteName) -or $SiteName -match '[\*\?\[\]\\/]')) {
    Stop-WithError 'Specify an exact IIS site name without wildcard or path characters.'
  }
  if (-not $SkipIis -and ($SiteName -ieq 'Default Web Site' -or $SiteName -ieq 'DefaultAppPool')) {
    Stop-WithError "Refusing to remove IIS site or app pool '$SiteName'. Use -SkipIis or specify the Signal Central site's own -SiteName."
  }

  Write-Info "Windows service to remove : $ServiceName"
  if (-not $SkipIis) { Write-Info "IIS site and app pool     : $SiteName" }
  if (-not $AcceptDefaults) {
    $go = Read-Host 'Remove these resources? [y/N]'
    if (-not $go -or $go.Trim() -notmatch '^(y|yes)$') { Write-Host 'Cancelled.'; return }
  }

  Write-Step "Windows service '$ServiceName'"
  if (Test-ServiceExists $ServiceName) {
    $svc = Get-Service -Name $ServiceName
    if ($svc.Status -ne 'Stopped') { Stop-ServiceHard $ServiceName; Write-Ok 'Stopped.' }
    $script:Nssm = Get-Nssm
    if ($script:Nssm) { Invoke-Nssm remove $ServiceName confirm }
    else {
      & sc.exe delete $ServiceName | Out-Null
      if ($LASTEXITCODE -ne 0) { Stop-WithError "Failed to remove service '$ServiceName' (sc.exe exit $LASTEXITCODE)." }
    }
    Write-Ok 'Service removed.'
  } else {
    Write-Info 'Not installed, nothing to do.'
  }

  if (-not $SkipIis) {
    Write-Step "IIS site '$SiteName' and app pool"
    if (Get-Module -ListAvailable -Name WebAdministration) {
      Import-Module WebAdministration
      if (Test-Path "IIS:\Sites\$SiteName") { Remove-Website -Name $SiteName; Write-Ok 'Site removed.' }
      else { Write-Info 'Site not found.' }
      if (Test-Path "IIS:\AppPools\$SiteName") { Remove-WebAppPool -Name $SiteName; Write-Ok 'App pool removed.' }
      else { Write-Info 'App pool not found.' }
    } else {
      Write-Info 'IIS management tools not installed, skipped.'
    }
    Write-Info 'URL Rewrite, ARR and the ARR proxy setting are left as they are (other sites may use them).'
  }

  Write-Host ''
  Write-Host 'Done. Installation files and data were kept.' -ForegroundColor Green
  return
}

# ---------------------------------------------------------------- install
Write-Host "Signal Central - INSTALL" -ForegroundColor Cyan

# True when another IIS site has an http binding on this port (same host name or none), or something else listens on it.
function Test-PortTaken([int]$P, [string]$OwnSite, [string]$OwnHost) {
  if (Get-Module -ListAvailable -Name WebAdministration) {
    Import-Module WebAdministration -ErrorAction SilentlyContinue
    foreach ($site in @(Get-Website -ErrorAction SilentlyContinue)) {
      if ($site.Name -eq $OwnSite) { continue }
      foreach ($b in $site.Bindings.Collection) {
        if ($b.protocol -ne 'http') { continue }
        $parts = $b.bindingInformation.Split(':')
        if ($parts.Count -ge 3 -and [int]$parts[1] -eq $P -and ($parts[2] -eq '' -or $OwnHost -eq '' -or $parts[2] -ieq $OwnHost)) { return $true }
      }
    }
    # Our own site already on this port: it is ours, keep it.
    $own = Get-Website -Name $OwnSite -ErrorAction SilentlyContinue
    if ($own -and @($own.Bindings.Collection | Where-Object { $_.bindingInformation -match ":${P}:" }).Count -gt 0) { return $false }
  }
  return [bool](Get-NetTCPConnection -State Listen -LocalPort $P -ErrorAction SilentlyContinue)
}

if (-not $AcceptDefaults) {
  Write-Host ''
  Write-Host 'Answer each question, or press Enter to keep the default shown in [ ].' -ForegroundColor Cyan
}
$InstallDir     = Read-Setting 'InstallDir'  'Install folder' $InstallDir ''
$InstallDir     = [System.IO.Path]::GetFullPath($InstallDir)
# Re-running the script: keep the release folder from the existing config unless a new one is given.
$existingCfg = "$InstallDir\config.signalcentral.json"
if (-not $ReleaseShare -and (Test-Path -LiteralPath $existingCfg)) {
  try {
    $old = Get-Content -Raw -LiteralPath $existingCfg | ConvertFrom-Json
    if ($old.PSObject.Properties['releaseShare'] -and $old.releaseShare) { $ReleaseShare = [string]$old.releaseShare }
  } catch { Write-Warn2 "Could not read $existingCfg ($($_.Exception.Message)); asking again." }
}
$ReleaseShare   = Read-Setting 'ReleaseShare' 'Release folder (UNC share on the build machine)' $ReleaseShare "Enter = local folder $InstallDir\releases"
if ([string]::IsNullOrWhiteSpace($ReleaseShare)) {
  $ReleaseShare = "$InstallDir\releases"
  $script:LocalReleaseFolder = $true
} else {
  $ReleaseShare = $ReleaseShare.Trim()
  $script:LocalReleaseFolder = -not $ReleaseShare.StartsWith('\\')
}
$ServiceAccount = Read-Setting 'ServiceAccount' 'Service account (DOMAIN\user, or Enter for LocalSystem)' $ServiceAccount 'LocalSystem'
if ($ServiceAccount -ieq 'LocalSystem') { $ServiceAccount = '' }
$ServiceName    = Read-Setting 'ServiceName' 'Windows service name' $ServiceName ''
$Port           = [int](Read-Setting 'Port' 'Node port (internal)' ([string]$Port) '')
if (-not $SkipIis) {
  $SiteName     = Read-Setting 'SiteName' 'IIS site name' $SiteName ''
  # If the default port is taken by another site, offer the next free one.
  if (($script:BoundNames -notcontains 'SitePort') -and (Test-PortTaken $SitePort $SiteName $HostName)) {
    $taken = $SitePort
    $limit = $SitePort + 50
    while ((Test-PortTaken $SitePort $SiteName $HostName) -and $SitePort -lt $limit) { $SitePort++ }
    Write-Info "Port $taken is already used by another site; default site port is now $SitePort."
  }
  $SitePort     = [int](Read-Setting 'SitePort' 'IIS site port' ([string]$SitePort) '')
  $HostName     = Read-Setting 'HostName' 'IIS host name' $HostName 'none = any host name'
}
# Never take over a shared site: the script sets the site's folder, app pool and bindings,
# which would break every other application under it (e.g. Default Web Site).
if (-not $SkipIis -and ($SiteName -ieq 'Default Web Site' -or $SiteName -ieq 'DefaultAppPool')) {
  Stop-WithError "IIS site name '$SiteName' is reserved: the script would overwrite its folder, app pool and bindings. Use its own name, e.g. -SiteName SignalCentral."
}

$SourceRoot = Split-Path -Parent $PSScriptRoot

# Which identity reaches the release share over the network.
$cs = Get-CimInstance Win32_ComputerSystem
$domainShort = ''
if ($cs.PartOfDomain) {
  if ($env:USERDOMAIN -and ($env:USERDOMAIN -ine $env:COMPUTERNAME)) { $domainShort = $env:USERDOMAIN } else { $domainShort = $cs.Domain }
}
$machineAccount = if ($domainShort) { "$domainShort\$($env:COMPUTERNAME)`$" } else { '' }
$runAs = if ($ServiceAccount) { $ServiceAccount } else { 'LocalSystem' }
if ($runAs -match '^(LocalSystem|NT AUTHORITY\\(SYSTEM|NetworkService|Network Service))$') {
  if ($machineAccount) {
    $networkIdentity = $machineAccount
    $networkNote = "The service runs as $runAs, which reaches other servers as the COMPUTER account $machineAccount."
  } else {
    $networkIdentity = ''
    $networkNote = "This server is not in a domain, so $runAs cannot be granted access to another server's share. Use a named service account (same user name + password on both machines) instead."
  }
} elseif ($runAs -match '^NT AUTHORITY\\(LocalService|Local Service)$') {
  $networkIdentity = ''
  $networkNote = "$runAs connects to other servers anonymously and cannot read a protected share. Use LocalSystem or a named account."
} else {
  $networkIdentity = $runAs
  $networkNote = "The service runs as $runAs and uses that account to read the share."
}

Write-Host ''
Write-Host 'Settings' -ForegroundColor Cyan
Write-Info "Source        : $SourceRoot"
Write-Info "Install dir   : $InstallDir"
Write-Info "Release share : $ReleaseShare"
Write-Info "Service       : $ServiceName, runs as $runAs, Node port $Port"
if (-not $SkipIis) { Write-Info ("IIS site      : {0} on port {1}{2}" -f $SiteName, $SitePort, $(if ($HostName) { ", host $HostName" } else { '' })) }
Write-Host ''
if ($script:LocalReleaseFolder) {
  Write-Host '  >> Local release folder' -ForegroundColor Yellow
  Write-Host "     Copy signalcentral-x.y.z.zip packages into $ReleaseShare." -ForegroundColor Yellow
  Write-Host '     The service starts the newest one as soon as it appears (checked every 30 seconds).' -ForegroundColor Yellow
} else {
  Write-Host '  >> Release share access' -ForegroundColor Yellow
  Write-Host "     $networkNote" -ForegroundColor Yellow
  if ($networkIdentity) {
    Write-Host "     On the build machine, give  $networkIdentity  READ access to $ReleaseShare" -ForegroundColor Yellow
    Write-Host '     (both the share permission and the folder Security tab).' -ForegroundColor Yellow
  }
}
if (-not $AcceptDefaults) {
  $go = Read-Host 'Continue with these settings? [Y/n]'
  if ($go -and ($go.Trim() -notmatch '^(y|yes)$')) { Write-Host 'Cancelled.'; return }
}

# Ask for the password first so the rest can run unattended.
$plainPassword = $null
$isBuiltIn = (-not $ServiceAccount) -or ($ServiceAccount -match '^(LocalSystem|NT AUTHORITY\\.+)$')
$isGmsa = $ServiceAccount.EndsWith('$')
if ($ServiceAccount -and -not $isBuiltIn -and -not $isGmsa) {
  if (-not $ServiceCredential) {
    $ServiceCredential = Get-Credential -UserName $ServiceAccount -Message "Password for the Signal Central service account $ServiceAccount"
    if (-not $ServiceCredential) { Stop-WithError 'No credential entered.' }
  }
  $ServiceAccount = $ServiceCredential.UserName
  $plainPassword = $ServiceCredential.GetNetworkCredential().Password
  if ($plainPassword.Contains('"')) {
    Stop-WithError 'The password contains a double quote ("), which nssm cannot receive. Set the account with services.msc instead, or use another password.'
  }
}

# ---- 1. Node.js
Write-Step 'Node.js'
$nodeExe = $null
$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if ($nodeCmd) { $nodeExe = $nodeCmd.Source }
elseif (Test-Path "$env:ProgramFiles\nodejs\node.exe") { $nodeExe = "$env:ProgramFiles\nodejs\node.exe" }
if (-not $nodeExe) {
  $nodeMsi = Find-Offline 'node-v*-x64.msi'
  if ($nodeMsi) {
    Write-Info "Installing Node.js from $nodeMsi ..."
    $p = Start-Process msiexec.exe -ArgumentList "/i `"$nodeMsi`" /qn /norestart" -Wait -PassThru
    if ($p.ExitCode -notin 0, 3010) { Stop-WithError "Node.js installer failed (exit $($p.ExitCode))." }
    if (Test-Path "$env:ProgramFiles\nodejs\node.exe") { $nodeExe = "$env:ProgramFiles\nodejs\node.exe" }
  }
}
if (-not $nodeExe) {
  Stop-WithError 'Node.js not found. Install Node.js 18 or newer (LTS, "Windows Installer .msi") from https://nodejs.org/, or put node-vXX-x64.msi in -OfflineDir, and run this script again in a NEW PowerShell window.'
}
$nodeVersion = (& $nodeExe --version).Trim()
$nodeMajor = [int]($nodeVersion.TrimStart('v').Split('.')[0])
if ($nodeMajor -lt 18) { Stop-WithError "Node.js $nodeVersion is too old, need 18 or newer." }
if ($nodeExe -like "$env:USERPROFILE*") {
  Write-Warn2 "node.exe is under your user profile ($nodeExe). The service account may not be able to run it; a machine-wide install in Program Files is better."
}
Write-Ok "$nodeVersion at $nodeExe"

# ---- 2. IIS, URL Rewrite, ARR
if (-not $SkipIis) {
  Write-Step 'IIS, URL Rewrite and ARR'
  # Enable the IIS role services we need; ones already enabled are skipped.
  $isClient = (Get-CimInstance Win32_OperatingSystem).ProductType -eq 1
  if ($isClient) {
    $wanted = 'IIS-WebServerRole', 'IIS-WebServer', 'IIS-CommonHttpFeatures', 'IIS-StaticContent', 'IIS-DefaultDocument', 'IIS-HttpErrors', 'IIS-WindowsAuthentication', 'IIS-HttpTracing', 'IIS-ASPNET45', 'IIS-WebServerManagementTools', 'IIS-ManagementConsole', 'IIS-ManagementScriptingTools'
    $missing = @($wanted | Where-Object { (Get-WindowsOptionalFeature -Online -FeatureName $_).State -ne 'Enabled' })
    if ($missing.Count -gt 0) {
      Write-Info ("Enabling Windows features (takes a few minutes): {0}" -f ($missing -join ', '))
      Enable-WindowsOptionalFeature -Online -FeatureName $missing -All -NoRestart | Out-Null
    }
  } else {
    $wanted = 'Web-Server', 'Web-Static-Content', 'Web-Default-Doc', 'Web-Http-Errors', 'Web-Windows-Auth', 'Web-Http-Tracing', 'Web-Asp-Net45', 'Web-Mgmt-Console', 'Web-Scripting-Tools'
    $missing = @($wanted | Where-Object { -not (Get-WindowsFeature -Name $_).Installed })
    if ($missing.Count -gt 0) {
      Write-Info ("Installing IIS role services (takes a few minutes): {0}" -f ($missing -join ', '))
      $r = Install-WindowsFeature -Name $missing
      if (-not $r.Success) { Stop-WithError 'Install-WindowsFeature failed.' }
    }
  }
  if ($missing.Count -gt 0) { Write-Ok ("Installed: {0}" -f ($missing -join ', ')) }
  else { Write-Ok 'IIS role and management console already installed.' }

  if (-not (Get-Module -ListAvailable -Name WebAdministration)) {
    Stop-WithError 'The IIS PowerShell module (WebAdministration) is missing. Install "IIS Management Scripts and Tools" (server: Web-Scripting-Tools) and run again.'
  }
  Import-Module WebAdministration

  $tmp = Join-Path $env:TEMP 'signalcentral-install'
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null

  $rewriteDll = Join-Path $env:windir 'System32\inetsrv\rewrite.dll'
  if (-not (Test-Path $rewriteDll)) {
    $msi = $UrlRewriteMsi
    if (-not $msi) { $msi = Find-Offline 'rewrite_amd64*.msi' }
    if (-not $msi) {
      $msi = Join-Path $tmp 'rewrite_amd64.msi'
      Write-Info "URL Rewrite missing, downloading $UrlRewriteUrl"
      try { Get-Download $UrlRewriteUrl $msi } catch {
        Stop-WithError "Could not download URL Rewrite ($($_.Exception.Message)). Download rewrite_amd64_en-US.msi on another PC from https://www.iis.net/downloads/microsoft/url-rewrite, put it in a folder and pass -OfflineDir <folder>."
      }
    }
    $p = Start-Process msiexec.exe -ArgumentList "/i `"$msi`" /qn /norestart" -Wait -PassThru
    if ($p.ExitCode -notin 0, 3010) { Stop-WithError "URL Rewrite installer failed (exit $($p.ExitCode))." }
    Write-Ok 'URL Rewrite installed.'
  } else {
    Write-Ok 'URL Rewrite is installed.'
  }

  $arrDll = Join-Path $env:ProgramFiles 'IIS\Application Request Routing\requestRouter.dll'
  if (-not (Test-Path $arrDll)) {
    $msi = $ArrMsi
    if (-not $msi) { $msi = Find-Offline 'requestRouter_amd64*.msi' }
    if (-not $msi) {
      $msi = Join-Path $tmp 'requestRouter_amd64.msi'
      Write-Info "ARR missing, downloading $ArrUrl"
      try { Get-Download $ArrUrl $msi } catch {
        Stop-WithError "Could not download ARR ($($_.Exception.Message)). Download requestRouter_amd64.msi on another PC from https://www.iis.net/downloads/microsoft/application-request-routing, put it in a folder and pass -OfflineDir <folder>."
      }
    }
    $p = Start-Process msiexec.exe -ArgumentList "/i `"$msi`" /qn /norestart" -Wait -PassThru
    if ($p.ExitCode -notin 0, 3010) { Stop-WithError "ARR installer failed (exit $($p.ExitCode))." }
    Write-Ok 'ARR installed.'
  } else {
    Write-Ok 'ARR is installed.'
  }

  Set-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Filter 'system.webServer/proxy' -Name 'enabled' -Value 'True'
  Write-Ok 'ARR proxy enabled (Server Proxy Settings -> Enable proxy).'

  try {
    $allowedVariables = Get-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Filter 'system.webServer/rewrite/allowedServerVariables' -Name '.' -ErrorAction Stop
    $identityVariableAllowed = @($allowedVariables.Collection | Where-Object {
      $_.GetAttributeValue('name') -eq 'HTTP_X_IIS_USER'
    }).Count -gt 0
    if (-not $identityVariableAllowed) {
      Add-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Filter 'system.webServer/rewrite/allowedServerVariables' -Name '.' -Value @{ name = 'HTTP_X_IIS_USER' } -ErrorAction Stop
    }
    $allowedVariables = Get-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Filter 'system.webServer/rewrite/allowedServerVariables' -Name '.' -ErrorAction Stop
    if (@($allowedVariables.Collection | Where-Object { $_.GetAttributeValue('name') -eq 'HTTP_X_IIS_USER' }).Count -eq 0) {
      Stop-WithError 'IIS did not retain HTTP_X_IIS_USER in URL Rewrite allowedServerVariables.'
    }
    Write-Ok 'HTTP_X_IIS_USER is allowed in IIS URL Rewrite server variables.'
  } catch {
    Stop-WithError "Could not allow HTTP_X_IIS_USER in IIS URL Rewrite server variables: $($_.Exception.Message)"
  }
}

# ---- 3. Files and config
Write-Step "Files and config in $InstallDir"
foreach ($d in @($InstallDir, "$InstallDir\launcher", "$InstallDir\iis-signalcentral", "$InstallDir\tools", "$InstallDir\logs")) {
  New-Item -ItemType Directory -Force -Path $d | Out-Null
}
if ($script:LocalReleaseFolder -and -not (Test-Path -LiteralPath $ReleaseShare)) {
  New-Item -ItemType Directory -Force -Path $ReleaseShare | Out-Null
  Write-Ok "Created local release folder $ReleaseShare"
}
$sameDir = ([System.IO.Path]::GetFullPath($SourceRoot).TrimEnd('\')) -ieq $InstallDir.TrimEnd('\')
if (-not $sameDir) {
  Copy-Item -Force -LiteralPath (Join-Path $SourceRoot 'launcher\launcher.js') -Destination "$InstallDir\launcher\launcher.js"
  Copy-Item -Force -Recurse -Path (Join-Path $SourceRoot 'iis-signalcentral\*') -Destination "$InstallDir\iis-signalcentral\"
  Copy-Item -Force -LiteralPath $PSCommandPath -Destination "$InstallDir\tools\Install-SignalCentral.ps1"
  Write-Ok 'Copied launcher, iis-signalcentral and this script.'
} else {
  Write-Info 'Running from the install folder, nothing to copy.'
}

# web.config proxies to localhost:3002; follow -Port if it is different.
$webConfig = "$InstallDir\iis-signalcentral\web.config"
$wc = [System.IO.File]::ReadAllText($webConfig)
$wcNew = $wc -replace 'http://localhost:\d+/', "http://localhost:$Port/"
$webConfigXml = New-Object System.Xml.XmlDocument
$webConfigXml.PreserveWhitespace = $true
$webConfigXml.LoadXml($wcNew)
$rewriteRule = $webConfigXml.SelectSingleNode('/configuration/system.webServer/rewrite/rules/rule[@name="ReverseProxyToNode"]')
if (-not $rewriteRule) {
  Stop-WithError "The IIS config '$webConfig' does not contain the ReverseProxyToNode URL Rewrite rule."
}
$serverVariables = $rewriteRule.SelectSingleNode('serverVariables')
if (-not $serverVariables) {
  $serverVariables = $webConfigXml.CreateElement('serverVariables')
  $action = $rewriteRule.SelectSingleNode('action')
  if ($action) { $rewriteRule.InsertBefore($serverVariables, $action) | Out-Null }
  else { $rewriteRule.AppendChild($serverVariables) | Out-Null }
}
$identityForwarding = $serverVariables.SelectSingleNode('set[@name="HTTP_X_IIS_USER"]')
$identityModule = $webConfigXml.SelectSingleNode('/configuration/system.webServer/modules/add[@type="SignalCentral.ForwardIdentityModule"]')
if (-not $identityModule -or -not (Test-Path -LiteralPath "$InstallDir\iis-signalcentral\App_Code\ForwardIdentityModule.cs")) {
  Stop-WithError "The IIS site files in '$InstallDir\iis-signalcentral' are missing ForwardIdentityModule (web.config modules entry or App_Code\ForwardIdentityModule.cs). Copy the complete iis-signalcentral folder and run again."
}
$webConfigChanged = $wcNew -ne $wc
if (-not $identityForwarding) {
  $identityForwarding = $webConfigXml.CreateElement('set')
  $identityForwarding.SetAttribute('name', 'HTTP_X_IIS_USER')
  $serverVariables.AppendChild($identityForwarding) | Out-Null
  $webConfigChanged = $true
}
if ($identityForwarding.GetAttribute('value') -ne '{AUTH_USER}' -or $identityForwarding.GetAttribute('replace') -ne 'true') {
  $identityForwarding.SetAttribute('value', '{AUTH_USER}')
  $identityForwarding.SetAttribute('replace', 'true')
  $webConfigChanged = $true
}
$lockedAuthentication = $webConfigXml.SelectSingleNode('/configuration/system.webServer/security/authentication')
if ($lockedAuthentication) {
  $securityNode = $lockedAuthentication.ParentNode
  $securityNode.RemoveChild($lockedAuthentication) | Out-Null
  if ($securityNode.SelectNodes('*').Count -eq 0) {
    $securityNode.ParentNode.RemoveChild($securityNode) | Out-Null
  }
  $webConfigChanged = $true
  Write-Info 'Removed site-level authentication declarations from web.config; IIS site authentication is managed by the installer.'
}
if ($webConfigChanged) {
  $writerSettings = New-Object System.Xml.XmlWriterSettings
  $writerSettings.Encoding = New-Object System.Text.UTF8Encoding($false)
  $writerSettings.Indent = $false
  $writer = [System.Xml.XmlWriter]::Create($webConfig, $writerSettings)
  try { $webConfigXml.Save($writer) } finally { $writer.Dispose() }
}

$configPath = "$InstallDir\config.signalcentral.json"
if (Test-Path $configPath) {
  $cfg = Get-Content -Raw -LiteralPath $configPath | ConvertFrom-Json
  Write-Info 'Updating existing config.signalcentral.json.'
} else {
  $cfg = New-Object psobject
}
function Set-CfgValue($Obj, [string]$Name, $Value) {
  if ($Obj.PSObject.Properties[$Name]) { $Obj.$Name = $Value } else { $Obj | Add-Member -NotePropertyName $Name -NotePropertyValue $Value }
}
Set-CfgValue $cfg 'packagePrefix' 'signalcentral'
Set-CfgValue $cfg 'releaseShare' $ReleaseShare
Set-CfgValue $cfg 'runtimeDir' "$InstallDir\runtime"
if ($DataDir) { Set-CfgValue $cfg 'dataDir' ([System.IO.Path]::GetFullPath($DataDir)) }
Set-CfgValue $cfg 'port' $Port
Set-CfgValue $cfg 'keepVersions' $KeepVersions
Set-CfgValue $cfg 'healthTimeoutSeconds' $HealthTimeoutSeconds
[System.IO.File]::WriteAllText($configPath, ($cfg | ConvertTo-Json), (New-Object System.Text.UTF8Encoding($false)))
Write-Ok "Wrote $configPath"

# Permissions: service account needs Modify (runtime, data, logs); IIS needs Read on the site folder.
if ($ServiceAccount -and -not ($ServiceAccount -match '^LocalSystem$')) {
  $acct = $ServiceAccount
  if ($acct.StartsWith('.\')) { $acct = "$env:COMPUTERNAME\" + $acct.Substring(2) }
  & icacls.exe $InstallDir /grant "${acct}:(OI)(CI)M" /T /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { Stop-WithError "icacls could not grant Modify on $InstallDir to $acct." }
  if ($DataDir) { & icacls.exe ([System.IO.Path]::GetFullPath($DataDir)) /grant "${acct}:(OI)(CI)M" /T /Q | Out-Null }
  Write-Ok "$acct has Modify on $InstallDir."
}
if (-not $SkipIis) {
  & icacls.exe "$InstallDir\iis-signalcentral" /grant 'IIS_IUSRS:(OI)(CI)RX' /T /Q | Out-Null
  Write-Ok 'IIS_IUSRS has Read on iis-signalcentral.'
}

# ---- 4. NSSM
Write-Step 'NSSM (service wrapper)'
$script:Nssm = Get-Nssm
if (-not $script:Nssm) {
  $tmp = Join-Path $env:TEMP 'signalcentral-install'
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null
  $zip = Find-Offline 'nssm*.zip'
  if (-not $zip) {
    $zip = Join-Path $tmp 'nssm.zip'
    Write-Info "Downloading $NssmUrl"
    try { Get-Download $NssmUrl $zip } catch {
      Stop-WithError "Could not download NSSM ($($_.Exception.Message)). Download it from https://nssm.cc/download on another PC, put the zip (or win64\nssm.exe) in a folder and pass -OfflineDir <folder>."
    }
  }
  $extract = Join-Path $tmp 'nssm'
  if (Test-Path $extract) { Remove-Item -Recurse -Force $extract }
  Expand-Archive -LiteralPath $zip -DestinationPath $extract -Force
  $exe = Get-ChildItem -Path $extract -Recurse -Filter nssm.exe | Where-Object { $_.DirectoryName -match 'win64$' } | Select-Object -First 1
  if (-not $exe) { Stop-WithError 'nssm.exe (win64) not found in the downloaded zip.' }
  Copy-Item -Force -LiteralPath $exe.FullName -Destination "$InstallDir\tools\nssm.exe"
  $script:Nssm = "$InstallDir\tools\nssm.exe"
} elseif ($script:Nssm -ine "$InstallDir\tools\nssm.exe") {
  # Keep a copy next to the install so the service does not depend on a temp/download folder.
  Copy-Item -Force -LiteralPath $script:Nssm -Destination "$InstallDir\tools\nssm.exe"
  $script:Nssm = "$InstallDir\tools\nssm.exe"
}
Write-Ok "Using $script:Nssm"

# ---- 5. Release share test, run AS THE SERVICE ACCOUNT through a temporary service
Write-Step "Release share access as $runAs"
$checkName = "$ServiceName-ShareCheck"
$checkScript = "$InstallDir\tools\check-share.ps1"
$checkOut = "$InstallDir\logs\share-check.txt"
$shareLiteral = $ReleaseShare.Replace("'", "''")
$checkBody = @(
  '$ErrorActionPreference = ''Continue''',
  ('$share = ''{0}''' -f $shareLiteral),
  '$who = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name',
  'try {',
  '  $items = @(Get-ChildItem -LiteralPath $share -Filter ''signalcentral-*.zip'' -ErrorAction Stop)',
  '  "OK|$who|$($items.Count)" | Out-File -Encoding ascii ''logs\share-check.txt''',
  '} catch {',
  '  "FAIL|$who|$($_.Exception.Message)" | Out-File -Encoding ascii ''logs\share-check.txt''',
  '}'
) -join "`r`n"
[System.IO.File]::WriteAllText($checkScript, $checkBody, (New-Object System.Text.ASCIIEncoding))
Remove-Item -Force -ErrorAction SilentlyContinue $checkOut
if (Test-ServiceExists $checkName) { Invoke-Nssm remove $checkName confirm }
$psExe = Join-Path $env:windir 'System32\WindowsPowerShell\v1.0\powershell.exe'
Invoke-Nssm install $checkName $psExe
Invoke-Nssm set $checkName AppParameters '-NoProfile -ExecutionPolicy Bypass -File tools\check-share.ps1'
Invoke-Nssm set $checkName AppDirectory $InstallDir
Invoke-Nssm set $checkName AppExit Default Exit
Invoke-Nssm set $checkName Start SERVICE_DEMAND_START
if (-not $ServiceAccount) { Invoke-Nssm set $checkName ObjectName LocalSystem }
elseif ($isBuiltIn -or $isGmsa) { Invoke-Nssm set $checkName ObjectName $ServiceAccount '""' }
else { Invoke-Nssm set $checkName ObjectName $ServiceAccount $plainPassword }
$startErr = $null
try { Start-Service -Name $checkName -ErrorAction Stop } catch { $startErr = $_.Exception.Message }
$until = (Get-Date).AddSeconds(30)
while (-not (Test-Path $checkOut) -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 500 }
Stop-ServiceHard $checkName 10
Invoke-Nssm remove $checkName confirm
Remove-Item -Force -ErrorAction SilentlyContinue $checkScript

$grantHint = if ($script:LocalReleaseFolder) { "Give $runAs READ on $ReleaseShare (Security tab), then restart the service." } elseif ($networkIdentity) { "On the build machine, give $networkIdentity READ on the share AND on the folder (Security tab), then run this script again." } else { $networkNote }
if (Test-Path $checkOut) {
  $parts = (Get-Content -Raw $checkOut).Trim().Split('|', 3)
  if ($parts[0] -eq 'OK') {
    Write-Ok ("Service account ({0}) can read {1}: {2} signalcentral package(s)." -f $parts[1], $ReleaseShare, $parts[2])
    if ($parts[2] -eq '0') { Write-Warn2 "No signalcentral-x.y.z.zip in $ReleaseShare yet; the service waits until one is copied there." }
  } else {
    Write-Warn2 ("Service account ({0}) CANNOT read {1}: {2}" -f $parts[1], $ReleaseShare, $parts[2])
    Write-Warn2 $grantHint
    Write-Warn2 'The install continues; the app starts as soon as the share is readable (restart the service after fixing it).'
  }
} else {
  $why = if ($startErr) { $startErr } else { 'no result within 30 seconds' }
  Write-Warn2 "Could not run the share test as $runAs ($why). Wrong password, or the account is not allowed to log on as a service?"
  Write-Warn2 $grantHint
}

# ---- 6. Windows service
Write-Step "Windows service '$ServiceName'"
if (Test-ServiceExists $ServiceName) {
  if ((Get-Service -Name $ServiceName).Status -ne 'Stopped') {
    Write-Info 'Stopping existing service...'
    Stop-ServiceHard $ServiceName
  }
  Invoke-Nssm set $ServiceName Application $nodeExe
  Write-Info 'Service exists, updating its settings.'
} else {
  Invoke-Nssm install $ServiceName $nodeExe
  Write-Ok 'Service created.'
}
# Relative paths: AppDirectory is the install folder, so no quoting problems with spaces.
Invoke-Nssm set $ServiceName AppParameters 'launcher\launcher.js config.signalcentral.json'
Invoke-Nssm set $ServiceName AppDirectory $InstallDir
Invoke-Nssm set $ServiceName DisplayName 'Signal Central'
Invoke-Nssm set $ServiceName Description 'Signal Central dashboard (Node launcher with auto-update)'
Invoke-Nssm set $ServiceName Start SERVICE_AUTO_START
Invoke-Nssm set $ServiceName AppExit Default Restart
Invoke-Nssm set $ServiceName AppRestartDelay 5000
# Stop quickly and kill everything the app started. AppRotateOnline 0: the app writes the log file
# directly, so NSSM does not wait for a pipe that a leftover child process still holds (stop hang).
Invoke-Nssm set $ServiceName AppStopMethodConsole 10000
Invoke-Nssm set $ServiceName AppStopMethodWindow 1500
Invoke-Nssm set $ServiceName AppStopMethodThreads 1500
Invoke-Nssm set $ServiceName AppKillProcessTree 1
Invoke-Nssm set $ServiceName AppStdout "$InstallDir\logs\service.log"
Invoke-Nssm set $ServiceName AppStderr "$InstallDir\logs\service.log"
Invoke-Nssm set $ServiceName AppRotateFiles 1
Invoke-Nssm set $ServiceName AppRotateOnline 0
Invoke-Nssm set $ServiceName AppRotateBytes 10485760

if (-not $ServiceAccount -or $ServiceAccount -match '^LocalSystem$') {
  Invoke-Nssm set $ServiceName ObjectName LocalSystem
  Write-Ok 'Runs as LocalSystem.'
} elseif ($isBuiltIn -or $isGmsa) {
  Invoke-Nssm set $ServiceName ObjectName $ServiceAccount '""'
  Write-Ok "Runs as $ServiceAccount."
} else {
  # nssm also grants the "Log on as a service" right.
  Invoke-Nssm set $ServiceName ObjectName $ServiceAccount $plainPassword
  Write-Ok "Runs as $ServiceAccount (Log on as a service granted)."
}
$plainPassword = $null
Write-Warn2 'Do not change the service account later: passwords Signal Central saves with DPAPI can only be decrypted by the same account.'

Write-Info 'Starting service...'
Start-Service -Name $ServiceName
Write-Ok 'Service started.'

# ---- 7. IIS site
if (-not $SkipIis) {
  Write-Step "IIS site '$SiteName'"
  $physical = "$InstallDir\iis-signalcentral"
  if (Test-Path "IIS:\Sites\$SiteName") {
    $existingPath = [Environment]::ExpandEnvironmentVariables((Get-Item "IIS:\Sites\$SiteName").physicalPath).TrimEnd('\')
    if ($existingPath -and ($existingPath -ine $physical)) {
      Stop-WithError "IIS site '$SiteName' already exists and points to $existingPath, not $physical. It belongs to something else; run again with another -SiteName."
    }
  }
  if (-not (Test-Path "IIS:\AppPools\$SiteName")) {
    New-WebAppPool -Name $SiteName | Out-Null
    Write-Ok "App pool '$SiteName' created."
  }
  # .NET CLR v4.0 + Integrated pipeline runs App_Code\ForwardIdentityModule.cs, which forwards the Windows user to Node.
  Set-ItemProperty "IIS:\AppPools\$SiteName" -Name managedRuntimeVersion -Value 'v4.0'
  Set-ItemProperty "IIS:\AppPools\$SiteName" -Name managedPipelineMode -Value 'Integrated'

  $bindingInfo = "*:${SitePort}:$HostName"
  $clash = Get-Website | Where-Object { $_.Name -ne $SiteName } | Where-Object {
    $_.Bindings.Collection | Where-Object { $_.protocol -eq 'http' -and $_.bindingInformation -eq $bindingInfo }
  }
  foreach ($other in @($clash)) {
    if (-not $other) { continue }
    if ($StopDefaultSite -and $other.Name -eq 'Default Web Site') {
      Stop-Website -Name $other.Name
      Set-ItemProperty "IIS:\Sites\$($other.Name)" -Name serverAutoStart -Value $false
      Write-Ok "Stopped 'Default Web Site' (it used port $SitePort)."
    } else {
      Stop-WithError ("Site '{0}' already uses port {1}{2}. Use another -SitePort, a -HostName, or -StopDefaultSite (only for 'Default Web Site')." -f $other.Name, $SitePort, $(if ($HostName) { " host $HostName" } else { '' }))
    }
  }

  if (Test-Path "IIS:\Sites\$SiteName") {
    Set-ItemProperty "IIS:\Sites\$SiteName" -Name physicalPath -Value $physical
    Set-ItemProperty "IIS:\Sites\$SiteName" -Name applicationPool -Value $SiteName
    Set-ItemProperty "IIS:\Sites\$SiteName" -Name bindings -Value @{ protocol = 'http'; bindingInformation = $bindingInfo }
    Write-Ok 'Site updated.'
  } else {
    New-Website -Name $SiteName -PhysicalPath $physical -ApplicationPool $SiteName -Port $SitePort -HostHeader $HostName | Out-Null
    Write-Ok 'Site created.'
  }
  Set-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Location $SiteName -Filter 'system.webServer/security/authentication/anonymousAuthentication' -Name 'enabled' -Value $false -ErrorAction Stop
  Set-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Location $SiteName -Filter 'system.webServer/security/authentication/windowsAuthentication' -Name 'enabled' -Value $true -ErrorAction Stop
  $anonymousEnabled = (Get-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Location $SiteName -Filter 'system.webServer/security/authentication/anonymousAuthentication' -Name 'enabled').Value
  $windowsAuthEnabled = (Get-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Location $SiteName -Filter 'system.webServer/security/authentication/windowsAuthentication' -Name 'enabled').Value
  if ($anonymousEnabled -or -not $windowsAuthEnabled) {
    Stop-WithError "IIS authentication verification failed for site '$SiteName'. Windows Authentication must be enabled and Anonymous Authentication disabled."
  }
  Write-Ok 'Windows Authentication enabled and Anonymous Authentication disabled for the Signal Central site.'
  if ((Get-WebAppPoolState -Name $SiteName).Value -eq 'Started') { Restart-WebAppPool -Name $SiteName }
  Start-WebAppPool -Name $SiteName -ErrorAction SilentlyContinue
  Start-Website -Name $SiteName
  Write-Ok "Site started: http://$(if ($HostName) { $HostName } else { 'localhost' }):$SitePort/"

  if (-not (Get-NetFirewallRule -Name "SignalCentral-HTTP-$SitePort" -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -Name "SignalCentral-HTTP-$SitePort" -DisplayName "Signal Central HTTP $SitePort" -Direction Inbound -Protocol TCP -LocalPort $SitePort -Action Allow | Out-Null
    Write-Ok "Firewall rule opened TCP $SitePort."
  }
}

# ---- 8. Verify
Write-Step 'Verify'
$deadline = (Get-Date).AddSeconds([Math]::Max(120, $HealthTimeoutSeconds * 2))
$direct = $null
Write-Info "Waiting for http://localhost:$Port/api/version (first start installs the newest package from the share)..."
while ((Get-Date) -lt $deadline) {
  $direct = Get-LocalJson $Port '/api/version' ''
  if ($direct -and $direct.PSObject.Properties['version'] -and $direct.version) { break }
  if ((Get-Service -Name $ServiceName).Status -ne 'Running') { Write-Warn2 'Service is not running (nssm will retry).' }
  Start-Sleep -Seconds 3
}
if ($direct -and $direct.PSObject.Properties['version'] -and $direct.version) {
  Write-Ok "Node app answers on port ${Port}: version $($direct.version)"
} else {
  Write-Warn2 "No answer on port $Port yet. Check $InstallDir\logs\service.log (usual causes: share not readable by the service account, no package in the share)."
}

if (-not $SkipIis) {
  # The first request starts the app pool; give IIS a few tries.
  $viaIis = $null
  for ($i = 0; $i -lt 6 -and -not ($viaIis -and $viaIis.PSObject.Properties['version']); $i++) {
    if ($i) { Start-Sleep -Seconds 5 }
    $viaIis = Get-LocalJson $SitePort '/api/version' $HostName $true
  }
  if ($viaIis -and $viaIis.PSObject.Properties['version'] -and $viaIis.version) {
    Write-Ok "IIS proxy works on port ${SitePort}: version $($viaIis.version)"
    if (Test-IisIdentityForwarding $SitePort $HostName) {
      Write-Ok 'IIS Windows identity forwarding to Node is verified.'
    } else {
      Write-Warn2 "IIS is serving the app, but /api/access did not receive an authenticated identity. ($script:LastHttpError)"
      $identityTrace = Invoke-IisIdentityTrace $SitePort $HostName
      if ($identityTrace.IdentityForwarded) {
        Write-Ok 'The traced IIS identity probe succeeded.'
      } elseif ($identityTrace.Captured) {
        Write-Warn2 $identityTrace.Message
        Write-Info "IIS identity trace: $($identityTrace.TraceFile)"
        Write-Info 'The trace is limited to this /api/access check. It may contain the authenticated username; review/redact it before sharing.'
      } else {
        Write-Warn2 $identityTrace.Message
      }
    }
  } else {
    Write-Warn2 "IIS on port $SitePort did not return /api/version ($script:LastHttpError). Check that the site is started and ARR proxy is enabled."
  }
}

Write-Host ''
Write-Host 'Install finished.' -ForegroundColor Green
if (-not $SkipIis) {
  $siteAddress = "http://$(if ($HostName) { $HostName } else { $env:COMPUTERNAME }):$SitePort"
  Write-Host ("Open  $siteAddress/  -> Admin -> Application update")
  Write-Host "Identity check: open $siteAddress/api/access in a domain-authenticated browser and confirm adUser is populated."
}
Write-Host "Logs  $InstallDir\logs\service.log"
Write-Host "Service account  $runAs"
if ($script:LocalReleaseFolder) { Write-Host "Release folder   $ReleaseShare (local; copy signalcentral-x.y.z.zip here)" }
elseif ($networkIdentity) { Write-Host "Share access     $networkIdentity needs READ on $ReleaseShare" } else { Write-Host "Share access     $networkNote" }
Write-Host "Data  $(if ($DataDir) { $DataDir } else { "$InstallDir\runtime\data" })  (copy an existing configuration.json here, then Restart-Service $ServiceName)"
