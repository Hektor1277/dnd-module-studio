<#!
.SYNOPSIS
Captures a Windows application window with Win32 PrintWindow.

.DESCRIPTION
Finds the first visible top-level window matching the process name and/or
title, captures the complete window (including its frame) without requiring
the window to be moved or resized, and writes a PNG image. The script does
not start or stop processes and does not change user configuration.

.EXAMPLE
pwsh -NoProfile -File scripts/capture-native-window.ps1

.EXAMPLE
pwsh -NoProfile -File scripts/capture-native-window.ps1 -Title "D&D Module Studio" -OutputPath outputs/ui-smoke/native/release.png
#>

[CmdletBinding()]
param(
  [string]$Title = "D&D Module Studio",
  [string]$ProcessName = "dnd-module-studio",
  [int]$ProcessId,
  [string]$OutputPath,
  [int]$WaitSeconds = 5
)

$ErrorActionPreference = "Stop"

if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
  throw "This diagnostic script requires Windows because it uses Win32 PrintWindow."
}
if ($WaitSeconds -lt 0) {
  throw "WaitSeconds must be zero or greater."
}

if (-not ([System.Management.Automation.PSTypeName]"NativeWindowCapture.Win32").Type) {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;

namespace NativeWindowCapture {
  public static class Win32 {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
      public int Left;
      public int Top;
      public int Right;
      public int Bottom;
    }

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int capacity);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint flags);
  }
}
"@
}

function Get-NativeWindowTitle {
  param([IntPtr]$Handle)
  $buffer = New-Object System.Text.StringBuilder 512
  [void][NativeWindowCapture.Win32]::GetWindowText($Handle, $buffer, $buffer.Capacity)
  return $buffer.ToString()
}

function Get-NativeWindows {
  param([int]$TargetProcessId, [string]$TitlePattern)

  $windows = [System.Collections.Generic.List[object]]::new()
  $callback = [NativeWindowCapture.Win32+EnumWindowsProc] {
    param([IntPtr]$Handle, [IntPtr]$Unused)

    if (-not [NativeWindowCapture.Win32]::IsWindowVisible($Handle)) { return $true }
    $windowPid = [uint32]0
    [void][NativeWindowCapture.Win32]::GetWindowThreadProcessId($Handle, [ref]$windowPid)
    if ($TargetProcessId -and $windowPid -ne [uint32]$TargetProcessId) { return $true }

    $windowTitle = Get-NativeWindowTitle $Handle
    if ([string]::IsNullOrWhiteSpace($windowTitle)) { return $true }
    if ($TitlePattern -and $windowTitle -notlike "*$TitlePattern*") { return $true }

    $rect = [NativeWindowCapture.Win32+RECT]::new()
    if (-not [NativeWindowCapture.Win32]::GetWindowRect($Handle, [ref]$rect)) { return $true }
    $width = $rect.Right - $rect.Left
    $height = $rect.Bottom - $rect.Top
    if ($width -le 0 -or $height -le 0) { return $true }

    $windows.Add([pscustomobject]@{
      Handle = $Handle
      ProcessId = [int]$windowPid
      Title = $windowTitle
      Left = $rect.Left
      Top = $rect.Top
      Width = $width
      Height = $height
    })
    return $true
  }

  [void][NativeWindowCapture.Win32]::EnumWindows($callback, [IntPtr]::Zero)
  return $windows
}

function Resolve-TargetWindow {
  param([string]$Name, [int]$TargetProcessId, [string]$TitlePattern, [int]$TimeoutSeconds)

  $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
  do {
    $targetPid = $TargetProcessId
    if (-not $targetPid -and $Name) {
      $process = Get-Process -Name $Name -ErrorAction SilentlyContinue |
        Sort-Object Id -Descending |
        Select-Object -First 1
      if ($process) { $targetPid = $process.Id }
    }

    # Do not fall back to an unrelated title when a requested process is absent.
    if (($Name -or $TargetProcessId) -and -not $targetPid) {
      if ([DateTime]::UtcNow -ge $deadline) { break }
      Start-Sleep -Milliseconds 200
      continue
    }

    $matches = @(Get-NativeWindows -TargetProcessId $targetPid -TitlePattern $TitlePattern)
    if ($matches.Count -gt 0) { return $matches[0] }
    if ([DateTime]::UtcNow -ge $deadline) { break }
    Start-Sleep -Milliseconds 200
  } while ($true)

  $description = if ($TargetProcessId) { "process id $TargetProcessId" } elseif ($Name) { "process '$Name'" } else { "the requested title" }
  if ($TitlePattern) { $description += " and title containing '$TitlePattern'" }
  throw "No visible top-level window was found for $description."
}

$window = Resolve-TargetWindow -Name $ProcessName -TargetProcessId $ProcessId -TitlePattern $Title -TimeoutSeconds $WaitSeconds

if (-not $OutputPath) {
  $repoRoot = Split-Path -Parent $PSScriptRoot
  $nativeOutput = Join-Path $repoRoot "outputs\ui-smoke\native"
  $OutputPath = Join-Path $nativeOutput ("native-printwindow-{0}.png" -f (Get-Date -Format "yyyyMMdd-HHmmss"))
}
$resolvedOutput = [System.IO.Path]::GetFullPath($OutputPath)
$outputDirectory = Split-Path -Parent $resolvedOutput
New-Item -ItemType Directory -Force -Path $outputDirectory | Out-Null

Add-Type -AssemblyName System.Drawing
$bitmap = [System.Drawing.Bitmap]::new($window.Width, $window.Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.Clear([System.Drawing.Color]::Transparent)
$hdc = $graphics.GetHdc()
try {
  $printed = [NativeWindowCapture.Win32]::PrintWindow($window.Handle, $hdc, 0x2)
  if (-not $printed) {
    $printed = [NativeWindowCapture.Win32]::PrintWindow($window.Handle, $hdc, 0)
  }
} finally {
  $graphics.ReleaseHdc($hdc)
  $graphics.Dispose()
}
if (-not $printed) {
  $bitmap.Dispose()
  throw "PrintWindow failed for '$($window.Title)' (handle $($window.Handle))."
}
try {
  $bitmap.Save($resolvedOutput, [System.Drawing.Imaging.ImageFormat]::Png)
} finally {
  $bitmap.Dispose()
}

[pscustomobject]@{
  Title = $window.Title
  ProcessId = $window.ProcessId
  Handle = ('0x{0:X}' -f $window.Handle.ToInt64())
  Left = $window.Left
  Top = $window.Top
  Width = $window.Width
  Height = $window.Height
  OutputPath = $resolvedOutput
}
