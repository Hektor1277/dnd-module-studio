; Refresh the Windows shell icon cache after install/upgrade. Upgrading the same
; executable path otherwise leaves the old taskbar/Start-menu icon cached until
; Explorer restarts.
!macro NSIS_HOOK_POSTINSTALL
  nsExec::Exec '"$SYSDIR\ie4uinit.exe" -show'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  nsExec::Exec '"$SYSDIR\ie4uinit.exe" -show'
!macroend
