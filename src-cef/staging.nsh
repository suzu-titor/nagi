; Crash-safe installation and rename-safe identity for Nagi on Chromium.
; Extracts all files into "$INSTDIR.new" while the existing "$INSTDIR" stays intact,
; stops Nagi's old processes (including WebView2 and Build's node.exe) only after
; extraction succeeds, then swaps directories atomically on NTFS.

!ifndef NAGI_DISPLAY_NAME
  !define NAGI_DISPLAY_NAME "Nagi"
!endif
!ifndef NAGI_PROG_ID
  !define NAGI_PROG_ID "NagiHTML"
!endif
!ifndef NAGI_IS_SIDE_BY_SIDE
  !define NAGI_IS_SIDE_BY_SIDE "0"
!endif
!define /ifndef VT_LPWSTR 31

Var NagiTargetDir
Var NagiPrevVersion
Var NagiSwapTry
Var NagiHadStartShortcut
Var NagiHadDesktopShortcut
Var NagiLegacyReg

; Writes System.AppUserModel.ID to a .lnk shortcut strictly as VT_LPWSTR (31), as Microsoft
; documents (Tauri's stock SetLnkAppUserModelId uses VT_BSTR).
!macro NAGI_SET_LNK_AUMID shortcut
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
  ${If} $0 P<> 0
    ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
    ${If} $1 P<> 0
      Push "${shortcut}"
      ${IPersistFile::Load} $1 '(s, ${STGM_READWRITE})'
      ${IUnknown::QueryInterface} $0 '("${IID_IPropertyStore}",.r2)'
      ${If} $2 P<> 0
        System::Call 'Shlwapi::SHStrDupW(w "${BUNDLEID}", *p0r3)i.r6'
        ${If} $6 = 0
          System::Call '*${SYSSTRUCT_PROPERTYKEY}(${PKEY_AppUserModel_ID})p.r4'
          System::Call '*${SYSSTRUCT_PROPVARIANT}(${VT_LPWSTR},,&i${NSIS_PTR_SIZE} $3)p.r5'
          ${IPropertyStore::SetValue} $2 '($4,$5)'
          System::Call 'Ole32::CoTaskMemFree(p r3)'
          System::Free $4
          System::Free $5
          ${IPropertyStore::Commit} $2 ""
        ${EndIf}
        ${IUnknown::Release} $2 ""
        Push "${shortcut}"
        ${IPersistFile::Save} $1 '(s,1)'
      ${EndIf}
      ${IUnknown::Release} $1 ""
    ${EndIf}
    ${IUnknown::Release} $0 ""
  ${EndIf}
!macroend

!macro NAGI_STOP_PROCESSES targetDir dataId
  DetailPrint "Waiting for ${NAGI_DISPLAY_NAME} processes to finish..."
  System::Call 'Kernel32::SetEnvironmentVariable(t "NAGI_STOP_DIR", t "${targetDir}")'
  System::Call 'Kernel32::SetEnvironmentVariable(t "NAGI_STOP_ID", t "${dataId}")'
  nsExec::ExecToStack `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -Command "$$dir = [System.IO.Path]::GetFullPath($$env:NAGI_STOP_DIR).TrimEnd('\') + '\'; $$id = $$env:NAGI_STOP_ID; function Find-Nagi { Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { ($$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$dir, [System.StringComparison]::OrdinalIgnoreCase)) -or ($$_.Name -ieq 'msedgewebview2.exe' -and $$_.CommandLine -and $$_.CommandLine.IndexOf($$id, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) } }; $$until = (Get-Date).AddSeconds(10); while ((@(Find-Nagi)).Count -gt 0 -and (Get-Date) -lt $$until) { Start-Sleep -Milliseconds 200 }; foreach ($$p in @(Find-Nagi)) { Stop-Process -Id $$p.ProcessId -Force -ErrorAction SilentlyContinue }; $$until2 = (Get-Date).AddSeconds(6); while ((@(Find-Nagi)).Count -gt 0 -and (Get-Date) -lt $$until2) { Start-Sleep -Milliseconds 200 }"`
  Pop $0
  Pop $1
!macroend

!macro NAGI_MIGRATE_BROWSER_REG
  ; If the visible name changed on the unified product and the person had registered Nagi as a
  ; browser, move the HKCU browser entry to the new name while keeping ProgID NagiHTML untouched
  ; so Windows' default-browser UserChoice stays with this program.
  !if "${NAGI_IS_SIDE_BY_SIDE}" == "0"
    ${If} "${NAGI_DISPLAY_NAME}" != "Nagi"
      ReadRegStr $NagiLegacyReg HKCU "Software\RegisteredApplications" "Nagi"
      ${If} $NagiLegacyReg != ""
        DeleteRegValue HKCU "Software\RegisteredApplications" "Nagi"
        DeleteRegKey HKCU "Software\Clients\StartMenuInternet\Nagi"
        WriteRegStr HKCU "Software\Clients\StartMenuInternet\${NAGI_DISPLAY_NAME}" "" "${NAGI_DISPLAY_NAME}"
        WriteRegStr HKCU "Software\Clients\StartMenuInternet\${NAGI_DISPLAY_NAME}\Capabilities" "ApplicationName" "${NAGI_DISPLAY_NAME}"
        WriteRegStr HKCU "Software\Clients\StartMenuInternet\${NAGI_DISPLAY_NAME}\Capabilities" "ApplicationDescription" "A private desktop browser and workspace."
        WriteRegStr HKCU "Software\Clients\StartMenuInternet\${NAGI_DISPLAY_NAME}\Capabilities" "ApplicationIcon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
        WriteRegStr HKCU "Software\Clients\StartMenuInternet\${NAGI_DISPLAY_NAME}\Capabilities\Startmenu" "StartMenuInternet" "${NAGI_DISPLAY_NAME}"
        WriteRegStr HKCU "Software\Clients\StartMenuInternet\${NAGI_DISPLAY_NAME}\Capabilities\URLAssociations" "http" "${NAGI_PROG_ID}"
        WriteRegStr HKCU "Software\Clients\StartMenuInternet\${NAGI_DISPLAY_NAME}\Capabilities\URLAssociations" "https" "${NAGI_PROG_ID}"
        WriteRegStr HKCU "Software\Clients\StartMenuInternet\${NAGI_DISPLAY_NAME}\DefaultIcon" "" "$INSTDIR\${MAINBINARYNAME}.exe,0"
        WriteRegStr HKCU "Software\Clients\StartMenuInternet\${NAGI_DISPLAY_NAME}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
        WriteRegStr HKCU "Software\Classes\${NAGI_PROG_ID}" "" "${NAGI_DISPLAY_NAME} Web Document"
        WriteRegStr HKCU "Software\Classes\${NAGI_PROG_ID}" "URL Protocol" ""
        WriteRegStr HKCU "Software\Classes\${NAGI_PROG_ID}\DefaultIcon" "" "$INSTDIR\${MAINBINARYNAME}.exe,0"
        WriteRegStr HKCU "Software\Classes\${NAGI_PROG_ID}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
        WriteRegStr HKCU "Software\RegisteredApplications" "${NAGI_DISPLAY_NAME}" "Software\Clients\StartMenuInternet\${NAGI_DISPLAY_NAME}\Capabilities"
      ${EndIf}
    ${EndIf}
  !endif
!macroend

!macro NAGI_WRITE_LOCATIONS
  WriteRegStr SHCTX "${MANUPRODUCTKEY}" "" "$INSTDIR"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayName" "${NAGI_DISPLAY_NAME}"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "InstallLocation" "$\"$INSTDIR$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""

  ${If} "${NAGI_DISPLAY_NAME}" != "${PRODUCTNAME}"
    ; Replace the legacy shortcut name with the visible display name, keeping the same AppUserModelID.
    Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    !if "${NAGI_IS_SIDE_BY_SIDE}" == "0"
      Delete "$SMPROGRAMS\Nagi.lnk"
    !endif
    ${If} $NagiHadStartShortcut = 1
    ${OrIf} $UpdateMode <> 1
      ${If} $NoShortcutMode <> 1
        CreateShortcut "$SMPROGRAMS\${NAGI_DISPLAY_NAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
        !insertmacro NAGI_SET_LNK_AUMID "$SMPROGRAMS\${NAGI_DISPLAY_NAME}.lnk"
      ${EndIf}
    ${EndIf}

    Delete "$DESKTOP\${PRODUCTNAME}.lnk"
    !if "${NAGI_IS_SIDE_BY_SIDE}" == "0"
      Delete "$DESKTOP\Nagi.lnk"
    !endif
    ${If} $NagiHadDesktopShortcut = 1
      CreateShortcut "$DESKTOP\${NAGI_DISPLAY_NAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      !insertmacro NAGI_SET_LNK_AUMID "$DESKTOP\${NAGI_DISPLAY_NAME}.lnk"
    ${ElseIf} $UpdateMode <> 1
    ${AndIf} $NoShortcutMode <> 1
      ${If} $PassiveMode = 1
      ${OrIf} ${Silent}
        CreateShortcut "$DESKTOP\${NAGI_DISPLAY_NAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
        !insertmacro NAGI_SET_LNK_AUMID "$DESKTOP\${NAGI_DISPLAY_NAME}.lnk"
      ${EndIf}
    ${EndIf}
  ${Else}
    !insertmacro MUI_STARTMENU_WRITE_BEGIN Application
      Call CreateOrUpdateStartMenuShortcut
    !insertmacro MUI_STARTMENU_WRITE_END
    ${If} $PassiveMode = 1
    ${OrIf} ${Silent}
      Call CreateOrUpdateDesktopShortcut
    ${EndIf}
    ${If} ${FileExists} "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      !insertmacro NAGI_SET_LNK_AUMID "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}
    ${If} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
      !insertmacro NAGI_SET_LNK_AUMID "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  StrCpy $NagiTargetDir "$INSTDIR"
  ReadRegStr $NagiPrevVersion SHCTX "${UNINSTKEY}" "DisplayVersion"
  ; Remember whether shortcuts existed before this install so /UPDATE renames them without
  ; recreating shortcuts the person intentionally deleted.
  StrCpy $NagiHadStartShortcut 0
  ${If} ${FileExists} "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  ${OrIf} ${FileExists} "$SMPROGRAMS\${NAGI_DISPLAY_NAME}.lnk"
    StrCpy $NagiHadStartShortcut 1
  ${EndIf}
  !if "${NAGI_IS_SIDE_BY_SIDE}" == "0"
    ${If} ${FileExists} "$SMPROGRAMS\Nagi.lnk"
      StrCpy $NagiHadStartShortcut 1
    ${EndIf}
  !endif
  StrCpy $NagiHadDesktopShortcut 0
  ${If} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
  ${OrIf} ${FileExists} "$DESKTOP\${NAGI_DISPLAY_NAME}.lnk"
    StrCpy $NagiHadDesktopShortcut 1
  ${EndIf}
  !if "${NAGI_IS_SIDE_BY_SIDE}" == "0"
    ${If} ${FileExists} "$DESKTOP\Nagi.lnk"
      StrCpy $NagiHadDesktopShortcut 1
    ${EndIf}
  !endif

  ; Clean up any leftover staging directory from an earlier interrupted install.
  RMDir /r "$NagiTargetDir.new"
  StrCpy $INSTDIR "$NagiTargetDir.new"
  SetOutPath "$INSTDIR"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${If} $NagiTargetDir != ""
  ${AndIf} $INSTDIR == "$NagiTargetDir.new"
    ; Confirm core Chromium files arrived before touching the working installation.
    ${IfNot} ${FileExists} "$NagiTargetDir.new\${MAINBINARYNAME}.exe"
    ${OrIfNot} ${FileExists} "$NagiTargetDir.new\${MAINBINARYNAME}.dll"
    ${OrIfNot} ${FileExists} "$NagiTargetDir.new\libcef.dll"
    ${OrIfNot} ${FileExists} "$NagiTargetDir.new\icudtl.dat"
    ${OrIfNot} ${FileExists} "$NagiTargetDir.new\resources.pak"
      Goto nagi_swap_rollback_meta
    ${EndIf}

    ; Move NSIS's current working directory out of $NagiTargetDir.new so Windows allows renaming it.
    SetOutPath "$TEMP"

    ; Stop old Nagi, Build's node.exe, and Nagi's own WebView2 processes before replacing files.
    !insertmacro NAGI_STOP_PROCESSES "$NagiTargetDir" "${BUNDLEID}"

    RMDir /r "$NagiTargetDir.old"

    ${If} ${FileExists} "$NagiTargetDir\*.*"
      StrCpy $NagiSwapTry 0
      nagi_move_old_retry:
        ClearErrors
        Rename "$NagiTargetDir" "$NagiTargetDir.old"
        ${If} ${Errors}
          IntOp $NagiSwapTry $NagiSwapTry + 1
          ${If} $NagiSwapTry < 12
            Sleep 350
            !insertmacro NAGI_STOP_PROCESSES "$NagiTargetDir" "${BUNDLEID}"
            Goto nagi_move_old_retry
          ${EndIf}
          Goto nagi_swap_rollback_meta
        ${EndIf}
    ${EndIf}

    ClearErrors
    Rename "$NagiTargetDir.new" "$NagiTargetDir"
    ${If} ${Errors}
      ; Put the previous working installation back immediately.
      ${If} ${FileExists} "$NagiTargetDir.old\*.*"
        Rename "$NagiTargetDir.old" "$NagiTargetDir"
      ${EndIf}
      Goto nagi_swap_rollback_meta
    ${EndIf}

    StrCpy $INSTDIR "$NagiTargetDir"
    SetOutPath "$INSTDIR"
    !insertmacro NAGI_WRITE_LOCATIONS
    !insertmacro NAGI_MIGRATE_BROWSER_REG
    ; Notify Explorer so updated icons and renamed shortcuts refresh immediately.
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'

    ; Best-effort cleanup of the previous version after the new one is live.
    RMDir /r "$NagiTargetDir.old"
    Goto nagi_swap_done

    nagi_swap_rollback_meta:
      SetOutPath "$TEMP"
      StrCpy $INSTDIR "$NagiTargetDir"
      ${If} $NagiPrevVersion != ""
        WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "$NagiPrevVersion"
        !insertmacro NAGI_WRITE_LOCATIONS
      ${EndIf}
      RMDir /r "$NagiTargetDir.new"
      SetOutPath "$INSTDIR"
      Abort "Could not replace the existing folder. Close ${NAGI_DISPLAY_NAME} and try again."

    nagi_swap_done:
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Ensure Chromium Nagi and Build's service are stopped before files are removed.
  !insertmacro NAGI_STOP_PROCESSES "$INSTDIR" "${BUNDLEID}"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Remove renamed shortcuts if not updating.
  ${If} $UpdateMode <> 1
    ${If} "${NAGI_DISPLAY_NAME}" != "${PRODUCTNAME}"
      !insertmacro UnpinShortcut "$SMPROGRAMS\${NAGI_DISPLAY_NAME}.lnk"
      Delete "$SMPROGRAMS\${NAGI_DISPLAY_NAME}.lnk"
      !insertmacro UnpinShortcut "$DESKTOP\${NAGI_DISPLAY_NAME}.lnk"
      Delete "$DESKTOP\${NAGI_DISPLAY_NAME}.lnk"
    ${EndIf}
  ${EndIf}
  ; Remove per-user browser registration if the person registered it.
  DeleteRegValue HKCU "Software\RegisteredApplications" "${NAGI_DISPLAY_NAME}"
  DeleteRegKey HKCU "Software\Clients\StartMenuInternet\${NAGI_DISPLAY_NAME}"
  DeleteRegKey HKCU "Software\Classes\${NAGI_PROG_ID}"
!macroend
