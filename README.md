# Tyrano WebView2 (Windows)

A Windows-only native shell for the NovelGame launcher. Node.js is used only during the build to fetch metadata, download and unpack the original Electron distribution, extract `app.asar`, patch game settings, and inject the game metadata. The final application is compiled by MSVC as a native Win32 executable and embeds the website under the PE `.rsrc` section.

The distributed EXE does **not** include Node.js, Rust, Tauri, Electron, or a bundled Chromium runtime. The target PC must have the Microsoft Edge WebView2 Evergreen Runtime available.

## Build with GitHub Actions

1. Push this repository to GitHub.
2. Open **Actions → Build Windows portable app → Run workflow**.
3. Enter the NovelGame `game_id` / `work_id` and a release name.
4. The Windows runner installs Node build dependencies, downloads the pinned WebView2 SDK, runs the Node preparation pipeline, then invokes CMake/MSVC.
5. The resulting `dist/NovelGame-<id>-portable.exe` is uploaded as an Actions artifact and attached to a GitHub Release.

Only `windows-2022` is used. Rust, Cargo, Tauri CLI, Android SDK, and Linux runners are not involved.

## Local build

Requirements:

- Windows 10/11 or Windows Server
- Node.js 22.12 or newer
- npm
- Visual Studio 2022 C++ build tools and Windows SDK
- CMake 3.24+
- WebView2 SDK NuGet package `Microsoft.Web.WebView2 1.0.4402.50`

Install the build-only JavaScript dependencies:

```powershell
npm install
```

Download and extract the WebView2 NuGet package, then set its extracted directory as `WEBVIEW2_ROOT`:

```powershell
$env:WEBVIEW2_ROOT = "C:\path\to\Microsoft.Web.WebView2.1.0.4402.50"
node scripts/build.js all 14813
```

You can also run individual stages:

```powershell
node scripts/build.js metadata 14813
node scripts/build.js prepare 14813
node scripts/build.js build 14813
```

`build` expects `game-metadata.json` and a prepared `website/` directory from the earlier stages.

## Project layout

```text
.
├── .github/workflows/build.yml
├── resources/
│   ├── app.rc
│   ├── resource.h
│   └── locales/             # Generated localized native window titles
├── scripts/
│   ├── build.js             # Metadata, download, ASAR extraction, CMake/MSVC
│   ├── clean.js
│   └── depends/logger.js
├── src/
│   └── main.cpp             # Win32 + WebView2 host
├── website/
│   ├── index.html           # Launcher template; GAME object injected at build time
│   └── game.html            # Game page template
├── CMakeLists.txt
└── package.json
```

## Build pipeline

```text
NovelGame game_id
    ↓
Node.js: fetch metadata and Electron download URL
    ↓
Node.js: download ZIP → extract app.asar → extract game assets into website/
    ↓
Node.js: patch Config.tjs → download cover → inject GAME.id / GAME.work_id
    ↓
Node.js: generate zh-CN / zh-TW / en-US / ja-JP / ... native title resources
    ↓
CMake: scan website/** and generate integer-ID RCDATA resources
    ↓
RC compiler + MSVC: link the resources and Win32/WebView2 host
    ↓
NovelGame-<id>-portable.exe
```

## Game metadata contract

The build script injects a single global `GAME` object into `website/index.html`:

```js
const GAME = {
    id: 14813,       // Canonical NovelGame ID
    work_id: 14813,  // Same ID under the API's historical parameter name
    cover: "./cover.png",
    author: "...",
    author_id: 123,
    titles: {},
    intros: {}
};
```

The launcher uses `GAME.work_id` for NovelGame translation API parameters. It no longer derives that value from a Tauri application identifier or from the executable/package name.

## Runtime behavior

- The app reads Windows user-preferred UI languages and selects the first supported locale.
- The same selected locale is used for the native window title and as the launcher's initial UI language. A language saved by the launcher still takes precedence for the website UI.
- Web content is served from the EXE's `.rsrc` section through WebView2 `WebResourceRequested`; no website files are extracted at runtime and no local HTTP server is started.
- WebView2 user data is isolated by `game_id` under `%LOCALAPPDATA%\NovelGameLauncher\<game_id>\WebView2`.
- Every request under the private virtual host is intercepted, including HTML, CSS, JavaScript, images, audio, video, fonts, and game data.

## Notes

- The build script is designed for Windows because the final product is a Win32 application. GitHub Actions runs the whole preparation and compile pipeline on one Windows runner.
- The final EXE statically links the WebView2 loader library, but it does not include the WebView2 browser runtime.
- The executable embeds a custom icon generated from `website/icon.png` (the game's PWA icon); `website/cover.png` is embedded separately and shown in the launcher. If the icon resource is missing, the app falls back to the standard Windows icon.
