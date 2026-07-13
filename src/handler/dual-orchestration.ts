import type { AppConfig } from "../config.js";
import type { AgentBackend } from "../agent/types.js";
import { backendLabel, createAgentChat, hasBackendAuth, runAgent } from "../agent/index.js";
import { killProcess } from "../agent/process.js";
import { AGENT_STALL_EXIT_CODE } from "../agent/stall.js";
import {
  isRetryableAgentRun,
  isStaleCodexThreadError,
} from "../cursor/agent-errors.js";
import { resolveApproveMcps } from "../cursor/mcp-policy.js";
import { runDualOrchestration } from "../orchestrator/dual-runner.js";
import type { RunBackendParams, RunBackendResult } from "../orchestrator/types.js";
import { takeoverPrompt } from "../orchestrator/prompts.js";
import {
  appendRunLog,
  buildSharedContextPrefix,
  ensureAgentDocs,
  extractPlanSections,
  initRunForTask,
  mergeRunPlanUpdate,
  readPlan,
  readRun,
} from "../workspace/agent-docs.js";
import {
  formatStepCompleteBrief,
  formatStepsProgress,
  formatTaskPlanBrief,
} from "../orchestrator/plan-display.js";
import type { OrchestrationStepResult } from "../orchestrator/types.js";

export interface DualTaskDeps {
  config: AppConfig;
  workspace: string;
  prompt: string;
  /** 计划已在确认阶段推送过，跳过重复 onTaskPlan */
  skipInitialPlan?: boolean;
  getChatId(backend: AgentBackend): string | undefined;
  setChatId(backend: AgentBackend, id: string | undefined): Promise<void>;
  onProcess(proc: import("node:child_process").ChildProcess): void;
  onActivity(activity: import("../cursor/stream-events.js").AgentTaskActivity): void;
  onPartial?(
    accumulated: string,
    backend: AgentBackend,
  ): void | Promise<void>;
  onCodexItemCompleted?(markdown: string): void | Promise<void>;
  onStepNotify(step: number, backend: AgentBackend, role: string): Promise<void>;
  onTaskPlan?(brief: string): Promise<void>;
  onStepResult?(brief: string, progress: string): Promise<void>;
  onStallTakeover?(info: {
    step: number;
    stalledBackend: AgentBackend;
    takeoverBackend: AgentBackend;
  }): void | Promise<void>;
  getActivityIdleMs?(): number;
  isCancelled(): boolean;
}

export interface DualTaskOutcome {
  finalText: string;
  success: boolean;
  stepCount: number;
}

function otherBackend(b: AgentBackend): AgentBackend {
  return b === "cursor" ? "codex" : "cursor";
}

