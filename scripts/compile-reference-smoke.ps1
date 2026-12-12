param(
  [Parameter(Mandatory = $true)][string]$PdfPath,
  [string]$OutputPath = "build/reference-smoke"
)

$ErrorActionPreference = "Stop"
if (-not (Test-Path -LiteralPath $PdfPath)) { throw "找不到 PDF：$PdfPath" }
New-Item -ItemType Directory -Force -Path $OutputPath, (Join-Path $OutputPath "assets") | Out-Null
$pagePrefix = Join-Path $OutputPath "assets\reference-page"
pdftoppm -f 5 -l 5 -png -r 120 $PdfPath $pagePrefix | Out-Null
$image = "${pagePrefix}-05.png"
if (-not (Test-Path $image)) { $image = "${pagePrefix}-5.png" }
if (-not (Test-Path $image)) { throw "未生成参考页图片" }
Copy-Item -LiteralPath $image -Destination (Join-Path $OutputPath "assets\asset-cover.png") -Force
@"
\documentclass[10pt,a4paper]{ctexart}
\usepackage[a4paper,left=54pt,right=54pt,top=54pt,bottom=54pt]{geometry}
\usepackage{graphicx}
\usepackage{xcolor}
\definecolor{dndwine}{HTML}{80122F}
\begin{document}
\noindent\includegraphics[width=\paperwidth,height=0.53\paperheight,keepaspectratio=false]{assets/asset-cover.png}
\begin{center}\color{dndwine}\fontsize{24pt}{28pt}\selectfont 风骸岛之龙\par\large Dragons of Stormwreck Isle\end{center}
\end{document}
"@ | Out-File -Encoding utf8 (Join-Path $OutputPath "main.tex")
Push-Location $OutputPath
try {
  latexmk -xelatex -interaction=nonstopmode -halt-on-error main.tex
  if ($LASTEXITCODE -ne 0) { throw "参考素材 XeLaTeX 编译失败，退出码：$LASTEXITCODE" }
} finally {
  Pop-Location
}
Write-Output "参考素材图片编译成功：$(Join-Path $OutputPath 'main.pdf')"
