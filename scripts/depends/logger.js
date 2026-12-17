import chalk from "chalk";

const nativeConsole = globalThis.console;

// 使用映射表定义各级别对应 chalk 着色函数
const colorMapping = {
    log: chalk.green,
    info: chalk.blue,
    warn: chalk.yellow,
    error: chalk.red,
    debug: chalk.magenta,
};

function generateTimeText(instance = new Date()) {
    const hh = instance.getHours().toString().padStart(2, "0");
    const mm = instance.getMinutes().toString().padStart(2, "0");
    const ss = instance.getSeconds().toString().padStart(2, "0");
    const ms = instance.getMilliseconds().toString().padStart(3, "0");
    return `[${hh}:${mm}:${ss}.${ms}]`;
}

// 处理带有 t 前缀的日志逻辑
function handleTimestampLog(method, args) {
    const rawMethod = method.slice(1); // 截取掉开头的 "t"，获取真实 level (如 tinfo -> info)
    const head = generateTimeText();
    const showColor = colorMapping[rawMethod] || chalk.green;
    nativeConsole[rawMethod](showColor(head), ...args);
}

// 定义允许生成 t-前缀的时间戳日志方法白名单
const timestampLevels = new Set(["log", "info", "warn", "error", "debug"]);

const logger = new Proxy(nativeConsole, {
    get(target, prop, receiver) {
        if (typeof target[prop] !== "function" && typeof prop !== "string") {
            return Reflect.get(target, prop, receiver);
        }

        // 1. 检查是否匹配自定义的 t 方法（如 tlog, tinfo, twarn, terror, tdebug）
        // 必须是以 't' 开头，且截取后的后缀属于有效日志级别
        if (
            typeof prop === "string" &&
            prop.startsWith("t") &&
            timestampLevels.has(prop.slice(1))
        ) {
            return function (...args) {
                return handleTimestampLog(prop, args);
            };
        }

        // 2. 原生 console 的其他所有方法（包括 table, time, timeEnd, count, dir, trace 等）
        // 避开拦截，直接透传原生的执行上下文
        const value = target[prop];
        return typeof value === "function" ? value.bind(target) : value;
    },
});

export default logger;