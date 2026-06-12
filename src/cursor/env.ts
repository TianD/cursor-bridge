import type { AppConfig } from "../config.js";

/** agent -p 无头模式需要 CURSOR_API_KEY，不能仅靠 agent login */
export function buildAgentEnv(config: AppConfig): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (config.CURSOR_API_KEY) {
    env.CURSOR_API_KEY = config.CURSOR_API_KEY;
  }
  return env;
}

export function agentExtraArgs(config: AppConfig): string[] {
  if (config.CURSOR_API_KEY) {
    return ["--api-key", config.CURSOR_API_KEY];
  }
  return [];
}

/** agent -p 无头模式常用参数：信任工作区、放行 shell、关闭沙箱 */
export function agentHeadlessFlags(config: AppConfig): string[] {
  const flags = ["--trust"];
  if (config.CURSOR_AGENT_FORCE) {
    flags.push("--force");
  }
  if (config.CURSOR_AGENT_SANDBOX_DISABLED) {
    flags.push("--sandbox", "disabled");
  }
  return flags;
}

export function hasAgentAuth(config: AppConfig): boolean {
  return Boolean(config.CURSOR_API_KEY?.trim());
}
