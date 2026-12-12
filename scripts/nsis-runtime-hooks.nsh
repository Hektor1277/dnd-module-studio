!include nsDialogs.nsh
!include WinMessages.nsh
!include FileFunc.nsh

Var RuntimeChoice
Var RuntimeSystemRadio
Var RuntimeMinimalRadio
Var RuntimeExtendedRadio

Function RuntimeSelectPageCreate
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 26u "选择 PDF 编译运行时"
  Pop $0
  ${NSD_CreateRadioButton} 0 34u 100% 16u "系统 TeX（使用现有 PATH）"
  Pop $RuntimeSystemRadio
  ${NSD_CreateRadioButton} 0 58u 100% 16u "内置精简 TeX Live 2025"
  Pop $RuntimeMinimalRadio
  !if "@MINIMAL_AVAILABLE@" == "1"
    ${NSD_Check} $RuntimeMinimalRadio
  !else
    ${NSD_Check} $RuntimeSystemRadio
    EnableWindow $RuntimeMinimalRadio 0
  !endif
  ${NSD_CreateRadioButton} 0 82u 100% 16u "后台下载增强 TeX Live 2025（先使用内置精简版）"
  Pop $RuntimeExtendedRadio
  !if "@EXTENDED_AVAILABLE@" != "1"
    EnableWindow $RuntimeExtendedRadio 0
  !else if "@MINIMAL_AVAILABLE@" != "1"
    EnableWindow $RuntimeExtendedRadio 0
  !endif
  ${NSD_CreateLabel} 0 112u 100% 38u "选择增强版后即可使用精简版。关闭编辑器后增强包仍会下载，准备就绪后可在环境检查中切换。"
  Pop $0
  nsDialogs::Show
FunctionEnd

Function RuntimeSelectPageLeave
  ${NSD_GetState} $RuntimeSystemRadio $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $RuntimeChoice "system-tex"
    Return
  ${EndIf}
  ${NSD_GetState} $RuntimeMinimalRadio $0
  ${If} $0 == ${BST_CHECKED}
    !if "@MINIMAL_AVAILABLE@" == "1"
      StrCpy $RuntimeChoice "bundled-minimal-texlive-2025"
      Return
    !endif
  ${EndIf}
  ${NSD_GetState} $RuntimeExtendedRadio $0
  ${If} $0 == ${BST_CHECKED}
    !if "@EXTENDED_AVAILABLE@" == "1"
      StrCpy $RuntimeChoice "bundled-extended-texlive-2025"
      Return
    !endif
  ${EndIf}
  MessageBox MB_ICONEXCLAMATION|MB_OK "所选内置运行时没有已验证制品，请选择系统 TeX。"
  Abort
FunctionEnd

Page custom RuntimeSelectPageCreate RuntimeSelectPageLeave

Function RuntimeInstallSelected
  ${If} $RuntimeChoice == ""
    !if "@MINIMAL_AVAILABLE@" == "1"
      StrCpy $RuntimeChoice "bundled-minimal-texlive-2025"
    !else
      StrCpy $RuntimeChoice "system-tex"
    !endif
  ${EndIf}
RuntimeInstallRetry:
  System::Call 'kernel32::SetEnvironmentVariable(t "DND_INSTALLER_DIAGNOSTIC", t "$TEMP\dnd-module-studio-runtime.log") i.r0'
  ${If} $RuntimeChoice == "bundled-minimal-texlive-2025"
  ${OrIf} $RuntimeChoice == "bundled-extended-texlive-2025"

    ; NSIS is a 32-bit process. Inspect the native x64 system directory.
    IfFileExists "$WINDIR\Sysnative\msvcr100.dll" RuntimeVC14
    DetailPrint "缺少 Microsoft Visual C++ 2010 SP1 x64 运行库。"
    IfSilent RuntimeDependencyAbort
    MessageBox MB_OKCANCEL|MB_ICONINFORMATION "请从微软安装 Visual C++ 2010 SP1 x64 运行库，然后返回重试。" IDCANCEL RuntimeDependencyAbort
    ExecShell "open" "https://www.microsoft.com/download/details.aspx?id=26999"
    Goto RuntimeDependencyRetry
RuntimeVC14:
    IfFileExists "$WINDIR\Sysnative\vcruntime140.dll" 0 RuntimeNeedVC14
    IfFileExists "$WINDIR\Sysnative\msvcp140.dll" 0 RuntimeNeedVC14
    IfFileExists "$WINDIR\Sysnative\vcruntime140_1.dll" RuntimeDependenciesReady
RuntimeNeedVC14:
    DetailPrint "缺少 Microsoft Visual C++ v14 x64 运行库。"
    IfSilent RuntimeDependencyAbort
    MessageBox MB_OKCANCEL|MB_ICONINFORMATION "请从微软安装 Visual C++ v14 x64 运行库，然后返回重试。" IDCANCEL RuntimeDependencyAbort
    ExecShell "open" "https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist"
