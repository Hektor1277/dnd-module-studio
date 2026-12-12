param(
  [string]$AppPath,
  [string]$RequestPath,
  [string]$OutputRoot,
  [ValidateRange(1,3600)][int]$TimeoutSeconds = 300
)

$ErrorActionPreference = 'Stop'
$extended = 'bundled-extended-texlive-2025'
$phase = 'initialization'
if ([string]::IsNullOrWhiteSpace($RequestPath)) {
  $localSample = Join-Path $PSScriptRoot 'sample\request.json'
  $bundleSample = Join-Path $PSScriptRoot '..\sample\request.json'
  $RequestPath = if (Test-Path -LiteralPath $localSample) { $localSample } else { $bundleSample }
}
if ([string]::IsNullOrWhiteSpace($OutputRoot)) { $OutputRoot = Join-Path $PSScriptRoot 'results' }
if ([string]::IsNullOrWhiteSpace($AppPath)) {
  $registryPath = 'HKCU:\Software\dndmodule\D&D Module Studio'
  $installDir = (Get-Item -LiteralPath $registryPath).GetValue('')
  $AppPath = Join-Path $installDir 'dnd-module-studio.exe'
}
$resolvedApp = Resolve-Path -LiteralPath $AppPath -ErrorAction SilentlyContinue
if (!$resolvedApp -or !(Test-Path -LiteralPath $resolvedApp.Path -PathType Leaf)) {
  throw "Application executable was not found: $AppPath. Pass -AppPath with the installed dnd-module-studio.exe path."
}
$AppPath = $resolvedApp.Path
$RequestPath = (Resolve-Path -LiteralPath $RequestPath -ErrorAction Stop).Path
$OutputRoot = [IO.Path]::GetFullPath($OutputRoot)
New-Item -ItemType Directory -Force -Path $OutputRoot | Out-Null
$run = Join-Path $OutputRoot ((Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $run | Out-Null
$report = [ordered]@{ app = $AppPath; date = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss zzz'); runtimeReused = $false; checks = @() }

function Write-Status([string]$Message) {
  $line = '[{0:HH:mm:ss}] {1}' -f (Get-Date), $Message
  Write-Host $line
  Add-Content -LiteralPath (Join-Path $run 'progress.log') -Value $line -Encoding UTF8
}

function Invoke-App([string]$Id, [string]$Arguments, [int]$Expected = 0) {
  $psi = [Diagnostics.ProcessStartInfo]::new()
  $psi.FileName = $AppPath
  $psi.Arguments = $Arguments
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $work = New-Item -ItemType Directory -Path (Join-Path $run 'work')
  $psi.EnvironmentVariables['TEMP'] = $work.FullName
  $psi.EnvironmentVariables['TMP'] = $work.FullName
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $process = [Diagnostics.Process]::Start($psi)
  $stdoutTask = $process.StandardOutput.ReadToEndAsync()
  $stderrTask = $process.StandardError.ReadToEndAsync()
  $timer = [Diagnostics.Stopwatch]::StartNew()
  Write-Status "Compiling sample. PID=$($process.Id), timeout=$TimeoutSeconds seconds. Export is written after compilation."
  while (!$process.WaitForExit([int][Math]::Min(5000, [Math]::Max(1, 1000*$TimeoutSeconds-$timer.ElapsedMilliseconds)))) {
    $log = Get-ChildItem -Path (Join-Path $work.FullName 'dnd-module-studio-*\main.log') -ErrorAction SilentlyContinue | Select-Object -First 1
    $activity = if ($log) { "main.log: $($log.Length) bytes, last write $($log.LastWriteTime.ToString('HH:mm:ss'))" } else { 'waiting for first TeX log' }
    Write-Status "Running $([int]$timer.Elapsed.TotalSeconds)s. $activity"
    if ($timer.Elapsed.TotalSeconds -ge $TimeoutSeconds) {
      if (!$process.HasExited) { & "$env:SystemRoot\System32\taskkill.exe" /PID $process.Id /T /F | Out-Null }
      throw "Compile timeout after $TimeoutSeconds seconds. Inspect $($work.FullName) and progress.log."
    }
  }
  if (![Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($stdoutTask,$stderrTask), 3000)) {
    throw "Compile process exited but its output streams remained open. Inspect $run."
  }
  $stdout = $stdoutTask.Result
  $stderr = $stderrTask.Result
  if ($process.ExitCode -ne $Expected) {
    $newline = [Environment]::NewLine
    throw ("Application command '{0}' returned {1}, expected {2}.{3}Arguments: {4}{3}stdout: {5}{3}stderr: {6}" -f $Id, $process.ExitCode, $Expected, $newline, $Arguments, $stdout, $stderr)
  }
  return [pscustomobject]@{ Output = $stdout.Trim(); Error = $stderr.Trim(); ExitCode = $process.ExitCode }
}

function Add-Check([string]$Id, [bool]$Pass, [string]$Detail) {
  $report.checks += [ordered]@{ id = $Id; pass = $Pass; detail = $Detail }
  if (!$Pass) { throw "$Id failed: $Detail" }
}

try {
  Write-Status "Checking existing runtime. Evidence: $run"
  $phase = 'check-active-runtime'
  $appDataRoot = Join-Path $env:LOCALAPPDATA 'studio.dndmodule.editor\runtimes'
  $selectionPath = Join-Path $appDataRoot 'selection.json'
  if (!(Test-Path -LiteralPath $selectionPath -PathType Leaf)) {
    throw "Runtime selection file was not found: $selectionPath. Open Environment Check, select the enhanced runtime, and close the panel once to save the selection."
  }
  $selectionData = Get-Content -LiteralPath $selectionPath -Encoding UTF8 -Raw | ConvertFrom-Json
  $selection = $selectionData.runtimeId
  $report.selectedRuntimeBefore = $selection
  $runtimeRoot = Join-Path $appDataRoot $extended
  $manifest = Join-Path $runtimeRoot 'runtime-manifest.json'
  if (!(Test-Path -LiteralPath $manifest)) {
    throw "Existing enhanced runtime not found at $runtimeRoot. This verifier will not download TeX Live."
  }
  $manifestData = Get-Content -LiteralPath $manifest -Encoding UTF8 -Raw | ConvertFrom-Json
  if ($manifestData.runtimeId -ne $extended -or $manifestData.verificationState -ne 'verified') {
    throw "Existing enhanced runtime manifest is not verified: $manifest"
  }
  if ($selection -ne $extended) {
    throw "Enhanced runtime exists but is not selected. In Environment Check, select the enhanced runtime and switch, then rerun this verifier. Current selection: $selection"
  }
  $report.runtimeReused = $true
  $phase = 'check-ready-status'
  Write-Status 'Enhanced runtime selected and manifest verified.'
  $statusPath = Join-Path $appDataRoot '.extended-texlive-job.json'
  if (Test-Path -LiteralPath $statusPath -PathType Leaf) {
    $status = Get-Content -LiteralPath $statusPath -Encoding UTF8 -Raw | ConvertFrom-Json
  } else {
    # Synchronous F12 installations predate the persisted background-job state.
    # A verified runtime manifest is sufficient to continue this reuse check.
    $status = [pscustomobject]@{ stage = 'ready'; detail = 'Previously verified runtime; no background state file is required.' }
  }
  Add-Check 'existing-enhanced-runtime-ready' ($status.stage -eq 'ready') $status.detail
  $selectionAfterStatus = (Get-Content -LiteralPath $selectionPath -Encoding UTF8 -Raw | ConvertFrom-Json).runtimeId
  Add-Check 'status-check-keeps-selection' ($selectionAfterStatus -eq $selection) $selectionAfterStatus

  $phase = 'compile-pdf'
  $export = Join-Path $run 'export'
  $requestArgument = '"' + $RequestPath + '"'
  $exportArgument = '"' + $export + '"'
  $compile = Invoke-App 'compile-sample' ('--compile-latex ' + $requestArgument + ' ' + $exportArgument)
  $phase = 'check-compile-result'
  $compileReport = Get-Content -LiteralPath (Join-Path $export 'compile.json') -Encoding UTF8 -Raw | ConvertFrom-Json
  $pdfPath = Join-Path $export 'compiled.pdf'
  Add-Check 'enhanced-runtime-pdf' ($compileReport.ok -and $compileReport.runtimeId -eq $extended -and (Test-Path -LiteralPath $pdfPath) -and (Get-Item -LiteralPath $pdfPath).Length -gt 0) "runtime=$($compileReport.runtimeId); pdf=$pdfPath"
  $report.pdf = Join-Path $export 'compiled.pdf'
  $report.compileLog = Join-Path $export 'compile.log'
  $report.compile = $compileReport
  Add-Check 'application-compile' ($compile.ExitCode -eq 0) 'compile command returned 0'

  $phase = 'check-persisted-state'
  if (Test-Path -LiteralPath $statusPath -PathType Leaf) {
    $statusSaved = Get-Content -LiteralPath $statusPath -Encoding UTF8 -Raw | ConvertFrom-Json
    Add-Check 'persisted-ready-state' ($statusSaved.stage -eq 'ready') $statusSaved.detail
  } else {
    $report.backgroundStateFile = 'absent (existing installation)'
  }
  $reportPath = Join-Path $run 'report.json'
  $report | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $reportPath -Encoding UTF8
  @('Background enhanced runtime verification', 'Result: PASS', "Runtime reused: $($report.runtimeReused)", "Active runtime: $selection", "PDF: $($report.pdf)", "Evidence: $run") | Set-Content -LiteralPath (Join-Path $run 'report.txt') -Encoding UTF8
  Write-Status 'PASS. Existing TeX Live runtime reused. No TeX Live download was started.'
  Write-Host "Evidence: $run"
} catch {
  Write-Status "FAIL ($phase): $($_.Exception.Message)"
  $report.failure = $_.Exception.Message
  $report.phase = $phase
  $report | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath (Join-Path $run 'report.json') -Encoding UTF8
  throw
}