function summarizePrompt(prompt: string, max = 200): string {
  const s = prompt.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export async function executeDualOrchestration(
  deps: DualTaskDeps,
): Promise<DualTaskOutcome> {
  await ensureAgentDocs(deps.workspace);
  await initRunForTask(deps.workspace, deps.prompt);
  await appendRunLog(
    deps.workspace,
    `用户任务开始：${deps.prompt.slice(0, 120)}`,
  );

  const planGoal = extractPlanSections(await readPlan(deps.workspace)).goal;
  const initialRun = await readRun(deps.workspace);
  const planBrief = formatTaskPlanBrief(
    initialRun,
    planGoal || null,
    deps.prompt,
    deps.config.MAX_REPLY_CHARS - 200,
  );
  if (!deps.skipInitialPlan) {
    await deps.onTaskPlan?.(planBrief);
  }

  const completedSteps: OrchestrationStepResult[] = [];
  /** 本步是否已尝试过接管（避免无限接管循环） */
  const takeoverTriedForStep = new Set<number>();

  const result = await runDualOrchestration(
    deps.config,
    deps.prompt,
    deps.workspace,
    {
      isCancelled: deps.isCancelled,
      onStepStart: async (step, backend, role) => {
        await deps.onStepNotify(step, backend, role);
      },
      onStepComplete: async (stepResult) => {
        completedSteps.push(stepResult);
        const run = (await readRun(deps.workspace)) ?? initialRun;
        const brief = formatStepCompleteBrief(
          stepResult,
          run,
          Math.min(1200, deps.config.MAX_REPLY_CHARS - 400),
        );
        const progress = formatStepsProgress(completedSteps);
        await deps.onStepResult?.(brief, progress);
      },
      onRunLog: async (line) => {
        await appendRunLog(deps.workspace, line);
      },
      onPlanUpdate: async (md) => {
        await mergeRunPlanUpdate(deps.workspace, md);
      },
      runBackend: async (params: RunBackendParams): Promise<RunBackendResult> => {
        const stepStartAt = Date.now();
        await appendRunLog(
          deps.workspace,
          `[步骤 ${params.stepIndex}] ${backendLabel(params.backend)}（${params.role}）调用 prompt="${summarizePrompt(params.prompt)}"`,
        );

        if (!deps.getChatId(params.backend) && params.backend === "cursor") {
          const chatId = await createAgentChat(
            deps.config,
            params.backend,
            params.workspace,
            deps.onProcess,
          );
          if (chatId) await deps.setChatId(params.backend, chatId);
        }

        const prefix = await buildSharedContextPrefix(
          params.workspace,
          deps.config.AGENT_SHARED_CONTEXT_MAX_CHARS,
        );
        const fullPrompt = prefix ? `${prefix}${params.prompt}` : params.prompt;

        let stepProc: import("node:child_process").ChildProcess | undefined;
        const stallKillMs = deps.config.AGENT_TIMEOUT_MS;
        const watchTick = Math.min(
          30_000,
          Math.max(10_000, Math.floor(stallKillMs / 6)),
        );
        let watchTimer: ReturnType<typeof setInterval> | undefined;
        let stallKilled = false;

        const runOnce = async (): Promise<RunBackendResult> => {
          stepProc = undefined;
          const agentResult = await runAgent(deps.config, params.backend, {
            prompt: fullPrompt,
            workspace: params.workspace,
            chatId: deps.getChatId(params.backend),
            approveMcps: params.approveMcps,
            onProcess: (proc) => {
              stepProc = proc;
              deps.onProcess(proc);
            },
            onActivity: deps.onActivity,
            onPartial: deps.onPartial
              ? (text) => deps.onPartial!(text, params.backend)
              : undefined,
            onCodexItemCompleted:
              params.backend === "codex" && deps.onCodexItemCompleted
                ? deps.onCodexItemCompleted
                : undefined,
          });

          if (agentResult.chatId !== undefined) {
            await deps.setChatId(params.backend, agentResult.chatId);
          }

          return {
            text: agentResult.text,
            exitCode: agentResult.exitCode,
            chatId: agentResult.chatId,
          };
        };

        const hadResumeId = Boolean(deps.getChatId(params.backend));

        if (stallKillMs > 0 && deps.getActivityIdleMs) {
          watchTimer = setInterval(() => {
            if (deps.isCancelled()) return;
            const idle = deps.getActivityIdleMs!();
            if (idle >= stallKillMs && stepProc) {
              stallKilled = true;
              void appendRunLog(
                deps.workspace,
                `[步骤 ${params.stepIndex}] 看门狗：${Math.round(idle / 1000)}s 无有效输出，终止 ${backendLabel(params.backend)}`,
              );
              killProcess(stepProc);
            }
          }, watchTick);
          watchTimer.unref?.();
        }

        let runResult: RunBackendResult;
        try {
          runResult = await runOnce();
        } finally {
          if (watchTimer) clearInterval(watchTimer);
        }

        const logEnd = (r: RunBackendResult, tag: string) => {
          const dur = Math.round((Date.now() - stepStartAt) / 1000);
          void appendRunLog(
            deps.workspace,
            `[步骤 ${params.stepIndex}] ${backendLabel(params.backend)} ${tag} exit=${r.exitCode ?? "null"} 耗时=${dur}s chatId=${r.chatId ?? "-"}`,
          );
        };

        if (
          isRetryableAgentRun(runResult.text, runResult.exitCode, {
            backend: params.backend,
            hadResumeId,
          })
        ) {
          if (params.backend === "codex" && isStaleCodexThreadError(runResult.text)) {
            await deps.setChatId(params.backend, undefined);
          }
          if (params.backend === "cursor") {
            const newChatId = await createAgentChat(
              deps.config,
              params.backend,
              params.workspace,
              deps.onProcess,
            );
            if (newChatId) await deps.setChatId(params.backend, newChatId);
          }
          logEnd(runResult, "重试前");
          runResult = await runOnce();
        }

        // 超时升级：看门狗 kill 且未在本步接管过 → 切到另一 Agent 接管一次
        if (
          deps.config.AGENT_STALL_TAKEOVER &&
          stallKilled &&
          runResult.exitCode === AGENT_STALL_EXIT_CODE &&
          !takeoverTriedForStep.has(params.stepIndex) &&
          !deps.isCancelled()
        ) {
          const takeoverBackend = otherBackend(params.backend);
          if (deps.config && hasBackendAuth(deps.config, takeoverBackend)) {
            takeoverTriedForStep.add(params.stepIndex);
            logEnd(runResult, `stall→接管${backendLabel(takeoverBackend)}`);
            await deps.onStallTakeover?.({
              step: params.stepIndex,
              stalledBackend: params.backend,
              takeoverBackend,
            });

            const takeoverRun = await runTakeover(
              deps,
              takeoverBackend,
              params.workspace,
              params.stepIndex,
              params.prompt,
              completedSteps,
              runResult.text,
            );
            if (takeoverRun.chatId !== undefined) {
              await deps.setChatId(takeoverBackend, takeoverRun.chatId);
            }
            const dur = Math.round((Date.now() - stepStartAt) / 1000);
            await appendRunLog(
              deps.workspace,
              `[步骤 ${params.stepIndex}] ${backendLabel(takeoverBackend)} 接管完成 exit=${takeoverRun.exitCode ?? "null"} 累计耗时=${dur}s`,
            );
            return takeoverRun;
          }
        }

        logEnd(runResult, "结束");
        return runResult;
      },
    },
    {
      getChatId: deps.getChatId,
      setChatId: deps.setChatId,
    },
  );

  await appendRunLog(
    deps.workspace,
    `任务结束 success=${result.success} steps=${result.steps.length}`,
  );

  const stepSummary =
    result.steps.length > 0
      ? `\n\n---\n${formatStepsProgress(result.steps)}`
      : "";

  return {
    finalText: result.finalText + stepSummary,
    success: result.success,
    stepCount: result.steps.length,
  };
}

async function runTakeover(
  deps: DualTaskDeps,
  takeoverBackend: AgentBackend,
  workspace: string,
  stepIndex: number,
  originalPrompt: string,
  priorSteps: OrchestrationStepResult[],
  stallText: string,
): Promise<RunBackendResult> {
  if (!deps.getChatId(takeoverBackend) && takeoverBackend === "cursor") {
    const chatId = await createAgentChat(
      deps.config,
      takeoverBackend,
      workspace,
      deps.onProcess,
    );
    if (chatId) await deps.setChatId(takeoverBackend, chatId);
  }

  const priorSummary = priorSteps
    .map(
      (s) =>
        `### ${backendLabel(s.backend)}（${s.role}）\n${s.text.slice(0, 600)}`,
    )
    .join("\n\n");

  const prompt = takeoverPrompt(
    takeoverBackend,
    otherBackend(takeoverBackend),
    originalPrompt,
    priorSummary,
    stallText,
  );

  const prefix = await buildSharedContextPrefix(
    workspace,
    deps.config.AGENT_SHARED_CONTEXT_MAX_CHARS,
  );
  const fullPrompt = prefix ? `${prefix}${prompt}` : prompt;

  const agentResult = await runAgent(deps.config, takeoverBackend, {
    prompt: fullPrompt,
    workspace,
    chatId: deps.getChatId(takeoverBackend),
    approveMcps:
      takeoverBackend === "cursor"
        ? resolveApproveMcps(deps.config, originalPrompt)
        : false,
    onProcess: (proc) => deps.onProcess(proc),
    onActivity: deps.onActivity,
    onPartial: deps.onPartial
      ? (text) => deps.onPartial!(text, takeoverBackend)
      : undefined,
    onCodexItemCompleted:
      takeoverBackend === "codex" && deps.onCodexItemCompleted
        ? deps.onCodexItemCompleted
        : undefined,
  });

  return {
    text: agentResult.text,
    exitCode: agentResult.exitCode,
    chatId: agentResult.chatId,
  };
}
