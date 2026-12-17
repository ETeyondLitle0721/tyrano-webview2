# MySiteApp

A minimal Win32 + C++20 + WebView2 host. All files under `website/` are compiled into the executable's PE `.rsrc` section as `RCDATA` resources.

At runtime the app navigates to `https://appassets.example/index.html`. The `WebResourceRequested` handler maps that virtual origin to integer-ID `RCDATA` resources embedded in the executable. A generated lookup table maps URL paths such as `assets/app.js` to their resource IDs. It does **not** start a local HTTP server and does **not** extract website files to disk.

## Project layout

```text
MySiteApp/
├── .github/workflows/build.yml
├── src/main.cpp
├── website/
│   ├── index.html
│   └── assets/
│       ├── app.js
│       └── style.css
└── CMakeLists.txt
```

CMake scans `website/` recursively and generates `website_resources.rc` plus `website_resources.h`; each asset is stored as an integer-ID `RCDATA` resource, and the generated header maps URL paths to those IDs. This avoids relying on named PE resources for paths. You do not need to edit a resource script or header when adding files.

## Build

The GitHub Actions workflow builds x64 on `windows-2022` using MSVC and CMake. Push this project to a GitHub repository, then open **Actions** and download the `MySiteApp-win-x64` artifact.

The workflow downloads the pinned WebView2 SDK NuGet package (`1.0.4402.50`) during the build. The SDK is not bundled with your source repository.

For a local Windows build with Visual Studio 2022 Build Tools and CMake installed:

```powershell
$version = "1.0.4402.50"
nuget install Microsoft.Web.WebView2 -Version $version -OutputDirectory packages

cmake -S . -B build -A x64 `
  "-DWEBVIEW2_ROOT=$PWD/packages/Microsoft.Web.WebView2.$version"

cmake --build build --config Release
```

## Runtime requirement

The executable uses the system-installed **Microsoft Edge WebView2 Evergreen Runtime**. The runtime itself is not included in the executable. Windows 11 commonly has it already, but the app displays an error if it cannot initialize WebView2.

The WebView2 user data (cookies, local storage, cache, etc.) is stored under:

```text
%LOCALAPPDATA%\MySiteApp\WebView2
```

## Adding website files

Put HTML, CSS, JavaScript, images, fonts, and other static assets under `website/`. Use normal relative or root-relative URLs, for example:

```html
<link rel="stylesheet" href="/assets/style.css">
<script src="/assets/app.js" defer></script>
<img src="/images/logo.png" alt="Logo">
```

Supported MIME types are mapped in `src/main.cpp`; unknown extensions are served as `application/octet-stream`. A folder URL ending in `/` resolves to that folder's `index.html`.

## Notes

- This is an x64 starter project. The workflow and CMake currently link the x64 `WebView2LoaderStatic.lib`.
- The WebView2 loader is statically linked, but the WebView2 browser runtime is still a separate system dependency.
- This sample only intercepts `https://appassets.example/*`. Other web origins are not mapped to embedded resources.
- The resource handler validates paths and rejects `.` / `..` traversal segments before looking up a named PE resource.
