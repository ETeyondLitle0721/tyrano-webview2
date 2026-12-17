#define _WIN32_WINNT 0x0A00

#ifndef APP_GAME_ID
#define APP_GAME_ID 0
#endif

#include <windows.h>
#include <shlwapi.h>
#include <wrl.h>
#include <WebView2.h>
#include "website_resources.h"
#include "resource.h"

#include <algorithm>
#include <cstring>
#include <cwchar>
#include <cwctype>
#include <filesystem>
#include <iterator>
#include <string>
#include <string_view>
#include <system_error>
#include <utility>
#include <vector>

using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;

namespace
{
    constexpr wchar_t kWindowClassName[] = L"NovelGameLauncherWindowClass";
    constexpr wchar_t kAppOrigin[] = L"https://appassets.example";

    HINSTANCE g_instance = nullptr;
    HWND g_window = nullptr;
    std::wstring g_appLocale = L"ja-JP";
    std::wstring g_appTitle = L"NovelGame";

    ComPtr<ICoreWebView2Environment> g_environment;
    ComPtr<ICoreWebView2Controller> g_controller;
    ComPtr<ICoreWebView2> g_webView;
    EventRegistrationToken g_webResourceRequestedToken{};

    struct SupportedLocale
    {
        const wchar_t* tag;
        LANGID languageId;
    };

    constexpr SupportedLocale kLocaleZhCN{
        L"zh-CN", MAKELANGID(LANG_CHINESE, SUBLANG_CHINESE_SIMPLIFIED) };
    constexpr SupportedLocale kLocaleZhTW{
        L"zh-TW", MAKELANGID(LANG_CHINESE, SUBLANG_CHINESE_TRADITIONAL) };
    constexpr SupportedLocale kLocaleEnUS{
        L"en-US", MAKELANGID(LANG_ENGLISH, SUBLANG_ENGLISH_US) };
    constexpr SupportedLocale kLocaleJaJP{
        L"ja-JP", MAKELANGID(LANG_JAPANESE, SUBLANG_DEFAULT) };
    constexpr SupportedLocale kLocaleKoKR{
        L"ko-KR", MAKELANGID(LANG_KOREAN, SUBLANG_DEFAULT) };
    constexpr SupportedLocale kLocaleRuRU{
        L"ru-RU", MAKELANGID(LANG_RUSSIAN, SUBLANG_DEFAULT) };
    constexpr SupportedLocale kLocaleDeDE{
        L"de-DE", MAKELANGID(LANG_GERMAN, SUBLANG_GERMAN) };
    constexpr SupportedLocale kLocaleFrFR{
        L"fr-FR", MAKELANGID(LANG_FRENCH, SUBLANG_FRENCH) };
    constexpr SupportedLocale kLocaleEsES{
        L"es-ES", MAKELANGID(LANG_SPANISH, SUBLANG_SPANISH_MODERN) };
    constexpr SupportedLocale kLocalePtBR{
        L"pt-BR", MAKELANGID(LANG_PORTUGUESE, SUBLANG_PORTUGUESE_BRAZILIAN) };

    bool StartsWithLanguageTag(const std::wstring& value, const wchar_t* prefix)
    {
        const size_t length = std::wcslen(prefix);
        return value.size() >= length && _wcsnicmp(value.c_str(), prefix, length) == 0;
    }

    SupportedLocale MapPreferredLanguage(const std::wstring& languageTag)
    {
        // Map the user's preferred language tag to one of the translations
        // that this application actually ships. Region/script variants fall
        // back to the closest supported language family.
        if (StartsWithLanguageTag(languageTag, L"zh-TW") ||
            StartsWithLanguageTag(languageTag, L"zh-HK") ||
            StartsWithLanguageTag(languageTag, L"zh-MO") ||
            StartsWithLanguageTag(languageTag, L"zh-Hant"))
        {
            return kLocaleZhTW;
        }

        if (StartsWithLanguageTag(languageTag, L"zh"))
        {
            return kLocaleZhCN;
        }

        if (StartsWithLanguageTag(languageTag, L"ja"))
        {
            return kLocaleJaJP;
        }

        if (StartsWithLanguageTag(languageTag, L"ko"))
        {
            return kLocaleKoKR;
        }

        if (StartsWithLanguageTag(languageTag, L"ru"))
        {
            return kLocaleRuRU;
        }

        if (StartsWithLanguageTag(languageTag, L"de"))
        {
            return kLocaleDeDE;
        }

        if (StartsWithLanguageTag(languageTag, L"fr"))
        {
            return kLocaleFrFR;
        }

        if (StartsWithLanguageTag(languageTag, L"es"))
        {
            return kLocaleEsES;
        }

        if (StartsWithLanguageTag(languageTag, L"pt"))
        {
            return kLocalePtBR;
        }

        if (StartsWithLanguageTag(languageTag, L"en"))
        {
            return kLocaleEnUS;
        }

        return { nullptr, 0 };
    }

