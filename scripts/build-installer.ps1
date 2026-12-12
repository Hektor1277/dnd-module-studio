param(
  [ValidateSet("all", "nsis", "msi")]
  [string]$Bundles = "nsis",
  [ValidateSet("system-tex", "bundled-minimal-texlive-2025", "bundled-extended-texlive-2025")]
  [string]$RuntimeId = "bundled-minimal-texlive-2025",
  [string]$RuntimePayload,
  [string]$RuntimeManifest,
  [string]$RuntimeEvidenceId,
  [switch]$DevelopmentSystemOnly,
  [switch]$PreflightOnly
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot

function Assert-RuntimePayloadManifest {
  param(
    [Parameter(Mandatory)] [string]$Path,
    [Parameter(Mandatory)] [string]$ManifestPath,
    [Parameter(Mandatory)] [string]$ExpectedRuntimeId,
    [Parameter(Mandatory)] [string]$ExpectedEvidenceId
  )
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
    throw "Runtime payload not found: $Path"
  }
  if (-not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) {
    throw "Runtime manifest not found: $ManifestPath"
  }
  $releaseManifest = Get-Content -LiteralPath $ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $archive = [System.IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $Path))
  try {
    $entry = $archive.GetEntry("runtime-manifest.json")
    if (-not $entry) { throw "Runtime payload is missing runtime-manifest.json" }
    $reader = [System.IO.StreamReader]::new($entry.Open())
    try { $manifest = $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
    if ($releaseManifest.payloadFileCount -ne $archive.Entries.Count) {
      throw "Runtime manifest file count does not match payload ZIP entries."
    }
    foreach ($name in @($manifest.xelatex, $manifest.latexmk, $manifest.perl)) {
      if ([string]::IsNullOrWhiteSpace($name) -or $name.Contains('..') -or $name.StartsWith('/') -or -not $archive.GetEntry($name.Replace('\', '/'))) {
        throw "Runtime payload manifest references a missing or unsafe tool path: $name"
      }
    }
  } finally { $archive.Dispose() }
  if ($manifest.schemaVersion -ne 1 -or $manifest.runtimeId -ne $ExpectedRuntimeId -or $manifest.verificationState -ne "verified" -or $manifest.evidenceId -ne $ExpectedEvidenceId) {
    throw "Runtime payload manifest is not verified for $ExpectedRuntimeId"
  }
  if ($releaseManifest.runtimeId -ne $manifest.runtimeId -or $releaseManifest.verificationState -ne $manifest.verificationState -or
      $releaseManifest.evidenceId -ne $manifest.evidenceId -or $releaseManifest.payload -ne [IO.Path]::GetFileName($Path)) {
    throw "Runtime release manifest does not match the payload manifest."
  }
}

if ($DevelopmentSystemOnly) {
  if ($RuntimeId -ne "system-tex" -or $RuntimePayload -or $RuntimeManifest -or $RuntimeEvidenceId) {
    throw "-DevelopmentSystemOnly requires -RuntimeId system-tex and no bundled payload parameters."
  }
  Write-Warning "Development-only system TeX installer; this is not a release artifact."
} else {
  if ($Bundles -ne "nsis") { throw "Release runtime selection is implemented by NSIS only; use -Bundles nsis." }
  if ($RuntimeId -ne "bundled-minimal-texlive-2025") {
    throw "Release builds require -RuntimeId bundled-minimal-texlive-2025; use -DevelopmentSystemOnly -RuntimeId system-tex for development."
  }
  if ([string]::IsNullOrWhiteSpace($RuntimePayload) -or [string]::IsNullOrWhiteSpace($RuntimeManifest) -or [string]::IsNullOrWhiteSpace($RuntimeEvidenceId)) {
    throw "Release builds require -RuntimePayload, -RuntimeManifest and -RuntimeEvidenceId."
  }
  Assert-RuntimePayloadManifest -Path $RuntimePayload -ManifestPath $RuntimeManifest -ExpectedRuntimeId $RuntimeId -ExpectedEvidenceId $RuntimeEvidenceId
}

if ($PreflightOnly) {
  Write-Host "Installer runtime preflight passed for $RuntimeId."
  return
}

$runtimeStage = Join-Path $repoRoot "build\installer-runtime"
New-Item -ItemType Directory -Force -Path $runtimeStage | Out-Null
$hookPath = Join-Path $runtimeStage "nsis-runtime-hooks.nsh"
$hook = Get-Content -LiteralPath (Join-Path $PSScriptRoot "nsis-runtime-hooks.nsh") -Raw -Encoding UTF8
$minimalAvailable = if (-not [string]::IsNullOrWhiteSpace($RuntimePayload)) { "1" } else { "0" }
$extendedUrl = if ([string]::IsNullOrWhiteSpace($env:DND_RUNTIME_EXTENDED_URL)) {
  "https://ftp.tu-chemnitz.de/pub/tug/historic/systems/texlive/2025/tlnet-final/install-tl.zip"
} else {
  $env:DND_RUNTIME_EXTENDED_URL
}
$extendedAvailable = if (-not [string]::IsNullOrWhiteSpace($extendedUrl)) { "1" } else { "0" }
$hook = $hook.Replace("@MINIMAL_AVAILABLE@", $minimalAvailable)
$hook = $hook.Replace("@EXTENDED_AVAILABLE@", $extendedAvailable)
$hook = $hook.Replace("@EXTENDED_URL@", $(if ($extendedAvailable -eq "1") { $extendedUrl } else { "" }))
Set-Content -LiteralPath $hookPath -Value $hook -Encoding utf8

$configPath = Join-Path $runtimeStage "tauri.runtime.json"
$config = Get-Content -LiteralPath (Join-Path $repoRoot "src-tauri\tauri.conf.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$config.bundle.windows.nsis.installerHooks = $hookPath
$resources = [ordered]@{}
foreach ($relative in @("LICENSE", "NOTICE", "themes/fonts/README.md", "themes/fonts/OFL-NotoSansSC.txt", "themes/fonts/OFL-NotoSerifSC.txt", "themes/official-5e/fonts/README.md", "themes/official-5e/fonts/LICENSE", "third-party/application-third-party-notices.zip")) {
  $resources[(Join-Path $repoRoot $relative)] = "licenses/$relative"
}
if (-not [string]::IsNullOrWhiteSpace($RuntimePayload)) {
  $payloadDestination = Join-Path $runtimeStage "runtime-payload.zip"
  $sourcePath = (Resolve-Path -LiteralPath $RuntimePayload).Path
  $destinationPath = [IO.Path]::GetFullPath($payloadDestination)
  if ($sourcePath -ne $destinationPath) {
    Copy-Item -LiteralPath $sourcePath -Destination $destinationPath -Force
  }
  $resources[$payloadDestination] = "runtime-payload.zip"
  $notices = Join-Path $repoRoot "third-party/runtime-licenses"
  foreach ($file in Get-ChildItem -LiteralPath $notices -File -Recurse) {
    $relative = $file.FullName.Substring($notices.Length + 1).Replace('\', '/')
    $resources[$file.FullName] = "licenses/runtime/$relative"
  }
}
$config.bundle | Add-Member -MemberType NoteProperty -Name resources -Value $resources -Force
Set-Content -LiteralPath $configPath -Value ($config | ConvertTo-Json -Depth 20) -Encoding utf8

$running = Get-CimInstance Win32_Process -Filter "Name='dnd-module-studio.exe'" |
  Where-Object { $_.CommandLine -like "*$repoRoot*" }
if ($running) {
  $running | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 500
}

$cargoBin = Join-Path $env:USERPROFILE ".cargo\bin"
if (Test-Path $cargoBin) { $env:Path = "$cargoBin;$env:Path" }
if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
  throw "Rust/Cargo is not installed. Install Rustup from https://rustup.rs/ and restart PowerShell."
}

# The DSH shell ships a GNU link.exe which shadows MSVC's linker. Import the
# Visual Studio environment and remove that shim before Cargo links.
$vcvarsCandidates = @(
  "C:\Program Files (x86)\Microsoft Visual Studio\2019\BuildTools\VC\Auxiliary\Build\vcvars64.bat",
  "C:\Program Files\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat",
  "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat"
)
foreach ($vcvars in $vcvarsCandidates) {
  if (Test-Path $vcvars) {
    $envDump = & cmd.exe /d /s /c "call `"$vcvars`" >nul && set"
    foreach ($line in $envDump) {
      if ($line -match '^([^=]+)=(.*)$') {
        [Environment]::SetEnvironmentVariable($matches[1], $matches[2], 'Process')
      }
    }
    $env:Path = (($env:Path -split ';') | Where-Object { $_ -and ($_ -notmatch '\.dsh\\') }) -join ';'
    $env:Path = "$cargoBin;$env:Path"
    break
  }
}

# Rust embeds source locations in panic messages. Keep them portable in release builds.
$pathMaps = @("$repoRoot=/src", "$env:USERPROFILE=/build-user")
$cargoFlags = @()
if ($env:CARGO_ENCODED_RUSTFLAGS) {
  $cargoFlags += $env:CARGO_ENCODED_RUSTFLAGS.Split([char]31)
} elseif ($env:RUSTFLAGS) {
  $cargoFlags += $env:RUSTFLAGS.Split(' ', [StringSplitOptions]::RemoveEmptyEntries)
}
foreach ($mapping in $pathMaps) { $cargoFlags += "--remap-path-prefix=$mapping" }
$env:CARGO_ENCODED_RUSTFLAGS = $cargoFlags -join [char]31

Set-Location $repoRoot
if ($Bundles -eq "all") {
  & npm.cmd run tauri build -- --config $configPath
} else {
  & npm.cmd run tauri build -- --bundles $Bundles --config $configPath
}
exit $LASTEXITCODE
