/* SPDX-License-Identifier: GPL-2.0-or-later */

#include "GHOST_SystemWin32.hh"
#include "GHOST_WindowManager.hh"
#include "GHOST_WindowWin32.hh"

#include <shellapi.h>
#include <WebView2.h>
#include <wrl.h>

#include <cmath>
#include <deque>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;

namespace {

std::wstring to_wide(const std::string &value)
{
  const int size = MultiByteToWideChar(CP_UTF8, 0, value.data(), int(value.size()), nullptr, 0);
  std::wstring result(size, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, value.data(), int(value.size()), result.data(), size);
  return result;
}

std::string to_utf8(const std::wstring &value)
{
  const int size = WideCharToMultiByte(
      CP_UTF8, 0, value.data(), int(value.size()), nullptr, 0, nullptr, nullptr);
  std::string result(size, '\0');
  WideCharToMultiByte(
      CP_UTF8, 0, value.data(), int(value.size()), result.data(), size, nullptr, nullptr);
  return result;
}

struct WebHost {
  GHOST_WindowWin32 *window = nullptr;
  HWND parent = nullptr;
  HWND child = nullptr;
  ComPtr<ICoreWebView2Controller> controller;
  ComPtr<ICoreWebView2> web;
  std::wstring url;
  std::wstring layout;
  std::deque<std::string> requests;
  std::vector<RECT> regions;
  std::vector<RECT> native_popups;
  bool modal = false;
  bool closing = false;
  bool failed = false;

  ~WebHost()
  {
    if (controller) {
      controller->Close();
    }
    if (IsWindow(child)) {
      DestroyWindow(child);
    }
  }

  void resize();
  void apply_mode() const;
  void update_clip() const;
};

std::shared_ptr<WebHost> host;

void WebHost::update_clip() const
{
  RECT client{};
  GetClientRect(child, &client);
  HRGN clip = modal ? CreateRectRgnIndirect(&client) : CreateRectRgn(0, 0, 0, 0);
  if (!modal) {
    for (const RECT &rect : regions) {
      HRGN piece = CreateRectRgnIndirect(&rect);
      CombineRgn(clip, clip, piece, RGN_OR);
      DeleteObject(piece);
    }
  }
  for (const RECT &rect : native_popups) {
    HRGN piece = CreateRectRgnIndirect(&rect);
    CombineRgn(clip, clip, piece, RGN_DIFF);
    DeleteObject(piece);
  }
  if (!SetWindowRgn(child, clip, TRUE)) {
    DeleteObject(clip);
  }
}

void WebHost::apply_mode() const
{
  if (web) {
    RECT bounds{};
    GetClientRect(parent, &bounds);
    const double scale = window->getDPIHint() / 96.0;
    const auto height = LONG(std::lround(bounds.bottom / scale));
    const auto script = L"window.__fabricSetMode?.(false," + std::to_wstring(height) + L")";
    web->ExecuteScript(script.c_str(), nullptr);
  }
}

void WebHost::resize()
{
  RECT bounds{};
  GetClientRect(parent, &bounds);
  RECT previous{};
  GetClientRect(child, &previous);
  if (!EqualRect(&bounds, &previous)) {
    SetWindowPos(child, HWND_TOP, 0, 0, bounds.right, bounds.bottom, SWP_NOACTIVATE);
    if (controller) {
      controller->put_Bounds(bounds);
    }
    update_clip();
    apply_mode();
  }
}

HRESULT initialize_view(const std::shared_ptr<WebHost> &state,
                        ICoreWebView2Controller *controller)
{
  state->controller = controller;
  if (FAILED(controller->get_CoreWebView2(&state->web))) {
    return E_FAIL;
  }

  ComPtr<ICoreWebView2Controller2> transparent;
  if (SUCCEEDED(state->controller.As(&transparent))) {
    transparent->put_DefaultBackgroundColor({0, 0, 0, 0});
  }
  ComPtr<ICoreWebView2Settings> settings;
  if (SUCCEEDED(state->web->get_Settings(&settings))) {
    settings->put_AreDefaultContextMenusEnabled(FALSE);
    settings->put_AreDevToolsEnabled(FALSE);
    settings->put_IsZoomControlEnabled(FALSE);
  }

  std::weak_ptr<WebHost> weak = state;
  EventRegistrationToken token{};
  state->web->add_NavigationStarting(
      Callback<ICoreWebView2NavigationStartingEventHandler>(
          [weak](ICoreWebView2 *, ICoreWebView2NavigationStartingEventArgs *args) -> HRESULT {
            LPWSTR uri = nullptr;
            if (SUCCEEDED(args->get_Uri(&uri)) && uri) {
              const auto state = weak.lock();
              const bool local = state && std::wstring_view(uri).starts_with(state->url);
              args->put_Cancel(!local);
              BOOL clicked = FALSE;
              args->get_IsUserInitiated(&clicked);
              if (!local && state && clicked &&
                  (std::wstring_view(uri).starts_with(L"https://") ||
                   std::wstring_view(uri).starts_with(L"http://")))
              {
                ShellExecuteW(state->parent, L"open", uri, nullptr, nullptr, SW_SHOWNORMAL);
              }
              CoTaskMemFree(uri);
            }
            return S_OK;
          }).Get(),
      &token);
  state->web->add_NewWindowRequested(
      Callback<ICoreWebView2NewWindowRequestedEventHandler>(
          [](ICoreWebView2 *, ICoreWebView2NewWindowRequestedEventArgs *args) -> HRESULT {
            return args->put_Handled(TRUE);
          }).Get(),
      &token);
  state->web->add_WebMessageReceived(
      Callback<ICoreWebView2WebMessageReceivedEventHandler>(
          [weak](ICoreWebView2 *, ICoreWebView2WebMessageReceivedEventArgs *args) -> HRESULT {
            const auto state = weak.lock();
            LPWSTR source = nullptr;
            if (!state || FAILED(args->get_Source(&source)) || !source) {
              return S_OK;
            }
            const bool trusted = std::wstring_view(source).starts_with(state->url);
            CoTaskMemFree(source);
            LPWSTR message = nullptr;
            if (trusted && state->requests.size() < 256 &&
                SUCCEEDED(args->TryGetWebMessageAsString(&message)) && message)
            {
              state->requests.push_back(to_utf8(message));
              CoTaskMemFree(message);
            }
            return S_OK;
          }).Get(),
      &token);
  state->web->add_NavigationCompleted(
      Callback<ICoreWebView2NavigationCompletedEventHandler>(
          [weak](ICoreWebView2 *, ICoreWebView2NavigationCompletedEventArgs *args) -> HRESULT {
            if (const auto state = weak.lock()) {
              BOOL success = FALSE;
              args->get_IsSuccess(&success);
              if (success && !state->layout.empty()) {
                state->web->ExecuteScript(state->layout.c_str(), nullptr);
              }
              if (success) {
                state->apply_mode();
              }
              state->failed = !success;
              state->controller->put_IsVisible(success);
            }
            return S_OK;
          }).Get(),
      &token);
  RECT bounds{};
  GetClientRect(state->child, &bounds);
  controller->put_Bounds(bounds);
  controller->put_IsVisible(FALSE);
  return state->web->Navigate(state->url.c_str());
}

}  // namespace