    std::vector<std::wstring> GetUserPreferredLanguageList()
    {
        std::vector<std::wstring> languages;
        ULONG languageCount = 0;
        ULONG bufferCharacters = 0;

        SetLastError(ERROR_SUCCESS);
        const BOOL sizeResult = GetUserPreferredUILanguages(
            MUI_LANGUAGE_NAME, &languageCount, nullptr, &bufferCharacters);
        if (!sizeResult && GetLastError() != ERROR_INSUFFICIENT_BUFFER)
        {
            OutputDebugStringW(L"NovelGameLauncher: GetUserPreferredUILanguages(size) failed.\n");
            return languages;
        }

        if (bufferCharacters == 0)
        {
            return languages;
        }

        std::vector<wchar_t> buffer(bufferCharacters, L'\0');
        if (!GetUserPreferredUILanguages(
                MUI_LANGUAGE_NAME, &languageCount, buffer.data(), &bufferCharacters))
        {
            OutputDebugStringW(L"NovelGameLauncher: GetUserPreferredUILanguages(data) failed.\n");
            return languages;
        }

        // The API returns a MULTI_SZ list in the user's preference order.
        for (const wchar_t* current = buffer.data(); *current != L'\0';
             current += std::wcslen(current) + 1)
        {
            languages.emplace_back(current);
        }
        return languages;
    }

    SupportedLocale SelectApplicationLocale()
    {
        const std::vector<std::wstring> preferredLanguages = GetUserPreferredLanguageList();
        for (const std::wstring& languageTag : preferredLanguages)
        {
            const SupportedLocale mapped = MapPreferredLanguage(languageTag);
            if (mapped.tag != nullptr)
            {
                return mapped;
            }
        }

        // English is the deterministic fallback when none of the user's
        // preferred languages has an included translation.
        return kLocaleEnUS;
    }

    std::wstring LoadLocalizedString(UINT stringId, LANGID languageId)
    {
        // STRINGTABLE resources are stored in blocks of 16 length-prefixed
        // UTF-16 strings. FindResourceExW lets us select the exact language.
        const WORD blockId = static_cast<WORD>((stringId >> 4) + 1);
        HRSRC resource = FindResourceExW(
            g_instance, RT_STRING, MAKEINTRESOURCEW(blockId), languageId);
        if (resource == nullptr)
        {
            return {};
        }

        HGLOBAL loaded = LoadResource(g_instance, resource);
        const BYTE* cursor = static_cast<const BYTE*>(LockResource(loaded));
        if (cursor == nullptr)
        {
            return {};
        }

        const DWORD resourceBytes = SizeofResource(g_instance, resource);
        const BYTE* end = cursor + resourceBytes;
        const WORD targetIndex = static_cast<WORD>(stringId & 0x0F);

        for (WORD index = 0; index < 16; ++index)
        {
            if (static_cast<size_t>(end - cursor) < sizeof(WORD))
            {
                return {};
            }

            WORD characterCount = 0;
            std::memcpy(&characterCount, cursor, sizeof(characterCount));
            cursor += sizeof(WORD);

            const size_t stringBytes =
                static_cast<size_t>(characterCount) * sizeof(wchar_t);
            if (static_cast<size_t>(end - cursor) < stringBytes)
            {
                return {};
            }

            if (index == targetIndex)
            {
                return std::wstring(
                    reinterpret_cast<const wchar_t*>(cursor), characterCount);
            }
            cursor += stringBytes;
        }

        return {};
    }

