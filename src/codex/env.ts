import { spawnSync } from "node:child_process";
import type { AppConfig } from "../config.js";

export type CodexAuthMethod = "chatgpt" | "api_key" | "access_token" | "other";

export interface CodexAuthInfo {
  ok: boolean;
  method?: CodexAuthMethod;
  /** 人类可读说明，用于日志或钉钉提示 */
  message: string;
}

export function buildCodexEnv(config: AppConfig): NodeJS.ProcessEnv {
  const env = { ...process.env };
  // 可选：CI/CD 等场景用 API Key；ChatGPT 套餐用户无需配置，走 codex login 缓存
  if (config.OPENAI_API_KEY?.trim()) {
    env.OPENAI_API_KEY = config.OPENAI_API_KEY.trim();
  }
  return env;
}

export function codexSandboxArg(config: AppConfig): string {
  return config.CODEX_SANDBOX;
}

function parseLoginStatusMessage(msg: string): CodexAuthMethod {
  if (/chatgpt/i.test(msg)) return "chatgpt";
  if (/api key/i.test(msg)) return "api_key";
  if (/access token|agent identity|personal access token/i.test(msg)) {
    return "access_token";
  }
  return "other";
}

/** 检测本机 Codex 是否已登录（ChatGPT 套餐 / API Key 等） */
export function getCodexAuthInfo(config: AppConfig): CodexAuthInfo {
  const result = spawnSync(config.CODEX_BIN, ["login", "status"], {
    encoding: "utf8",
    timeout: 15_000,
    env: buildCodexEnv(config),
  });

  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();

  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
    return {
      ok: false,
      message: `未找到 ${config.CODEX_BIN}，请先安装 Codex CLI（npm i -g @openai/codex）`,
    };
  }

  if (result.status === 0) {
    const method = parseLoginStatusMessage(output);
    return {
      ok: true,
      method,
      message: output || "已登录",
    };
  }

  if (config.OPENAI_API_KEY?.trim()) {
    return {
      ok: true,
      method: "api_key",
      message: "使用 .env 中的 OPENAI_API_KEY（未检测到 codex login 缓存）",
    };
  }

  const notLoggedIn = output || "Not logged in";
  return {
    ok: false,
    message: notLoggedIn,
  };
}

export function hasCodexAuth(config: AppConfig): boolean {
  return getCodexAuthInfo(config).ok;
}

export function codexAuthSetupHint(): string {
  return [
    "请在运行桥接的本机执行：",
    "  codex login              # ChatGPT 套餐（推荐）",
    "  codex login --device-auth # 无图形界面时用设备码",
    "可选：.env 配置 OPENAI_API_KEY（API 按量计费，非套餐）",
  ].join("\n");
}

export function codexAuthLabel(info: CodexAuthInfo): string {
  if (!info.ok) return "未登录";
  switch (info.method) {
    case "chatgpt":
      return "ChatGPT 套餐（codex login）";
    case "api_key":
      return "OpenAI API Key";
    case "access_token":
      return "Access Token";
    default:
      return info.message || "已登录";
  }
}
