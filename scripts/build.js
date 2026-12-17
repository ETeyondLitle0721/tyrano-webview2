import * as asar from "@electron/asar";
import yauzl from "yauzl";
import pngToIco from "png-to-ico";
import axios from "axios";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import logger from "./depends/logger.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEBSITE_DIR = path.join(ROOT, "website");
const METADATA_PATH = path.join(ROOT, "game-metadata.json");
const DIST_DIR = path.join(ROOT, "dist");

const STAGES = new Set(["all", "metadata", "prepare", "build"]);
const args = process.argv.slice(2);
const stage = STAGES.has(args[0]) ? args[0] : "all";
const gameId = STAGES.has(args[0]) ? args[1] : args[0];
const electronFile = STAGES.has(args[0]) ? args[2] : args[1];

const languageList = ["en", "zh-hans", "zh-hant", "ko", "ru", "de", "fr", "es", "pt-br", "ja"];
const protectedWebsiteFiles = new Set(["index.html", "game.html"]);

function requireGameId(value) {
    if (!value || !/^\d+$/.test(String(value))) {
        throw new Error("用法: node scripts/build.js [all|metadata|prepare|build] <game_id> [electron_zip]");
    }
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        throw new Error(`无效的游戏 ID: ${value}`);
    }
    return parsed;
}

function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return "--";
    const units = ["B", "KB", "MB", "GB"];
    let value = bytes;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index++;
    }
    return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function formatEta(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = Math.floor(seconds % 60);
    return `${minutes}:${remainingSeconds.toString().padStart(2, "0")}`;
}

function renderProgress(received, total, speed) {
    const width = 28;
    const ratio = total > 0 ? Math.min(received / total, 1) : 0;
    const filled = Math.round(width * ratio);
    const bar = "█".repeat(filled) + "·".repeat(width - filled);
    const percent = (ratio * 100).toFixed(1);
    const detail = total > 0
        ? `${formatBytes(received)} / ${formatBytes(total)}  ${formatBytes(speed)}/s  剩余 ${formatEta((total - received) / Math.max(speed, 1))}`
        : `${formatBytes(received)}  ${formatBytes(speed)}/s`;
    process.stdout.write(`\r  下载中 [${bar}] ${percent}%  ${detail}   `);
}

async function getElectronDownloadInfo(id) {
    const response = await axios.get(`https://novelgame.jp/games/download/win/${id}`, {
        headers: { Referer: "https://novelgame.jp/" },
        timeout: 60_000
    });
    const html = String(response.data);

    const titleMatch = html.match(/「([^」]+)」のwin版のダウンロードを行います/);
    const urlMatch = html.match(/<a\s+href="([^"]+)"\s+class="primaryBtn">ダウンロードする<\/a>/i);
    if (!urlMatch?.[1]) {
        throw new Error(`无法从 novelgame.jp 下载页面解析游戏 ${id} 的 Windows 下载地址。`);
    }

    return {
        id,
        title: titleMatch?.[1] ?? `NovelGame ${id}`,
        url: new URL(urlMatch[1], "https://novelgame.jp/").href,
        icon: `https://novelgame.jp/files/icon/${id}_pwa_icon.png`
    };
}

