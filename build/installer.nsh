; Keep the native scope, directory, UAC and updater flows from electron-builder.
!define MUI_BGCOLOR "111111"
!define MUI_TEXTCOLOR "FAFAFA"
; Use MUI text colors for the finish-page checkbox even outside high-contrast mode.
!define MUI_FORCECLASSICCONTROLS
!define MUI_CUSTOMFUNCTION_GUIINIT scInitWindow
!define MUI_CUSTOMFUNCTION_UNGUIINIT un.scInitWindow

!macro scWindow PREFIX
  Function ${PREFIX}scInitWindow
    SetCtlColors $HWNDPARENT FAFAFA 111111
    SetCtlColors $mui.Branding.Text AAAAAA 111111
    SetCtlColors $mui.Branding.Background AAAAAA 111111
    SetCtlColors $mui.Header.SubText C4C4C4 111111
    ; Older Windows versions ignore the dark title bar attribute.
    System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 20, *i 1, i 4)'
    System::Call 'uxtheme::SetWindowTheme(p $mui.Button.Next, w "DarkMode_Explorer", p 0)'
    System::Call 'uxtheme::SetWindowTheme(p $mui.Button.Back, w "DarkMode_Explorer", p 0)'
    System::Call 'uxtheme::SetWindowTheme(p $mui.Button.Cancel, w "DarkMode_Explorer", p 0)'
  FunctionEnd
!macroend

!macro customHeader
  !insertmacro scWindow ""
  !ifdef BUILD_UNINSTALLER
    !insertmacro scWindow "un."
  !else
    Function scScope
      SetCtlColors $MultiUser.InstallModePage FAFAFA 111111
      SetCtlColors $MultiUser.InstallModePage.Text FAFAFA 111111
      SetCtlColors $RadioButtonLabel1 BBBBBB 111111
      System::Call 'uxtheme::SetWindowTheme(p $MultiUser.InstallModePage.AllUsers, w "", w "")'
      System::Call 'uxtheme::SetWindowTheme(p $MultiUser.InstallModePage.CurrentUser, w "", w "")'
      SetCtlColors $MultiUser.InstallModePage.AllUsers FAFAFA 111111
      SetCtlColors $MultiUser.InstallModePage.CurrentUser FAFAFA 111111
    FunctionEnd

    Function scDirectory
      SetCtlColors $mui.DirectoryPage FAFAFA 111111
      SetCtlColors $mui.DirectoryPage.Text FAFAFA 111111
      System::Call 'uxtheme::SetWindowTheme(p $mui.DirectoryPage.DirectoryBox, w "", w "")'
      SetCtlColors $mui.DirectoryPage.DirectoryBox FAFAFA 111111
      SetCtlColors $mui.DirectoryPage.Directory FAFAFA 292929
      SetCtlColors $mui.DirectoryPage.SpaceRequired BBBBBB 111111
      SetCtlColors $mui.DirectoryPage.SpaceAvailable BBBBBB 111111
      System::Call 'uxtheme::SetWindowTheme(p $mui.DirectoryPage.BrowseButton, w "DarkMode_Explorer", p 0)'
    FunctionEnd

    Function scProgress
      SetCtlColors $mui.InstFilesPage FAFAFA 111111
      SetCtlColors $mui.InstFilesPage.Text FAFAFA 111111
      System::Call 'uxtheme::SetWindowTheme(p $mui.InstFilesPage.ProgressBar, w "", w "")'
      SendMessage $mui.InstFilesPage.ProgressBar 0x409 0 0x0055ff
      SendMessage $mui.InstFilesPage.ProgressBar 0x2001 0 0x303030
    FunctionEnd
  !endif
!macroend

!macro customWelcomePage
  !insertmacro skipPageIfUpdated
  !define MUI_WELCOMEPAGE_TITLE "SixteenCloud ${VERSION}"
  !insertmacro MUI_PAGE_WELCOME
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW scScope
  ; Defer the directory page to the next hook so it has its own SHOW callback.
  !undef allowToChangeInstallationDirectory
!macroend

!macro customPageAfterChangeDir
  !define allowToChangeInstallationDirectory
  !include StrContains.nsh
  !insertmacro skipPageIfUpdated
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW scDirectory
  !insertmacro MUI_PAGE_DIRECTORY

  ; Preserve electron-builder's post-directory normalization (assistedInstaller.nsh).
  Function instFilesPre
    ${StrContains} $0 "${APP_FILENAME}" $INSTDIR
    ${If} $0 == ""
      StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
    ${EndIf}
  FunctionEnd
  !define MUI_PAGE_CUSTOMFUNCTION_PRE instFilesPre
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW scProgress
!macroend
