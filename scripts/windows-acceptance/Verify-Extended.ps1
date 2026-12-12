param([string]$AppPath, [switch]$RecoveryOnly)
$ErrorActionPreference = 'Stop'
if (!$AppPath) {
    $dir = (Get-Item 'HKCU:\Software\dndmodule\D&D Module Studio').GetValue('')
    $AppPath = Join-Path $dir 'dnd-module-studio.exe'
}
$app = (Get-Item -LiteralPath $AppPath).FullName
$extended = 'bundled-extended-texlive-2025'
$out = Join-Path $PSScriptRoot ('results\' + [guid]::NewGuid())
$isolation = Join-Path $out 'isolated'
$fixture = Join-Path $isolation $extended
New-Item -ItemType Directory -Path $fixture -Force | Out-Null
function Run-App($Id, $Arguments, $Expected) {
    $process = Start-Process -FilePath $app -ArgumentList $Arguments -PassThru -Wait -WindowStyle Hidden -RedirectStandardOutput (Join-Path $out "$Id.out") -RedirectStandardError (Join-Path $out "$Id.err")
    if ($process.ExitCode -ne $Expected) { throw "$Id exit $($process.ExitCode), expected $Expected. Logs: $out" }
}
$priorRoot = $env:DND_APP_PRIVATE_RUNTIME_ROOT
try {
    $env:DND_APP_PRIVATE_RUNTIME_ROOT = $isolation
    Run-App 'baseline' '--select-runtime system-tex' 0
    $selectionFile = Join-Path $isolation 'selection.json'
    $before = [IO.File]::ReadAllText($selectionFile)
    $marker = Join-Path $fixture 'prior.txt'
    [IO.File]::WriteAllText($marker,'prior installation')
    $bad = Join-Path $out 'invalid.zip'
    [IO.File]::WriteAllText($bad,'incomplete download')
    $uri = ([uri]$bad).AbsoluteUri
    Run-App 'invalid-archive' "--install-runtime $extended `"$uri`"" 1
    if ((Get-Content (Join-Path $out 'invalid-archive.out') -Raw) -notmatch 'extracting') { throw 'Failure did not reach extraction.' }
    if ([IO.File]::ReadAllText($selectionFile) -cne $before -or [IO.File]::ReadAllText($marker) -cne 'prior installation') { throw 'Failed installation altered previous state.' }
    if (@(Get-ChildItem -LiteralPath $isolation -Force | Where-Object Name -like '.*').Count) { throw 'Transaction files left behind.' }
    'PASS isolated corrupt archive recovery' | Tee-Object -FilePath (Join-Path $out 'report.txt')
} finally { $env:DND_APP_PRIVATE_RUNTIME_ROOT = $priorRoot }
if (!$RecoveryOnly) {
    Run-App 'selection' '--get-runtime-selection' 0
    $selected = (Get-Content (Join-Path $out 'selection.out') -Raw).Trim()
    if ($selected -cne $extended) {
        $runtimeRoot = if ($priorRoot) { $priorRoot } else { Join-Path $env:LOCALAPPDATA 'studio.dndmodule.editor\runtimes' }
        $installLog = Join-Path $runtimeRoot 'extended-install.log'
        if (Test-Path -LiteralPath $installLog -PathType Leaf) {
            Copy-Item -LiteralPath $installLog -Destination (Join-Path $out 'extended-install.log')
        }
        $detail = "FAIL enhanced runtime not active (selected: $selected). PDF export skipped. Evidence: $out"
        Add-Content -LiteralPath (Join-Path $out 'report.txt') -Value $detail
        throw $detail
    }
    $request = Join-Path $PSScriptRoot 'sample\request.json'
    $export = Join-Path $out 'export'
    Run-App 'compile' "--compile-latex `"$request`" `"$export`"" 0
    $report = Get-Content (Join-Path $export 'compile.json') -Encoding UTF8 -Raw | ConvertFrom-Json
    if (!$report.ok -or $report.runtimeId -cne $extended -or (Get-Item (Join-Path $export 'compiled.pdf')).Length -le 0) { throw 'Enhanced PDF export failed.' }
    'PASS enhanced selection and PDF export' | Tee-Object -Append -FilePath (Join-Path $out 'report.txt')
}
Write-Host "Evidence: $out"