async function getGameInfoById(id) {
    const extras = {};

    async function fetchLanguage(language) {
        const response = await axios.get(
            `https://novelgame.jp/games/show/${id}?lang=${language.toUpperCase()}`,
            { timeout: 60_000 }
        );
        const html = String(response.data);

        const keywords = html.match(/<meta\s+name='keywords'\s+content='([^']*)'\s*\/>/i);
        const description = html.match(/<meta\s+name="description"\s+content="([^"]*)"\s*>/i);
        const cover = html.match(/<meta\s+property="og:image"\s+content="([^"]*)"\s*>/i);
        const detail = html.match(/<div\s+class="gameDetailInfo">\s*([\s\S]*?)<p/i);
        const avatar = html.match(/<img\s+class="user_img"\s+src="([^"]*)"\s+alt="([^"]*)"\s*>/i);

        if (!keywords?.[1]) {
            throw new Error(`游戏 ${id} 的 ${language} 页面未找到标题元数据。`);
        }

        extras.description ??= description?.[1] ?? "";
        extras.cover ??= cover?.[1] ?? "";
        if (avatar) {
            extras.avatar ??= new URL(avatar[1], "https://novelgame.jp/").href;
            extras.author ??= avatar[2];
            const authorId = avatar[1].match(/\d+/);
            extras.author_id ??= authorId ? Number(authorId[0]) : null;
        }

        const textDetail = (detail?.[1] ?? "")
            .trim()
            .replaceAll("\r\n", "")
            .replace(/<br\s*\/?>/gi, "\n")
            .replace(/<[^>]+>/g, "");

        return {
            language,
            title: keywords[1].split(",")[0].trim(),
            detail: textDetail
        };
    }

    const settled = await Promise.allSettled(languageList.map(fetchLanguage));
    const fulfilled = settled
        .filter((item) => item.status === "fulfilled")
        .map((item) => item.value);

    for (const item of settled) {
        if (item.status === "rejected") logger.twarn("game_info failed:", item.reason?.message ?? item.reason);
    }
    if (fulfilled.length === 0) throw new Error("无法获取任何语言的游戏信息。");

    const localized = Object.fromEntries(fulfilled.map(({ language, ...value }) => [language, value]));
    return { ...localized, id, ...extras };
}

function downloadFile(url, destination, headers = {}, onProgress = null) {
    return new Promise((resolve, reject) => {
        axios.get(url, { responseType: "stream", headers, timeout: 120_000 })
            .then((response) => {
                fs.mkdirSync(path.dirname(destination), { recursive: true });
                const output = fs.createWriteStream(destination);
                const total = Number(response.headers["content-length"]) || 0;
                let received = 0;
                let lastRender = 0;
                const startedAt = Date.now();

                response.data.on("data", (chunk) => {
                    received += chunk.length;
                    if (!onProgress) return;
                    const now = Date.now();
                    if (now - lastRender < 120 && received < total) return;
                    lastRender = now;
                    const elapsed = Math.max((now - startedAt) / 1000, 0.001);
                    onProgress(received, total, received / elapsed);
                });

                output.on("finish", () => {
                    if (onProgress) {
                        const elapsed = Math.max((Date.now() - startedAt) / 1000, 0.001);
                        onProgress(received, total, received / elapsed);
                        process.stdout.write("\n");
                    }
                    resolve();
                });
                output.on("error", reject);
                response.data.on("error", reject);
                response.data.pipe(output);
            })
            .catch(reject);
    });
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
const JPEG_SIGNATURE = Buffer.from([0xFF, 0xD8, 0xFF]);
const GIF_SIGNATURE = Buffer.from([0x47, 0x49, 0x46, 0x38]);
const BMP_SIGNATURE = Buffer.from([0x42, 0x4D]);

function readFileHeader(filePath, length) {
    const handle = fs.openSync(filePath, "r");
    try {
        const header = Buffer.alloc(length);
        const bytesRead = fs.readSync(handle, header, 0, length, 0);
        return bytesRead === length ? header : Buffer.alloc(0);
    } finally {
        fs.closeSync(handle);
    }
}

function assertNonEmptyFile(filePath, label) {
    if (fs.statSync(filePath).size === 0) throw new Error(`${label} 下载结果为空: ${filePath}`);
}

function assertPngFile(filePath, label) {
    assertNonEmptyFile(filePath, label);
    const header = readFileHeader(filePath, PNG_SIGNATURE.length);
    if (!header.equals(PNG_SIGNATURE)) throw new Error(`${label} 不是有效的 PNG 文件: ${filePath}`);
}

function assertImageFile(filePath, label) {
    assertNonEmptyFile(filePath, label);
    const header = readFileHeader(filePath, 8);
    const valid = header.equals(PNG_SIGNATURE)
        || header.subarray(0, JPEG_SIGNATURE.length).equals(JPEG_SIGNATURE)
        || header.subarray(0, GIF_SIGNATURE.length).equals(GIF_SIGNATURE)
        || header.subarray(0, BMP_SIGNATURE.length).equals(BMP_SIGNATURE);
    if (!valid) throw new Error(`${label} 不是有效的图片文件: ${filePath}`);
}

function isInsideDirectory(root, target) {
    const relative = path.relative(root, target);
    return relative !== "" && !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative);
}

