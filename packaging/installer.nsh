; Дополнения к установщику electron-builder.

!include "getProcessInfo.nsh"
Var pid

; Просим программу закрыться самой: так она вернёт настройки прокси и DNS.
; Обычное снятие задачи остаётся запасным вариантом.
!macro customCheckAppRunning
  !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
  ${if} $R0 == 0
  ${andIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --quit'
    StrCpy $R2 0
    ${while} $R2 < 20
      !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
      ${if} $R0 != 0
        ${break}
      ${endIf}
      Sleep 500
      IntOp $R2 $R2 + 1
    ${endWhile}
    Sleep 700
  ${endIf}
  !insertmacro _CHECK_APP_RUNNING
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Volna"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\RunOnce" "VolnaProxyRestore"
    DeleteRegKey HKCU "Software\Volna"
    DeleteRegKey HKCU "Software\Classes\volna"
    ; happ:// мог принадлежать и настоящему Happ: убираем только своё.
    ReadRegStr $R0 HKCU "Software\Classes\happ\shell\open\command" ""
    ${if} $R0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
      DeleteRegKey HKCU "Software\Classes\happ"
    ${endIf}
    ${ifNot} ${Silent}
      MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Удалить также серверы и настройки Volna?" IDNO keepData
      RMDir /r "$APPDATA\Volna"
      keepData:
    ${endIf}
  ${endIf}
!macroend