extern "C" __declspec(dllexport) bool GHOST_FabricEmbeddedView(const char *url, bool)
{
  if (host) {
    if (host->failed || !IsWindow(host->parent)) {
      host.reset();
    }
    else {
      return true;
    }
  }
  if (!url || !std::string_view(url).starts_with("http://127.0.0.1:")) {
    return false;
  }
  auto *system = static_cast<GHOST_SystemWin32 *>(GHOST_ISystem::getSystem());
  if (!system) {
    return false;
  }
  auto *manager = system->getWindowManager();
  auto *window = static_cast<GHOST_WindowWin32 *>(manager->getActiveWindow());
  if (!window || window->isDialog()) {
    window = nullptr;
    for (auto *candidate : manager->getWindows()) {
      if (!candidate->isDialog()) {
        window = static_cast<GHOST_WindowWin32 *>(candidate);
        break;
      }
    }
  }
  if (!window || !window->getHWND()) {
    return false;
  }
  auto state = std::make_shared<WebHost>();
  state->window = window;
  state->parent = window->getHWND();
  state->url = to_wide(url);
  state->child = CreateWindowExW(0, L"STATIC", nullptr,
                                WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN, 0, 0, 0, 0,
                                state->parent, nullptr, GetModuleHandleW(nullptr), nullptr);
  if (!state->child) {
    return false;
  }
  state->resize();

  wchar_t local_app_data[MAX_PATH]{};
  const DWORD length = GetEnvironmentVariableW(L"LOCALAPPDATA", local_app_data, MAX_PATH);
  if (!length || length >= MAX_PATH) {
    return false;
  }
  const std::wstring profile = std::wstring(local_app_data) + L"\\Fabric3D\\WebView2";
  std::weak_ptr<WebHost> weak = state;
  const HRESULT result = CreateCoreWebView2EnvironmentWithOptions(
      nullptr, profile.c_str(), nullptr,
      Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
          [weak](HRESULT result, ICoreWebView2Environment *environment) -> HRESULT {
            const auto state = weak.lock();
            if (!state) {
              return S_OK;
            }
            if (FAILED(result) || !environment) {
              state->failed = true;
              return S_OK;
            }
            state->failed = FAILED(environment->CreateCoreWebView2Controller(
                state->child,
                Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
                    [weak](HRESULT result, ICoreWebView2Controller *controller) -> HRESULT {
                      if (const auto state = weak.lock()) {
                        state->failed = FAILED(result) || !controller ||
                                        FAILED(initialize_view(state, controller));
                      }
                      return S_OK;
                    }).Get()));
            return S_OK;
          }).Get());
  if (FAILED(result)) {
    return false;
  }
  host = std::move(state);
  return true;
}

