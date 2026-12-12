param([ValidateRange(60, 3600)] [int]$TimeoutSeconds = 900)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$product = 'D&D Module Studio'
$bundled = 'bundled-minimal-texlive-2025'
$system = 'system-tex'
$name = 'dnd-module-studio'
$version = '0.9.6'
$runId = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)
$results = Join-Path $PSScriptRoot "results\$runId"
$scratch = Join-Path $env:TEMP "DndStudioAcceptance-$runId"
$install = Join-Path $scratch 'app'
$runtime = Join-Path $scratch 'runtime'
$temp = Join-Path $scratch 'tex-temp'
$app = Join-Path $install "$name.exe"
$uninstaller = Join-Path $install 'uninstall.exe'
$setup = Join-Path $PSScriptRoot "installer\${product}_${version}_x64-setup.exe"
$manufacturerSubkey = 'Software\dndmodule\D&D Module Studio'
$manufacturerKey = "HKCU:\$manufacturerSubkey"
$productKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\D&D Module Studio'
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$tests = [Collections.Generic.List[object]]::new()
$native = [Collections.Generic.List[object]]::new()
$mutex = [Threading.Mutex]::new($false, 'Local\DndStudioWindowsAcceptance')
$mutexHeld = $false
$attemptedInstall = $false
$savedRegistry = @()
$hadRegistry = $false
$started = Get-Date
$exitCode = 0
New-Item -ItemType Directory -Path $results | Out-Null

function Assert-That($Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}

function Add-Result([string]$Id, [string]$Status, [string]$Detail) {
    $tests.Add([ordered]@{ id = $Id; status = $Status; detail = $Detail })
    Write-Host "[$Status] $Id $Detail"
}

function Test-Step([string]$Id, [scriptblock]$Action) {
    try {
        $detail = & $Action
        Add-Result $Id 'PASS' ($detail -join ' ')
    } catch {
        Add-Result $Id 'FAIL' $_.Exception.Message
        throw
    }
}

function Write-Utf8([string]$Path, [string]$Data) {
    [IO.File]::WriteAllText($Path, $Data, $utf8)
}

function Read-Json([string]$Path) {
    Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
}

