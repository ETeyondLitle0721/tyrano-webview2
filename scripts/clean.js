import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import logger from "./depends/logger.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEBSITE_DIR = path.join(ROOT, "website");
const KEEP = new Set(["index.html", "game.html"]);

if (fs.existsSync(WEBSITE_DIR)) {
    for (const entry of fs.readdirSync(WEBSITE_DIR, { withFileTypes: true })) {
        if (!KEEP.has(entry.name)) {
            fs.rmSync(path.join(WEBSITE_DIR, entry.name), { recursive: true, force: true });
        }
    }

    const indexPath = path.join(WEBSITE_DIR, "index.html");
    if (fs.existsSync(indexPath)) {
        const html = fs.readFileSync(indexPath, "utf8");
        const restored = html.replace(/const GAME = \{[\s\S]*?\n\s*\};/, "const GAME = {};");
        fs.writeFileSync(indexPath, restored, "utf8");
    }
}

for (const file of ["zh-CN.rc", "zh-TW.rc", "en-US.rc", "ja-JP.rc", "ko-KR.rc", "ru-RU.rc", "de-DE.rc", "fr-FR.rc", "es-ES.rc", "pt-BR.rc"]) {
    const source = {
        "zh-CN.rc": ["LANG_CHINESE, SUBLANG_CHINESE_SIMPLIFIED", "NovelGame"],
        "zh-TW.rc": ["LANG_CHINESE, SUBLANG_CHINESE_TRADITIONAL", "NovelGame"],
        "en-US.rc": ["LANG_ENGLISH, SUBLANG_ENGLISH_US", "NovelGame"],
        "ja-JP.rc": ["LANG_JAPANESE, SUBLANG_DEFAULT", "NovelGame"],
        "ko-KR.rc": ["LANG_KOREAN, SUBLANG_DEFAULT", "NovelGame"],
        "ru-RU.rc": ["LANG_RUSSIAN, SUBLANG_DEFAULT", "NovelGame"],
        "de-DE.rc": ["LANG_GERMAN, SUBLANG_GERMAN", "NovelGame"],
        "fr-FR.rc": ["LANG_FRENCH, SUBLANG_FRENCH", "NovelGame"],
        "es-ES.rc": ["LANG_SPANISH, SUBLANG_SPANISH_MODERN", "NovelGame"],
        "pt-BR.rc": ["LANG_PORTUGUESE, SUBLANG_PORTUGUESE_BRAZILIAN", "NovelGame"]
    }[file];
    const content = [
        "#pragma code_page(65001)",
        `LANGUAGE ${source[0]}`,
        "",
        "STRINGTABLE",
        "BEGIN",
        `    IDS_APP_TITLE \"${source[1]}\"`,
        "END",
        ""
    ].join("\r\n");
    fs.writeFileSync(path.join(ROOT, "resources", "locales", file), content, "utf8");
}

fs.rmSync(path.join(ROOT, "resources", "app.ico"), { force: true });
fs.rmSync(path.join(ROOT, "game-metadata.json"), { force: true });
fs.rmSync(path.join(ROOT, "dist"), { recursive: true, force: true });
logger.tlog("clean", "website 生成资源、GAME 数据、元数据和 dist 已清理");
