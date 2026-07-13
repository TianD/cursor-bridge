import type { AppConfig } from "../config.js";
import type { AgentBackend } from "../agent/types.js";
import { backendLabel } from "../agent/types.js";
import type { AgentBridgeDirective, OrchestrationStepResult } from "./types.js";

export type OrchestrationStopReason =
  | "done"
  | "no_delegate"
  | "max_handoffs"
  | "max_runs"
  | "task_timeout"
  | "ping_pong"
  | "duplicate_delegate"
  | "cancelled"
  | "agent_error";

export interface DelegateGuardResult {
  allow: boolean;
  reason?: OrchestrationStopReason;
  message?: string;
}

function normalizeDelegateTask(task: string): string {
  return task.replace(/\s+/g, " ").trim().toLowerCase();
}

export function countHandoffs(steps: OrchestrationStepResult[]): number {
  return steps.filter((s) => s.directive?.action === "delegate").length;
}

export function isPingPongDelegate(
  steps: OrchestrationStepResult[],
  next: AgentBackend,
): boolean {
  if (steps.length < 2) return false;
  const prev = steps[steps.length - 1];
  const prevPrev = steps[steps.length - 2];
  if (prev.directive?.action !== "delegate") return false;
  return next === prevPrev.backend;
}

export function evaluateDelegateGuard(
  config: AppConfig,
  steps: OrchestrationStepResult[],
  directive: AgentBridgeDirective,
  seenDelegateTasks: Set<string>,
  taskStartedAt: number,
): DelegateGuardResult {
  if (!directive.next || !directive.task?.trim()) {
    return {
      allow: false,
      reason: "no_delegate",
      message: "delegate 缺少 next 或 task",
    };
  }

  const handoffs = countHandoffs(steps);
  if (handoffs > config.AGENT_ORCHESTRATION_MAX_HANDOFFS) {
    return {
      allow: false,
      reason: "max_handoffs",
      message: `已达交接上限（${config.AGENT_ORCHESTRATION_MAX_HANDOFFS} 次）`,
    };
  }

  const taskMaxMs = config.AGENT_ORCHESTRATION_TASK_MAX_MS;
  if (taskMaxMs > 0 && Date.now() - taskStartedAt >= taskMaxMs) {
    return {
      allow: false,
      reason: "task_timeout",
      message: `本轮编排总时长已达上限（${Math.round(taskMaxMs / 60_000)} 分钟）`,
    };
  }

  if (isPingPongDelegate(steps, directive.next)) {
    return {
      allow: false,
      reason: "ping_pong",
      message: `禁止交回 ${backendLabel(directive.next)}（检测到踢皮球）`,
    };
  }

  const taskKey = normalizeDelegateTask(directive.task);
  if (taskKey && seenDelegateTasks.has(taskKey)) {
    return {
      allow: false,
      reason: "duplicate_delegate",
      message: "检测到重复交接任务",
    };
  }

  return { allow: true };
}

export function stopReasonFootnote(
  reason: OrchestrationStopReason,
  detail?: string,
): string {
  const base: Record<OrchestrationStopReason, string> = {
    done: "",
    no_delegate: "",
    cancelled: "",
    agent_error: "",
    max_handoffs:
      "（已达本轮交接上限；可调大 AGENT_ORCHESTRATION_MAX_HANDOFFS）",
    max_runs: "（已达单任务调用次数安全上限）",
    task_timeout: "（本轮编排总时长已达上限）",
    ping_pong: "（桥接拦截 Codex↔Cursor 来回交接）",
    duplicate_delegate: "（桥接拦截重复 delegate）",
  };
  const foot = base[reason];
  if (!foot) return "";
  return detail ? `\n\n${foot}\n*${detail}*` : `\n\n${foot}`;
}
