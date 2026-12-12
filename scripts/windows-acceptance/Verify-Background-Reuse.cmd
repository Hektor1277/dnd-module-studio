@echo off
setlocal
"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Verify-BackgroundRuntime.ps1" %*
set "acceptance_exit=%errorlevel%"
pause
exit /b %acceptance_exit%