function unzip(zipPath, destinationDirectory) {
    return new Promise((resolve, reject) => {
        yauzl.open(zipPath, { lazyEntries: true, decodeStrings: true }, (openError, zipFile) => {
            if (openError) return reject(openError);
            const root = path.resolve(destinationDirectory);
            let finished = false;

            const fail = (error) => {
                if (finished) return;
                finished = true;
                zipFile.close();
                reject(error);
            };

            zipFile.on("entry", (entry) => {
                const portableName = entry.fileName.replace(/[\\/]+/g, path.sep);
                const target = path.resolve(root, portableName);
                if (target !== root && !isInsideDirectory(root, target)) {
                    logger.twarn("跳过 ZIP 中不安全的路径:", entry.fileName);
                    zipFile.readEntry();
                    return;
                }

                if (/[\\/]$/.test(entry.fileName)) {
                    fs.mkdirSync(target, { recursive: true });
                    zipFile.readEntry();
                    return;
                }

                fs.mkdirSync(path.dirname(target), { recursive: true });
                zipFile.openReadStream(entry, (streamError, stream) => {
                    if (streamError) return fail(streamError);
                    const output = fs.createWriteStream(target);
                    output.on("finish", () => zipFile.readEntry());
                    output.on("error", fail);
                    stream.on("error", fail);
                    stream.pipe(output);
                });
            });
            zipFile.on("end", () => {
                if (finished) return;
                finished = true;
                resolve();
            });
            zipFile.on("error", fail);
            zipFile.readEntry();
        });
    });
}

function findFile(directory, wantedName) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const current = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            const found = findFile(current, wantedName);
            if (found) return found;
        } else if (entry.isFile() && entry.name.toLowerCase() === wantedName.toLowerCase()) {
            return current;
        }
    }
    return null;
}

function cleanWebsiteOutput() {
    if (!fs.existsSync(WEBSITE_DIR)) throw new Error("website/ 目录不存在。");
    for (const entry of fs.readdirSync(WEBSITE_DIR, { withFileTypes: true })) {
        if (protectedWebsiteFiles.has(entry.name)) continue;
        fs.rmSync(path.join(WEBSITE_DIR, entry.name), { recursive: true, force: true });
    }
}

function safeAsarTarget(baseDirectory, relativePath) {
    const normalized = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!normalized || normalized.split("/").some((part) =>
        part === ".." || part === "" || part.includes(":") || part.includes("\0")
    )) {
        return null;
    }
    const target = path.resolve(baseDirectory, ...normalized.split("/"));
    return isInsideDirectory(baseDirectory, target) ? target : null;
}

function escapeRcString(value) {
    return String(value ?? "")
        .replace(/[\r\n]+/g, " ")
        .replace(/\\/g, "\\\\")
        .replace(/"/g, '\\"');
}

function collectWebsiteFiles(directory, baseDirectory, output) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const current = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            collectWebsiteFiles(current, baseDirectory, output);
        } else if (entry.isFile()) {
            output.push({
                absolute: current,
                relative: path.relative(baseDirectory, current).split(path.sep).join("/")
            });
        }
    }
}