function Paths-Equal([string]$Left, [string]$Right) {
    if ([string]::IsNullOrWhiteSpace($Left)) { return $false }
    [IO.Path]::GetFullPath($Left.Trim('"')).TrimEnd('\') -ieq [IO.Path]::GetFullPath($Right).TrimEnd('\')
}

function Find-ProductRegistration {
    foreach ($key in @(
        'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKCU:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
    )) {
        if (-not (Test-Path -LiteralPath $key)) { continue }
        Get-ChildItem -LiteralPath $key | Where-Object {
            $_.PSChildName -ieq $product -or $_.GetValue('DisplayName') -ieq $product
        }
    }
}

function Assert-RegistrationOwned {
    $entries = @(Find-ProductRegistration)
    foreach ($entry in $entries) {
        Assert-That ($entry.Name -ieq "HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Uninstall\$product" -and
            (Paths-Equal ($entry.GetValue('InstallLocation')) $install) -and
            (Paths-Equal ($entry.GetValue('UninstallString')) $uninstaller)) "发现其他安装记录，停止处理 $($entry.Name)。"
    }
    return $entries.Count
}

function Invoke-Native([string]$Id, [string]$File, [string]$Arguments, [int]$Limit = $TimeoutSeconds) {
    $launch = New-Object Diagnostics.ProcessStartInfo
    $launch.FileName = $File
    $launch.Arguments = $Arguments
    $launch.WorkingDirectory = $scratch
    $launch.UseShellExecute = $false
    $launch.CreateNoWindow = $true
    $launch.RedirectStandardOutput = $true
    $launch.RedirectStandardError = $true
    $launch.StandardOutputEncoding = $utf8
    $launch.StandardErrorEncoding = $utf8
    $launch.EnvironmentVariables['PATH'] = "$env:SystemRoot\System32;$env:SystemRoot"
    $launch.EnvironmentVariables['DND_APP_PRIVATE_RUNTIME_ROOT'] = $runtime
    $launch.EnvironmentVariables['TEMP'] = $temp
    $launch.EnvironmentVariables['TMP'] = $temp
    foreach ($key in @($launch.EnvironmentVariables.Keys)) {
        if ($key -match '^(TEX|FONTCONFIG|BIBINPUTS$|BSTINPUTS$|LUAINPUTS$|PERL)') {
            $launch.EnvironmentVariables.Remove($key)
        }
    }
    $process = [Diagnostics.Process]::Start($launch)
    $stdout = $process.StandardOutput.ReadToEndAsync()
    $stderr = $process.StandardError.ReadToEndAsync()
    try {
        $completed = $process.WaitForExit($Limit * 1000)
        if (-not $completed) {
            & "$env:SystemRoot\System32\taskkill.exe" /PID $process.Id /T /F | Out-Null
            $null = $process.WaitForExit(10000)
        }
        $out = if ($stdout.Wait(10000)) { $stdout.Result } else { '[stdout 句柄未关闭]' }
        $err = if ($stderr.Wait(10000)) { $stderr.Result } else { '[stderr 句柄未关闭]' }
        Write-Utf8 (Join-Path $results "$Id.stdout.log") $out
        Write-Utf8 (Join-Path $results "$Id.stderr.log") $err
        $code = if ($completed) { $process.ExitCode } else { $null }
        $native.Add([ordered]@{ id = $Id; file = $File; args = $Arguments; exitCode = $code; timedOut = -not $completed })
        Assert-That $completed "$Id 超过 $Limit 秒，已请求终止其进程树。"
        [pscustomobject]@{ Code = $code; Output = $out }
    } finally {
        $process.Dispose()
    }
}

function Expect-Code($Result, [int]$Expected, [string]$Description) {
    Assert-That ($Result.Code -eq $Expected) "$Description，预期退出码 $Expected，实际 $($Result.Code)。"
}

function Select-Runtime([string]$Id, [string]$Expected) {
    Expect-Code (Invoke-Native "$Id-write" $app "--select-runtime $Expected" 30) 0 '写入运行时选择失败'
    Expect-Runtime "$Id-read" $Expected
}

function Expect-Runtime([string]$Id, [string]$Expected) {
    $result = Invoke-Native $Id $app '--get-runtime-selection' 30
    Expect-Code $result 0 '读取运行时选择失败'
    $selection = Read-Json (Join-Path $runtime 'selection.json')
    Assert-That ($selection.schemaVersion -eq 1 -and $selection.runtimeId -ceq $Expected) "磁盘运行时选择与 $Expected 不符。"
    Assert-That ($result.Output.Trim() -ceq $Expected) "新进程读取的运行时选择与 $Expected 不符。"
}

function Install-Product([string]$Id, [switch]$Update) {
    $entries = Assert-RegistrationOwned
    Assert-That ($entries -eq [int]$Update.IsPresent) '安装前的产品注册状态不符合预期。'
    $script:attemptedInstall = $true
    # NSIS parses /D= as the remainder of the raw command line, including spaces.
    $options = if ($Update) { '/S /NS /UPDATE' } else { '/S /NS' }
    $result = Invoke-Native $Id $setup "$options /D=$install"
    Expect-Code $result 0 '安装程序执行失败'
    Assert-That ((Test-Path -LiteralPath $app -PathType Leaf) -and (Test-Path -LiteralPath $uninstaller -PathType Leaf)) '安装目录缺少程序或卸载器。'
    Assert-That ((Assert-RegistrationOwned) -eq 1) '未找到本轮安装的卸载注册。'
    Assert-That ((Get-Item -LiteralPath $productKey).GetValue('DisplayVersion') -ceq $version) '卸载注册中的产品版本不符。'
    Expect-Runtime "$Id-selection" $bundled
}

function Uninstall-Product([string]$Id) {
    Assert-That ((Assert-RegistrationOwned) -eq 1) '卸载前无法确认注册记录属于本轮安装。'
    Assert-That (Test-Path -LiteralPath $uninstaller -PathType Leaf) '本轮安装的卸载器不存在。'
    # _?= executes the real uninstaller in place so its exit code is observable.
    $result = Invoke-Native $Id $uninstaller "/S _?=$install" 180
    Expect-Code $result 0 '卸载程序执行失败'
    Assert-That ((Assert-RegistrationOwned) -eq 0) '卸载后仍存在产品注册记录。'
    Assert-That (-not (Test-Path -LiteralPath $app)) '卸载后主程序仍然存在。'
    Assert-That (-not (Test-Path -LiteralPath (Join-Path $install 'runtime-payload.zip'))) '卸载后安装目录内仍有运行时制品。'
    if (Test-Path -LiteralPath $uninstaller -PathType Leaf) {
        Assert-That ((Get-Item -LiteralPath $uninstaller).DirectoryName -ieq $install) '卸载器路径不在本轮安装目录。'
        Remove-Item -LiteralPath $uninstaller
    }
}

function Test-ProductFiles([string]$Project, [string]$Expected) {
    $archive = [IO.Compression.ZipFile]::OpenRead($Project)
    try {
        $entry = $archive.GetEntry('project.json')
        Assert-That ($null -ne $entry) '样例缺少项目元数据。'
        $reader = [IO.StreamReader]::new($entry.Open())
        try { $text = $reader.ReadToEnd() } finally { $reader.Dispose() }
        Assert-That ($text -ceq $Expected) '项目元数据内容已改变。'
        $images = @(($text | ConvertFrom-Json).assetManifest | Where-Object { $_.id -ceq 'beacon' -and $_.mimeType -ceq 'image/png' })
        Assert-That ($images.Count -eq 1) '样例资源清单应包含一张 ID 为 beacon 的 PNG 插图。'
        $path = [string]$images[0].path
        Assert-That ($path -clike 'assets/*') "样例插图的清单路径无效：$path"
        $image = $archive.GetEntry($path)
        Assert-That ($null -ne $image -and $image.Length -gt 0) "样例插图缺失或为空：$path"
    } finally {
        $archive.Dispose()
    }
}

function Read-PdfEvidence([string]$Path, [string]$Output) {
    foreach ($dll in Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'tools\pdf') -Filter '*.dll') {
        $null = [Reflection.Assembly]::LoadFrom($dll.FullName)
    }
    $doc = [UglyToad.PdfPig.PdfDocument]::Open($Path)
    try {
        $imageCount = 0
        $pageText = foreach ($page in $doc.GetPages()) {
            $imageCount += @($page.GetImages()).Count
            [UglyToad.PdfPig.DocumentLayoutAnalysis.TextExtractor.ContentOrderTextExtractor]::GetText($page)
        }
        $text = $pageText -join "`n"
        Write-Utf8 $Output $text
        Assert-That ($doc.NumberOfPages -ge 1 -and $imageCount -ge 1) 'PDF 未包含页面与图片对象。'
        $compact = $text -replace '\s', ''
        foreach ($marker in @('雾港信标验收样例', '雾港的信标准时闪烁', '雾港信标图', '巡灯时刻', '听见两次短鸣')) {
            Assert-That ($compact.Contains($marker)) "PDF 文本未检出 $marker。"
        }
        return "$($doc.NumberOfPages) 页，$imageCount 个图片对象，中文标题、正文、图片说明及表格文字均已从 PDF 提取。"
    } finally {
        $doc.Dispose()
    }
}