    void InitializeApplicationLocalization()
    {
        const SupportedLocale locale = SelectApplicationLocale();
        g_appLocale = locale.tag;
        g_appTitle = LoadLocalizedString(IDS_APP_TITLE, locale.languageId);
        if (g_appTitle.empty())
        {
            g_appTitle = L"NovelGame";
        }

        OutputDebugStringW((L"NovelGameLauncher: selected UI locale " + g_appLocale + L"\n").c_str());
    }

    void ShowHresultError(const wchar_t* action, HRESULT error)
    {
        wchar_t message[512]{};
        swprintf_s(
            message,
            L"%s\n\nHRESULT: 0x%08X\n\nCheck that the Microsoft Edge WebView2 Evergreen Runtime is installed.",
            action,
            static_cast<unsigned int>(error));
        MessageBoxW(g_window, message, g_appTitle.c_str(), MB_OK | MB_ICONERROR);
    }

    std::wstring GetWebViewUserDataFolder()
    {
        DWORD required = GetEnvironmentVariableW(L"LOCALAPPDATA", nullptr, 0);
        if (required == 0)
        {
            return {};
        }

        std::wstring localAppData(required, L'\0');
        DWORD written = GetEnvironmentVariableW(
            L"LOCALAPPDATA", localAppData.data(), required);
        if (written == 0 || written >= required)
        {
            return {};
        }
        localAppData.resize(written);

        // Keep cookies, LocalStorage and game settings isolated per game.
        std::filesystem::path userDataPath =
            std::filesystem::path(localAppData) / L"NovelGameLauncher" /
            std::to_wstring(static_cast<unsigned long long>(APP_GAME_ID)) / L"WebView2";

        std::error_code error;
        std::filesystem::create_directories(userDataPath, error);
        if (error)
        {
            return {};
        }

        return userDataPath.wstring();
    }

    bool DecodeAndValidateAssetPath(std::wstring_view encodedPath, std::wstring& decodedPath)
    {
        std::wstring input(encodedPath);
        // A NUL escape would truncate the decoded path when passed to Win32
        // resource APIs, so reject it explicitly.
        if (input.find(L"%00") != std::wstring::npos)
        {
            return false;
        }

        std::wstring output(input.size() + 1, L'\0');
        DWORD outputLength = static_cast<DWORD>(output.size());

        // UrlUnescapeW declares its input buffer as PWSTR (mutable).
        // std::wstring::data() is writable in C++17 and later.
        HRESULT result = UrlUnescapeW(
            input.data(), output.data(), &outputLength, URL_UNESCAPE_AS_UTF8);
        if (FAILED(result))
        {
            return false;
        }

        output.resize(outputLength);
        if (output.empty())
        {
            output = L"index.html";
        }

        // Assets are addressed as URL paths, never as filesystem paths.
        // Reject path separators and traversal segments that could escape the
        // intended website/ resource namespace.
        if (output.find(L'\\') != std::wstring::npos ||
            output.find(L':') != std::wstring::npos ||
            output.find(L'\0') != std::wstring::npos)
        {
            return false;
        }

        size_t segmentStart = 0;
        while (segmentStart <= output.size())
        {
            const size_t slash = output.find(L'/', segmentStart);
            const size_t segmentEnd =
                (slash == std::wstring::npos) ? output.size() : slash;
            const std::wstring_view segment(output.data() + segmentStart,
                segmentEnd - segmentStart);

            const bool isTrailingSlash =
                segment.empty() && slash == std::wstring::npos && !output.empty() && output.back() == L'/';
            if ((!isTrailingSlash && segment.empty()) || segment == L"." || segment == L"..")
            {
                return false;
            }

            if (slash == std::wstring::npos)
            {
                break;
            }
            segmentStart = slash + 1;
        }

        decodedPath = std::move(output);
        return true;
    }

