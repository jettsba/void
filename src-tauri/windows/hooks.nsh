; The registry key with the install folder is named after the publisher.
; Up to 1.16.2 the publisher was "casheaterr", so an update has to read the old
; key, otherwise void from a custom folder would be installed again into the
; default one. The old key is removed only after a successful install.
!define OLD_MANUKEY "Software\casheaterr"

!macro NSIS_HOOK_PREINSTALL
  ${If} $UpdateMode = 1
    ReadRegStr $4 SHCTX "${OLD_MANUKEY}\${PRODUCTNAME}" ""
    ${If} $4 != ""
    ${AndIf} ${FileExists} "$4\${MAINBINARYNAME}.exe"
      StrCpy $INSTDIR $4
      SetOutPath $INSTDIR
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  DeleteRegKey SHCTX "${OLD_MANUKEY}\${PRODUCTNAME}"
  DeleteRegKey /ifempty SHCTX "${OLD_MANUKEY}"
!macroend