function writeHashedWebsiteResources() {
    const buildDirectory = path.join(ROOT, "build");
    const embeddedDirectory = path.join(buildDirectory, "embedded");
    fs.rmSync(embeddedDirectory, { recursive: true, force: true });
    fs.mkdirSync(embeddedDirectory, { recursive: true });

    const files = [];
    collectWebsiteFiles(WEBSITE_DIR, WEBSITE_DIR, files);
    files.sort((a, b) => (a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0));

    const usedNames = new Set();
    const entries = [];
    let skipped = 0;
    for (const file of files) {
        if (fs.statSync(file.absolute).size === 0) {
            logger.twarn("跳过 0 字节网站资源:", file.relative);
            skipped++;
            continue;
        }

        const hash = createHash("sha256").update(file.relative).digest("hex").slice(0, 32);
        let name = `${hash}.dat`;
        let suffix = 1;
        while (usedNames.has(name)) {
            name = `${hash}-${suffix++}.dat`;
        }
        usedNames.add(name);
        fs.copyFileSync(file.absolute, path.join(embeddedDirectory, name));
        entries.push({ relative: file.relative, name, id: 101 + entries.length });
    }

    if (101 + entries.length - 1 > 65535) throw new Error("网站资源数量超出 RCDATA ID 上限。");

    const rcLines = [
        "/* Generated by scripts/build.js. Do not edit. */",
        "#pragma code_page(65001)",
        ""
    ];
    const headerLines = [
        "#pragma once",
        "struct WebsiteResourceEntry { const wchar_t* path; unsigned short id; };",
        "inline constexpr WebsiteResourceEntry kWebsiteResources[] = {"
    ];
    for (const entry of entries) {
        const rcPath = path.join(embeddedDirectory, entry.name).replace(/\\/g, "/");
        rcLines.push(`${entry.id} RCDATA "${escapeRcString(rcPath)}"`);
        const cppPath = escapeRcString(entry.relative);
        headerLines.push(`    { L"${cppPath}", ${entry.id} },`);
    }
    headerLines.push("};");

    fs.writeFileSync(path.join(buildDirectory, "website_resources.rc"), `${rcLines.join("\n")}\n`, "utf8");
    fs.writeFileSync(path.join(buildDirectory, "website_resources.h"), `${headerLines.join("\n")}\n`, "utf8");
    logger.tlog("website", `已映射 ${entries.length} 个资源为哈希 .dat（跳过 ${skipped} 个）`);
}

function writeLocalizedWindowTitles(gameInfo, downloadInfo) {
    const fallback = gameInfo.ja?.title || gameInfo.en?.title || downloadInfo.title || "NovelGame";
    const locales = [
        {
            file: "zh-CN.rc",
            lang: "LANG_CHINESE, SUBLANG_CHINESE_SIMPLIFIED",
            title: gameInfo["zh-hans"]?.title || fallback
        },
        {
            file: "zh-TW.rc",
            lang: "LANG_CHINESE, SUBLANG_CHINESE_TRADITIONAL",
            title: gameInfo["zh-hant"]?.title || fallback
        },
        {
            file: "en-US.rc",
            lang: "LANG_ENGLISH, SUBLANG_ENGLISH_US",
            title: gameInfo.en?.title || fallback
        },
        {
            file: "ja-JP.rc",
            lang: "LANG_JAPANESE, SUBLANG_DEFAULT",
            title: gameInfo.ja?.title || fallback
        },
        {
            file: "ko-KR.rc",
            lang: "LANG_KOREAN, SUBLANG_DEFAULT",
            title: gameInfo.ko?.title || fallback
        },
        {
            file: "ru-RU.rc",
            lang: "LANG_RUSSIAN, SUBLANG_DEFAULT",
            title: gameInfo.ru?.title || fallback
        },
        {
            file: "de-DE.rc",
            lang: "LANG_GERMAN, SUBLANG_GERMAN",
            title: gameInfo.de?.title || fallback
        },
        {
            file: "fr-FR.rc",
            lang: "LANG_FRENCH, SUBLANG_FRENCH",
            title: gameInfo.fr?.title || fallback
        },
        {
            file: "es-ES.rc",
            lang: "LANG_SPANISH, SUBLANG_SPANISH_MODERN",
            title: gameInfo.es?.title || fallback
        },
        {
            file: "pt-BR.rc",
            lang: "LANG_PORTUGUESE, SUBLANG_PORTUGUESE_BRAZILIAN",
            title: gameInfo["pt-br"]?.title || fallback
        }
    ];

    const localeDirectory = path.join(ROOT, "resources", "locales");
    fs.mkdirSync(localeDirectory, { recursive: true });
    for (const locale of locales) {
        const content = [
            "#pragma code_page(65001)",
            `LANGUAGE ${locale.lang}`,
            "",
            "STRINGTABLE",
            "BEGIN",
            `    IDS_APP_TITLE "${escapeRcString(locale.title)}"`,
            "END",
            ""
        ].join("\r\n");
        fs.writeFileSync(path.join(localeDirectory, locale.file), content, "utf8");
    }
}

