import type { AgentBackend } from "../agent/types.js";
import { parseAgentBackend } from "../agent/types.js";

/** 执行中也可立即响应、不排队等待 Agent 的指令 */
const PRIORITY_COMMANDS = new Set([
  "/help",
  "/h",
  "/status",
  "/cancel",
  "/stop",
  "/new",
  "/file",
  "/send",
  "/plan",
  "/run",
  "/runlog",
  "/confirm",
]);

const AGENT_RUN_COMMANDS = new Set(["/cursor", "/codex"]);

export function isPriorityCommand(text: string): boolean {
  const cmd = text.trim().split(/\s+/)[0]?.toLowerCase();
  return cmd !== undefined && PRIORITY_COMMANDS.has(cmd);
}

export function isAgentRunCommand(text: string): boolean {
  const cmd = text.trim().split(/\s+/)[0]?.toLowerCase();
  return cmd !== undefined && AGENT_RUN_COMMANDS.has(cmd);
}

/** `/cursor 任务` 或 `/codex 任务` */
export function parseAgentRunCommand(
  text: string,
): { backend: AgentBackend; task: string } | null {
  const trimmed = text.trim();
  const space = trimmed.indexOf(" ");
  const cmd = (space === -1 ? trimmed : trimmed.slice(0, space)).toLowerCase();
  const backend = parseAgentBackend(cmd.slice(1));
  if (!backend) return null;
  const task = space === -1 ? "" : trimmed.slice(space + 1).trim();
  return { backend, task };
}
