param([string]$RuntimeRoot, [string]$Source, [string]$OutputRoot, [switch]$TestDengConfigLookup, [switch]$TestCandaraConfigLookup, [switch]$TestTimesConfigLookup)
$ErrorActionPreference = 'Stop'
if (!$RuntimeRoot) { $RuntimeRoot = Join-Path $env:LOCALAPPDATA 'studio.dndmodule.editor\runtimes\bundled-extended-texlive-2025' }
if (!$Source) {
  $recent = Get-ChildItem (Join-Path $PSScriptRoot 'results') -Filter report.json -Recurse |
    Sort-Object LastWriteTime -Descending | Where-Object { (Get-Content $_.FullName -Raw -Encoding UTF8 | ConvertFrom-Json).compile.ok } | Select-Object -First 1
  if (!$recent) { throw 'No successful reuse test found beside this script.' }
  $Source = (Get-ChildItem (Join-Path $recent.DirectoryName 'work') -Filter main.tex -Recurse | Select-Object -First 1).DirectoryName
}
if (!$OutputRoot) { $OutputRoot = Join-Path $PSScriptRoot 'timings' }
$run = New-Item -Type Directory -Force (Join-Path $OutputRoot ([guid]::NewGuid().ToString('N')))
$root = (Resolve-Path $RuntimeRoot).Path
$bin = Join-Path $root 'bin\windows'
$perl = Join-Path $root 'tlpkg\tlperl\bin\perl.exe'
$mk = Join-Path $root 'texmf-dist\scripts\latexmk\latexmk.pl'
$utf8 = New-Object Text.UTF8Encoding($false)
$summary = @()
$previous = @{}
$configuration = @{
  PATH = "$bin;$(Split-Path $perl);$env:SystemRoot;$env:SystemRoot\System32"
  TEXMF = "$root\texmf-var;$root\texmf-dist"; TEXMFVAR = "$root\texmf-var"
  TEXMFCNF = "$root\texmf-dist\web2c;$root"; TEXFORMATS = "$root\texmf-var\web2c\xetex"
  FONTCONFIG_PATH = "$root\texmf-var\fonts\conf"; FONTCONFIG_FILE = ''
}
try {
  foreach ($name in $configuration.Keys) { $previous[$name] = [Environment]::GetEnvironmentVariable($name); [Environment]::SetEnvironmentVariable($name,$configuration[$name]) }
  $trials = if ($TestDengConfigLookup) { @('skip-deng-config') } else { @('first','repeat') }
  foreach ($trial in $trials) {
    $dir = New-Item -Type Directory (Join-Path $run.FullName $trial)
    $watch = [Diagnostics.Stopwatch]::StartNew()
    foreach ($item in 'assets','fonts','main.tex','dnd-module.sty') { Copy-Item -LiteralPath (Join-Path $Source $item) -Destination $dir.FullName -Recurse }
    $style = Join-Path $dir.FullName 'dnd-module.sty'
    $body = [IO.File]::ReadAllText($style)
    if ($TestDengConfigLookup) {
      $original = '\setmainfont{DengXian}\setCJKmainfont{DengXian}[AutoFakeSlant=0.2]'
      if (!$body.Contains($original)) { throw 'Expected unmodified Mist Harbor theme.' }
      $body = $body.Replace($original,'\setmainfont{DengXian}[IgnoreFontspecFile]\setCJKmainfont{DengXian}[IgnoreFontspecFile,AutoFakeSlant=0.2]')
    }
    if ($TestCandaraConfigLookup) {
      $original = '\newfontfamily\dndenglish{Candara Light}[AutoFakeBold=3]'
      if (!$body.Contains($original)) { throw 'Expected unmodified Candara theme.' }
      $body = $body.Replace($original,'\newfontfamily\dndenglish{Candara Light}[AutoFakeBold=3,IgnoreFontspecFile]')
    }
    if ($TestTimesConfigLookup) {
      $original = '\IfFontExistsTF{Times New Roman}{\newfontfamily\dndtimes{Times New Roman}}'
      if (!$body.Contains($original)) { throw 'Expected unmodified Times theme.' }
      $body = $body.Replace($original,'\IfFontExistsTF{Times New Roman}{\newfontfamily\dndtimes{Times New Roman}[IgnoreFontspecFile]}')
    }
    foreach ($face in 'DengXian','SimHei','Candara Light','Times New Roman') {
      $needle = '\IfFontExistsTF{' + $face + '}'
      if (!$body.Contains($needle)) { throw "Expected signed sample theme with marker: $needle" }
      $body = $body.Replace($needle,('\typeout{PERF '+$face+' \the\elapsedtime}'+[Environment]::NewLine+$needle))
    }
    [IO.File]::WriteAllText($style,$body+[Environment]::NewLine,$utf8)
    $main = Join-Path $dir.FullName 'main.tex'
    $body = [IO.File]::ReadAllText($main)
    foreach ($needle in '\usepackage{dnd-module}','\begin{document}','\end{document}') {
      $tag = @{'\usepackage{dnd-module}'='theme';'\begin{document}'='document';'\end{document}'='end'}[$needle]
      $body = $body.Replace($needle,('\typeout{PERF '+$tag+' \the\elapsedtime}'+[Environment]::NewLine+$needle))
    }
    [IO.File]::WriteAllText($main,$body,$utf8)
    $env:FONTCONFIG_FILE = Join-Path $dir.FullName 'desktop-fonts.conf'
    $base = [Security.SecurityElement]::Escape(($env:FONTCONFIG_PATH + '\fonts.conf').Replace('\','/'))
    [IO.File]::WriteAllText($env:FONTCONFIG_FILE,"<fontconfig><include>$base</include><dir>WINDOWSFONTDIR</dir></fontconfig>",$utf8)
    $stage = $watch.Elapsed.TotalSeconds
    Push-Location $dir.FullName
    try {
      foreach ($mode in 'fresh','unchanged') {
        Write-Host "Running $trial/$mode. Evidence: $dir"
        $watch.Restart()
        $log = Join-Path $dir.FullName "$mode.log"
        $cmd = New-Object Diagnostics.ProcessStartInfo
        $cmd.FileName=$perl
        $cmd.Arguments='"'+$mk+'" -time -xelatex -interaction=nonstopmode -halt-on-error main.tex'
        $cmd.WorkingDirectory=$dir.FullName
        $cmd.UseShellExecute=$false
        # Match runtime_environment() and env_clear() in the desktop compiler.
        $cmd.EnvironmentVariables.Clear()
        foreach ($name in (@($configuration.Keys) + @('SystemRoot','WINDIR','TEMP','TMP','USERPROFILE','APPDATA'))) {
          $value = [Environment]::GetEnvironmentVariable($name)
          if ($null -ne $value) { $cmd.EnvironmentVariables[$name] = $value }
        }
        $cmd.CreateNoWindow=$true
        $cmd.RedirectStandardOutput=$true
        $cmd.RedirectStandardError=$true
        $proc=[Diagnostics.Process]::Start($cmd)
        $out=$proc.StandardOutput.ReadToEndAsync()
        $err=$proc.StandardError.ReadToEndAsync()
        while (!$proc.WaitForExit(10000)) {
          Write-Host ("  {0:N0}s elapsed" -f $watch.Elapsed.TotalSeconds)
          if ($watch.Elapsed.TotalSeconds -gt 300) { & "$env:SystemRoot\System32\taskkill.exe" /PID $proc.Id /T /F | Out-Null; throw 'Diagnostic compile timeout.' }
        }
        $total=$watch.Elapsed.TotalSeconds
        [IO.File]::WriteAllText($log,($out.Result+[Environment]::NewLine+$err.Result),$utf8)
        if ($proc.ExitCode -or !(Test-Path main.pdf)) { throw "Compile failed: $log" }
        $summary += [pscustomobject]@{trial=$trial;mode=$mode;stageSeconds=$stage;compileSeconds=$total;timings=@(Select-String -LiteralPath $log -Pattern "^PERF |^'(xelatex|xdvipdfmx)': time|^Processing time|^Run number" | ForEach-Object Line)}
        $summary | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $run.FullName 'timings.json') -Encoding UTF8
      }
    } finally { Pop-Location }
  }
} finally { foreach ($name in $previous.Keys) { [Environment]::SetEnvironmentVariable($name,$previous[$name]) } }
Write-Host "PASS. Results: $($run.FullName)"
