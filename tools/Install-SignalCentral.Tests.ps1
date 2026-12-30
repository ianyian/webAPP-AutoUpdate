# Run with Windows PowerShell: .\tools\Install-SignalCentral.Tests.ps1
# The uninstall block runs with mocked service and IIS commands; it never changes the machine.
$ErrorActionPreference = 'Stop'
$installer = Join-Path $PSScriptRoot 'Install-SignalCentral.ps1'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($installer, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw "Installer has PowerShell parse errors: $errors" }
$readSetting = $ast.Find({
  param($node)
  $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Read-Setting'
}, $true).Extent.Text
$uninstallBlock = $ast.Find({
  param($node)
  $node -is [System.Management.Automation.Language.IfStatementAst] -and $node.Extent.Text.StartsWith('if ($Uninstall)')
}, $true).Extent.Text
if (-not $readSetting -or -not $uninstallBlock) { throw 'Could not locate the uninstall code.' }

function Invoke-UninstallTest {
  param([string[]]$Answers, [string[]]$BoundNames = @(), [switch]$AcceptDefaults,
        [switch]$SkipIis, [switch]$FailSc, [string]$ServiceName = 'SignalCentral', [string]$SiteName = 'SignalCentral')
  $script:events = New-Object 'System.Collections.Generic.List[string]'
  $script:answers = New-Object 'System.Collections.Generic.Queue[string]'
  foreach ($answer in $Answers) { $script:answers.Enqueue($answer) }
  $script:BoundNames = $BoundNames
  $Uninstall = $true
  function Read-Host([string]$Prompt) {
    $script:events.Add("prompt:$Prompt")
    if ($script:answers.Count -eq 0) { throw "Unexpected prompt: $Prompt" }
    return $script:answers.Dequeue()
  }
  function Write-Step([string]$Text) {}
  function Write-Info([string]$Text) {}
  function Write-Ok([string]$Text) {}
  function Stop-WithError([string]$Text) { throw $Text }
  function Test-ServiceExists([string]$Name) { return $true }
  function Get-Service([string]$Name) { return @{ Status = 'Stopped' } }
  function Get-Nssm { if ($FailSc) { return $null }; return 'mock-nssm' }
  function Invoke-Nssm { $script:events.Add("service:$($args[1])") }
  function sc.exe { $script:events.Add("sc:$($args[1])"); $global:LASTEXITCODE = 5 }
  function Get-Module { return 'mock-web-administration' }
  function Import-Module {}
  function Test-Path([string]$Path) { return $true }
  function Remove-Website([string]$Name) { $script:events.Add("site:$Name") }
  function Remove-WebAppPool([string]$Name) { $script:events.Add("pool:$Name") }
  . ([scriptblock]::Create($readSetting))
  & ([scriptblock]::Create($uninstallBlock))
}

function Assert-Events([string[]]$Expected) {
  $actual = @($script:events | Where-Object { $_ -notlike 'prompt:*' })
  if (($actual -join '|') -ne ($Expected -join '|')) {
    throw "Expected [$($Expected -join ', ')]; got [$($actual -join ', ')]."
  }
}

Invoke-UninstallTest -Answers @('CustomService', 'CustomSite', 'y')
Assert-Events @('service:CustomService', 'site:CustomSite', 'pool:CustomSite')

Invoke-UninstallTest -Answers @('CustomSite', 'yes') -BoundNames @('ServiceName') -ServiceName 'CustomService'
Assert-Events @('service:CustomService', 'site:CustomSite', 'pool:CustomSite')

Invoke-UninstallTest -AcceptDefaults -ServiceName 'AutomatedService' -SiteName 'AutomatedSite'
Assert-Events @('service:AutomatedService', 'site:AutomatedSite', 'pool:AutomatedSite')

Invoke-UninstallTest -AcceptDefaults
Assert-Events @('service:SignalCentral', 'site:SignalCentral', 'pool:SignalCentral')

Invoke-UninstallTest -Answers @('CustomService', 'y') -SkipIis
Assert-Events @('service:CustomService')

Invoke-UninstallTest -Answers @('', '', '')
Assert-Events @()

foreach ($invalid in @('Default Web Site', 'DefaultAppPool', 'Other*')) {
  $threw = $false
  try { Invoke-UninstallTest -AcceptDefaults -SiteName $invalid } catch { $threw = $true }
  if (-not $threw) { throw "Unsafe site name '$invalid' was accepted." }
  Assert-Events @()
}
$threw = $false
try { Invoke-UninstallTest -AcceptDefaults -ServiceName 'Other*' } catch { $threw = $true }
if (-not $threw) { throw 'A wildcard service name was accepted.' }
Assert-Events @()
$threw = $false
try { Invoke-UninstallTest -AcceptDefaults -FailSc -ServiceName 'CustomService' } catch {
  if ($_.Exception.Message -notmatch 'sc.exe exit 5') { throw }
  $threw = $true
}
if (-not $threw) { throw 'A failed service deletion was not reported.' }
Assert-Events @('sc:CustomService')
Write-Host 'Uninstall tests passed.'
