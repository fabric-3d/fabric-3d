!ifndef FABRIC_FILE_ACCESS_INCLUDED
!define FABRIC_FILE_ACCESS_INCLUDED
!include "LogicLib.nsh"
!include "FileFunc.nsh"

!ifndef FABRIC_CLOSE_WAIT_MS
  !define FABRIC_CLOSE_WAIT_MS 120000
!endif

AllowSkipFiles off
Var FabricLockedFile
Var FabricFileError
Var FabricWaitStarted

Function FabricCloseWindows
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  StrCpy $0 0
  StrCpy $6 0
  fabric_find_window:
    System::Call 'user32::FindWindowExW(p 0, p r0, p 0, p 0) p.r0'
    ${If} $0 P= 0
      Goto fabric_close_windows
    ${EndIf}
    System::Call 'user32::IsWindowVisible(p r0) i.r1'
    ${If} $1 = 0
      Goto fabric_find_window
    ${EndIf}
    System::Call 'user32::GetWindow(p r0, i 4) p.r1'
    ${If} $1 P<> 0
      Goto fabric_find_window
    ${EndIf}
    System::Call 'user32::GetWindowThreadProcessId(p r0, *i.r1) i.r5'
    System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i r1) p.r2'
    ${If} $2 P<> 0
      StrCpy $4 ${NSIS_MAX_STRLEN}
      System::Call 'kernel32::QueryFullProcessImageNameW(p r2, i 0, w.r3, *i r4) i.r4'
      System::Call 'kernel32::CloseHandle(p r2)'
      ${If} $4 <> 0
      ${AndIf} $3 == "$INSTDIR\app\blender.exe"
        Push $0
        IntOp $6 $6 + 1
      ${EndIf}
    ${EndIf}
    Goto fabric_find_window
  fabric_close_windows:
    ; collect windows first so asynchronous closes cannot disrupt enumeration.
    ${DoWhile} $6 > 0
      Pop $0
      ; the existing fabric close handler checkpoints scenes and chat before exit.
      System::Call 'user32::PostMessageW(p r0, i 0x0010, p 0, p 0) i.r5'
      IntOp $6 $6 - 1
    ${Loop}
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

Function FabricCheckWritable
  Push $0
  System::Call 'kernel32::CreateFileW(w "$R9", i 0x40000000, i 7, p 0, i 3, i 0, p 0) p.r0'
  ${If} $0 P= -1
    StrCpy $FabricLockedFile "$R9"
    System::Call 'kernel32::GetLastError() i.r0'
    StrCpy $FabricFileError $0
    Pop $0
    Push "StopLocate"
    Return
  ${EndIf}
  System::Call 'kernel32::CloseHandle(p r0)'
  Pop $0
  Push ""
FunctionEnd

Function FabricPrepareUpdate
  DetailPrint "Saving and closing Fabric3D..."
  Call FabricCloseWindows
  System::Call 'kernel32::GetTickCount() i.r0'
  StrCpy $FabricWaitStarted $0
  fabric_wait_for_files:
    StrCpy $FabricLockedFile ""
    StrCpy $FabricFileError 0
    ClearErrors
    IfFileExists "$INSTDIR\app\*.*" 0 fabric_check_uninstaller
    ${Locate} "$INSTDIR\app" "/L=F" "FabricCheckWritable"
    ${If} ${Errors}
    ${AndIf} $FabricLockedFile == ""
      StrCpy $FabricLockedFile "$INSTDIR\app"
    ${EndIf}
  fabric_check_uninstaller:
    ${If} $FabricLockedFile == ""
      IfFileExists "$INSTDIR\Uninstall.exe" 0 fabric_files_ready
      ${Locate} "$INSTDIR" "/L=F /M=Uninstall.exe /G=0" "FabricCheckWritable"
    ${EndIf}
    ${If} $FabricLockedFile == ""
      Goto fabric_files_ready
    ${EndIf}
    System::Call 'kernel32::GetTickCount() i.r0'
    IntOp $0 $0 - $FabricWaitStarted
    ${If} $0 >= ${FABRIC_CLOSE_WAIT_MS}
      DetailPrint "Update stopped before replacing files: $FabricLockedFile (Windows error $FabricFileError)."
      MessageBox MB_OK|MB_ICONSTOP "Fabric3D could not finish saving and closing safely. Setup stopped before replacing application files.$\r$\n$\r$\nFile: $FabricLockedFile$\r$\nWindows error: $FabricFileError" /SD IDOK
      SetErrorLevel 1
      Quit
    ${EndIf}
    Sleep 200
    Goto fabric_wait_for_files
  fabric_files_ready:
    DetailPrint "Fabric3D is ready to update."
FunctionEnd

!endif