    bool GetAssetPathFromUrl(const wchar_t* uri, std::wstring& assetPath)
    {
        if (uri == nullptr)
        {
            return false;
        }

        const std::wstring_view url(uri);
        constexpr size_t originLength = std::size(kAppOrigin) - 1;

        if (url.size() < originLength ||
            _wcsnicmp(url.data(), kAppOrigin, originLength) != 0)
        {
            return false;
        }

        // The virtual origin must match exactly; ports and lookalike hosts
        // are intentionally not accepted.
        if (url.size() > originLength &&
            url[originLength] != L'/' &&
            url[originLength] != L'?' &&
            url[originLength] != L'#')
        {
            return false;
        }

        std::wstring_view encodedPath;
        if (url.size() > originLength && url[originLength] == L'/')
        {
            const size_t pathStart = originLength + 1;
            const size_t pathEnd = url.find_first_of(L"?#", pathStart);
            encodedPath = url.substr(
                pathStart,
                pathEnd == std::wstring_view::npos ?
                    std::wstring_view::npos : pathEnd - pathStart);
        }

        std::wstring decodedPath;
        if (!DecodeAndValidateAssetPath(encodedPath, decodedPath))
        {
            return false;
        }

        // A directory URL resolves to its index.html.
        if (!decodedPath.empty() && decodedPath.back() == L'/')
        {
            decodedPath += L"index.html";
        }

        assetPath = std::move(decodedPath);
        return true;
    }

    std::wstring GetMimeType(const std::wstring& assetPath)
    {
        const size_t dot = assetPath.find_last_of(L'.');
        std::wstring extension =
            (dot == std::wstring::npos) ? L"" : assetPath.substr(dot);
        std::transform(extension.begin(), extension.end(), extension.begin(),
            [](wchar_t value) { return static_cast<wchar_t>(std::towlower(value)); });

        if (extension == L".html" || extension == L".htm") return L"text/html; charset=utf-8";
        if (extension == L".css") return L"text/css; charset=utf-8";
        if (extension == L".js" || extension == L".mjs") return L"text/javascript; charset=utf-8";
        if (extension == L".json" || extension == L".map") return L"application/json; charset=utf-8";
        if (extension == L".svg") return L"image/svg+xml";
        if (extension == L".png") return L"image/png";
        if (extension == L".jpg" || extension == L".jpeg") return L"image/jpeg";
        if (extension == L".gif") return L"image/gif";
        if (extension == L".webp") return L"image/webp";
        if (extension == L".ico") return L"image/x-icon";
        if (extension == L".woff") return L"font/woff";
        if (extension == L".woff2") return L"font/woff2";
        if (extension == L".wasm") return L"application/wasm";
        if (extension == L".txt" || extension == L".ks" || extension == L".tjs") return L"text/plain; charset=utf-8";
        if (extension == L".xml") return L"application/xml; charset=utf-8";
        if (extension == L".mp3") return L"audio/mpeg";
        if (extension == L".ogg" || extension == L".oga") return L"audio/ogg";
        if (extension == L".wav") return L"audio/wav";
        if (extension == L".m4a") return L"audio/mp4";
        if (extension == L".mp4" || extension == L".m4v") return L"video/mp4";
        if (extension == L".webm") return L"video/webm";
        if (extension == L".ttf") return L"font/ttf";
        if (extension == L".otf") return L"font/otf";
        if (extension == L".eot") return L"application/vnd.ms-fontobject";
        if (extension == L".pdf") return L"application/pdf";
        return L"application/octet-stream";
    }

    HRESULT SetWebResourceResponse(
        ICoreWebView2WebResourceRequestedEventArgs* args,
        IStream* stream,
        int statusCode,
        const wchar_t* reasonPhrase,
        const std::wstring& contentType)
    {
        if (g_environment == nullptr)
        {
            return E_UNEXPECTED;
        }

        const std::wstring headers =
            L"Content-Type: " + contentType +
            L"\r\nCache-Control: no-store";

        ComPtr<ICoreWebView2WebResourceResponse> response;
        HRESULT result = g_environment->CreateWebResourceResponse(
            stream,
            statusCode,
            reasonPhrase,
            headers.c_str(),
            &response);
        if (FAILED(result))
        {
            return result;
        }

        return args->put_Response(response.Get());
    }

