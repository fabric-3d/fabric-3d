#define UNICODE
#define _UNICODE
#include <windows.h>
#include <shlobj.h>
#include <filesystem>
#include <string>

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR args, int)
{
  wchar_t path[32768];
  DWORD length = GetModuleFileNameW(nullptr, path, 32768);
  if (!length || length == 32768) return 1;
  auto root = std::filesystem::path(path).parent_path();
  auto executable = root / L"App" / L"blender.exe";
  auto runtime = root / L"WebView2";
  if (!std::filesystem::is_regular_file(runtime / L"msedgewebview2.exe")) return 2;
  if (!SetEnvironmentVariableW(L"WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", runtime.c_str())) return 3;
  PWSTR local = nullptr;
  if (FAILED(SHGetKnownFolderPath(FOLDERID_LocalAppData, KF_FLAG_CREATE, nullptr, &local))) return 4;
  auto profile = std::filesystem::path(local) / L"Fabric3D" / L"StoreWebView2";
  CoTaskMemFree(local);
  std::error_code error;
  std::filesystem::create_directories(profile, error);
  if (error || !SetEnvironmentVariableW(L"WEBVIEW2_USER_DATA_FOLDER", profile.c_str())) return 5;
  std::wstring command = L"\"" + executable.wstring() + L"\" " + args;
  STARTUPINFOW startup{};
  startup.cb = sizeof(startup);
  PROCESS_INFORMATION process{};
  if (!CreateProcessW(executable.c_str(), command.data(), nullptr, nullptr, FALSE,
                      CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW, nullptr,
                      executable.parent_path().c_str(), &startup, &process)) {
    MessageBoxW(nullptr, L"Fabric3D could not start. Repair the app in Windows Settings.",
                L"Fabric3D", MB_OK | MB_ICONERROR);
    return 6;
  }
  CloseHandle(process.hThread);
  WaitForSingleObject(process.hProcess, INFINITE);
  DWORD status = 1;
  GetExitCodeProcess(process.hProcess, &status);
  CloseHandle(process.hProcess);
  return static_cast<int>(status);
}
