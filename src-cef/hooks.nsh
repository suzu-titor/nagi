!include "${__FILEDIR__}\staging.nsh"

!macro NSIS_HOOK_POSTUNINSTALL
  ; Remove Nagi's per-user browser registration if the person registered it.
  DeleteRegValue HKCU "Software\RegisteredApplications" "Nagi"
  DeleteRegKey HKCU "Software\Clients\StartMenuInternet\Nagi"
  DeleteRegKey HKCU "Software\Classes\NagiHTML"
!macroend
