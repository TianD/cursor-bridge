import type { AppConfig } from "../config.js";
import type { AgentBackend } from "../agent/types.js";
import { backendLabel } from "../agent/types.js";
import { resolveApproveMcps } from "../cursor/mcp-policy.js";
import {
  CODEX_STREAM_DISCONNECT_FOOTNOTE,
  isRecoverableCodexStreamFailure,
  stripTransientCodexLines,
} from "../codex/transient.js";
import {
  AGENT_STALL_FOOTNOTE,
  isRecoverableAgentStall,
} from "../agent/stall.js";
import {
  parseAgentBridgeDirective,
  stripAgentBridgeBlock,
} from "./parser.js";
import {
  evaluateDelegateGuard,
  stopReasonFootnote,
} from "./guards.js";
import {
  coordinatorPrompt,
  directPrompt,
  executorPrompt,
  formatPriorSteps,
  qualityRetryPrompt,
} from "./prompts.js";
import {
  pickUserFacingDoneText,
  qualityGateFootnote,
  validateDoneQuality,
} from "./quality-gate.js";
import type {
  DualOrchestrationCallbacks,
  OrchestrationResult,
  OrchestrationStepResult,
} from "./types.js";

function pickLeadBackend(userTask: string, config: AppConfig): AgentBackend {
  if (resolveApproveMcps(config, userTask)) return "cursor";
  return "codex";
}

export function shouldUseDirectStep(
  userTask: string,
  config: AppConfig,
): boolean {
  if (config.AGENT_ORCHESTRATION_MAX_HANDOFFS <= 0) return true;
  if (resolveApproveMcps(config, userTask)) return false;
  const t = userTask.trim();
  if (t.length <= 120) return true;
  if (/^(什么是|怎么|如何|请问|help|status|查看|解释)/i.test(t)) return true;
  return false;
}

function normalizeStepText(text: string): string {
  return stripTransientCodexLines(stripAgentBridgeBlock(text));
}

function normalizeDelegateTask(task: string): string {
  return task.replace(/\s+/g, " ").trim().toLowerCase();
}

function buildFinalText(
  steps: OrchestrationStepResult[],
  streamDisconnectRecovered: boolean,
  stallRecovered: boolean,
  extraFootnote?: string,
): string {
  const last = steps[steps.length - 1];
  if (!last) return "(无输出)";

  const directive = last.directive;
  const cleaned = normalizeStepText(last.text);

  if (directive?.action === "done") {
    return appendFootnotes(
      pickUserFacingDoneText(directive.summary, cleaned || last.text),
      streamDisconnectRecovered,
      stallRecovered,
      extraFootnote,
    );
  }

  if (cleaned) {
    return appendFootnotes(
      cleaned,
      streamDisconnectRecovered,
      stallRecovered,
      extraFootnote,
    );
  }

  if (steps.length === 1) {
    return appendFootnotes(
      last.text || "(无输出)",
      streamDisconnectRecovered,
      stallRecovered,
      extraFootnote,
    );
  }

  const lines = steps.map(
    (s) =>
      `**${backendLabel(s.backend)}**（${s.role}）\n${normalizeStepText(s.text).slice(0, 1500)}`,
  );
  return appendFootnotes(
    lines.join("\n\n---\n\n"),
    streamDisconnectRecovered,
    stallRecovered,
    extraFootnote,
  );
}

function appendFootnotes(
  text: string,
  streamDisconnectRecovered: boolean,
  stallRecovered: boolean,
  extraFootnote?: string,
): string {
  let out = text;
  if (streamDisconnectRecovered && !out.includes("云端流在收尾时短暂断开")) {
    out += CODEX_STREAM_DISCONNECT_FOOTNOTE;
  }
  if (stallRecovered && !out.includes("长时间无有效输出被桥接终止")) {
    out += AGENT_STALL_FOOTNOTE;
  }
  if (extraFootnote && !out.includes(extraFootnote.trim())) {
    out += extraFootnote;
  }
  return out;
}

function finalizeSuccess(
  steps: OrchestrationStepResult[],
  streamDisconnectRecovered: boolean,
  stallRecovered: boolean,
  extraFootnote?: string,
): OrchestrationResult {
  return {
    steps,
    finalText: buildFinalText(
      steps,
      streamDisconnectRecovered,
      stallRecovered,
      extraFootnote,
    ),
    success: true,
  };
}

