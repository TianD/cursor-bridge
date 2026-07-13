import type { AppConfig } from "../config.js";
import type { AgentBackend } from "../agent/types.js";
import { stripTransientCodexLines } from "../codex/transient.js";
import {
  formatActivityForUser,
  type AgentTaskActivity,
} from "../cursor/stream-events.js";
import { sendMarkdown, sendText } from "../dingtalk/reply.js";
import { formatDuration } from "../util/duration.js";

export interface TaskProgressOptions {
  config: AppConfig;
  sessionWebhook: string;
  startedAt: number;
  getWorkspace: () => string;
  isBusy: () => boolean;
  getActivity: () => AgentTaskActivity | undefined;
  setActivity: (activity: AgentTaskActivity) => void;
  /** 滑动超时说明，用于心跳文案 */
  timeoutDesc: string;
  /** dual 模式：步骤前缀，如「步骤 2/4 · Cursor（执行）」 */
  getStepPrefix?: () => string;
  onStallReset?: () => void;
  getLastStallWarnAt: () => number;
  setLastStallWarnAt: (at: number) => void;
}

export class TaskProgressMonitor {
  private lastProgressAt: number;
  private lastSentProgress = "";
  private lastActivitySummary = "";
  private lastCodexItemBrief = "";
  private lastCodexItemNotifyAt = 0;
  private heartbeatTimer?: ReturnType<typeof setInterval>;
  private stallWatchTimer?: ReturnType<typeof setInterval>;

  constructor(private readonly opts: TaskProgressOptions) {
    this.lastProgressAt = opts.startedAt;
    this.startTimers();
  }

  private formatStepLine(): string {
    const activity = this.opts.getActivity();
    if (!activity) return "当前步骤：等待 Agent 输出…";
    const idleMs = Date.now() - activity.lastEventAt;
    return `当前步骤：${formatActivityForUser(activity, idleMs)}`;
  }

  private buildHeader(elapsed: string): string {
    const prefix = this.opts.getStepPrefix?.();
    const step = this.formatStepLine();
    const ws = this.opts.getWorkspace();
    return prefix
      ? `**进行中…** · 已运行 ${elapsed}\n${prefix}\n${step}\n\`${ws}\``
      : `**进行中…** · 已运行 ${elapsed}\n${step}\n\`${ws}\``;
  }

  private startTimers(): void {
    const { config } = this.opts;

    if (config.AGENT_HEARTBEAT_INTERVAL_MS > 0) {
      this.heartbeatTimer = setInterval(() => {
        void this.sendHeartbeat();
      }, config.AGENT_HEARTBEAT_INTERVAL_MS);
      this.heartbeatTimer.unref?.();
    }

    if (config.AGENT_STALL_WARN_MS > 0) {
      const tick = Math.min(
        60_000,
        Math.max(15_000, Math.floor(config.AGENT_STALL_WARN_MS / 3)),
      );
      this.stallWatchTimer = setInterval(() => {
        void this.maybeWarnStall();
      }, tick);
      this.stallWatchTimer.unref?.();
    }
  }

  private async sendHeartbeat(): Promise<void> {
    if (!this.opts.isBusy()) return;
    const now = Date.now();
    if (now - this.lastProgressAt < this.opts.config.AGENT_HEARTBEAT_INTERVAL_MS) {
      return;
    }
    const elapsed = formatDuration(now - this.opts.startedAt);
    try {
      await sendText(
        this.opts.sessionWebhook,
        `⏳ 仍在执行（已运行 ${elapsed}，${this.opts.timeoutDesc}）\n${this.formatStepLine()}${this.opts.getStepPrefix?.() ? `\n${this.opts.getStepPrefix!()}` : ""}\n工作区：${this.opts.getWorkspace()}\n发送 /status 或 /cancel`,
        this.opts.config.MAX_REPLY_CHARS,
      );
      this.lastProgressAt = now;
    } catch {
      // ignore
    }
  }

  private async maybeWarnStall(): Promise<void> {
    const warnMs = this.opts.config.AGENT_STALL_WARN_MS;
    if (warnMs <= 0 || !this.opts.isBusy()) return;
    const activity = this.opts.getActivity();
    if (!activity) return;
    const idleMs = Date.now() - activity.lastEventAt;
    if (idleMs < warnMs) {
      this.opts.setLastStallWarnAt(0);
      return;
    }
    const lastWarn = this.opts.getLastStallWarnAt();
    if (Date.now() - lastWarn < warnMs) return;
    this.opts.setLastStallWarnAt(Date.now());
    const prefix = this.opts.getStepPrefix?.();
    try {
      await sendText(
        this.opts.sessionWebhook,
        `⚠️ Agent 可能卡住了（已 ${formatDuration(idleMs)} 无新输出）\n${prefix ? `${prefix}\n` : ""}${this.formatStepLine()}\n工作区：${this.opts.getWorkspace()}\n\n可发 /status 查看详情，或 /cancel 取消后拆成更小步骤重试。`,
        this.opts.config.MAX_REPLY_CHARS,
      );
    } catch {
      // ignore
    }
  }

