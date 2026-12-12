param(
  [Parameter(Mandatory)] [string]$RuntimePayload,
  [string]$RuntimeManifest = 'third-party/runtime-licenses/generated/package-inventory.json'
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$builder = Join-Path $repoRoot 'scripts\build-installer.ps1'
$payload = (Resolve-Path -LiteralPath $RuntimePayload).Path
$manifest = (Resolve-Path -LiteralPath (Join-Path $repoRoot $RuntimeManifest)).Path
$evidenceId = (Get-Content -LiteralPath $manifest -Raw -Encoding UTF8 | ConvertFrom-Json).evidenceId

function Assert-ExitCode([string]$Name, [int]$Expected, [string[]]$Arguments) {
  $ErrorActionPreference = 'Continue'
  try {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $builder -PreflightOnly @Arguments *> $null
    $code = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = 'Stop'
  }
  if ($code -ne $Expected) {
    throw "$Name expected exit code $Expected, got $code"
  }
  Write-Host "PASS $Name"
}

Assert-ExitCode 'missing-payload' 1 @()
Assert-ExitCode 'missing-external-manifest' 1 @('-RuntimePayload', $payload, '-RuntimeEvidenceId', $evidenceId)
Assert-ExitCode 'wrong-evidence' 1 @('-RuntimePayload', $payload, '-RuntimeManifest', $manifest, '-RuntimeEvidenceId', 'wrong-evidence')
Assert-ExitCode 'invalid-archive' 1 @('-RuntimePayload', $builder, '-RuntimeManifest', $manifest, '-RuntimeEvidenceId', $evidenceId)
Assert-ExitCode 'valid-text-manifests' 0 @('-RuntimePayload', $payload, '-RuntimeManifest', $manifest, '-RuntimeEvidenceId', $evidenceId)
Assert-ExitCode 'explicit-development-system-only' 0 @('-RuntimeId', 'system-tex', '-DevelopmentSystemOnly')
Assert-ExitCode 'implicit-system-only-rejected' 1 @('-RuntimeId', 'system-tex')