export async function runDualOrchestration(
  config: AppConfig,
  userTask: string,
  workspace: string,
  callbacks: DualOrchestrationCallbacks,
  options?: {
    getChatId?: (backend: AgentBackend) => string | undefined;
    setChatId?: (backend: AgentBackend, id: string | undefined) => Promise<void>;
  },
): Promise<OrchestrationResult> {
  const steps: OrchestrationStepResult[] = [];
  const seenDelegateTasks = new Set<string>();
  const taskStartedAt = Date.now();
  const lead = pickLeadBackend(userTask, config);
  const directFirst = shouldUseDirectStep(userTask, config);
  let pendingBackend: AgentBackend = lead;
  let pendingTask = userTask;
  let pendingReason: string | undefined;
  let isCoordinatorStep = !directFirst;
  let streamDisconnectRecovered = false;
  let stallRecovered = false;
  let step = 0;
  const qualityRetriedSteps = new Set<number>();

  while (true) {
    step += 1;

    if (step > config.AGENT_ORCHESTRATION_MAX_RUNS) {
      await callbacks.onRunLog?.(
        `[步骤 ${step}] 已达调用次数安全上限（${config.AGENT_ORCHESTRATION_MAX_RUNS}）`,
      );
      return finalizeSuccess(
        steps,
        streamDisconnectRecovered,
        stallRecovered,
        stopReasonFootnote("max_runs"),
      );
    }

    const taskMaxMs = config.AGENT_ORCHESTRATION_TASK_MAX_MS;
    if (taskMaxMs > 0 && Date.now() - taskStartedAt >= taskMaxMs) {
      return finalizeSuccess(
        steps,
        streamDisconnectRecovered,
        stallRecovered,
        stopReasonFootnote("task_timeout"),
      );
    }

    if (callbacks.isCancelled?.()) {
      return { steps, finalText: "任务已取消。", success: false };
    }

    const backend = isCoordinatorStep ? lead : pendingBackend;
    const role =
      directFirst && step === 1 ? "处理" : isCoordinatorStep ? "协调" : "执行";

    const prior = formatPriorSteps(steps, 3000);
    const prompt =
      directFirst && step === 1
        ? directPrompt(lead, userTask, prior)
        : isCoordinatorStep
          ? coordinatorPrompt(lead, userTask, prior)
          : executorPrompt(backend, pendingTask, prior, pendingReason);

    isCoordinatorStep = false;

    await callbacks.onStepStart?.(step, backend, role);
    await callbacks.onRunLog?.(
      `[步骤 ${step}] ${backendLabel(backend)}（${role}）开始`,
    );

    const result = await callbacks.runBackend({
      backend,
      prompt,
      workspace,
      chatId: options?.getChatId?.(backend),
      role,
      stepIndex: step,
      approveMcps:
        backend === "cursor" ? resolveApproveMcps(config, userTask) : false,
    });

    if (result.chatId !== undefined) {
      await options?.setChatId?.(backend, result.chatId);
    }

    let stepText = result.text;
    let stepExitCode = result.exitCode;

    if (result.exitCode !== 0 && result.exitCode !== null) {
      if (
        backend === "codex" &&
        isRecoverableCodexStreamFailure(result.text, result.exitCode)
      ) {
        stepText = stripTransientCodexLines(result.text);
        stepExitCode = 0;
        streamDisconnectRecovered = true;
      } else if (isRecoverableAgentStall(result.text, result.exitCode)) {
        stepText = normalizeStepText(result.text);
        stepExitCode = 0;
        stallRecovered = true;
      } else {
        return {
          steps,
          finalText: stripTransientCodexLines(result.text) || result.text,
          success: false,
        };
      }
    }

    const directive = parseAgentBridgeDirective(stepText);
    const stepResult: OrchestrationStepResult = {
      step,
      backend,
      role,
      text: stepText,
      exitCode: stepExitCode,
      chatId: result.chatId,
      directive,
    };
    steps.push(stepResult);

    await callbacks.onRunLog?.(
      `[步骤 ${step}] ${backendLabel(backend)} 结束 directive=${directive?.action ?? "none"}`,
    );

    if (directive?.update_plan) {
      await callbacks.onPlanUpdate?.(directive.update_plan);
    }

    await callbacks.onStepComplete?.(stepResult);

    if (stepExitCode !== 0 && stepExitCode !== null) {
      return { steps, finalText: stepText, success: false };
    }

    if (directive?.action === "done") {
      if (config.AGENT_QUALITY_GATE) {
        const q = validateDoneQuality(
          directive.summary,
          directive.verification,
        );
        if (!q.pass) {
          if (!qualityRetriedSteps.has(step)) {
            qualityRetriedSteps.add(step);
            await callbacks.onRunLog?.(
              `[步骤 ${step}] 质量门未通过：${q.issues.join("; ")} → 要求补验证重试`,
            );
            pendingBackend = backend;
            pendingTask = qualityRetryPrompt(
              backend,
              q.issues,
              directive.summary ?? stepText,
            );
            pendingReason = "质量门未通过";
            isCoordinatorStep = false;
            continue;
          }
          return finalizeSuccess(
            steps,
            streamDisconnectRecovered,
            stallRecovered,
            qualityGateFootnote(q.issues),
          );
        }
      }
      return finalizeSuccess(steps, streamDisconnectRecovered, stallRecovered);
    }

    if (directive?.action === "delegate" && directive.next && directive.task) {
      const guard = evaluateDelegateGuard(
        config,
        steps,
        directive,
        seenDelegateTasks,
        taskStartedAt,
      );

      if (!guard.allow) {
        await callbacks.onRunLog?.(
          `[步骤 ${step}] 拦截 delegate：${guard.message ?? guard.reason}`,
        );
        return finalizeSuccess(
          steps,
          streamDisconnectRecovered,
          stallRecovered,
          stopReasonFootnote(guard.reason ?? "max_handoffs", guard.message),
        );
      }

      seenDelegateTasks.add(normalizeDelegateTask(directive.task));
      pendingBackend = directive.next;
      pendingTask = directive.task;
      pendingReason = directive.reason;
      continue;
    }

    return finalizeSuccess(steps, streamDisconnectRecovered, stallRecovered);
  }
}
