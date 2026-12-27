; NSIS installer hooks (tauri.conf.json bundle > windows > nsis > installerHooks)

; The app's folders are named after the product name, not the identifier
; (appDirectoriesOverride, see scripts/brand.mjs), so the uninstaller's own
; "Delete app data", which removes $APPDATA\${BUNDLEID} and
; $LOCALAPPDATA\${BUNDLEID}, misses them: remove them here too, never on an
; update. $LOCALAPPDATA\${PRODUCTNAME} is also the per-user install folder,
; so only its Data subfolder goes, and the folder itself once empty.
!macro NSIS_HOOK_POSTUNINSTALL
  ; Starting with the computer (src/system/autostart.rs)
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${PRODUCTNAME}"
  ${EndIf}
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    SetShellVarContext current
    RmDir /r "$APPDATA\${PRODUCTNAME}"
    RmDir /r "$LOCALAPPDATA\${PRODUCTNAME}\Data"
    RmDir "$LOCALAPPDATA\${PRODUCTNAME}"
  ${EndIf}
!macroend
