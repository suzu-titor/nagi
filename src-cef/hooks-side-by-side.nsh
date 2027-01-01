!include "${__FILEDIR__}\staging.nsh"

!macro NSIS_HOOK_POSTUNINSTALL
  ; Remove Nagi Chromium's per-user browser registration if the person registered it.
  DeleteRegValue HKCU "Software\RegisteredApplications" "Nagi Chromium"
  DeleteRegKey HKCU "Software\Clients\StartMenuInternet\Nagi Chromium"
  DeleteRegKey HKCU "Software\Classes\NagiChromiumHTML"
!macroend