RuntimeDependencyRetry:
    MessageBox MB_RETRYCANCEL|MB_ICONINFORMATION "安装所需运行库后点击重试。" IDRETRY RuntimeInstallRetry
RuntimeDependencyAbort:
    Abort
RuntimeDependenciesReady:
    DetailPrint "正在安装已验证的精简 TeX Live 2025 运行时..."
    nsExec::ExecToLog /MBCS '"$INSTDIR\dnd-module-studio.exe" --install-runtime bundled-minimal-texlive-2025 "file:///$INSTDIR/runtime-payload.zip"'
    Pop $0
    ${If} $0 != 0
      IfSilent 0 +2
        Abort
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "精简运行时安装失败（退出码 $0）。诊断日志：$TEMP\dnd-module-studio-runtime.log。是否重试？" IDRETRY RuntimeInstallRetry
      Abort
    ${EndIf}
    ${If} $RuntimeChoice == "bundled-extended-texlive-2025"
      DetailPrint "正在启动增强运行时后台任务..."
      nsExec::Exec /TIMEOUT=20000 '"$INSTDIR\dnd-module-studio.exe" --start-extended-job'
      Pop $0
      ${If} $0 != 0
        DetailPrint "后台任务启动失败，精简版已就绪。可在环境检查中重试。"
        IfSilent +2 0
        MessageBox MB_ICONINFORMATION|MB_OK "已安装精简版。请在环境检查中重试增强版下载。"
      ${EndIf}
    ${EndIf}
  ${Else}
    DetailPrint "已选择系统 TeX，正在保存运行时设置..."
    nsExec::ExecToLog /MBCS '"$INSTDIR\dnd-module-studio.exe" --select-runtime system-tex'
    Pop $0
    ${If} $0 != 0
      DetailPrint "保存系统 TeX 选择失败，退出码 $0"
      Abort
    ${EndIf}
  ${EndIf}
  System::Call 'kernel32::SetEnvironmentVariable(t "DND_INSTALLER_DIAGNOSTIC", p 0) i.r0'
  Return
FunctionEnd

!macro NSIS_HOOK_POSTINSTALL
  Call RuntimeInstallSelected
  nsExec::Exec '"$SYSDIR\ie4uinit.exe" -show'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  nsExec::Exec '"$SYSDIR\ie4uinit.exe" -show'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Move the large private TeX tree out of the foreground NSIS deletion path.
  ${If} $DeleteAppDataCheckboxState = 1
    ${If} $UpdateMode <> 1
      StrCpy $0 "$LOCALAPPDATA\studio.dndmodule.editor\runtimes"
      ${If} ${FileExists} "$0"
        ; A sibling of the application data directory stays on the same volume.
        StrCpy $1 "$LOCALAPPDATA\.dnd-module-studio-runtime-cleanup-$HWNDPARENT"
        ${un.GetRoot} "$0" $2
        ${un.GetRoot} "$1" $3
        ${If} $2 != $3
          DetailPrint "运行时清理目标不在同一卷，保留原目录：$0"
          Abort
        ${EndIf}
        ${If} ${FileExists} "$1"
          DetailPrint "运行时清理目标已存在，保留原目录：$0"
          Abort
        ${EndIf}
        ClearErrors
        Rename "$0" "$1"
        IfErrors RuntimeRenameFailed 0
        ${If} ${FileExists} "$0"
          Goto RuntimeRenameFailed
        ${EndIf}
        ${IfNot} ${FileExists} "$1"
          Goto RuntimeRenameFailed
        ${EndIf}
        ; Pass paths through inherited environment variables to preserve Unicode and spaces.
        System::Call 'kernel32::SetEnvironmentVariable(t "DND_CLEANUP_PATH", t "$1") i.r0'
        nsExec::Exec 'cmd.exe /c start "" /b "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -Command "Remove-Item -LiteralPath $$env:DND_CLEANUP_PATH -Recurse -Force -ErrorAction SilentlyContinue"'
        System::Call 'kernel32::SetEnvironmentVariable(t "DND_CLEANUP_PATH", p 0) i.r0'
        Goto RuntimeRenameDone
RuntimeRenameFailed:
        ; Keep the original directory and stop the generated foreground deletion.
        DetailPrint "运行时目录重命名失败；原目录保留。关闭占用文件的程序后重新运行卸载，成功隔离后将后台清理。"
        IfSilent +2 0
          MessageBox MB_ICONSTOP|MB_OK "运行时目录正在使用或无法移动，卸载已停止。请关闭占用文件的程序后重新运行卸载。原目录：$0"
        Abort
RuntimeRenameDone:
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend
