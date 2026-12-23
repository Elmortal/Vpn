; Дополнения к установщику electron-builder.

; Стандартная проверка electron-builder ищет процесс по имени через cmd и на
; деле его не находит. Поэтому смотрим, заняты ли сами файлы программы:
; CreateFile на запись даёт ошибку 32, пока файл запущен.
!macro volnaCheckFile FILE OUT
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

!macro volnaCheckBusy OUT
  StrCpy ${OUT} 0
  !insertmacro volnaCheckFile "$INSTDIR\${APP_EXECUTABLE_FILENAME}" ${OUT}
  !insertmacro volnaCheckFile "$INSTDIR\resources\core\xray.exe" ${OUT}
  !insertmacro volnaCheckFile "$INSTDIR\resources\core\volna-helper.exe" ${OUT}
!macroend

; Просим программу закрыться самой: так она вернёт настройки прокси и DNS.
; Через 12 секунд снимаем задачу, настройки тогда вернёт помощник.
!macro customCheckAppRunning
  !insertmacro volnaCheckBusy $R0
  ${if} $R0 == 1
    ${if} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --quit'
    ${endIf}
    StrCpy $R1 0
    ${while} $R1 < 40
      !insertmacro volnaCheckBusy $R0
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
      MessageBox MB_OK|MB_ICONEXCLAMATION "Volna не закрывается. Выйдите из неё через значок возле часов и запустите установку или удаление ещё раз." /SD IDOK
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
