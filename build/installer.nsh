; Recheck the registered per-user path after NSIS has parsed /D. A failed
; install may have removed this key before the recovery package runs.
!macro customInit
  ${If} ${isUpdated}
    ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${If} $0 != ""
    ${AndIf} $0 != $INSTDIR
      SetErrorLevel 1
      Quit
    ${EndIf}
  ${EndIf}
!macroend

; The stock installer can force-quit a running app, including during a Git
; transaction. Wait for the user to finish and close the app instead.
!macro customCheckAppRunning
  checkRunning:
    ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $0
    ${nsProcess::Unload}
    StrCmp $0 603 appClosed
    ; A different installation can have the same process name. Windows
    ; denies write access to a running image. OPEN_EXISTING changes no bytes.
    IfFileExists "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 appClosed
    System::Call 'kernel32::CreateFileW(w "$INSTDIR\${APP_EXECUTABLE_FILENAME}", i 0x40000000, i 0, p 0, i 3, i 0, p 0) p .r0'
    StrCmp $0 -1 appBusy
    System::Call 'kernel32::CloseHandle(p r0)'
    Goto appClosed
  appBusy:
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION \
      "Setup needs ${PRODUCT_NAME} to be closed. Finish any Git operation, save your work and quit the app, then choose Retry." /SD IDCANCEL IDRETRY checkRunning
    SetErrorLevel 1
    Quit
  appClosed:
!macroend

; electron-builder's command-line purge recursively removes whole directories.
; Require an interactive choice and restrict deletion to our own state files.
!macro customUnInit
  ${GetParameters} $R0
  ${GetOptions} $R0 "--delete-app-data" $R1
  ${IfNot} ${Errors}
    SetErrorLevel 1
    Abort
  ${EndIf}
!macroend

!macro customUnInstall
  ; The NSIS packager also caches a copy of its executable outside $INSTDIR.
  !ifdef APP_INSTALLER_STORE_FILE
    StrCpy $5 "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
    ${GetParent} "$5" $4
    System::Call 'kernel32::GetFileAttributesW(w r4) i .r2'
    IntOp $2 $2 & 0x400
    ${If} $2 == 0
      Delete "$5"
      RMDir "$4"
    ${EndIf}
  !endif

  ; One-click NSIS sets Silent even after an interactive confirmation.
  ${GetParameters} $R0
  ${GetOptions} $R0 "/S" $R1
  ${IfNot} ${Errors}
  ${OrIf} ${isUpdated}
    Goto keepData
  ${EndIf}

  StrCpy $5 "$APPDATA\${PRODUCT_NAME}"
  IfFileExists "$5\*.*" 0 keepData
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 \
    "Also delete local ${PRODUCT_NAME} data?$\r$\n$\r$\nThis removes recent folders, window and session state, diagnostics, download and update records, unsaved drafts and pending Git recovery records from:$\r$\n$5$\r$\n$\r$\nRepositories, keys, downloads, shared preferences and other installations stay in place." IDNO keepData
  MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 \
    "Permanently delete these records and drafts? You cannot undo this. Choose No to keep them for a later installation." IDNO keepData

  ; Never follow a junction out of the app's data directory.
  System::Call 'kernel32::GetFileAttributesW(w r5) i .r2'
  IntOp $2 $2 & 0x400
  StrCmp $2 0 0 dataError
  StrCpy $6 0
  FindFirst $0 $1 "$5\*.*"
  nextRecord:
    StrCmp $1 "" recordsDone
    StrCmp $1 "recent-repositories.json" removeRecord
    StrCmp $1 "recent-repositories.json.tmp" removeRecord
    StrCmp $1 "session.json" removeRecord
    StrCmp $1 "diagnostics.json" removeRecord
    StrCmp $1 "verified-download.json" removeRecord
    StrCmp $1 "update-pending.json" removeRecord
    ; Require an exact draft-<64 hex>.json or pending-<64 hex> name.
    StrCpy $2 $1 64 6
    StrCmpS $1 "draft-$2.json" checkId
    StrCpy $2 $1 64 8
    StrCmpS $1 "pending-$2" 0 checkTemp
  checkId:
    System::Call 'shlwapi::StrSpnW(w r2, w "0123456789abcdef") i .r3'
    StrCmp $3 64 removeRecord skipRecord
  checkTemp:
    ; Match only the UUIDv4 temporary names written by desktop/storage.cjs.
    StrCpy $2 $1 8 9
    StrCpy $3 $1 4 18
    StrCpy $4 $1 3 24
    StrCpy $7 $1 4 28
    StrCpy $8 $1 12 33
    StrCmpS $1 ".autopen-$2-$3-4$4-$7-$8.tmp" 0 skipRecord
    StrCpy $2 "$2$3$4$7$8"
    System::Call 'shlwapi::StrSpnW(w r2, w "0123456789abcdef") i .r3'
    StrCmp $3 31 0 skipRecord
    StrCpy $2 $7 1
    System::Call 'shlwapi::StrSpnW(w r2, w "89ab") i .r3'
    StrCmp $3 1 0 skipRecord
  removeRecord:
    ClearErrors
    Delete "$5\$1"
    IfErrors 0 skipRecord
    StrCpy $6 1
  skipRecord:
    FindNext $0 $1
    Goto nextRecord
  recordsDone:
    FindClose $0
    StrCmp $6 0 keepData
  dataError:
    MessageBox MB_OK|MB_ICONEXCLAMATION "Some local data was kept. Check folder access and inspect $5 before removing any remaining records."
  keepData:
    ClearErrors
!macroend