function Compile-Sample([string]$Id, [string]$Request, [string]$ExpectedRuntime, [string]$ExpectedError) {
    $output = Join-Path $results $Id
    $result = Invoke-Native $Id $app "--compile-latex `"$Request`" `"$output`"" 240
    $expectedCode = if ($ExpectedError) { 1 } else { 0 }
    Expect-Code $result $expectedCode '产品编译返回异常'
    $report = Read-Json (Join-Path $output 'compile.json')
    Assert-That ($report.runtimeId -ceq $ExpectedRuntime -and $report.ok -eq ($expectedCode -eq 0)) '编译诊断的运行时或状态不符。'
    $pdf = Join-Path $output 'compiled.pdf'
    if ($ExpectedError) {
        $log = Get-Content -LiteralPath (Join-Path $output 'compile.log') -Raw -Encoding UTF8
        Assert-That ($log -match $ExpectedError) "错误日志未包含预期诊断 $ExpectedError。"
        Assert-That (-not (Test-Path -LiteralPath $pdf)) '失败流程产生了 PDF 文件。'
        return '编译失败诊断与退出码符合预期。'
    }
    Assert-That (Test-Path -LiteralPath $pdf -PathType Leaf) '未生成 PDF。'
    Read-PdfEvidence $pdf (Join-Path $output 'pdf-text.txt')
}