function restoreGamePlaceholder(html) {
    const restored = html.replace(/const GAME = \{[\s\S]*?\n\s*\};/, "const GAME = {};");
    if (!restored.includes("const GAME = {};")) {
        throw new Error("website/index.html 中未找到 const GAME = {}; 注入占位符。");
    }
    return restored;
}

function runCommand(command, commandArgs, options = {}) {
    return new Promise((resolve, reject) => {
        logger.tdebug(command, commandArgs.join(" "));
        const child = spawn(command, commandArgs, {
            cwd: options.cwd ?? ROOT,
            env: process.env,
            stdio: "inherit",
            windowsHide: true,
            shell: false
        });
        child.on("error", reject);
        child.on("close", (code) => {
            if (code === 0) resolve();
            else reject(new Error(`${command} ${commandArgs.join(" ")} 退出码 ${code ?? "unknown"}`));
        });
    });
}

async function stageMetadata(id) {
    logger.tlog("stage", "metadata", id);
    const [gameInfo, downloadInfo] = await Promise.all([
        getGameInfoById(id),
        getElectronDownloadInfo(id)
    ]);
    const metadata = { game_info: gameInfo, download_info: downloadInfo };
    fs.writeFileSync(METADATA_PATH, `${JSON.stringify(metadata, null, 2)}\n`, "utf8");
    logger.tinfo("游戏标题:", downloadInfo.title);
    logger.tlog("metadata", "saved to", METADATA_PATH);
    return metadata;
}

