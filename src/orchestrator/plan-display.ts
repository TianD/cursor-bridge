import type { AgentBackend } from "../agent/types.js";
import { backendLabel } from "../agent/types.js";
import type { PlanSections } from "../workspace/agent-docs.js";
import { extractPlanSections } from "../workspace/agent-docs.js";
import { stripAgentBridgeBlock } from "./parser.js";
import type { AgentBridgeDirective, OrchestrationStepResult } from "./types.js";
import { stripTransientCodexLines } from "../codex/transient.js";

export function formatTaskPlanBrief(
  run: string | null,
  planGoal: string | null,
  userTask: string,
  maxChars: number,
): string {
  const { checklist, userTask: runTask } = extractPlanSections(run);
  const parts: string[] = [
    `**本轮任务**`,
    userTask.length > 300 ? `${userTask.slice(0, 300)}…` : userTask,
  ];

  if (planGoal?.trim()) {
    parts.push(``, `**长期目标**（PLAN.md）`, planGoal.trim());
  }

  if (checklist.length > 0) {
    parts.push(``, `**本轮清单**（RUN.md）`, ...checklist);
  } else if (runTask) {
    parts.push(``, `**RUN.md 用户任务**`, runTask);
  }

  const body = parts.join("\n");
  if (body.length <= maxChars) return body;
  return `${body.slice(0, maxChars - 20)}\n\n…（完整见 \`docs/agent/RUN.md\`）`;
}

function normalizeStepText(text: string): string {
  return stripTransientCodexLines(stripAgentBridgeBlock(text)).trim();
}

export function summarizeStepOutput(
  step: OrchestrationStepResult,
  maxChars: number,
): string {
  const d = step.directive;
  const body = normalizeStepText(step.text);

  if (d?.action === "done" && d.summary?.trim()) {
    return d.summary.trim().slice(0, maxChars);
  }

  if (d?.action === "delegate") {
    const excerpt = body.slice(0, Math.max(120, maxChars - 200));
    const next = d.next ? backendLabel(d.next) : "下一 Agent";
    const task = d.task?.trim() ?? "";
    let tail = `\n\n▶ **交给 ${next}**：${task.slice(0, 280)}`;
    const combined = excerpt + tail;
    return combined.length > maxChars
      ? combined.slice(0, maxChars - 1) + "…"
      : combined;
  }

  if (body) {
    return body.length > maxChars ? `${body.slice(0, maxChars - 1)}…` : body;
  }

  return "（本步无文本摘要）";
}

function formatChecklistDelta(updatePlan?: string): string | null {
  if (!updatePlan?.trim()) return null;
  const lines = updatePlan
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^-\s*\[[ xX]\]/.test(l));
  if (lines.length === 0) return null;
  return ["**本轮进展**", ...lines].join("\n");
}

function stepStatusLabel(directive?: AgentBridgeDirective | null): string {
  if (!directive) return "完成";
  if (directive.action === "done") return "完成 ✓";
  if (directive.action === "delegate") return "已交接 →";
  return "完成";
}

export function formatStepCompleteBrief(
  step: OrchestrationStepResult,
  run: string | null,
  summaryMaxChars: number,
): string {
  const { checklist } = extractPlanSections(run);
  const status = stepStatusLabel(step.directive);
  const parts: string[] = [
    `**步骤 ${step.step}** · ${backendLabel(step.backend)}（${step.role}）· ${status}`,
    ``,
    summarizeStepOutput(step, summaryMaxChars),
  ];

  const planDelta = formatChecklistDelta(step.directive?.update_plan);
  if (planDelta) parts.push(``, planDelta);

  if (checklist.length > 0) {
    parts.push(``, `**本轮任务清单**`, ...checklist);
  }

  return parts.join("\n");
}

export function formatStepsProgress(
  steps: OrchestrationStepResult[],
): string {
  if (steps.length === 0) return "";
  const lines = steps.map((s) => {
    const icon =
      s.directive?.action === "delegate"
        ? "→"
        : s.exitCode === 0 || s.exitCode === null
          ? "✓"
          : "✗";
    return `${icon} ${s.step}. ${backendLabel(s.backend)}（${s.role}）`;
  });
  return ["**执行进度**", ...lines].join("\n");
}