    HRESULT HandleWebResourceRequested(
        ICoreWebView2WebResourceRequestedEventArgs* args)
    {
        ComPtr<ICoreWebView2WebResourceRequest> request;
        HRESULT result = args->get_Request(&request);
        if (FAILED(result))
        {
            return result;
        }

        LPWSTR rawUri = nullptr;
        result = request->get_Uri(&rawUri);
        if (FAILED(result))
        {
            return result;
        }

        const std::wstring requestedUri(rawUri);
        std::wstring assetPath;
        const bool validAssetUrl = GetAssetPathFromUrl(rawUri, assetPath);
        CoTaskMemFree(rawUri);

        if (!validAssetUrl)
        {
            OutputDebugStringW((L"NovelGameLauncher: rejected asset URL: " + requestedUri + L"\n").c_str());
            return SetWebResourceResponse(
                args, nullptr, 404, L"Not Found", L"text/plain; charset=utf-8");
        }

        // Resolve the URL path through the generated path -> numeric resource-ID
        // table. Integer IDs are more reliable than string resource names for
        // paths containing slashes and avoid PE resource-name collation quirks.
        const WebsiteResourceEntry* assetEntry = nullptr;
        for (const auto& entry : kWebsiteResources)
        {
            if (assetPath == entry.path)
            {
                assetEntry = &entry;
                break;
            }
        }

        if (assetEntry == nullptr)
        {
            OutputDebugStringW((L"NovelGameLauncher: no resource mapping for URL path: " + assetPath + L"\n").c_str());
            return SetWebResourceResponse(
                args, nullptr, 404, L"Not Found", L"text/plain; charset=utf-8");
        }

        HRSRC resource = FindResourceW(
            g_instance, MAKEINTRESOURCEW(assetEntry->id), RT_RCDATA);

        if (resource == nullptr)
        {
            OutputDebugStringW((L"NovelGameLauncher: FindResourceW failed for URL path: " + assetPath + L"\n").c_str());
            return SetWebResourceResponse(
                args, nullptr, 404, L"Not Found", L"text/plain; charset=utf-8");
        }

        const DWORD resourceSize = SizeofResource(g_instance, resource);
        HGLOBAL loadedResource = LoadResource(g_instance, resource);
        const void* resourceData =
            (loadedResource == nullptr) ? nullptr : LockResource(loadedResource);

        if (resourceData == nullptr || resourceSize == 0)
        {
            OutputDebugStringW((L"NovelGameLauncher: resource has no data: " + assetPath + L"\n").c_str());
            return SetWebResourceResponse(
                args, nullptr, 404, L"Not Found", L"text/plain; charset=utf-8");
        }

        // SHCreateMemStream copies the .rsrc bytes into a COM IStream whose
        // lifetime is held by the WebView2 response.
        ComPtr<IStream> stream;
        stream.Attach(SHCreateMemStream(
            static_cast<const BYTE*>(resourceData), resourceSize));
        if (stream == nullptr)
        {
            return E_OUTOFMEMORY;
        }

        return SetWebResourceResponse(
            args, stream.Get(), 200, L"OK", GetMimeType(assetPath));
    }

    HRESULT ConfigureWebView(ICoreWebView2* webView)
    {
        // Intercept every request type for the private virtual host. Filtering
        // only DOCUMENT requests would leave JS, CSS, images, audio and game
        // data outside the embedded .rsrc resource handler.
        HRESULT filterResult = webView->AddWebResourceRequestedFilter(
            L"https://appassets.example/*",
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);
        if (FAILED(filterResult))
        {
            return filterResult;
        }

        return webView->add_WebResourceRequested(
            Callback<ICoreWebView2WebResourceRequestedEventHandler>(
                [](ICoreWebView2*, ICoreWebView2WebResourceRequestedEventArgs* args) -> HRESULT
                {
                    return HandleWebResourceRequested(args);
                }).Get(),
            &g_webResourceRequestedToken);
    }