try {
    Test-Step 'preflight' {
        Assert-That ($PSVersionTable.PSVersion.Major -eq 5 -and $PSVersionTable.PSVersion.Minor -ge 1 -and [Environment]::Is64BitProcess) '请使用 64 位 Windows PowerShell 5.1。'
        $script:mutexHeld = $mutex.WaitOne(0)
        Assert-That $mutexHeld '当前会话内已有验收脚本在运行。'
        Assert-That (Test-Path -LiteralPath $setup -PathType Leaf) '安装程序缺失。请完整解压验收包。'
        Assert-That (@(Find-ProductRegistration).Count -eq 0) '发现已安装的D&D模组编辑器。请换用干净测试账号或测试机。'
        Assert-That (@(Get-Process -Name $name -ErrorAction SilentlyContinue).Count -eq 0) '发现正在运行的D&D模组编辑器。请换用干净测试账号或测试机。'
        Assert-That ($null -eq (Get-Item -LiteralPath $runKey -ErrorAction SilentlyContinue | ForEach-Object { $_.GetValue($product) })) '发现产品的现有开机启动配置。'
        foreach ($root in @($env:LOCALAPPDATA, $env:ProgramFiles, ${env:ProgramFiles(x86)})) {
            if ($root) { Assert-That (-not (Test-Path -LiteralPath (Join-Path $root $product))) "发现默认产品安装目录 $root。" }
        }
        foreach ($folder in @('DesktopDirectory', 'Programs', 'CommonDesktopDirectory', 'CommonPrograms')) {
            $root = [Environment]::GetFolderPath($folder)
            if (-not $root -or -not (Test-Path -LiteralPath $root)) { continue }
            Assert-That (@(Get-ChildItem -LiteralPath $root -Filter "$product.lnk" -File -Recurse -Force).Count -eq 0) "发现产品现有快捷方式 $root。"
        }
        foreach ($key in @('HKCU:', 'HKLM:')) {
            Assert-That (-not (Test-Path -LiteralPath "$key\Software\Classes\AppUserModelId\studio.dndmodule.editor")) '发现产品现有应用标识注册。'
        }
        $script:hadRegistry = Test-Path -LiteralPath $manufacturerKey
        if ($hadRegistry) {
            $reg = Get-Item -LiteralPath $manufacturerKey
            $priorInstall = $reg.GetValue('')
            Assert-That ($reg.SubKeyCount -eq 0 -and $priorInstall -and [IO.Path]::IsPathRooted($priorInstall) -and
                -not (Test-Path -LiteralPath $priorInstall)) '发现可用或无法确认归属的历史安装位置记录。'
            $script:savedRegistry = @($reg.GetValueNames() | ForEach-Object {
                [pscustomobject]@{ Name = $_; Value = $reg.GetValue($_, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames); Kind = $reg.GetValueKind($_) }
            })
        }
        Assert-That (-not (Test-Path -LiteralPath $scratch)) '临时运行目录已存在。'
        New-Item -ItemType Directory -Path $scratch, $temp, $runtime | Out-Null
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        "当前用户无有效安装。临时运行目录 $scratch。"
    }

    Test-Step 'sample' {
        $sample = Join-Path $PSScriptRoot 'sample'
        $script:project = Join-Path $results '雾港 验收样例.dndproj'
        Copy-Item -LiteralPath (Join-Path $sample 'mist-harbor.dndproj') -Destination $project
        $archive = [IO.Compression.ZipFile]::OpenRead($project)
        try {
            $reader = [IO.StreamReader]::new($archive.GetEntry('project.json').Open())
            try { $script:originalText = $reader.ReadToEnd() } finally { $reader.Dispose() }
        } finally { $archive.Dispose() }
        Assert-That (($originalText | ConvertFrom-Json).title -ceq '雾港信标验收样例') '项目样例标题不符。'
        Test-ProductFiles $project $originalText
        $image = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $sample 'assets\beacon.png')))
        $source = [IO.File]::ReadAllText((Join-Path $sample 'main.tex'), $utf8)
        $request = [ordered]@{ source = $source; theme = 'storm-isle'; assets = @(@{ id = 'beacon'; name = 'beacon.png'; mimeType = 'image/png'; dataUrl = "data:image/png;base64,$image" }) }
        $script:goodRequest = Join-Path $results '成功 样例.json'
        $script:badRequest = Join-Path $results '失败 样例.json'
        Write-Utf8 $goodRequest ($request | ConvertTo-Json -Depth 5)
        $request.source = $source.Replace('\begin{document}', "\begin{document}`n\DndAcceptanceIntentionalFailure")
        Write-Utf8 $badRequest ($request | ConvertTo-Json -Depth 5)
        '已复制原创项目和素材，并生成成功与故障编译请求。'
    }

    Test-Step 'install-minimal' {
        Install-Product 'setup-initial'
        $manifest = Read-Json (Join-Path $runtime "$bundled\runtime-manifest.json")
        Assert-That ($manifest.runtimeId -ceq $bundled -and $manifest.verificationState -ceq 'verified') '缺少可用的精简运行时清单。'
        "静默安装成功，版本 $version，运行时为 $bundled。"
    }
    Test-Step 'selection-persistence' {
        Select-Runtime 'select-system' $system
        $badSelection = Invoke-Native 'select-invalid' $app '--select-runtime invalid-acceptance-runtime' 30
        Expect-Code $badSelection 1 '非法运行时选择未被拒绝'
        Expect-Runtime 'after-invalid-selection' $system
        '新进程读取系统 TeX 选择，拒绝非法选择后磁盘设置保持一致。'
    }
    Test-Step 'system-tex-missing' {
        Compile-Sample 'system-missing' $goodRequest $system 'XeLaTeX|xelatex|latexmk'
    }
    Test-Step 'compile-minimal' {
        Select-Runtime 'select-minimal' $bundled
        Compile-Sample 'compile-initial' $goodRequest $bundled ''
    }
    Test-Step 'same-version-update' {
        Install-Product 'setup-update' -Update
        Test-ProductFiles $project $originalText
        Compile-Sample 'compile-after-update' $goodRequest $bundled ''
    }
    Test-Step 'compile-failure-recovery' {
        $null = Compile-Sample 'compile-rejected' $badRequest $bundled 'DndAcceptanceIntentionalFailure'
        Expect-Runtime 'after-compile-failure' $bundled
        Compile-Sample 'compile-recovered' $goodRequest $bundled ''
    }
    Test-Step 'uninstall-preserves-project' {
        Uninstall-Product 'uninstall-test'
        Assert-That ((Read-Json (Join-Path $runtime 'selection.json')).runtimeId -ceq $bundled) '卸载后应用私有选择配置消失或改变。'
        Assert-That (Test-Path -LiteralPath (Join-Path $runtime "$bundled\runtime-manifest.json") -PathType Leaf) '卸载后保留的应用私有运行时消失。'
        Test-ProductFiles $project $originalText
        '产品已卸载，样例文件、应用私有运行时及选择配置仍在。'
    }
    Test-Step 'reinstall-and-compile' {
        Install-Product 'setup-reinstall'
        Test-ProductFiles $project $originalText
        Compile-Sample 'compile-after-reinstall' $goodRequest $bundled ''
    }
} catch {
    $exitCode = 1
    Write-Utf8 (Join-Path $results 'failure.log') ($_ | Out-String)
} finally {
    if ($attemptedInstall) {
        try {
            Test-Step 'cleanup' {
                if ((Assert-RegistrationOwned) -eq 1) { Uninstall-Product 'uninstall-cleanup' }
                Assert-That (-not (Test-Path -LiteralPath $app)) '存在未注册的测试程序文件，保留现场供检查。'
                if (Test-Path -LiteralPath $manufacturerKey) {
                    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($manufacturerSubkey, $true)
                    try {
                        Assert-That ($key.SubKeyCount -eq 0 -and (Paths-Equal ($key.GetValue('')) $install)) '产品安装位置已变化，保留注册表现场供检查。'
                        foreach ($entry in $savedRegistry) { $key.SetValue($entry.Name, $entry.Value, $entry.Kind) }
                        $savedNames = @($savedRegistry | ForEach-Object { $_.Name })
                        foreach ($valueName in $key.GetValueNames()) {
                            if ($valueName -cnotin $savedNames) { $key.DeleteValue($valueName) }
                        }
                    } finally { $key.Dispose() }
                    if (-not $hadRegistry) { Remove-Item -LiteralPath $manufacturerKey }
                }
                '已确认清除本轮安装，恢复安装位置记录。临时运行数据保留供复核。'
            }
        } catch { $exitCode = 1 }
    }
    if ($mutexHeld) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
    foreach ($id in @('sample', 'install-minimal', 'selection-persistence', 'system-tex-missing', 'compile-minimal', 'same-version-update', 'compile-failure-recovery', 'uninstall-preserves-project', 'reinstall-and-compile', 'cleanup')) {
        if ($id -notin $tests.id) { Add-Result $id 'SKIP' '前置步骤未完成。' }
    }
    Add-Result 'ui-install-and-editor' 'PENDING' '按 README 检查安装器单选页、编辑器偏好、原生打开与导出、项目自动保存。'
    Add-Result 'visual-pdf' 'PENDING' '按 README 人工检查中文字形、插图、表格及页面显示。'
    Add-Result 'system-tex-present' 'PENDING' '在安装了系统 TeX 的独立环境按 README 检查实际系统编译。'
    Add-Result 'extended-download' 'PENDING' '当前脚本覆盖精简安装。增强下载和重试由 F12 专项包验收。'
    $report = [ordered]@{
        product = $product; version = $version; started = $started.ToString('o'); finished = (Get-Date).ToString('o');
        os = [Environment]::OSVersion.VersionString; powershell = $PSVersionTable.PSVersion.ToString();
        exitCode = $exitCode; scratchDirectory = $scratch; packageDirectory = $PSScriptRoot;
        runtimeCoverage = [ordered]@{ minimal = 'install, compile, same-version update, compile-failure recovery, uninstall, reinstall'; system = 'selection persistence and missing prerequisite'; extended = 'PENDING; separate F12 installer acceptance' };
        checks = $tests.ToArray(); processes = $native.ToArray()
    }
    Write-Utf8 (Join-Path $results 'report.json') ($report | ConvertTo-Json -Depth 8)
    $lines = @("$product $version Windows 验收", "PowerShell $($report.powershell)", "退出码 $exitCode", "临时目录 $scratch", '')
    $lines += @($tests | ForEach-Object { "[$($_.status)] $($_.id) $($_.detail)" })
    Write-Utf8 (Join-Path $results 'report.txt') ($lines -join "`r`n")
    Write-Host "`n报告目录 $results"
}

exit $exitCode