async function stagePrepare(id, localElectronFile, metadata) {
    logger.tlog("stage", "prepare", id);
    if (Number(metadata.game_info?.id) !== id || Number(metadata.download_info?.id) !== id) {
        throw new Error("game-metadata.json 中的游戏 ID 与输入 ID 不一致。");
    }

    const templateIndexPath = path.join(WEBSITE_DIR, "index.html");
    const templateGamePath = path.join(WEBSITE_DIR, "game.html");
    if (!fs.existsSync(templateIndexPath) || !fs.existsSync(templateGamePath)) {
        throw new Error("website/index.html 或 website/game.html 模板缺失。");
    }

    // Allow repeat builds in the same checkout: put the GAME object back to its placeholder.
    const templateHtml = restoreGamePlaceholder(fs.readFileSync(templateIndexPath, "utf8"));
    fs.writeFileSync(templateIndexPath, templateHtml, "utf8");
    cleanWebsiteOutput();

    const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), `novelgame-build-${id}-`));
    try {
        let zipPath;
        if (localElectronFile) {
            zipPath = path.resolve(ROOT, localElectronFile);
            if (!fs.existsSync(zipPath)) throw new Error(`Electron 分发文件不存在: ${zipPath}`);
            logger.tlog("download", "使用本地文件", zipPath);
        } else {
            zipPath = path.join(tempDirectory, "game.zip");
            logger.tlog("download", metadata.download_info.url);
            await downloadFile(
                metadata.download_info.url,
                zipPath,
                { Referer: "https://novelgame.jp/" },
                renderProgress
            );
        }
        logger.tlog("download", "ready");

        const extractedDirectory = path.join(tempDirectory, "extracted");
        fs.mkdirSync(extractedDirectory, { recursive: true });
        await unzip(zipPath, extractedDirectory);
        logger.tlog("unzip", "ready");

        const asarPath = findFile(extractedDirectory, "app.asar");
        if (!asarPath) throw new Error("下载的 Electron 包中未找到 app.asar。");

        const excludedRootFiles = new Set([
            "index.html", "game.html", "main.js", "package.json", "preload.js",
            "tyrano.icns", "tyrano.ico"
        ]);
        let extractedCount = 0;
        let skippedCount = 0;
        const invalidSegmentPattern = /[\u0000-\u001F\u007F<>:|?*"]/;
        const reservedNamePattern = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
        for (const packedPath of asar.listPackage(asarPath)) {
            const relative = packedPath.replace(/^[\\/]/, "").replace(/\\/g, "/");
            if (!relative || excludedRootFiles.has(relative) || relative.startsWith("node_modules/")) continue;

            if (relative.split("/").some((segment) =>
                invalidSegmentPattern.test(segment) || reservedNamePattern.test(segment))) {
                logger.twarn("跳过 ASAR 中名称不合法或为 Windows 保留字的路径:", relative);
                skippedCount++;
                continue;
            }

            const target = safeAsarTarget(WEBSITE_DIR, relative);
            if (!target) {
                logger.twarn("跳过 ASAR 中不安全的路径:", relative);
                skippedCount++;
                continue;
            }

            const info = asar.statFile(asarPath, packedPath.replace(/^[\\/]/, ""));
            if ("files" in info || "link" in info) continue;

            const content = asar.extractFile(asarPath, packedPath.replace(/^[\\/]/, ""));
            if (!content.length) {
                logger.twarn("跳过 ASAR 中的空文件:", relative);
                skippedCount++;
                continue;
            }

            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, content);
            extractedCount++;
        }
        logger.tlog("asar", `${extractedCount} 个文件已提取到 website/，跳过 ${skippedCount} 个`);

        const iconPath = path.join(WEBSITE_DIR, "icon.png");
        await downloadFile(metadata.download_info.icon, iconPath);
        assertPngFile(iconPath, "icon.png");
        const appIconPath = path.join(ROOT, "resources", "app.ico");
        const iconData = await pngToIco(iconPath);
        if (!iconData?.length) throw new Error("图标转换结果为空，无法生成 app.ico。");
        fs.writeFileSync(appIconPath, iconData);
        logger.tlog("icon", "ready");

        const coverPath = path.join(WEBSITE_DIR, "cover.png");
        await downloadFile(metadata.game_info.cover, coverPath);
        assertImageFile(coverPath, "cover.png");
        logger.tlog("cover", "ready");

        const configPath = path.join(WEBSITE_DIR, "data", "system", "Config.tjs");
        if (fs.existsSync(configPath)) {
            let config = fs.readFileSync(configPath, "utf8");
            if (config.includes(";configSave=file")) {
                config = config.replace(";configSave=file", ";configSave=webstorage");
                fs.writeFileSync(configPath, config, "utf8");
                logger.tlog("Config.tjs", "configSave -> webstorage");
            } else {
                logger.twarn("Config.tjs 未找到 ;configSave=file，跳过修改");
            }
        } else {
            logger.twarn("ASAR 中未找到 data/system/Config.tjs，跳过存储模式修改");
        }

        const gameData = {
            id,
            work_id: id,
            cover: "./cover.png",
            author: metadata.game_info.author ?? "",
            author_id: metadata.game_info.author_id ?? null,
            titles: {},
            intros: {}
        };
        for (const language of languageList) {
            gameData.titles[language] = metadata.game_info[language]?.title ?? "";
            gameData.intros[language] = metadata.game_info[language]?.detail ?? "";
        }

        let html = fs.readFileSync(templateIndexPath, "utf8");
        html = restoreGamePlaceholder(html);
        const serialized = JSON.stringify(gameData, null, 4).replace(/</g, "\\u003c");
        html = html.replace("const GAME = {};", () => `const GAME = ${serialized};`);
        fs.writeFileSync(templateIndexPath, html, "utf8");
        logger.tlog("index.html", `GAME.id/work_id=${id} 已注入`);

        writeLocalizedWindowTitles(metadata.game_info, metadata.download_info);
        logger.tlog("resources/locales", "已生成多语言的原生窗口标题");
        writeHashedWebsiteResources();
        logger.tlog("prepare", "done");
    } finally {
        fs.rmSync(tempDirectory, { recursive: true, force: true });
    }
}

