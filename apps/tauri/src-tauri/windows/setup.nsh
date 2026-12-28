!include LogicLib.nsh

!macroundef CheckIfAppIsRunning
!macro CheckIfAppIsRunning executablePath productName
  ${If} ${FileExists} "${executablePath}"
    Push $0
    Push $1
    Push $2
    Push $3
    StrCpy $2 0
    StrCpy $3 0
    System::Call 'RSTRTMGR::RmStartSession(*i .r0, i0, w)i.r1'
    ${If} $1 == 0
      System::Call 'RSTRTMGR::RmRegisterResources(ir0, i1, *ws, i0, p0, i0, p0)i.r1' "${executablePath}"
      ${If} $1 == 0
        System::Call 'RSTRTMGR::RmGetList(ir0, *i .r2, *i0, p0, *i .r3)i.r1'
      ${EndIf}
      System::Call 'RSTRTMGR::RmEndSession(ir0)'
    ${EndIf}
    ${If} $1 != 0
    ${OrIf} $2 != 0
    ${OrIf} $3 != 0
      DetailPrint "Application close check returned $1, processes $2, restart flags $3 for ${executablePath}"
      IfSilent +2
      MessageBox MB_ICONEXCLAMATION|MB_OK "Save your work in ${productName}, quit the application, and try again. If you already quit, close any other process using the installation files."
      SetErrorLevel 1603
      Abort
    ${EndIf}
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  ${EndIf}
!macroend

; The template's own `File` overwrites the installed executable in place, so a killed upgrade would leave
; a truncated program behind the old version number. Extract it next to the installation first and swap it
; in with one rename: until then the previous version stays intact and nothing is registered.
; `ifdiff` makes the template's `File` skip the executable that is already in place (same timestamp).
!macro NSIS_HOOK_PREINSTALL
  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  RMDir /r "$INSTDIR\.incoming"
  SetOutPath "$INSTDIR\.incoming"
  File "/oname=${MAINBINARYNAME}.exe" "${MAINBINARYSRCPATH}"
  SetOutPath "$INSTDIR"
  Push $0
  Push $1
  ; MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH
  System::Call 'KERNEL32::MoveFileExW(w "$INSTDIR\.incoming\${MAINBINARYNAME}.exe", w "$INSTDIR\${MAINBINARYNAME}.exe", i 9)i.r0 ?e'
  Pop $1
  ${If} $0 = 0
    DetailPrint "Replacing ${MAINBINARYNAME}.exe failed with error $1"
    IfSilent +2
    MessageBox MB_ICONEXCLAMATION|MB_OK "${PRODUCTNAME} was not changed because its program file could not be replaced (error $1). Close any process using the installation files and try again."
    SetErrorLevel 1603
    Abort
  ${EndIf}
  Pop $1
  Pop $0
  RMDir "$INSTDIR\.incoming"
  SetOverwrite ifdiff
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $DeleteAppDataCheckboxState = 1
    IfSilent +2
    MessageBox MB_ICONEXCLAMATION|MB_OK "Uninstallation stopped. To delete the Aiao Desktop workspace, open Disk Utility > Prepare to Uninstall in Aiao Desktop. To keep the data, run the uninstaller again without selecting Delete app data."
    SetErrorLevel 1603
    Abort
  ${EndIf}
  ; Left behind when an installation was interrupted while extracting.
  RMDir /r "$INSTDIR\.incoming"
!macroend
