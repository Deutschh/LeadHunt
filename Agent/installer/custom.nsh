!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customCheckAppRunning
  ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --quit-for-install' $0
    StrCpy $1 0
    ${Do}
      nsProcess::_FindProcess "${APP_EXECUTABLE_FILENAME}"
      Pop $0
      ${If} $0 != 0
        ${ExitDo}
      ${EndIf}
      IntOp $1 $1 + 1
      ${If} $1 >= 40
        MessageBox MB_OK|MB_ICONEXCLAMATION "Encerre o LeadHunt Agent antes de continuar."
        Abort
      ${EndIf}
      Sleep 1000
    ${Loop}
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "LeadHuntAgent"
    ${IfNot} ${Silent}
      MessageBox MB_YESNO|MB_DEFBUTTON2 "Remover também configurações e perfis locais do LeadHunt Agent? A credencial e os logs serão removidos em qualquer opção." IDYES leadhunt_purge
    ${EndIf}
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --cleanup-local' $0
    Goto leadhunt_cleanup_done
    leadhunt_purge:
      ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --cleanup-local --remove-local-data' $0
    leadhunt_cleanup_done:
      ${If} $0 != 0
        MessageBox MB_OK|MB_ICONEXCLAMATION "A limpeza local não foi concluída. A desinstalação foi interrompida para preservar os dados."
        Abort
      ${EndIf}
  ${EndIf}
!macroend
