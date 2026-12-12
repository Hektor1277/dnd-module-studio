param(
    [Parameter(Mandatory)] [string]$Installer,
    [Parameter(Mandatory)] [string]$Destination
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.IO.Compression.FileSystem

$destination = [IO.Path]::GetFullPath($Destination)
if ((Test-Path -LiteralPath $destination) -or (Test-Path -LiteralPath "$destination.zip")) {
    throw "Bundle output already exists: $destination"
}
$setup = Get-Item -LiteralPath $Installer
$setupName = 'D&D Module Studio_0.9.6_x64-setup.exe'
if ($setup.Name -cne $setupName) { throw "Expected installer $setupName" }

$assets = Join-Path $destination 'sample\assets'
$tools = Join-Path $destination 'tools\pdf'
$installers = Join-Path $destination 'installer'
New-Item -ItemType Directory -Path $assets, $tools, $installers | Out-Null
Copy-Item -LiteralPath $setup.FullName -Destination (Join-Path $installers $setupName)
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Run-Acceptance.cmd'), (Join-Path $PSScriptRoot 'README.md') -Destination $destination
Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\..\LICENSE'), (Join-Path $PSScriptRoot '..\..\NOTICE') -Destination $destination
[IO.File]::WriteAllText((Join-Path $destination 'Run-Acceptance.ps1'), [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'Run-Acceptance.ps1')), [Text.UTF8Encoding]::new($true))

$fontLicenses = Join-Path $destination 'third-party\fonts\noto'
$officialFonts = Join-Path $destination 'third-party\fonts\official-5e'
New-Item -ItemType Directory -Path $fontLicenses, $officialFonts | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\..\themes\fonts\OFL-NotoSansSC.txt'), (Join-Path $PSScriptRoot '..\..\themes\fonts\OFL-NotoSerifSC.txt'), (Join-Path $PSScriptRoot '..\..\themes\fonts\README.md') -Destination $fontLicenses
Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\..\themes\official-5e\fonts\LICENSE'), (Join-Path $PSScriptRoot '..\..\themes\official-5e\fonts\README.md') -Destination $officialFonts

$bitmap = [Drawing.Bitmap]::new(640, 320)
$drawing = [Drawing.Graphics]::FromImage($bitmap)
$light = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(255, 230, 167))
$wall = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(241, 234, 210))
$sea = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(28, 77, 103))
$roof = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(145, 45, 62))
try {
    $drawing.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $drawing.Clear([Drawing.Color]::FromArgb(81, 124, 147))
    $drawing.FillRectangle($sea, 0, 204, 640, 116)
    $drawing.FillPolygon($light, [Drawing.Point[]]@([Drawing.Point]::new(372, 126), [Drawing.Point]::new(618, 67), [Drawing.Point]::new(618, 184)))
    $drawing.FillRectangle($wall, 304, 113, 67, 141)
    $drawing.FillRectangle($light, 319, 114, 38, 26)
    $drawing.FillPolygon($roof, [Drawing.Point[]]@([Drawing.Point]::new(291, 113), [Drawing.Point]::new(337, 75), [Drawing.Point]::new(384, 113)))
    $bitmap.Save((Join-Path $assets 'beacon.png'), [Drawing.Imaging.ImageFormat]::Png)
} finally {
    foreach ($item in @($roof, $sea, $wall, $light, $drawing, $bitmap)) { $item.Dispose() }
}

Push-Location (Join-Path $PSScriptRoot '..\..')
try {
    & npm.cmd exec --offline -- vite-node scripts/windows-acceptance/build-sample.ts (Join-Path $destination 'sample')
    if ($LASTEXITCODE -ne 0) { throw 'Unable to generate the sample project.' }
} finally { Pop-Location }

$packages = @(
    @{ id = 'PdfPig'; version = '0.1.12'; framework = 'net462'; license = 'Apache-2.0' },
    @{ id = 'Microsoft.Bcl.HashCode'; version = '6.0.0'; framework = 'net462'; license = 'MIT' },
    @{ id = 'System.Memory'; version = '4.6.0'; framework = 'net462'; license = 'MIT' },
    @{ id = 'System.Buffers'; version = '4.6.0'; framework = 'net462'; license = 'MIT' },
    @{ id = 'System.Numerics.Vectors'; version = '4.6.0'; framework = 'net462'; license = 'MIT' },
    @{ id = 'System.Runtime.CompilerServices.Unsafe'; version = '6.1.0'; framework = 'net462'; license = 'MIT' },
    @{ id = 'System.ValueTuple'; version = '4.5.0'; framework = 'net461'; license = 'MIT' }
)
$licenses = Join-Path $tools 'licenses'
New-Item -ItemType Directory -Path $licenses | Out-Null
$toolNotices = @('Unmodified assemblies for PDF text and image inspection.', '')
foreach ($package in $packages) {
    $id = $package.id.ToLowerInvariant()
    $url = "https://api.nuget.org/v3-flatcontainer/$id/$($package.version)/$id.$($package.version).nupkg"
    $download = [IO.Path]::GetTempFileName()
    try {
        & curl.exe -fLsS --retry 2 --max-time 40 --output $download $url
        if ($LASTEXITCODE -ne 0) { throw "Download failed: $url" }
        $archive = [IO.Compression.ZipFile]::OpenRead($download)
        try {
            $assemblies = @($archive.Entries | Where-Object FullName -like "lib/$($package.framework)/*.dll")
            if ($assemblies.Count -eq 0) { throw "No .NET Framework assemblies found: $($package.id)" }
            foreach ($entry in $assemblies) {
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $tools $entry.Name))
            }
            foreach ($entry in $archive.Entries | Where-Object { $_.FullName -match '^[^/]*(LICENSE|NOTICE|ThirdPartyNotices|\.nuspec)' }) {
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $licenses "$($package.id)-$($entry.Name)"))
            }
        } finally { $archive.Dispose() }
    } finally { Remove-Item -LiteralPath $download }
    $toolNotices += "$($package.id) $($package.version) ($($package.license)) $url"
}
$pdfLicense = 'https://www.apache.org/licenses/LICENSE-2.0.txt'
& curl.exe -fLsS --retry 2 --max-time 40 --output (Join-Path $licenses 'Apache-2.0.txt') $pdfLicense
if ($LASTEXITCODE -ne 0) { throw "Download failed: $pdfLicense" }
[IO.File]::WriteAllLines((Join-Path $tools 'NOTICE.txt'), $toolNotices)

[IO.Compression.ZipFile]::CreateFromDirectory($destination, "$destination.zip", [IO.Compression.CompressionLevel]::NoCompression, $false)
Get-Item -LiteralPath "$destination.zip" | Select-Object FullName, Length
