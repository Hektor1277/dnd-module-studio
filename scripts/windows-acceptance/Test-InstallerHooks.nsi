Unicode true
Name "Runtime hook syntax check"
OutFile "..\..\build\installer-runtime\hook-syntax-check.exe"
InstallDir "$TEMP\runtime-hook-syntax-check"
Page instfiles
UninstPage instfiles

Var DeleteAppDataCheckboxState
Var UpdateMode

!include "..\nsis-runtime-hooks.nsh"

Section
  WriteUninstaller "$INSTDIR\uninstall.exe"
SectionEnd

Section "Uninstall"
  !insertmacro NSIS_HOOK_PREUNINSTALL
SectionEnd
