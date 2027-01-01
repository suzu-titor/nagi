; Crash-safe installation for Nagi on Chromium.
; Extracts all files into "$INSTDIR.new" while the existing "$INSTDIR" stays intact,
; stops Nagi's old processes (including WebView2 and Build's node.exe) only after
; extraction succeeds, then swaps directories atomically on NTFS.

Var NagiTargetDir
Var NagiPrevVersion
Var NagiSwapTry

!macro NAGI_STOP_PROCESSES targetDir dataId
  DetailPrint "Waiting for Nagi processes to finish..."
  System::Call 'Kernel32::SetEnvironmentVariable(t "NAGI_STOP_DIR", t "${targetDir}")'
  System::Call 'Kernel32::SetEnvironmentVariable(t "NAGI_STOP_ID", t "${dataId}")'
  nsExec::ExecToStack `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -Command "$$dir = [System.IO.Path]::GetFullPath($$env:NAGI_STOP_DIR).TrimEnd('\') + '\'; $$id = $$env:NAGI_STOP_ID; function Find-Nagi { Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { ($$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$dir, [System.StringComparison]::OrdinalIgnoreCase)) -or ($$_.Name -ieq 'msedgewebview2.exe' -and $$_.CommandLine -and $$_.CommandLine.IndexOf($$id, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) } }; $$until = (Get-Date).AddSeconds(10); while ((@(Find-Nagi)).Count -gt 0 -and (Get-Date) -lt $$until) { Start-Sleep -Milliseconds 200 }; foreach ($$p in @(Find-Nagi)) { Stop-Process -Id $$p.ProcessId -Force -ErrorAction SilentlyContinue }; $$until2 = (Get-Date).AddSeconds(6); while ((@(Find-Nagi)).Count -gt 0 -and (Get-Date) -lt $$until2) { Start-Sleep -Milliseconds 200 }"`
  Pop $0
  Pop $1
!macroend

!macro NAGI_WRITE_LOCATIONS
  WriteRegStr SHCTX "${MANUPRODUCTKEY}" "" "$INSTDIR"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "InstallLocation" "$\"$INSTDIR$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  !insertmacro MUI_STARTMENU_WRITE_BEGIN Application
    Call CreateOrUpdateStartMenuShortcut
  !insertmacro MUI_STARTMENU_WRITE_END
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    Call CreateOrUpdateDesktopShortcut
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  StrCpy $NagiTargetDir "$INSTDIR"
  ReadRegStr $NagiPrevVersion SHCTX "${UNINSTKEY}" "DisplayVersion"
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

    ; Best-effort cleanup of the previous version after the new one is live.
    RMDir /r "$NagiTargetDir.old"
    Goto nagi_swap_done

    nagi_swap_rollback_meta:
      StrCpy $INSTDIR "$NagiTargetDir"
      SetOutPath "$INSTDIR"
      ${If} $NagiPrevVersion != ""
        WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "$NagiPrevVersion"
        !insertmacro NAGI_WRITE_LOCATIONS
      ${EndIf}
      RMDir /r "$NagiTargetDir.new"
      Abort "Could not replace the existing Nagi folder. Close Nagi and try again."

    nagi_swap_done:
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Ensure Chromium Nagi and Build's service are stopped before files are removed.
  !insertmacro NAGI_STOP_PROCESSES "$INSTDIR" "${BUNDLEID}"
!macroend