    HRESULT InitializeWebView(HWND hwnd)
    {
        const std::wstring userDataFolder = GetWebViewUserDataFolder();
        const wchar_t* userDataFolderPointer =
            userDataFolder.empty() ? nullptr : userDataFolder.c_str();

        return CreateCoreWebView2EnvironmentWithOptions(
            nullptr,
            userDataFolderPointer,
            nullptr,
            Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
                [hwnd](HRESULT result, ICoreWebView2Environment* environment) -> HRESULT
                {
                    if (FAILED(result) || environment == nullptr)
                    {
                        ShowHresultError(L"Unable to create the WebView2 environment.", result);
                        return result;
                    }

                    g_environment = environment;
                    return g_environment->CreateCoreWebView2Controller(
                        hwnd,
                        Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
                            [hwnd](HRESULT controllerResult, ICoreWebView2Controller* controller) -> HRESULT
                            {
                                if (FAILED(controllerResult) || controller == nullptr)
                                {
                                    ShowHresultError(L"Unable to create the WebView2 controller.", controllerResult);
                                    return controllerResult;
                                }

                                g_controller = controller;
                                HRESULT result = g_controller->get_CoreWebView2(&g_webView);
                                if (FAILED(result))
                                {
                                    ShowHresultError(L"Unable to get the WebView2 instance.", result);
                                    return result;
                                }

                                RECT bounds{};
                                GetClientRect(hwnd, &bounds);
                                g_controller->put_Bounds(bounds);

                                result = ConfigureWebView(g_webView.Get());
                                if (FAILED(result))
                                {
                                    ShowHresultError(L"Unable to configure embedded website resources.", result);
                                    return result;
                                }

                                const std::wstring initialUrl =
                                    L"https://appassets.example/index.html?locale=" + g_appLocale;
                                return g_webView->Navigate(initialUrl.c_str());
                            }).Get());
                }).Get());
    }

    LRESULT CALLBACK WindowProc(HWND hwnd, UINT message, WPARAM wParam, LPARAM lParam)
    {
        switch (message)
        {
        case WM_CREATE:
        {
            g_window = hwnd;
            HRESULT result = InitializeWebView(hwnd);
            if (FAILED(result))
            {
                ShowHresultError(L"Unable to start WebView2.", result);
                return -1;
            }
            return 0;
        }

        case WM_SIZE:
            if (g_controller != nullptr)
            {
                RECT bounds{};
                GetClientRect(hwnd, &bounds);
                g_controller->put_Bounds(bounds);
            }
            return 0;

        case WM_DESTROY:
            if (g_webView != nullptr && g_webResourceRequestedToken.value != 0)
            {
                g_webView->remove_WebResourceRequested(g_webResourceRequestedToken);
                g_webResourceRequestedToken.value = 0;
            }
            if (g_controller != nullptr)
            {
                g_controller->Close();
            }
            g_webView.Reset();
            g_controller.Reset();
            g_environment.Reset();
            PostQuitMessage(0);
            return 0;
        }

        return DefWindowProcW(hwnd, message, wParam, lParam);
    }
}

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int showCommand)
{
    g_instance = instance;
    InitializeApplicationLocalization();

    const HRESULT comResult = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    if (FAILED(comResult))
    {
        MessageBoxW(nullptr, L"COM initialization failed.", g_appTitle.c_str(), MB_OK | MB_ICONERROR);
        return 1;
    }

    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

    WNDCLASSEXW windowClass{};
    windowClass.cbSize = sizeof(windowClass);
    windowClass.lpfnWndProc = WindowProc;
    windowClass.hInstance = instance;
    windowClass.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    HICON appIcon = LoadIconW(instance, MAKEINTRESOURCEW(IDI_APP_ICON));
    windowClass.hIcon = appIcon ? appIcon : LoadIconW(nullptr, IDI_APPLICATION);
    windowClass.hIconSm = appIcon ? appIcon : LoadIconW(nullptr, IDI_APPLICATION);
    windowClass.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_WINDOW + 1);
    windowClass.lpszClassName = kWindowClassName;

    if (!RegisterClassExW(&windowClass))
    {
        MessageBoxW(nullptr, L"Unable to register the main window class.", g_appTitle.c_str(), MB_OK | MB_ICONERROR);
        CoUninitialize();
        return 1;
    }

    RECT windowRect{ 0, 0, 1200, 800 };
    AdjustWindowRect(&windowRect, WS_OVERLAPPEDWINDOW, FALSE);

    HWND hwnd = CreateWindowExW(
        0,
        kWindowClassName,
        g_appTitle.c_str(),
        WS_OVERLAPPEDWINDOW,
        CW_USEDEFAULT,
        CW_USEDEFAULT,
        windowRect.right - windowRect.left,
        windowRect.bottom - windowRect.top,
        nullptr,
        nullptr,
        instance,
        nullptr);

    if (hwnd == nullptr)
    {
        MessageBoxW(nullptr, L"Unable to create the main window.", g_appTitle.c_str(), MB_OK | MB_ICONERROR);
        CoUninitialize();
        return 1;
    }

    ShowWindow(hwnd, showCommand);
    UpdateWindow(hwnd);

    MSG message{};
    while (GetMessageW(&message, nullptr, 0, 0) > 0)
    {
        TranslateMessage(&message);
        DispatchMessageW(&message);
    }

    CoUninitialize();
    return static_cast<int>(message.wParam);
}
