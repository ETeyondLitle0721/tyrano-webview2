"use strict";

const supportedLocales = new Set(["zh-CN", "zh-TW", "en-US", "ja-JP"]);
const requestedLocale = new URLSearchParams(window.location.search).get("locale");
const locale = supportedLocales.has(requestedLocale) ? requestedLocale : "en-US";

const fallbackStrings = {
  pageTitle: "Hello from WebView2",
  initialMessage: "Your website is running.",
  clickMessageOne: "Hello from JavaScript — clicked {count} time.",
  clickMessageMany: "Hello from JavaScript — clicked {count} times."
};

let strings = fallbackStrings;
let clicks = 0;
const button = document.querySelector("#hello-button");
const message = document.querySelector("#message");

function format(template, values) {
  return template.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ""));
}

function updateClickMessage() {
  const key = clicks === 1 ? "clickMessageOne" : "clickMessageMany";
  message.textContent = format(strings[key] || fallbackStrings[key], { count: clicks });
}

button.addEventListener("click", () => {
  clicks += 1;
  updateClickMessage();
});

async function applyLocalization() {
  try {
    const response = await fetch(`/locales/${locale}.json`, { cache: "no-store" });
    if (!response.ok) {
      throw new Error(`Locale resource returned HTTP ${response.status}`);
    }

    strings = { ...fallbackStrings, ...(await response.json()) };
    document.documentElement.lang = locale;
    document.title = strings.pageTitle || fallbackStrings.pageTitle;

    for (const element of document.querySelectorAll("[data-i18n]")) {
      const key = element.dataset.i18n;
      if (typeof strings[key] === "string") {
        element.textContent = strings[key];
      }
    }

    if (clicks > 0) {
      updateClickMessage();
    }
  } catch (error) {
    console.error("Unable to load website translations:", error);
  }
}

applyLocalization();
