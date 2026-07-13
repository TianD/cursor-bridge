import type { ChildProcess } from "node:child_process";
import type { AgentTaskActivity } from "../cursor/stream-events.js";

export type AgentBackend = "cursor" | "codex";

/** 历史遗留常量 */
export const DEFAULT_AGENT_BACKEND: AgentBackend = "cursor";

export interface AgentRunOptions {
  prompt: string;
  workspace: string;
  chatId?: string;
  /** Cursor：为 true 时附加 --approve-mcps */
  approveMcps?: boolean;
  onPartial?: (accumulated: string) => void;
  onActivity?: (activity: AgentTaskActivity) => void;
  /** Codex：每个 item.completed 的钉钉短报（已格式化 markdown） */
  onCodexItemCompleted?: (markdown: string) => void;
  onProcess?: (proc: ChildProcess) => void;
}

export interface AgentRunResult {
  text: string;
  chatId?: string;
  exitCode: number | null;
}

export function parseAgentBackend(raw: string): AgentBackend | null {
  const v = raw.trim().toLowerCase();
  if (v === "cursor" || v === "codex") return v;
  return null;
}

export function backendLabel(backend: AgentBackend): string {
  return backend === "codex" ? "Codex CLI" : "Cursor Agent";
}
