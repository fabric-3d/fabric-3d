Unicode true
!include "MUI2.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"

!ifndef FABRIC_BUILD
  !define FABRIC_BUILD "2026120906"
!endif
!ifndef FABRIC_VERSION
  !define FABRIC_VERSION "5.4.0 Preview 3"
!endif

Name "Fabric3D"
!ifndef FABRIC_FILE_VERSION
  !define FABRIC_FILE_VERSION "5.4.0.3"
!endif
VIProductVersion "${FABRIC_FILE_VERSION}"
VIAddVersionKey "ProductName" "Fabric3D"
VIAddVersionKey "CompanyName" "Fabric Studio LLC"
VIAddVersionKey "FileDescription" "Fabric3D Setup"
VIAddVersionKey "FileVersion" "${FABRIC_FILE_VERSION}"
VIAddVersionKey "ProductVersion" "${FABRIC_FILE_VERSION}"
VIAddVersionKey "LegalCopyright" "Fabric Studio LLC"
OutFile "${OUTPUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\Fabric3D"
RequestExecutionLevel user
SetCompressor /SOLID zlib
!include "FileAccess.nsh"

!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Fabric3D"
!define WEBVIEW_KEY "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
!define MUI_ICON "..\icons\fabric3d.ico"
!define MUI_UNICON "..\icons\fabric3d.ico"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TEXT "Setup will install Fabric3D on your computer.$\r$\n$\r$\nIf Fabric3D is running, Setup will save and close it automatically before updating.$\r$\n$\r$\nClick Next to continue."
!define MUI_FINISHPAGE_RUN "$INSTDIR\app\blender-launcher.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Launch Fabric3D"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONSTOP "Fabric3D requires 64-bit Windows 10 or later."
    Abort
  ${EndIf}
  SetShellVarContext current
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/FABRICPID=" $R1
  ${IfNot} ${Errors}
    IntCmp $R1 0 invalid_update_pid invalid_update_pid wait_update_pid
    invalid_update_pid:
      MessageBox MB_OK|MB_ICONSTOP "The update handoff could not be verified. Setup stopped without replacing application files." /SD IDOK
      SetErrorLevel 1
      Quit
    wait_update_pid:
    System::Call 'kernel32::OpenProcess(i 0x00100000, i 0, i R1) p.R2'
    ${If} $R2 P<> 0
      System::Call 'kernel32::WaitForSingleObject(p R2, i 120000) i.R3'
      System::Call 'kernel32::CloseHandle(p R2)'
      ${If} $R3 != 0
        MessageBox MB_OK|MB_ICONSTOP "Fabric3D could not finish saving for this update. Setup stopped without replacing application files. Your work remains open." /SD IDOK
        SetErrorLevel 1
        Quit
      ${EndIf}
    ${Else}
      System::Call 'kernel32::GetLastError() i.R3'
      ${If} $R3 != 87
        MessageBox MB_OK|MB_ICONSTOP "The update handoff could not be verified. Setup stopped without replacing application files." /SD IDOK
        SetErrorLevel 1
        Quit
      ${EndIf}
    ${EndIf}
  ${EndIf}
FunctionEnd

Function GetWebViewVersion
  SetRegView 32
  ReadRegStr $0 HKLM "${WEBVIEW_KEY}" "pv"
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    ReadRegStr $0 HKCU "${WEBVIEW_KEY}" "pv"
  ${EndIf}
FunctionEnd

Section "Fabric3D"
!ifndef FABRIC_EXPORT_UNINSTALLER
  Call GetWebViewVersion
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    InitPluginsDir
    File /oname=$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe "${WEBVIEW_BOOTSTRAPPER}"
    DetailPrint "Installing the Microsoft Edge WebView2 Runtime..."
    ExecWait '"$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe" /silent /install'
    Call GetWebViewVersion
    ${If} $0 == ""
    ${OrIf} $0 == "0.0.0.0"
      MessageBox MB_OK|MB_ICONSTOP "Setup could not install the WebView2 Runtime. Check your internet connection and run Setup again." /SD IDOK
      SetErrorLevel 1
      Quit
    ${EndIf}
  ${EndIf}

  Call FabricPrepareUpdate
  SetOutPath "$INSTDIR\app"
  SetOverwrite on
  File /r /x *.pdb /x *.lib /x *.exp "${APP_DIR}\*.*"
  SetOutPath "$INSTDIR\app\license\fabric-licenses"
  File /r "..\..\..\fabric\licenses\*.*"
  SetOutPath "$INSTDIR\app"
!ifdef FABRIC_SIGNED_UNINSTALLER
  File /oname=$INSTDIR\Uninstall.exe "${FABRIC_SIGNED_UNINSTALLER}"
!else
  WriteUninstaller "$INSTDIR\Uninstall.exe"
!endif
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "Fabric3D"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${FABRIC_VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "Fabric3D"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\app\blender-launcher.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
  CreateShortcut "$SMPROGRAMS\Fabric3D.lnk" "$INSTDIR\app\blender-launcher.exe"
!else
  WriteUninstaller "$INSTDIR\Uninstall.exe"
!endif
SectionEnd

!ifdef FABRIC_EXPORT_UNINSTALLER
  !uninstfinalize 'cmd /c copy /Y "%1" "${FABRIC_EXPORT_UNINSTALLER}" >nul'
!endif

!ifndef FABRIC_SIGNED_UNINSTALLER
Section "Uninstall"
  SetShellVarContext current
  Delete "$SMPROGRAMS\Fabric3D.lnk"
  RMDir /r "$INSTDIR\app"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
SectionEnd

!endif ; FABRIC_SIGNED_UNINSTALLER