  handleActivity(activity: AgentTaskActivity): void {
    this.opts.setActivity(activity);
    if (Date.now() - activity.lastEventAt < 5000) {
      this.opts.onStallReset?.();
    }

    const summary = activity.summary.trim();
    if (!summary || summary === this.lastActivitySummary) return;

    const isGeneric =
      summary === "正在生成回复…" ||
      summary === "正在思考…" ||
      summary === "Codex 正在处理…";
    const prevGeneric =
      this.lastActivitySummary === "正在生成回复…" ||
      this.lastActivitySummary === "正在思考…" ||
      this.lastActivitySummary === "Codex 正在处理…";

    this.lastActivitySummary = summary;

    // 工具调用、命令执行等具体步骤立即推送；避免连续「正在思考/生成回复」刷屏
    if (isGeneric && prevGeneric) return;
    if (activity.phase === "tool" || !isGeneric) {
      void this.notifyProgress();
    }
  }

  async handlePartial(
    accumulated: string,
    backend: AgentBackend,
  ): Promise<void> {
    const now = Date.now();
    if (now - this.lastProgressAt < this.opts.config.PROGRESS_UPDATE_INTERVAL_MS) {
      return;
    }
    const preview = stripTransientCodexLines(accumulated).slice(-200).trim();
    const step = this.formatStepLine();

    if (!preview) {
      if (backend !== "codex") return;
      if (step === this.lastSentProgress) return;
      this.lastProgressAt = now;
      this.lastSentProgress = step;
      await this.notifyProgress();
      return;
    }

    if (preview === this.lastSentProgress) return;
    this.lastProgressAt = now;
    this.lastSentProgress = preview;
    await this.notifyProgress(preview);
  }

  private async notifyProgress(preview?: string): Promise<void> {
    const elapsed = formatDuration(Date.now() - this.opts.startedAt);
    const header = this.buildHeader(elapsed);
    try {
      if (preview) {
        await sendMarkdown(
          this.opts.sessionWebhook,
          "处理中",
          `${header}\n\n\`\`\`\n${preview}\n\`\`\``,
          this.opts.config.MAX_REPLY_CHARS,
        );
      } else {
        await sendMarkdown(
          this.opts.sessionWebhook,
          "处理中",
          header,
          this.opts.config.MAX_REPLY_CHARS,
        );
      }
    } catch {
      // ignore
    }
  }

  async handleCodexItemCompleted(markdownBrief: string): Promise<void> {
    const state: CodexItemNotifyState = {
      lastAt: this.lastCodexItemNotifyAt,
      lastBrief: this.lastCodexItemBrief,
    };
    await sendCodexItemNotify(
      this.opts.config,
      this.opts.sessionWebhook,
      this.opts.startedAt,
      this.opts.getWorkspace(),
      this.opts.getStepPrefix?.(),
      state,
      markdownBrief,
      () => {
        this.lastProgressAt = Date.now();
        this.opts.onStallReset?.();
      },
    );
    this.lastCodexItemNotifyAt = state.lastAt;
    this.lastCodexItemBrief = state.lastBrief;
  }

  dispose(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.stallWatchTimer) clearInterval(this.stallWatchTimer);
  }
}

export function buildTimeoutDesc(config: AppConfig): string {
  const timeoutMin = Math.round(config.AGENT_TIMEOUT_MS / 60_000);
  const maxMin =
    config.AGENT_TIMEOUT_MAX_MS > 0
      ? Math.round(config.AGENT_TIMEOUT_MAX_MS / 60_000)
      : 0;
  return config.AGENT_TIMEOUT_SLIDE
    ? `空闲上限约 ${timeoutMin} 分钟（有输出自动续期${maxMin > 0 ? `，总时长不超过 ${maxMin} 分钟` : ""}）`
    : `总时长上限约 ${timeoutMin} 分钟`;
}

export interface CodexItemNotifyState {
  lastAt: number;
  lastBrief: string;
}

export async function sendCodexItemNotify(
  config: AppConfig,
  sessionWebhook: string,
  startedAt: number,
  workspace: string,
  stepPrefix: string | undefined,
  state: CodexItemNotifyState,
  markdownBrief: string,
  onProgress?: () => void,
): Promise<void> {
  const brief = markdownBrief.trim();
  if (!brief) return;

  const minMs = config.CODEX_ITEM_NOTIFY_MIN_MS;
  const now = Date.now();
  const isMessage = brief.includes("Codex 回复片段");

  if (minMs > 0 && !isMessage && now - state.lastAt < minMs) {
    return;
  }
  if (brief === state.lastBrief && !isMessage) {
    return;
  }

  state.lastAt = now;
  state.lastBrief = brief;
  onProgress?.();

  const header = stepPrefix?.trim()
    ? `**Codex** · 已运行 ${formatDuration(now - startedAt)}\n${stepPrefix.trim()}\n\`${workspace}\``
    : `**Codex** · 已运行 ${formatDuration(now - startedAt)}\n\`${workspace}\``;

  try {
    await sendMarkdown(
      sessionWebhook,
      "Codex 进展",
      `${header}\n\n${brief}`,
      config.MAX_REPLY_CHARS,
    );
  } catch {
    // ignore
  }
}