extern "C" __declspec(dllexport) bool GHOST_FabricWebFailed()
{
  return host && host->failed;
}

extern "C" __declspec(dllexport) void GHOST_FabricWebShutdown()
{
  host.reset();
}

extern "C" __declspec(dllexport) const char *GHOST_FabricNextWebRequest()
{
  static std::string result;
  if (!host || host->requests.empty()) {
    return nullptr;
  }
  result = std::move(host->requests.front());
  host->requests.pop_front();
  return result.c_str();
}

extern "C" __declspec(dllexport) void GHOST_FabricWebDeliver(const char *payload)
{
  if (host && host->web && payload) {
    const auto script = L"window.__fabricDeliver(" + to_wide(payload) + L")";
    host->web->ExecuteScript(script.c_str(), nullptr);
  }
}

extern "C" __declspec(dllexport) void GHOST_FabricWebLayout(const char *payload)
{
  if (host && payload) {
    host->layout = L"window.__fabricSetLayout?.(" + to_wide(payload) + L")";
    if (host->web) {
      host->web->ExecuteScript(host->layout.c_str(), nullptr);
    }
  }
}

extern "C" __declspec(dllexport) void GHOST_FabricWebRegions(
    const double *rects, int count, bool modal)
{
  if (!host) {
    return;
  }
  const double scale = host->window->getDPIHint() / 96.0;
  host->regions.clear();
  for (int i = 0; i < count; i++, rects += 4) {
    host->regions.push_back({LONG(std::floor(rects[0] * scale)),
                             LONG(std::floor(rects[1] * scale)),
                             LONG(std::ceil((rects[0] + rects[2]) * scale)),
                             LONG(std::ceil((rects[1] + rects[3]) * scale))});
  }
  host->modal = modal;
  host->update_clip();
}

extern "C" void GHOST_FabricNativePopups(void *handle, const float *rects, int count, bool)
{
  auto *window = static_cast<GHOST_WindowWin32 *>(handle);
  if (!host || !window || window->getHWND() != host->parent) {
    return;
  }
  RECT bounds{};
  GetClientRect(host->parent, &bounds);
  std::vector<RECT> popups;
  for (int i = 0; i < count; i++, rects += 4) {
    popups.push_back({LONG(rects[0]), bounds.bottom - LONG(rects[3]),
                      LONG(rects[2]), bounds.bottom - LONG(rects[1])});
  }
  bool unchanged = popups.size() == host->native_popups.size();
  for (size_t i = 0; unchanged && i < popups.size(); i++) {
    unchanged = EqualRect(&popups[i], &host->native_popups[i]);
  }
  if (!unchanged) {
    host->native_popups = std::move(popups);
    host->update_clip();
  }
}

extern "C" bool GHOST_FabricWebOwnsPointer(void *handle)
{
  auto *window = static_cast<GHOST_WindowWin32 *>(handle);
  if (!host || !window || window->getHWND() != host->parent) {
    return false;
  }
  POINT cursor{};
  if (!GetCursorPos(&cursor)) {
    return false;
  }
  HWND target = WindowFromPoint(cursor);
  return target == host->child || IsChild(host->child, target);
}

extern "C" __declspec(dllexport) void GHOST_FabricWindowAction(const char *action)
{
  if (!host || !action) {
    return;
  }
  const std::string_view command(action);
  const HWND window = host->parent;
  if (command == "close") {
    PostMessageW(window, WM_CLOSE, 0, 0);
  }
  else if (command == "minimize") {
    ShowWindow(window, SW_MINIMIZE);
  }
  else if (command == "maximize") {
    ShowWindow(window, IsZoomed(window) ? SW_RESTORE : SW_MAXIMIZE);
  }
  else if (command == "drag" && (GetAsyncKeyState(VK_LBUTTON) & 0x8000)) {
    POINT cursor{};
    GetCursorPos(&cursor);
    ReleaseCapture();
    PostMessageW(window, WM_NCLBUTTONDOWN, HTCAPTION, MAKELPARAM(cursor.x, cursor.y));
  }
}

extern "C" __declspec(dllexport) void GHOST_FabricClosePending(bool pending)
{
  if (host) {
    host->closing = pending;
  }
}

extern "C" __declspec(dllexport) const char *GHOST_FabricWindowState()
{
  if (!host || !IsWindow(host->parent)) {
    return nullptr;
  }
  host->resize();
  RECT bounds{};
  GetClientRect(host->parent, &bounds);
  const double scale = host->window->getDPIHint() / 96.0;
  if (scale <= 0) {
    return nullptr;
  }
  static std::string state;
  state = "{\"width\":" + std::to_string(bounds.right / scale) +
          ",\"height\":" + std::to_string(bounds.bottom / scale) +
          ",\"pixel_scale\":" + std::to_string(scale) +
          ",\"simple\":false,\"native_titlebar\":true,\"visible_windows\":1,\"close_pending\":" +
          (host->closing ? "true" : "false") + ",\"minimized\":" +
          (IsIconic(host->parent) ? "true" : "false") + "}";
  return state.c_str();
}
