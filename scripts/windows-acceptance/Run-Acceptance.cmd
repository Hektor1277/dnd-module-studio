@echo off
setlocal
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Run-Acceptance.ps1" %*
set "acceptance_exit=%errorlevel%"
if not defined DND_ACCEPTANCE_NO_PAUSE pause
exit /b %acceptance_exit%
