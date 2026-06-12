import type { AppConfig } from "../config.js";

/** 用户明确要设计 / Pencil / MCP 类任务时才预加载 MCP */
const MCP_PROMPT_RE =
  /\b(mcp|pencil)\b|\.pen\b|原型|线框|wireframe|mockup|设计图|画板|batch_design|get_editor_state|open_document|export_nodes/i;

/** 纯寒暄、自检类短句不启用 MCP */
const MCP_SKIP_RE =
  /^(你好|您好|hello|hi|hey|在吗|在不在|测试|ok|okay|thanks|谢谢|多谢)[\s!！?？。]*$/i;

/** 纯寒暄：不必调用 Cursor API */
export function isTrivialGreeting(prompt: string): boolean {
  return MCP_SKIP_RE.test(prompt.trim());
}

/**
 * 是否为本条 agent 调用加上 --approve-mcps。
 * - 默认按提示词推断（避免每条消息都拉起 Pencil 等 MCP）
 * - .env 设 CURSOR_AGENT_APPROVE_MCPS=true 则始终启用（旧行为）
 */
export function resolveApproveMcps(config: AppConfig, prompt: string): boolean {
  if (config.CURSOR_AGENT_APPROVE_MCPS) {
    return true;
  }
  const trimmed = prompt.trim();
  if (!trimmed || MCP_SKIP_RE.test(trimmed)) {
    return false;
  }
  return MCP_PROMPT_RE.test(trimmed);
}
