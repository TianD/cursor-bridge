import type { ChildProcess } from "node:child_process";
import type { AppConfig } from "../config.js";
import {
  createAgentChat as createCursorChat,
  runCursorAgent,
} from "../cursor/agent-runner.js";
import { runCodexAgent } from "../codex/codex-runner.js";
import { hasCodexAuth } from "../codex/env.js";
import { hasAgentAuth as hasCursorAuth } from "../cursor/env.js";
import type {
  AgentBackend,
  AgentRunOptions,
  AgentRunResult,
} from "./types.js";

export type { AgentBackend, AgentRunOptions, AgentRunResult };
export { killProcess } from "./process.js";
export { backendLabel, DEFAULT_AGENT_BACKEND, parseAgentBackend } from "./types.js";
export type { AgentTaskActivity } from "../cursor/stream-events.js";

export function hasBackendAuth(
  config: AppConfig,
  backend: AgentBackend,
): boolean {
  return backend === "codex" ? hasCodexAuth(config) : hasCursorAuth(config);
}

/** Cursor 需预创建 chatId；Codex 在首次 exec 时自动产生 thread_id */
export async function createAgentChat(
  config: AppConfig,
  backend: AgentBackend,
  workspace: string,
  onProcess?: (proc: ChildProcess) => void,
): Promise<string | undefined> {
  if (backend === "codex") {
    return undefined;
  }
  return createCursorChat(config, workspace, onProcess);
}

export async function runAgent(
  config: AppConfig,
  backend: AgentBackend,
  options: AgentRunOptions,
): Promise<AgentRunResult> {
  if (backend === "codex") {
    return runCodexAgent(config, options);
  }
  return runCursorAgent(config, options);
}
