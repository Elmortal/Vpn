; Дополнения к установщику electron-builder.

; Стандартная проверка electron-builder ищет процесс по имени через cmd и на
; деле его не находит. Поэтому смотрим, заняты ли сами файлы программы:
; CreateFile на запись даёт ошибку 32, пока файл запущен.
!macro vantageCheckFile FILE OUT
  System::Call 'kernel32::CreateFileW(w "${FILE}", i 0x40000000, i 7, p 0, i 3, i 0, p 0) p .r1 ?e'
  Pop $2
  ${if} $1 == -1
    ${if} $2 == 32
      StrCpy ${OUT} 1
    ${endIf}
  ${else}
    System::Call 'kernel32::CloseHandle(p r1)'
  ${endIf}
!macroend

!macro vantageCheckBusy OUT
  StrCpy ${OUT} 0
  !insertmacro vantageCheckFile "$INSTDIR\${APP_EXECUTABLE_FILENAME}" ${OUT}
  !insertmacro vantageCheckFile "$INSTDIR\resources\core\xray.exe" ${OUT}
  !insertmacro vantageCheckFile "$INSTDIR\resources\core\vantage-helper.exe" ${OUT}
!macroend

; Просим программу закрыться самой: так она вернёт настройки прокси и DNS.
; Через 12 секунд снимаем задачу, настройки тогда вернёт помощник.
!macro customCheckAppRunning
  !insertmacro vantageCheckBusy $R0
  ${if} $R0 == 1
    ${if} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --quit'
    ${endIf}
    StrCpy $R1 0
    ${while} $R1 < 40
      !insertmacro vantageCheckBusy $R0
      ${if} $R0 == 0
        ${break}
      ${endIf}
      ${if} $R1 == 24
        nsExec::Exec '"$SYSDIR\taskkill.exe" /f /im "${APP_EXECUTABLE_FILENAME}"'
        Pop $1
      ${endIf}
      Sleep 500
      IntOp $R1 $R1 + 1
    ${endWhile}
    ${if} $R0 == 1
      MessageBox MB_OK|MB_ICONEXCLAMATION "Vantage не закрывается. Выйдите из программы через значок возле часов и запустите установку или удаление ещё раз." /SD IDOK
      SetErrorLevel 2
      Quit
    ${endIf}
  ${endIf}
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    ; Папка программы была рабочей для деинсталлятора, такую Windows не удаляет.
    SetOutPath "$TEMP"
    RMDir /r "$INSTDIR"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\RunOnce" "VantageProxyRestore"
    ; Имя Vantage есть и у чужих программ, поэтому убираем только своё.
    ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Vantage"
    StrLen $R1 $INSTDIR
    StrCpy $R2 $R0 $R1
    StrCpy $R3 $R0 $R1 1 ; путь в кавычках
    ${if} $R2 == $INSTDIR
    ${orIf} $R3 == $INSTDIR
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Vantage"
    ${endIf}
    DeleteRegKey HKCU "Software\Vantage\ProxyRestore"
    DeleteRegKey /ifempty HKCU "Software\Vantage"
    ReadRegStr $R0 HKCU "Software\Classes\vantage\shell\open\command" ""
    ${if} $R0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
      DeleteRegKey HKCU "Software\Classes\vantage"
    ${endIf}
    ; happ:// мог принадлежать и настоящему Happ.
    ReadRegStr $R0 HKCU "Software\Classes\happ\shell\open\command" ""
    ${if} $R0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
      DeleteRegKey HKCU "Software\Classes\happ"
    ${endIf}
    ${ifNot} ${Silent}
      MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Удалить также серверы и настройки Vantage?" IDNO keepData
      Delete "$APPDATA\Vantage\*.json"
      Delete "$APPDATA\Vantage\*.json.tmp"
      Delete "$APPDATA\Vantage\*.log"
      RMDir /r "$APPDATA\Vantage\update"
      RMDir /r "$APPDATA\Vantage\browser"
      RMDir "$APPDATA\Vantage"
      keepData:
    ${endIf}
  ${endIf}
!macroend
