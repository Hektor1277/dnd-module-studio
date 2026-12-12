param([string]$RuntimeRoot = "$env:LOCALAPPDATA\studio.dndmodule.editor\runtimes\bundled-extended-texlive-2025",
      [string]$OutputRoot = "$PSScriptRoot\font-timings", [switch]$FileOnly, [switch]$DeferFontCheck, [switch]$SplitProbe)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $RuntimeRoot).Path
$bin = Join-Path $root 'bin\windows'
$run = New-Item -ItemType Directory -Force (Join-Path $OutputRoot ([guid]::NewGuid().ToString('N')))
$result = [ordered]@{ status='running'; faces=@(); trials=@() }
$utf8 = New-Object Text.UTF8Encoding($false)
$base = [Security.SecurityElement]::Escape(($root + '/texmf-var/fonts/conf/fonts.conf').Replace('\','/'))
$config = Join-Path $run.FullName 'desktop-fonts.conf'
[IO.File]::WriteAllText($config,"<fontconfig><include>$base</include><dir>WINDOWSFONTDIR</dir></fontconfig>",$utf8)
$report = Join-Path $run.FullName 'font-timings.json'
function Save-Report { $result | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $report -Encoding UTF8 }
function Run-Tool($name,$arguments,$dir) {
  $cmd = New-Object Diagnostics.ProcessStartInfo
  $cmd.FileName = Join-Path $bin "$name.exe"
  $cmd.Arguments = $arguments
  $cmd.WorkingDirectory = $dir
  $cmd.UseShellExecute = $false
  $cmd.CreateNoWindow = $true
  $cmd.RedirectStandardOutput = $true
  $cmd.RedirectStandardError = $true
  $cmd.StandardOutputEncoding = $utf8
  $cmd.EnvironmentVariables.Clear()
  foreach ($key in 'SystemRoot','WINDIR','TEMP','TMP','USERPROFILE','APPDATA') {
    $value=[Environment]::GetEnvironmentVariable($key)
    if ($value) { $cmd.EnvironmentVariables[$key]=$value }
  }
  $cmd.EnvironmentVariables['PATH']="$bin;$root\tlpkg\tlperl\bin;$env:SystemRoot;$env:SystemRoot\System32"
  $cmd.EnvironmentVariables['TEXMF']="$root\texmf-var;$root\texmf-dist"
  $cmd.EnvironmentVariables['TEXMFVAR']="$root\texmf-var"
  $cmd.EnvironmentVariables['TEXMFCNF']="$root\texmf-dist\web2c;$root"
  $cmd.EnvironmentVariables['TEXFORMATS']="$root\texmf-var\web2c\xetex"
  $cmd.EnvironmentVariables['FONTCONFIG_PATH']="$root\texmf-var\fonts\conf"
  $cmd.EnvironmentVariables['FONTCONFIG_FILE']=$config
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $p=[Diagnostics.Process]::Start($cmd)
  try {
    $stdout=$p.StandardOutput.ReadToEndAsync()
    $stderr=$p.StandardError.ReadToEndAsync()
    while (!$p.WaitForExit(5000)) {
      Write-Host "$name running: $([int]$clock.Elapsed.TotalSeconds)s"
      if ($clock.Elapsed.TotalSeconds -ge 120) {
        & "$env:SystemRoot\System32\taskkill.exe" /PID $p.Id /T /F | Out-Null
        throw "$name timed out; see $dir"
      }
    }
    $seconds=$clock.Elapsed.TotalSeconds
    if ($p.ExitCode) { throw "$name failed ($($p.ExitCode)): $($stderr.Result) $($stdout.Result)" }
    [pscustomobject]@{ seconds=$seconds; output=$stdout.Result.Trim() }
  } finally { $p.Dispose() }
}
try {
  Write-Host "Checking DengXian. Report: $report"
  Save-Report
  foreach ($style in 'Regular','Bold') {
    $match=Run-Tool 'fc-match' ('-f "%{file}|%{index}|%{postscriptname}" "DengXian:style='+$style+'"') $run.FullName
    $parts=$match.output.Split('|')
    $expected=if ($style -eq 'Regular') {'DengXian'} else {'DengXian-Bold'}
    if ($parts.Count -ne 3 -or $parts[2] -cne $expected -or $parts[1] -ne '0' -or !(Test-Path -LiteralPath $parts[0])) { throw "Unexpected font match for $style : $($match.output)" }
    $result.faces+= [pscustomobject]@{ file=$parts[0]; name=$expected; lookupSeconds=$match.seconds }
  }
  $regular=Get-Item -LiteralPath $result.faces[0].file
  $bold=Get-Item -LiteralPath $result.faces[1].file
  if ($regular.DirectoryName -ne $bold.DirectoryName -or $regular.FullName+$bold.FullName -match '[%#{}$^~]') { throw 'Unsupported font paths for this controlled comparison.' }
  $modes = if ($SplitProbe) { @('file','primitive') } elseif ($FileOnly) { @('file','file') } else { @('name','file','file','name') }
  foreach ($mode in $modes) {
    $dir=New-Item -Type Directory (Join-Path $run.FullName ("{0}-{1}" -f ($result.trials.Count+1),$mode))
    Write-Host "Compiling $($dir.Name)"
    $spec=if ($mode -eq 'name') {'{DengXian}'} else {'[Path={'+$regular.DirectoryName.Replace('\','/')+'/},BoldFont={'+$bold.Name+'}]{'+$regular.Name+'}'}
    $tex=@'
\documentclass[fontset=none]{ctexart}
\pagestyle{empty}
\typeout{PROBE start \the\elapsedtime}
\setmainfont SPEC
\typeout{PROBE midpoint \the\elapsedtime}
\setCJKmainfont SPEC
\typeout{PROBE declared \the\elapsedtime}
\begin{document}
\typeout{PROBE ready \the\elapsedtime}
\setbox0=\hbox{Regular 雾港 \textbf{Bold 信标}}
\typeout{PROBE typeset \the\elapsedtime}
\noindent\box0
\end{document}
'@
    if ($mode -eq 'primitive') {
      $tex=@'
\documentclass[fontset=none]{ctexart}
\pagestyle{empty}
\typeout{PROBE start \the\elapsedtime}
\font\probeRegular="[REGULAR]" at 10pt\relax
\typeout{PROBE midpoint \the\elapsedtime}
\font\probeBold="[BOLD]" at 10pt\relax
\typeout{PROBE declared \the\elapsedtime}
\begin{document}
\typeout{PROBE ready \the\elapsedtime}
\setbox0=\hbox{{\probeRegular Regular 雾港 }{\probeBold Bold 信标}}
\typeout{PROBE typeset \the\elapsedtime}
\noindent\box0
\end{document}
'@
      $tex=$tex.Replace('REGULAR',$regular.FullName.Replace('\','/')).Replace('BOLD',$bold.FullName.Replace('\','/'))
    }
    [IO.File]::WriteAllText((Join-Path $dir.FullName 'probe.tex'),$tex.Replace('SPEC',$spec),$utf8)
    $engine=Run-Tool 'xelatex' '-no-pdf -interaction=nonstopmode -halt-on-error probe.tex' $dir.FullName
    $ticks=@{}
    foreach ($m in [regex]::Matches($engine.output,'(?m)^PROBE (\w+) (\d+)')) { $ticks[$m.Groups[1].Value]=[long]$m.Groups[2].Value }
    if ($ticks.Count -ne 5) { throw 'Incomplete engine timing markers.' }
    $trial=[pscustomobject]@{mode=$mode;engineSeconds=$engine.seconds;declarationSeconds=($ticks.declared-$ticks.start)/65536;beginDocumentSeconds=($ticks.ready-$ticks.declared)/65536;firstLineSeconds=($ticks.typeset-$ticks.ready)/65536;embedded=@();fontCheck='pending'}
    $result.trials+=$trial
    $firstStage = if ($mode -eq 'primitive') {'primitiveRegularSeconds'} else {'setmainfontSeconds'}
    $secondStage = if ($mode -eq 'primitive') {'primitiveBoldSeconds'} else {'setCJKmainfontSeconds'}
    $trial | Add-Member -NotePropertyName $firstStage -NotePropertyValue (($ticks.midpoint-$ticks.start)/65536)
    $trial | Add-Member -NotePropertyName $secondStage -NotePropertyValue (($ticks.declared-$ticks.midpoint)/65536)
    Save-Report
    $null=Run-Tool 'xdvipdfmx' '-q -o probe.pdf probe.xdv' $dir.FullName
    if (!(Test-Path -LiteralPath (Join-Path $dir.FullName 'probe.pdf') -PathType Leaf)) { throw 'Missing probe.pdf' }
    if (!$DeferFontCheck -and (Test-Path -LiteralPath (Join-Path $bin 'pdffonts.exe') -PathType Leaf)) {
      $fonts=(Run-Tool 'pdffonts' 'probe.pdf' $dir.FullName).output
      $trial.embedded=@([regex]::Matches($fonts,'(?m)^(?:[A-Z]{6}\+)?(DengXian(?:-Bold)?)\s+.+?\s+yes\s+(?:yes|no)\s+(?:yes|no)\s+\d+\s+\d+\s*$') | ForEach-Object {$_.Groups[1].Value} | Sort-Object -Unique)
      if (($trial.embedded -join ',') -cne 'DengXian,DengXian-Bold' -or @($fonts.Split([char]10)).Count -ne 4) { throw "Unexpected PDF fonts: $fonts" }
      $trial.fontCheck='verified'
    }
    Save-Report
  }
  $result.status=if ($result.trials.fontCheck -contains 'pending') {'timings-complete-font-check-pending'} else {'passed'}
} catch { $result.status='failed'; $result.error=$_.Exception.Message; throw } finally { Save-Report; Write-Host "Report: $report" }
