# MySiteApp

A minimal Win32 + C++20 + WebView2 host. All files under `website/` are compiled into the executable's PE `.rsrc` section as integer-ID `RCDATA` resources. The host serves them through WebView2's `WebResourceRequested` event. No local HTTP server is started and no website files are extracted to disk.

## Project layout

```text
MySiteApp/
├── .github/workflows/build.yml
├── resources/
│   ├── app.rc
│   ├── resource.h
│   └── locales/
│       ├── zh-CN.rc
│       ├── zh-TW.rc
│       ├── en-US.rc
│       └── ja-JP.rc
├── src/main.cpp
├── website/
│   ├── index.html
│   ├── assets/
│   │   ├── app.js
│   │   └── style.css
│   └── locales/
│       ├── zh-CN.json
│       ├── zh-TW.json
│       ├── en-US.json
│       └── ja-JP.json
└── CMakeLists.txt
```

## Shared localization strategy

At startup, the native host calls `GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, ...)` and reads the user's preferred UI language list in preference order. It selects the first language family for which this app ships a translation:

- `zh-CN`, `zh-Hans`, and other Simplified Chinese variants -> `zh-CN`
- `zh-TW`, `zh-HK`, `zh-MO`, and `zh-Hant` variants -> `zh-TW`
- `ja-*` -> `ja-JP`
- `en-*` -> `en-US`
- If none match -> `en-US`

The selected locale is used in two places, so the app title and website always agree:

1. **Native window title:** `resources/locales/*.rc` contains language-specific Win32 `STRINGTABLE` resources. The host uses `FindResourceExW` with the selected `LANGID` to load `IDS_APP_TITLE`.
2. **Website translations:** The host navigates to `index.html?locale=<tag>`. `website/assets/app.js` reads that same locale and fetches the matching `website/locales/<tag>.json` resource from the embedded `.rsrc` section.

To change a native app name, edit the matching `resources/locales/<tag>.rc`. To change website text, edit the matching `website/locales/<tag>.json`. Both use the exact same selected locale. The translations are intentionally maintained separately because Win32 resource strings and web UI text are different layers.

The locale RC files are included by `resources/app.rc`; CMake tracks them as resource compile dependencies. The website JSON files are automatically embedded because CMake recursively scans `website/`.

## Build

The GitHub Actions workflow builds x64 on `windows-2022` using MSVC and CMake. Push this project to a GitHub repository, then open **Actions** and download the `MySiteApp-win-x64` artifact. The workflow downloads a pinned WebView2 SDK NuGet package during the build.

For a local Windows build with Visual Studio 2022 Build Tools and CMake installed:

```powershell
$version = "1.0.4402.50"
nuget install Microsoft.Web.WebView2 -Version $version -OutputDirectory packages

cmake -S . -B build -A x64 `
  "-DWEBVIEW2_ROOT=$PWD/packages/Microsoft.Web.WebView2.$version"

cmake --build build --config Release
```

## Runtime requirement

The executable uses the system-installed **Microsoft Edge WebView2 Evergreen Runtime**. The runtime itself is not included in the executable. The WebView2 user data (cookies, local storage, cache, etc.) is stored under `%LOCALAPPDATA%\MySiteApp\WebView2`.

## Adding website files

Put HTML, CSS, JavaScript, images, fonts, and translation JSON files under `website/`. CMake recursively embeds all files and generates the URL-path-to-resource-ID mapping. Use regular root-relative URLs, for example `/assets/style.css`, `/assets/app.js`, and `/locales/zh-CN.json`.

## Notes

- This is an x64 starter project.
- The WebView2 Loader is statically linked, but the WebView2 browser runtime remains a system dependency.
- The sample only intercepts `https://appassets.example/*`.
- The locale is selected once at application startup. Changing Windows preferred languages while the app is running takes effect the next time the app starts.