async function stageBuild(id) {
    logger.tlog("stage", "build", id);
    if (process.platform !== "win32") {
        throw new Error("此项目只支持 Windows 构建，请使用 GitHub Actions windows-2022 Runner。");
    }

    const webViewRoot = process.env.WEBVIEW2_ROOT;
    if (!webViewRoot || !fs.existsSync(path.join(webViewRoot, "build", "native", "include", "WebView2.h"))) {
        throw new Error("WEBVIEW2_ROOT 未设置或 SDK 不完整。请先下载并解压 Microsoft.Web.WebView2 NuGet SDK。");
    }

    const appVersion = process.env.APP_VERSION?.trim() || "1.0.0";
    const appPackageName = process.env.APP_PACKAGE_NAME?.trim()
        || `com.eteyondlitle.tyrano.novecole${id}`;

    const buildDirectory = path.join(ROOT, "build");
    await runCommand("cmake", [
        "-S", ROOT,
        "-B", buildDirectory,
        "-A", "x64",
        `-DWEBVIEW2_ROOT=${webViewRoot}`,
        `-DAPP_GAME_ID=${id}`,
        `-DAPP_VERSION=${appVersion}`,
        `-DAPP_PACKAGE_NAME=${appPackageName}`
    ]);
    logger.tinfo("Version:", appVersion);
    logger.tinfo("Package:", appPackageName);
    await runCommand("cmake", ["--build", buildDirectory, "--config", "Release", "--", "/v:n"]);

    const builtExe = path.join(buildDirectory, "Release", "NovelGameLauncher.exe");
    if (!fs.existsSync(builtExe)) throw new Error(`编译完成但没有找到 EXE: ${builtExe}`);

    fs.rmSync(DIST_DIR, { recursive: true, force: true });
    fs.mkdirSync(DIST_DIR, { recursive: true });
    const outputExe = path.join(DIST_DIR, `NovelGame-${id}-portable.exe`);
    fs.copyFileSync(builtExe, outputExe);
    logger.tinfo("Windows EXE:", outputExe);
    logger.tlog("build", "done");
}

async function main() {
    if (stage !== "build") requireGameId(gameId);
    const id = gameId ? requireGameId(gameId) : null;

    if (stage === "metadata") {
        await stageMetadata(id);
        return;
    }

    if (stage === "prepare") {
        if (!fs.existsSync(METADATA_PATH)) throw new Error("缺少 game-metadata.json，请先运行 metadata 阶段。");
        await stagePrepare(id, electronFile, JSON.parse(fs.readFileSync(METADATA_PATH, "utf8")));
        return;
    }

    if (stage === "build") {
        if (!fs.existsSync(METADATA_PATH)) throw new Error("缺少 game-metadata.json，请先运行 metadata 阶段。");
        const metadata = JSON.parse(fs.readFileSync(METADATA_PATH, "utf8"));
        await stageBuild(requireGameId(id ?? metadata.game_info?.id));
        return;
    }

    const metadata = await stageMetadata(id);
    await stagePrepare(id, electronFile, metadata);
    await stageBuild(id);
}

main().catch((error) => {
    logger.terror(error?.stack ?? error);
    process.exitCode = 1;
});
