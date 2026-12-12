param([Parameter(Mandatory)] [string]$AppPath, [string]$RuntimePayload, [string]$OutputRoot)

$ErrorActionPreference = 'Stop'
$scriptRoot = $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($RuntimePayload)) { $RuntimePayload = Join-Path $scriptRoot '..\..\build\installer-runtime\runtime-payload.zip' }
if ([string]::IsNullOrWhiteSpace($OutputRoot)) { $OutputRoot = Join-Path $env:TEMP 'DndStudioBackgroundSetup' }
$appSource = (Resolve-Path -LiteralPath $AppPath).Path
$payloadSource = (Resolve-Path -LiteralPath $RuntimePayload).Path
$run = Join-Path $OutputRoot ((Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$inst = Join-Path $run 'inst'
$runtime = Join-Path $run 'runtime'
$temp = Join-Path $run 'temp'
$hook = Join-Path $run 'nsis-runtime-hooks.nsh'
$driver = Join-Path $run 'driver.nsi'
$setup = Join-Path $run 'driver.exe'
$log = Join-Path $run 'installer-runtime.log'
$report = [ordered]@{ app = $appSource; payload = $payloadSource; evidence = $run; checks = @() }
New-Item -ItemType Directory -Force -Path $inst, $runtime, $temp | Out-Null
Copy-Item -LiteralPath $appSource -Destination (Join-Path $inst 'dnd-module-studio.exe')

function Add-Check([string]$Id, [bool]$Pass, [string]$Detail) {
  $report.checks += [ordered]@{ id = $Id; pass = $Pass; detail = $Detail }
  if (!$Pass) { throw "$Id : $Detail" }
}
function Invoke-App([string]$Arguments, [int]$Expected = 0) {
  $psi = [Diagnostics.ProcessStartInfo]::new()
  $psi.FileName = Join-Path $inst 'dnd-module-studio.exe'
  $psi.Arguments = $Arguments
  $psi.WorkingDirectory = $run
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.EnvironmentVariables['DND_APP_PRIVATE_RUNTIME_ROOT'] = $runtime
  $psi.EnvironmentVariables['TEMP'] = $temp
  $psi.EnvironmentVariables['TMP'] = $temp
  $p = [Diagnostics.Process]::Start($psi)
  $out = $p.StandardOutput.ReadToEnd()
  $err = $p.StandardError.ReadToEnd()
  $p.WaitForExit()
  [IO.File]::AppendAllText((Join-Path $run 'app.log'), "`r`n> $Arguments [$($p.ExitCode)]`r`n$out`r`n$err`r`n")
  if ($p.ExitCode -ne $Expected) { throw "app '$Arguments' returned $($p.ExitCode), expected $Expected" }
  return [pscustomobject]@{ Code = $p.ExitCode; Output = $out; Error = $err }
}

$hookTemplate = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\..\build\installer-runtime\nsis-runtime-hooks.nsh') -Raw -Encoding UTF8
if ($hookTemplate -match '@MINIMAL_(AVAILABLE|SHA256)@|@EXTENDED_AVAILABLE@') { throw 'staged hook still contains unresolved markers' }
@"
Unicode true
SilentInstall silent
RequestExecutionLevel user
OutFile "$setup"
!include "$hook"
Function .onInit
  StrCpy `$INSTDIR "$inst"
  StrCpy `$RuntimeChoice "bundled-extended-texlive-2025"
FunctionEnd
Section
  Call RuntimeInstallSelected
SectionEnd
"@ | Set-Content -LiteralPath $driver -Encoding UTF8

$makensis = Join-Path $env:LOCALAPPDATA 'tauri\NSIS\Bin\makensis.exe'
if (!(Test-Path -LiteralPath $makensis)) { throw "makensis.exe not found at $makensis" }
function Build-Driver {
  Set-Content -LiteralPath $hook -Value $hookTemplate -Encoding UTF8
  $compile = & $makensis /V2 $driver 2>&1
  if ($LASTEXITCODE -ne 0) { throw "temporary NSIS driver failed: $compile" }
  if (!(Test-Path -LiteralPath $setup)) { throw 'temporary NSIS driver did not produce an executable' }
}
$saved = @{}
foreach ($name in @('DND_APP_PRIVATE_RUNTIME_ROOT','TEMP','TMP','HTTPS_PROXY','HTTP_PROXY')) {
  $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
$env:DND_APP_PRIVATE_RUNTIME_ROOT = $runtime
$env:TEMP = $temp
$env:TMP = $temp
$env:HTTPS_PROXY = 'http://127.0.0.1:9'
$env:HTTP_PROXY = 'http://127.0.0.1:9'
try {
Build-Driver

# The missing ZIP reaches the hook's offline failure path.
$beforeSelection = Invoke-App '--select-runtime system-tex'
$selectionFile = Join-Path $runtime 'selection.json'
$before = Get-Content -LiteralPath $selectionFile -Raw
[IO.File]::WriteAllText((Join-Path $runtime 'prior.txt'), 'prior installation')
$nsis = Start-Process -FilePath $setup -ArgumentList '/S' -WorkingDirectory $run -Wait -PassThru -RedirectStandardOutput (Join-Path $run 'nsis-fail.out') -RedirectStandardError (Join-Path $run 'nsis-fail.err')
Add-Check 'hook-offline-failure-return' ($nsis.ExitCode -ne 0) "NSIS returned $($nsis.ExitCode)"
Add-Check 'hook-failure-preserves-selection' ((Get-Content -LiteralPath $selectionFile -Raw) -ceq $before) 'selection.json changed after failed hook'
Add-Check 'hook-failure-preserves-existing-runtime' ((Get-Content -LiteralPath (Join-Path $runtime 'prior.txt') -Raw) -ceq 'prior installation') 'existing runtime marker changed'
Add-Check 'hook-failure-cleans-transactions' (@(Get-ChildItem -LiteralPath $runtime -Force | Where-Object Name -like '.runtime-install-*').Count -eq 0) 'transaction directory remains'

# Invoke the production CLI entry point explicitly as well; this keeps worker
# coverage independent of whether the staged payload passes local smoke compile.
  $start = Invoke-App '--start-extended-job'
  Add-Check 'worker-start-return' ($start.Code -eq 0) 'worker process could not be spawned'
  $statusFile = Join-Path $runtime '.extended-texlive-job.json'
  $deadline = (Get-Date).AddSeconds(90)
  do {
    Start-Sleep -Milliseconds 250
    $status = if (Test-Path -LiteralPath $statusFile) { Get-Content -LiteralPath $statusFile -Raw | ConvertFrom-Json } else { $null }
  } while ((!$status -or $status.stage -in @('starting','downloading','installing','testing')) -and (Get-Date) -lt $deadline)
  Add-Check 'worker-failed-status' ($status -and $status.stage -eq 'failed') $(if ($status) { $status.detail } else { 'status file not written' })
  $firstStatusWrite = (Get-Item -LiteralPath $statusFile).LastWriteTimeUtc
  $retry = Invoke-App '--start-extended-job'
  Add-Check 'worker-retry-return' ($retry.Code -eq 0) 'retry command did not return success'
  $deadline = (Get-Date).AddSeconds(90)
  do {
    Start-Sleep -Milliseconds 250
    $statusWrite = (Get-Item -LiteralPath $statusFile).LastWriteTimeUtc
    $status = Get-Content -LiteralPath $statusFile -Raw | ConvertFrom-Json
  } while (($statusWrite -le $firstStatusWrite -or $status.stage -in @('starting','downloading','installing','testing')) -and (Get-Date) -lt $deadline)
  Add-Check 'worker-retry-failed-status' ($statusWrite -gt $firstStatusWrite -and $status.stage -eq 'failed') $(if ($status) { $status.detail } else { 'retry status not written' })
  Add-Check 'active-selection-remains-system' ((Invoke-App '--get-runtime-selection').Output.Trim() -ceq 'system-tex') 'worker failure changed active selection'
} finally {
  foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process') }
  $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $run 'report.json') -Encoding UTF8
}
'PASS background runtime hook harness'
Write-Host "Evidence: $run"
