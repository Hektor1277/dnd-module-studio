param(
  [Parameter(Mandatory = $true)][string]$PdfPath,
  [Parameter(Mandatory = $true)][string]$OutputPath
)

$ErrorActionPreference = "Stop"
if (-not (Test-Path -LiteralPath $PdfPath)) { throw "找不到 PDF：$PdfPath" }
New-Item -ItemType Directory -Force -Path $OutputPath, (Join-Path $OutputPath "text"), (Join-Path $OutputPath "pages"), (Join-Path $OutputPath "images") | Out-Null

$pdfInfo = Join-Path $OutputPath "pdfinfo.txt"
$fontInfo = Join-Path $OutputPath "pdffonts.txt"
pdfinfo $PdfPath | Out-File -Encoding utf8 $pdfInfo
pdffonts $PdfPath | Out-File -Encoding utf8 $fontInfo
pdftotext -enc UTF-8 -raw $PdfPath (Join-Path $OutputPath "text\all.txt")

foreach ($page in @(5, 11, 28)) {
  $pageText = Join-Path $OutputPath ("text\page-{0:D2}.txt" -f $page)
  $pagePng = Join-Path $OutputPath ("pages\page-{0:D2}" -f $page)
  pdftotext -f $page -l $page -enc UTF-8 -layout $PdfPath $pageText
  pdftoppm -f $page -l $page -png -r 150 $PdfPath $pagePng | Out-Null
}

pdfimages -list $PdfPath | Out-File -Encoding utf8 (Join-Path $OutputPath "images\image-list.txt")
pdfimages -all -p $PdfPath (Join-Path $OutputPath "images\asset") | Out-Null
@"
sourcePdf=$PdfPath
generatedAt=$(Get-Date -Format o)
referencePages=5,11,28
"@ | Out-File -Encoding utf8 (Join-Path $OutputPath "manifest.properties")
Write-Output "本地复刻素材已生成：$OutputPath"
