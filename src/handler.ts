import type { ChildProcess } from "node:child_process";
import type { AppConfig } from "./config.js";
import {
  type AgentTaskActivity,
  backendLabel,
  createAgentChat,
  hasBackendAuth,
  killProcess,
  runAgent,
} from "./agent/index.js";
import type { AgentBackend } from "./agent/types.js";
import { codexAuthSetupHint } from "./codex/env.js";
import {
  stripTransientCodexLines,
  isRecoverableCodexStreamFailure,
  CODEX_STREAM_DISCONNECT_FOOTNOTE,
} from "./codex/transient.js";
import { isRecoverableAgentStall, AGENT_STALL_FOOTNOTE } from "./agent/stall.js";
import { formatActivityForUser } from "./cursor/stream-events.js";
import {
  formatAgentErrorForUser,
  isRetryableAgentRun,
  isStaleCodexThreadError,
} from "./cursor/agent-errors.js";
import { isTrivialGreeting, resolveApproveMcps } from "./cursor/mcp-policy.js";
import { saveReplyToWorkspace, sendLongMarkdown } from "./dingtalk/long-reply.js";
import { sendMarkdown, sendText } from "./dingtalk/reply.js";
import {
  describeSendFileResult,
  sendWorkspaceFile,
} from "./dingtalk/send-file.js";
import { wrapPromptForDingTalk } from "./cursor/dingtalk-prompt.js";
import type { InboundMessage } from "./dingtalk/types.js";
import { stripAtBotPrefix } from "./dingtalk/types.js";
import { SessionManager } from "./session/manager.js";
import {
  parseWorkspaceAddArgs,
  parseWorkspaceRemoveArgs,
  WorkspaceAliasStore,
} from "./workspace/alias-store.js";
import { tryParseWorkspaceSwitchText } from "./workspace/aliases.js";
import { resolveAndValidateWorkspace } from "./workspace/resolver.js";
import {
  appendRunLog,
  buildSharedContextPrefix,
  ensureAgentDocs,
  extractPlanSections,
  formatDocPreview,
  PLAN_REL,
  RUN_REL,
  readPlan,
  readRun,
  readRunLog,
  RUNLOG_REL,
  initRunForTask,
  writePlan,
} from "./workspace/agent-docs.js";
import {
  buildRevertAdvice,
  createTaskSnapshot,
  type GitSnapshot,
} from "./workspace/snapshot.js";
import {
  isPriorityCommand,
} from "./handler/commands.js";
import {
  isPlanCancelText,
  isPlanConfirmText,
} from "./handler/plan-confirm.js";
import { executeDualOrchestration } from "./handler/dual-orchestration.js";
import { formatTaskPlanBrief } from "./orchestrator/plan-display.js";
import {
  buildTimeoutDesc,
  TaskProgressMonitor,
  sendCodexItemNotify,
} from "./handler/task-progress.js";
import { formatDuration } from "./util/duration.js";

const HELP_TEXT = `Cursor / Codex 钉钉桥接 · 单机器人多 Agent

一个钉钉机器人，本机自动编排 Codex ↔ Cursor。

直接 @ 机器人发开发任务 → 自动协作。
指定 Agent：/cursor <任务> 或 /codex <任务>

/cursor — 仅用 Cursor 执行
/codex — 仅用 Codex 执行
/plan — 查看 / 更新 docs/agent/PLAN.md（长期目标）
/run — 查看 RUN.md；/run reset [任务] — 重置本轮清单
/runlog — 查看 docs/agent/RUNLOG.md
/workspace — 查看或切换工作区
/new — 清空 Cursor/Codex 对话 thread
/status — 查看状态
/file <路径> — 发送工作区文件
/cancel — 取消当前任务
/confirm — 确认待执行的大任务计划
/help — 本帮助

可靠交付：任务前 git 快照 · 大任务计划确认 · done 质量门 · 卡住时 Agent 接管`;

export class MessageHandler {
  private readonly busy = new Set<string>();
  private readonly runningProcess = new Map<string, ChildProcess>();
  private readonly taskStartedAt = new Map<string, number>();
  private readonly taskPromptPreview = new Map<string, string>();
  private readonly taskActivity = new Map<string, AgentTaskActivity>();
  private readonly stallWarnedAt = new Map<string, number>();
  /** 同一会话串行处理，避免切换工作区被并行任务覆盖 */
  private readonly chains = new Map<string, Promise<void>>();
  /** /cancel 后跳过 Agent 结束时的最终回复 */
  private readonly cancelled = new Set<string>();
  /** 任务开始前的 git 快照（用于失败/取消回滚提示） */
  private readonly taskSnapshots = new Map<string, GitSnapshot>();

  constructor(
    private readonly config: AppConfig,
    private readonly sessions: SessionManager,
    private readonly aliases: WorkspaceAliasStore,
  ) {}

  private workspaceFor(conversationId: string): string {
    return this.sessions.getWorkspace(
      conversationId,
      this.config.defaultWorkspace,
    );
  }

  private isAllowed(msg: InboundMessage): boolean {
    if (
      this.config.allowedSenderIds &&
      !this.config.allowedSenderIds.has(msg.senderId)
    ) {
      return false;
    }
    if (
      this.config.allowedStaffIds &&
      msg.senderStaffId &&
      !this.config.allowedStaffIds.has(msg.senderStaffId)
    ) {
      return false;
    }
    return true;
  }

  private cancelRunning(conversationId: string): boolean {
    const wasBusy = this.busy.has(conversationId);
    if (wasBusy) {
      this.cancelled.add(conversationId);
    }
    const proc = this.runningProcess.get(conversationId);
    if (proc) {
      killProcess(proc);
      this.runningProcess.delete(conversationId);
    }
    this.busy.delete(conversationId);
    this.taskStartedAt.delete(conversationId);
    this.taskPromptPreview.delete(conversationId);
    this.taskActivity.delete(conversationId);
    this.stallWarnedAt.delete(conversationId);
    return wasBusy;
  }

  private wasCancelled(conversationId: string): boolean {
    return this.cancelled.has(conversationId);
  }

  private clearCancelled(conversationId: string): void {
    this.cancelled.delete(conversationId);
  }

  private needsPlanConfirm(prompt: string): boolean {
    const min = this.config.AGENT_PLAN_CONFIRM_MIN_CHARS;
    return min > 0 && prompt.trim().length >= min;
  }

  private async beginTaskSnapshot(
    conversationId: string,
    workspace: string,
  ): Promise<void> {
    this.taskSnapshots.delete(conversationId);
    if (!this.config.AGENT_GIT_SNAPSHOT) return;
    const result = await createTaskSnapshot(workspace);
    if (result.snapshot) {
      this.taskSnapshots.set(conversationId, result.snapshot);
      await appendRunLog(
        workspace,
        `git 快照 ${result.snapshot.sha.slice(0, 8)}（分支 ${result.snapshot.branch}，未提交改动=${result.snapshot.hadUncommittedChanges}）`,
      );
    } else if (result.skippedReason) {
      await appendRunLog(workspace, `git 快照跳过：${result.skippedReason}`);
    }
  }

  private async sendRevertAdviceIfNeeded(
    msg: InboundMessage,
    workspace: string,
    options: { failed?: boolean; cancelled?: boolean },
  ): Promise<void> {
    const snapshot = this.taskSnapshots.get(msg.conversationId);
    this.taskSnapshots.delete(msg.conversationId);
    if (!snapshot) return;
    const advice = buildRevertAdvice(snapshot, workspace, options);
    if (!advice.actionable && !options.failed && !options.cancelled) return;
    try {
      await sendMarkdown(
        msg.sessionWebhook,
        "回滚提示",
        advice.message,
        this.config.MAX_REPLY_CHARS,
      );
    } catch {
      // ignore
    }
  }

  private async tryHandlePendingConfirm(
    msg: InboundMessage,
    text: string,
  ): Promise<boolean> {
    const pending = this.sessions.getPendingTaskConfirm(msg.conversationId);
    if (!pending) return false;

    if (isPlanConfirmText(text)) {
      await this.sessions.clearPendingTaskConfirm(msg.conversationId);
      if (this.busy.has(msg.conversationId)) {
        await sendText(
          msg.sessionWebhook,
          "当前有任务在执行，请 /cancel 后再确认新计划。",
          this.config.MAX_REPLY_CHARS,
        );
        return true;
      }
      await sendText(
        msg.sessionWebhook,
        "✅ 已确认，开始执行…",
        this.config.MAX_REPLY_CHARS,
      );
      await this.runDualAgentTask(msg, pending.prompt, { skipInitialPlan: true });
      return true;
    }

    if (isPlanCancelText(text)) {
      await this.sessions.clearPendingTaskConfirm(msg.conversationId);
      await sendText(
        msg.sessionWebhook,
        "已取消待执行任务。",
        this.config.MAX_REPLY_CHARS,
      );
      return true;
    }

    await sendText(
      msg.sessionWebhook,
      `有待确认的任务计划（工作区：${pending.workspace}）。\n\n回复 **确认** 开始执行，或 **取消** 放弃。\n也可发送 /confirm 或 /cancel。`,
      this.config.MAX_REPLY_CHARS,
    );
    return true;
  }

  private async requestPlanConfirm(
    msg: InboundMessage,
    prompt: string,
  ): Promise<void> {
    const workspace = this.workspaceFor(msg.conversationId);
    await ensureAgentDocs(workspace);
    await initRunForTask(workspace, prompt);
    const planGoal = extractPlanSections(await readPlan(workspace)).goal;
    const run = await readRun(workspace);
    const brief = formatTaskPlanBrief(
      run,
      planGoal || null,
      prompt,
      this.config.MAX_REPLY_CHARS - 200,
    );
    await this.sessions.setPendingTaskConfirm(
      msg.conversationId,
      { prompt, workspace },
      this.config.defaultWorkspace,
      msg.senderNick,
    );
    await sendMarkdown(
      msg.sessionWebhook,
      "任务计划（待确认）",
      `📋 **执行计划预览**\n\n${brief}\n\n---\n\n` +
        `任务较长（≥ ${this.config.AGENT_PLAN_CONFIRM_MIN_CHARS} 字），请确认后再执行。\n\n` +
        `回复 **确认** 或发送 **/confirm** 开始；回复 **取消** 放弃。`,
      this.config.MAX_REPLY_CHARS,
    );
  }

  async handle(msg: InboundMessage): Promise<void> {
    const text = stripAtBotPrefix(msg.text);

    // 优先指令：Agent 长任务执行中也能立即响应（不排队）
    if (text && isPriorityCommand(text)) {
      try {
        await this.handleMessage(msg, text);
      } catch (err) {
        console.error("[dingtalk] 优先指令处理失败", err);
      }
      return;
    }

    const prev = this.chains.get(msg.conversationId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chain = prev.then(() => gate);
    this.chains.set(msg.conversationId, chain);

    try {
      await prev;
      await this.handleMessage(msg, text);
    } finally {
      release();
    }
  }

  private async handleMessage(msg: InboundMessage, text?: string): Promise<void> {
    if (!this.isAllowed(msg)) {
      await sendText(
        msg.sessionWebhook,
        "无权限：当前用户不在允许列表中。",
        this.config.MAX_REPLY_CHARS,
      );
      return;
    }

    text ??= stripAtBotPrefix(msg.text);
    if (!text) {
      await sendText(
        msg.sessionWebhook,
        "请输入指令或任务描述。发送 /help 查看帮助。",
        this.config.MAX_REPLY_CHARS,
      );
      return;
    }

    if (text.startsWith("/")) {
      await this.handleCommand(msg, text);
      return;
    }

    const switchTarget = tryParseWorkspaceSwitchText(text);
    if (switchTarget) {
      await this.applyWorkspaceSwitch(msg, switchTarget);
      return;
    }

    if (this.busy.has(msg.conversationId)) {
      await sendText(
        msg.sessionWebhook,
        "上一条指令仍在执行，请稍后再发；或发送 /cancel 取消当前任务。",
        this.config.MAX_REPLY_CHARS,
      );
      return;
    }

    if (isTrivialGreeting(text)) {
      const ws = this.workspaceFor(msg.conversationId);
      await sendText(
        msg.sessionWebhook,
        `你好！钉钉 ↔ 多 Agent 桥接在线。\n工作区：${ws}\n\n直接发开发需求（自动协作）；或 /cursor、/codex 指定 Agent。/help 查看指令。`,
        this.config.MAX_REPLY_CHARS,
      );
      return;
    }

    if (await this.tryHandlePendingConfirm(msg, text)) {
      return;
    }

    if (this.needsPlanConfirm(text)) {
      await this.requestPlanConfirm(msg, text);
      return;
    }

    await this.runDualAgentTask(msg, text);
  }

  private async handleCommand(msg: InboundMessage, text: string): Promise<void> {
    const parts = text.split(/\s+/);
    const cmd = parts[0]!.toLowerCase();
    const rest = text.slice(cmd.length).trim();

    switch (cmd) {
      case "/help":
      case "/h":
        await sendText(msg.sessionWebhook, HELP_TEXT, this.config.MAX_REPLY_CHARS);
        return;

      case "/workspace":
      case "/ws":
        await this.handleWorkspaceCommand(msg, rest);
        return;

      case "/cancel":
      case "/stop": {
        const hadPending = Boolean(
          this.sessions.getPendingTaskConfirm(msg.conversationId),
        );
        if (hadPending) {
          await this.sessions.clearPendingTaskConfirm(msg.conversationId);
        }
        const wasBusy = this.cancelRunning(msg.conversationId);
        await sendText(
          msg.sessionWebhook,
          wasBusy
            ? "已取消当前任务，可以发送新指令了。"
            : hadPending
              ? "已取消待确认的任务计划。"
              : "当前没有正在执行的任务。",
          this.config.MAX_REPLY_CHARS,
        );
        return;
      }

      case "/new": {
        this.cancelRunning(msg.conversationId);
        await this.sessions.clearChat(msg.conversationId);
        const ws = this.workspaceFor(msg.conversationId);
        await sendText(
          msg.sessionWebhook,
          `已新建 Agent 对话（已清空 Cursor/Codex thread）。\n工作区：${ws}\n共享：${PLAN_REL} · ${RUN_REL} · ${RUNLOG_REL}`,
          this.config.MAX_REPLY_CHARS,
        );
        return;
      }

      case "/confirm": {
        const pending = this.sessions.getPendingTaskConfirm(msg.conversationId);
        if (!pending) {
          await sendText(
            msg.sessionWebhook,
            "当前没有待确认的任务计划。",
            this.config.MAX_REPLY_CHARS,
          );
          return;
        }
        if (this.busy.has(msg.conversationId)) {
          await sendText(
            msg.sessionWebhook,
            "当前有任务在执行，请 /cancel 后再确认。",
            this.config.MAX_REPLY_CHARS,
          );
          return;
        }
        await this.sessions.clearPendingTaskConfirm(msg.conversationId);
        await sendText(
          msg.sessionWebhook,
          "✅ 已确认，开始执行…",
          this.config.MAX_REPLY_CHARS,
        );
        await this.runDualAgentTask(msg, pending.prompt, { skipInitialPlan: true });
        return;
      }

      case "/cursor":
      case "/codex":
        await this.handleAgentRunCommand(msg, cmd.slice(1) as AgentBackend, rest);
        return;

      case "/run": {
        const ws = this.workspaceFor(msg.conversationId);
        const sub = rest.trim();
        if (sub.startsWith("reset")) {
          const task =
            sub.slice(5).trim() ||
            "（用户通过 /run reset 重置本轮任务）";
          await initRunForTask(ws, task);
          await sendText(
            msg.sessionWebhook,
            `✅ 已重置 \`${RUN_REL}\`\n工作区：${ws}`,
            this.config.MAX_REPLY_CHARS,
          );
          return;
        }
        const run = await readRun(ws);
        await sendText(
          msg.sessionWebhook,
          formatDocPreview(RUN_REL, run, this.config.MAX_REPLY_CHARS - 200),
          this.config.MAX_REPLY_CHARS,
        );
        return;
      }

      case "/runlog": {
        const ws = this.workspaceFor(msg.conversationId);
        const log = await readRunLog(ws);
        await sendText(
          msg.sessionWebhook,
          formatDocPreview(RUNLOG_REL, log, this.config.MAX_REPLY_CHARS - 200),
          this.config.MAX_REPLY_CHARS,
        );
        return;
      }

      case "/plan":
        await this.handlePlanCommand(msg, rest);
        return;

      case "/file":
      case "/send":
        await this.handleSendFileCommand(msg, rest);
        return;

      case "/status": {
        const session = this.sessions.get(msg.conversationId);
        const ws = this.workspaceFor(msg.conversationId);
        const aliasLines = this.formatAliasLines();
        const busy = this.busy.has(msg.conversationId);
        const started = this.taskStartedAt.get(msg.conversationId);
        const preview = this.taskPromptPreview.get(msg.conversationId);
        const activity = this.taskActivity.get(msg.conversationId);
        const idleMs = activity ? Date.now() - activity.lastEventAt : 0;
        const timeoutHint = this.config.AGENT_TIMEOUT_SLIDE
          ? `空闲上限 ${Math.round(this.config.AGENT_TIMEOUT_MS / 60_000)} 分钟（有输出续期）`
          : `总时长上限 ${Math.round(this.config.AGENT_TIMEOUT_MS / 60_000)} 分钟`;
        const cursorOk = hasBackendAuth(this.config, "cursor");
        const codexOk = hasBackendAuth(this.config, "codex");
        const lines = [
          `工作区：${ws}`,
          busy
            ? `状态：执行中（已运行 ${started ? formatDuration(Date.now() - started) : "未知"}，${timeoutHint}，可 /cancel 取消）`
            : "状态：空闲",
          busy && preview ? `当前任务：${preview}` : null,
          busy && activity
            ? `当前步骤：${formatActivityForUser(activity, idleMs)}`
            : null,
          busy && activity && idleMs >= 60_000
            ? `距上次 Agent 输出：${formatDuration(idleMs)}`
            : null,
          `Cursor：${cursorOk ? "✓" : "✗"}${session?.cursorChatId ? ` · ${session.cursorChatId}` : ""}`,
          `Codex：${codexOk ? "✓" : "✗"}${session?.codexThreadId ? ` · ${session.codexThreadId}` : ""}`,
          `编排：交接上限 ${this.config.AGENT_ORCHESTRATION_MAX_HANDOFFS} · 调用上限 ${this.config.AGENT_ORCHESTRATION_MAX_RUNS}`,
          `指定 Agent：/cursor <任务> · /codex <任务>`,
          this.sessions.getPendingTaskConfirm(msg.conversationId)
            ? "待确认计划：有（回复 确认 或 /confirm）"
            : null,
          `共享文档：${PLAN_REL} · ${RUN_REL} · ${RUNLOG_REL}`,
          `数据目录：${this.config.bridgeDataDir}`,
          `默认工作区：${this.config.defaultWorkspace}`,
          ...aliasLines,
          `钉钉会话：${msg.conversationId}`,
          msg.conversationType === "2"
            ? `群聊：${msg.conversationTitle ?? "未知"}`
            : "单聊",
        ];
        await sendText(
          msg.sessionWebhook,
          lines.filter((l): l is string => Boolean(l)).join("\n"),
          this.config.MAX_REPLY_CHARS,
        );
        return;
      }

      default:
        await sendText(
          msg.sessionWebhook,
          `未知指令：${cmd}\n发送 /help 查看可用指令。`,
          this.config.MAX_REPLY_CHARS,
        );
    }
  }

  private async handlePlanCommand(
    msg: InboundMessage,
    rest: string,
  ): Promise<void> {
    const workspace = this.workspaceFor(msg.conversationId);
    await ensureAgentDocs(workspace);
    const body = rest.trim();

    if (!body) {
      const plan = await readPlan(workspace);
      await sendText(
        msg.sessionWebhook,
        formatDocPreview(PLAN_REL, plan, this.config.MAX_REPLY_CHARS - 200),
        this.config.MAX_REPLY_CHARS,
      );
      return;
    }

    const content = body.startsWith("set ") ? body.slice(4).trim() : body;
    if (!content) {
      await sendText(
        msg.sessionWebhook,
        "用法：\n/plan — 查看\n/plan set 新计划内容\n/plan 直接写内容也可",
        this.config.MAX_REPLY_CHARS,
      );
      return;
    }

    await writePlan(workspace, content);
    await sendText(
      msg.sessionWebhook,
      `✅ 已更新 \`${PLAN_REL}\`\n工作区：${workspace}`,
      this.config.MAX_REPLY_CHARS,
    );
  }

  private async handleSendFileCommand(
    msg: InboundMessage,
    rest: string,
  ): Promise<void> {
    const fileArg = rest.trim();
    if (!fileArg) {
      await sendText(
        msg.sessionWebhook,
        "用法：/file <路径>\n示例：\n/file docs/dingtalk-replies/reply-20260101-120000.md\n/file demo.mp4\n\n路径相对当前工作区；单文件 ≤10MB。\n优先以群文件发送（可在线预览），失败则回退为机器人附件。",
        this.config.MAX_REPLY_CHARS,
      );
      return;
    }

    const ws = this.workspaceFor(msg.conversationId);
    try {
      const result = await sendWorkspaceFile(
        this.config,
        msg.sessionWebhook,
        ws,
        fileArg,
        {
          openConversationId: msg.conversationId,
          senderStaffId: msg.senderStaffId,
        },
      );
      await sendText(
        msg.sessionWebhook,
        describeSendFileResult(result),
        this.config.MAX_REPLY_CHARS,
      );
      if (this.config.DEBUG) {
        console.log("[dingtalk] 发送文件", result);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await sendText(
        msg.sessionWebhook,
        `发送文件失败：${message}`,
        this.config.MAX_REPLY_CHARS,
      );
    }
  }

  private formatAliasLines(): string[] {
    const aliases = this.aliases.getAll();
    if (aliases.size === 0) {
      return [
        "项目别名：（无）",
        "  添加：/workspace add MYPROJ ~/Develop/myproj",
        "  或直接用绝对路径：/workspace /path/to/project",
      ];
    }
    return [
      "项目别名：",
      ...[...aliases.entries()].map(([k, v]) => `  · ${k} → ${v}`),
    ];
  }

  private async resolveWorkspaceInput(input: string): Promise<string> {
    const aliased = this.aliases.resolve(input);
    return resolveAndValidateWorkspace(
      aliased,
      this.config.defaultWorkspace,
      this.config.allowedWorkspaceRoots,
    );
  }

  private async applyWorkspaceSwitch(
    msg: InboundMessage,
    rawInput: string,
  ): Promise<void> {
    this.cancelRunning(msg.conversationId);
    await this.handleWorkspaceCommand(msg, rawInput, { fromNaturalLanguage: true });
  }

  private async handleWorkspaceCommand(
    msg: InboundMessage,
    rest: string,
    opts?: { fromNaturalLanguage?: boolean },
  ): Promise<void> {
    const ws = this.workspaceFor(msg.conversationId);

    if (!rest) {
      await sendText(
        msg.sessionWebhook,
        `当前工作区：\n${ws}\n\n切换示例：\n/workspace WHATIF\n/workspace ~/Develop/my-app\n/workspace /绝对/路径\n/workspace add NEW ~/Develop/new-app`,
        this.config.MAX_REPLY_CHARS,
      );
      return;
    }

    const lower = rest.toLowerCase();

    if (lower === "list") {
      await sendText(
        msg.sessionWebhook,
        this.formatAliasLines().join("\n"),
        this.config.MAX_REPLY_CHARS,
      );
      return;
    }

    if (lower === "reload") {
      await this.aliases.reload();
      await sendText(
        msg.sessionWebhook,
        `已重新加载别名（${this.aliases.getAll().size} 个）。\n${this.formatAliasLines().join("\n")}`,
        this.config.MAX_REPLY_CHARS,
      );
      return;
    }

    const addArgs = parseWorkspaceAddArgs(rest);
    if (addArgs) {
      try {
        const resolved = await resolveAndValidateWorkspace(
          addArgs.path,
          this.config.defaultWorkspace,
          this.config.allowedWorkspaceRoots,
        );
        await this.aliases.set(addArgs.name, resolved);
        await sendText(
          msg.sessionWebhook,
          `✅ 已添加别名：${addArgs.name.toUpperCase()} → ${resolved}\n\n切换：/workspace ${addArgs.name}`,
          this.config.MAX_REPLY_CHARS,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await sendText(
          msg.sessionWebhook,
          `添加别名失败：${message}`,
          this.config.MAX_REPLY_CHARS,
        );
      }
      return;
    }

    const removeName = parseWorkspaceRemoveArgs(rest);
    if (removeName) {
      const removed = await this.aliases.remove(removeName);
      await sendText(
        msg.sessionWebhook,
        removed
          ? `已删除别名：${removeName.toUpperCase()}`
          : `未找到别名：${removeName.toUpperCase()}`,
        this.config.MAX_REPLY_CHARS,
      );
      return;
    }

    try {
      const resolved = await this.resolveWorkspaceInput(rest);

      const session = await this.sessions.setWorkspace(
        msg.conversationId,
        resolved,
        msg.senderNick,
      );

      if (this.config.DEBUG) {
        console.log("[workspace] 已切换", {
          conversationId: msg.conversationId,
          resolved,
          fromNaturalLanguage: opts?.fromNaturalLanguage ?? false,
        });
      }

      try {
        await ensureAgentDocs(resolved);
      } catch (err) {
        console.error("[agent-docs] 初始化共享文档失败", err);
      }

      const cleared =
        session.cursorChatId === undefined && session.codexThreadId === undefined;
      await sendText(
        msg.sessionWebhook,
        `✅ 已切换工作区：\n${resolved}${cleared ? "\n\n（已清空 Cursor/Codex 对话 thread，下条消息在新项目中开始）" : ""}\n共享文档：${PLAN_REL}`,
        this.config.MAX_REPLY_CHARS,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await sendText(
        msg.sessionWebhook,
        `切换失败：${message}\n\n当前仍为：${ws}\n提示：/workspace add 别名 路径\n或 /workspace /绝对/路径`,
        this.config.MAX_REPLY_CHARS,
      );
    }
  }

  private async persistSession(
    msg: InboundMessage,
    backend: AgentBackend,
    chatId?: string,
  ): Promise<void> {
    await this.sessions.setChatId(
      msg.conversationId,
      backend,
      chatId,
      this.config.defaultWorkspace,
    );
    const updated = this.sessions.get(msg.conversationId);
    if (updated) {
      updated.lastSenderNick = msg.senderNick;
      updated.updatedAt = Date.now();
      await this.sessions.set(updated);
    }
  }

  private async buildAgentPrompt(
    workspace: string,
    userPrompt: string,
  ): Promise<string> {
    let shared = "";
    if (this.config.AGENT_INJECT_SHARED_CONTEXT) {
      try {
        await ensureAgentDocs(workspace);
        shared = await buildSharedContextPrefix(
          workspace,
          this.config.AGENT_SHARED_CONTEXT_MAX_CHARS,
        );
      } catch (err) {
        console.error("[agent-docs] 读取共享上下文失败", err);
      }
    }
    const wrapped = wrapPromptForDingTalk(userPrompt);
    return `${shared}${wrapped}`;
  }

  private async handleAgentRunCommand(
    msg: InboundMessage,
    backend: AgentBackend,
    task: string,
  ): Promise<void> {
    const prompt = task.trim();
    if (!prompt) {
      await sendText(
        msg.sessionWebhook,
        `用法：/${backend} <任务描述>\n\n示例：\n/${backend} 给 README 补充安装说明\n\n直接发消息（不带 /${backend}）则由桥接自动编排 Codex ↔ Cursor。`,
        this.config.MAX_REPLY_CHARS,
      );
      return;
    }

    if (this.busy.has(msg.conversationId)) {
      await sendText(
        msg.sessionWebhook,
        "上一条指令仍在执行，请稍后再发；或发送 /cancel 取消当前任务。",
        this.config.MAX_REPLY_CHARS,
      );
      return;
    }

    await this.runAgentTask(msg, prompt, backend);
  }

  private async runDualAgentTask(
    msg: InboundMessage,
    prompt: string,
    opts?: { skipInitialPlan?: boolean },
  ): Promise<void> {
    this.busy.add(msg.conversationId);
    this.clearCancelled(msg.conversationId);
    const startedAt = Date.now();
    this.taskStartedAt.set(msg.conversationId, startedAt);
    this.taskPromptPreview.set(
      msg.conversationId,
      prompt.length > 60 ? `${prompt.slice(0, 60)}…` : prompt,
    );

    const workspace = this.workspaceFor(msg.conversationId);
    let taskFailed = false;

    if (
      !hasBackendAuth(this.config, "cursor") ||
      !hasBackendAuth(this.config, "codex")
    ) {
      this.busy.delete(msg.conversationId);
      await sendText(
        msg.sessionWebhook,
        "dual 模式需要 **Cursor 与 Codex 均已配置认证**。\n\n" +
          `Cursor：${hasBackendAuth(this.config, "cursor") ? "✓" : "✗ CURSOR_API_KEY"}\n` +
          `Codex：${hasBackendAuth(this.config, "codex") ? "✓" : "✗ codex login"}\n\n` +
          "或发 /cursor、/codex 指定已配置的 Agent 执行。",
        this.config.MAX_REPLY_CHARS,
      );
      return;
    }

    await this.beginTaskSnapshot(msg.conversationId, workspace);

    const timeoutDesc = buildTimeoutDesc(this.config);
    const stepPrefixRef = { current: "" };
    const progress = new TaskProgressMonitor({
      config: this.config,
      sessionWebhook: msg.sessionWebhook,
      startedAt,
      getWorkspace: () => this.workspaceFor(msg.conversationId),
      isBusy: () => this.busy.has(msg.conversationId),
      getActivity: () => this.taskActivity.get(msg.conversationId),
      setActivity: (a) => this.taskActivity.set(msg.conversationId, a),
      timeoutDesc,
      getStepPrefix: () => stepPrefixRef.current,
      onStallReset: () => this.stallWarnedAt.delete(msg.conversationId),
      getLastStallWarnAt: () => this.stallWarnedAt.get(msg.conversationId) ?? 0,
      setLastStallWarnAt: (at) => {
        if (at === 0) this.stallWarnedAt.delete(msg.conversationId);
        else this.stallWarnedAt.set(msg.conversationId, at);
      },
    });

    await sendText(
      msg.sessionWebhook,
      `⏳ ${msg.senderNick}，**多 Agent 协作**启动（Codex ↔ Cursor）\n工作区：${workspace}\n` +
        `交接上限 ${this.config.AGENT_ORCHESTRATION_MAX_HANDOFFS} · 调用上限 ${this.config.AGENT_ORCHESTRATION_MAX_RUNS}\n` +
        `${timeoutDesc}；执行中会推送计划与步骤；/cancel 可取消`,
      this.config.MAX_REPLY_CHARS,
    );

    try {
      const outcome = await executeDualOrchestration({
        config: this.config,
        workspace,
        prompt,
        skipInitialPlan: opts?.skipInitialPlan,
        getChatId: (backend) =>
          this.sessions.getChatId(msg.conversationId, backend),
        setChatId: async (backend, id) => {
          await this.sessions.setChatId(
            msg.conversationId,
            backend,
            id,
            this.config.defaultWorkspace,
          );
        },
        onProcess: (proc) => {
          this.runningProcess.set(msg.conversationId, proc);
        },
        onActivity: (activity) => {
          progress.handleActivity(activity);
        },
        onPartial: (accumulated, backend) =>
          progress.handlePartial(accumulated, backend),
        onCodexItemCompleted: (brief) =>
          progress.handleCodexItemCompleted(brief),
        onStepNotify: async (step, backend, role) => {
          if (this.wasCancelled(msg.conversationId)) return;
          stepPrefixRef.current = `步骤 ${step} · ${backendLabel(backend)}（${role}）`;
          try {
            await sendText(
              msg.sessionWebhook,
              `🔄 ${stepPrefixRef.current} 开始…`,
              this.config.MAX_REPLY_CHARS,
            );
          } catch {
            // ignore
          }
        },
        onTaskPlan: async (brief) => {
          if (this.wasCancelled(msg.conversationId)) return;
          try {
            await sendMarkdown(
              msg.sessionWebhook,
              "任务计划",
              `📋 **执行计划**\n\n${brief}`,
              this.config.MAX_REPLY_CHARS,
            );
          } catch {
            // ignore
          }
        },
        onStepResult: async (brief, progressText) => {
          if (this.wasCancelled(msg.conversationId)) return;
          // done 步只发极简确认，完整答复在最终回复；避免清单刷屏
          const isDoneBrief = /答复见下一条/.test(brief);
          try {
            await sendMarkdown(
              msg.sessionWebhook,
              "步骤结果",
              isDoneBrief
                ? `✅ ${brief}`
                : `✅ **步骤完成**\n\n${brief}\n\n---\n\n${progressText}`,
              this.config.MAX_REPLY_CHARS,
            );
          } catch {
            // ignore
          }
        },
        onStallTakeover: async (info) => {
          if (this.wasCancelled(msg.conversationId)) return;
          try {
            await sendText(
              msg.sessionWebhook,
              `⚠️ ${backendLabel(info.stalledBackend)} 长时间无输出，由 **${backendLabel(info.takeoverBackend)}** 接管本步…`,
              this.config.MAX_REPLY_CHARS,
            );
          } catch {
            // ignore
          }
        },
        getActivityIdleMs: () => {
          const a = this.taskActivity.get(msg.conversationId);
          return a ? Date.now() - a.lastEventAt : 0;
        },
        isCancelled: () => this.wasCancelled(msg.conversationId),
      });

      if (this.wasCancelled(msg.conversationId)) return;

      taskFailed = !outcome.success;
      const elapsed = formatDuration(Date.now() - startedAt);
      const status = outcome.success ? "✅ 完成" : "⚠️ 部分失败";
      const body = outcome.success
        ? outcome.finalText
        : formatAgentErrorForUser(outcome.finalText);

      let savedFileRelPath: string | null = null;
      if (body.length >= this.config.REPLY_SAVE_TO_FILE_MIN_CHARS) {
        try {
          savedFileRelPath = await saveReplyToWorkspace(workspace, body, {
            statusLine: status,
            elapsed,
          });
        } catch (err) {
          console.error("[dingtalk] 保存完整回复到工作区失败", err);
        }
      }

      await sendLongMarkdown({
        sessionWebhook: msg.sessionWebhook,
        title: "多 Agent 回复",
        preamble: `**${status}** · 耗时 ${elapsed} · \`${workspace}\``,
        body,
        maxCharsPerMessage: this.config.MAX_REPLY_CHARS,
        chunkDelayMs: this.config.REPLY_CHUNK_DELAY_MS,
        savedFileRelPath,
      });
    } catch (err) {
      taskFailed = true;
      if (!this.wasCancelled(msg.conversationId)) {
        const message = err instanceof Error ? err.message : String(err);
        await sendText(
          msg.sessionWebhook,
          `多 Agent 执行失败：${message}\n\n工作区：${workspace}\n可 /cancel 后重试。`,
          this.config.MAX_REPLY_CHARS,
        );
      }
    } finally {
      const cancelled = this.wasCancelled(msg.conversationId);
      if (cancelled || taskFailed) {
        await this.sendRevertAdviceIfNeeded(msg, workspace, {
          cancelled,
          failed: taskFailed && !cancelled,
        });
      }
      progress.dispose();
      this.runningProcess.delete(msg.conversationId);
      this.busy.delete(msg.conversationId);
      this.taskStartedAt.delete(msg.conversationId);
      this.taskPromptPreview.delete(msg.conversationId);
      this.taskActivity.delete(msg.conversationId);
      this.stallWarnedAt.delete(msg.conversationId);
      this.clearCancelled(msg.conversationId);
    }
  }

  private async runAgentTask(
    msg: InboundMessage,
    prompt: string,
    backend: AgentBackend,
  ): Promise<void> {
    this.busy.add(msg.conversationId);
    const startedAt = Date.now();
    let taskFailed = false;
    const workspace = this.workspaceFor(msg.conversationId);
    await this.beginTaskSnapshot(msg.conversationId, workspace);
    this.taskStartedAt.set(msg.conversationId, startedAt);
    this.taskPromptPreview.set(
      msg.conversationId,
      prompt.length > 60 ? `${prompt.slice(0, 60)}…` : prompt,
    );

    const timeoutMin = Math.round(this.config.AGENT_TIMEOUT_MS / 60_000);
    const maxMin =
      this.config.AGENT_TIMEOUT_MAX_MS > 0
        ? Math.round(this.config.AGENT_TIMEOUT_MAX_MS / 60_000)
        : 0;
    const timeoutDesc = this.config.AGENT_TIMEOUT_SLIDE
      ? `空闲上限约 ${timeoutMin} 分钟（有输出自动续期${maxMin > 0 ? `，总时长不超过 ${maxMin} 分钟` : ""}）`
      : `总时长上限约 ${timeoutMin} 分钟`;
    let lastProgressAt = startedAt;
    let lastSentProgress = "";
    const codexItemNotifyState = { lastAt: 0, lastBrief: "" };
    let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
    let stallWatchTimer: ReturnType<typeof setInterval> | undefined;

    const formatStepLine = (): string => {
      const activity = this.taskActivity.get(msg.conversationId);
      if (!activity) return "当前步骤：等待 Agent 输出…";
      const idleMs = Date.now() - activity.lastEventAt;
      return `当前步骤：${formatActivityForUser(activity, idleMs)}`;
    };

    const maybeWarnStall = async (): Promise<void> => {
      const warnMs = this.config.AGENT_STALL_WARN_MS;
      if (warnMs <= 0 || !this.busy.has(msg.conversationId)) return;
      const activity = this.taskActivity.get(msg.conversationId);
      if (!activity) return;
      const idleMs = Date.now() - activity.lastEventAt;
      if (idleMs < warnMs) {
        this.stallWarnedAt.delete(msg.conversationId);
        return;
      }
      const lastWarn = this.stallWarnedAt.get(msg.conversationId) ?? 0;
      if (Date.now() - lastWarn < warnMs) return;
      this.stallWarnedAt.set(msg.conversationId, Date.now());
      const workspace = this.workspaceFor(msg.conversationId);
      try {
        await sendText(
          msg.sessionWebhook,
          `⚠️ Agent 可能卡住了（已 ${formatDuration(idleMs)} 无新输出）\n${formatStepLine()}\n工作区：${workspace}\n\n可发 /status 查看详情，或 /cancel 取消后拆成更小步骤重试。`,
          this.config.MAX_REPLY_CHARS,
        );
      } catch {
        // ignore
      }
    };

    if (this.config.AGENT_HEARTBEAT_INTERVAL_MS > 0) {
      heartbeatTimer = setInterval(() => {
        void (async () => {
          if (!this.busy.has(msg.conversationId)) return;
          const elapsed = Date.now() - startedAt;
          if (Date.now() - lastProgressAt < this.config.AGENT_HEARTBEAT_INTERVAL_MS) {
            return;
          }
          const workspace = this.workspaceFor(msg.conversationId);
          try {
            await sendText(
              msg.sessionWebhook,
              `⏳ 仍在执行（已运行 ${formatDuration(elapsed)}，${timeoutDesc}）\n${formatStepLine()}\n工作区：${workspace}\n发送 /status 或 /cancel`,
              this.config.MAX_REPLY_CHARS,
            );
            lastProgressAt = Date.now();
          } catch {
            // ignore
          }
        })();
      }, this.config.AGENT_HEARTBEAT_INTERVAL_MS);
      heartbeatTimer.unref();
    }

    if (this.config.AGENT_STALL_WARN_MS > 0) {
      const tick = Math.min(60_000, Math.max(15_000, Math.floor(this.config.AGENT_STALL_WARN_MS / 3)));
      stallWatchTimer = setInterval(() => {
        void maybeWarnStall();
      }, tick);
      stallWatchTimer.unref();
    }

    try {
      await ensureAgentDocs(workspace);
      await appendRunLog(
        workspace,
        `[${backendLabel(backend)}] ${msg.senderNick}: ${prompt.slice(0, 160)}`,
      );
      await appendRunLog(
        workspace,
        `[单 Agent] ${backendLabel(backend)} 调用 prompt="${prompt.replace(/\s+/g, " ").trim().slice(0, 200)}"`,
      );

      if (!hasBackendAuth(this.config, backend)) {
        const keyHint =
          backend === "codex"
            ? codexAuthSetupHint()
            : "请在 .env 配置 CURSOR_API_KEY";
        await sendText(
          msg.sessionWebhook,
          `无法执行：${backendLabel(backend)} 未配置认证。\n\n${keyHint}`,
          this.config.MAX_REPLY_CHARS,
        );
        return;
      }

      let session = this.sessions.get(msg.conversationId);

      if (!session) {
        session = {
          conversationId: msg.conversationId,
          workspace,
          updatedAt: Date.now(),
          lastSenderNick: msg.senderNick,
        };
      } else if (session.workspace !== workspace) {
        session.workspace = workspace;
        if (backend === "cursor") {
          session.cursorChatId = undefined;
        } else {
          session.codexThreadId = undefined;
        }
      }

      const resumeId = this.sessions.getChatId(msg.conversationId, backend);
      if (!resumeId && backend === "cursor") {
        const chatId = await createAgentChat(
          this.config,
          backend,
          workspace,
          (proc) => {
            this.runningProcess.set(msg.conversationId, proc);
          },
        );
        if (chatId) {
          if (backend === "cursor") {
            session.cursorChatId = chatId;
          }
        }
        if (this.wasCancelled(msg.conversationId)) {
          return;
        }
        await this.sessions.set(session);
      }

      const chatId = this.sessions.getChatId(msg.conversationId, backend);

      const longHint =
        prompt.length > 100 ? "\n（任务较长，将定期发送进度心跳）" : "";
      await sendText(
        msg.sessionWebhook,
        `⏳ ${msg.senderNick}，${backendLabel(backend)} 正在处理…${longHint}\n工作区：${workspace}\n${timeoutDesc}\n执行中会推送当前步骤；卡住时发 /status`,
        this.config.MAX_REPLY_CHARS,
      );
      if (this.config.DEBUG) {
        console.log("[dingtalk] 已发送「处理中」", {
          conversationId: msg.conversationId,
          workspace,
          backend,
        });
      }

      const agentPrompt = await this.buildAgentPrompt(workspace, prompt);
      const approveMcps =
        backend === "cursor" ? resolveApproveMcps(this.config, prompt) : false;
      if (this.config.DEBUG) {
        console.log("[dingtalk] agent 启动", {
          conversationId: msg.conversationId,
          backend,
          approveMcps,
          promptPreview: prompt.slice(0, 80),
        });
      }

      const hadResumeId = Boolean(chatId);
      let result = await runAgent(this.config, backend, {
        prompt: agentPrompt,
        workspace,
        chatId,
        approveMcps,
        onProcess: (proc) => {
          this.runningProcess.set(msg.conversationId, proc);
        },
        onActivity: (activity) => {
          this.taskActivity.set(msg.conversationId, activity);
          if (Date.now() - activity.lastEventAt < 5000) {
            this.stallWarnedAt.delete(msg.conversationId);
          }
        },
        onPartial: async (accumulated) => {
          const now = Date.now();
          if (now - lastProgressAt < this.config.PROGRESS_UPDATE_INTERVAL_MS) {
            return;
          }
          const preview = stripTransientCodexLines(accumulated).slice(-200).trim();
          const step = formatStepLine();
          if (!preview) {
            if (backend !== "codex") return;
            if (step === lastSentProgress) return;
            lastProgressAt = now;
            lastSentProgress = step;
            const wsNow = this.workspaceFor(msg.conversationId);
            const elapsed = formatDuration(now - startedAt);
            try {
              await sendMarkdown(
                msg.sessionWebhook,
                "处理中",
                `**进行中…** · 已运行 ${elapsed}\n${step}\n\`${wsNow}\``,
                this.config.MAX_REPLY_CHARS,
              );
            } catch {
              // ignore
            }
            return;
          }
          if (preview === lastSentProgress) return;
          lastProgressAt = now;
          lastSentProgress = preview;
          const wsNow = this.workspaceFor(msg.conversationId);
          const elapsed = formatDuration(now - startedAt);
          try {
            await sendMarkdown(
              msg.sessionWebhook,
              "处理中",
              `**进行中…** · 已运行 ${elapsed}\n${step}\n\`${wsNow}\`\n\n\`\`\`\n${preview}\n\`\`\``,
              this.config.MAX_REPLY_CHARS,
            );
          } catch {
            // ignore
          }
        },
        onCodexItemCompleted:
          backend === "codex"
            ? async (brief) => {
                await sendCodexItemNotify(
                  this.config,
                  msg.sessionWebhook,
                  startedAt,
                  workspace,
                  undefined,
                  codexItemNotifyState,
                  brief,
                  () => {
                    lastProgressAt = Date.now();
                    this.stallWarnedAt.delete(msg.conversationId);
                  },
                );
              }
            : undefined,
      });

      if (this.wasCancelled(msg.conversationId)) {
        return;
      }

      if (
        isRetryableAgentRun(result.text, result.exitCode, {
          backend,
          hadResumeId,
        })
      ) {
        if (this.config.DEBUG) {
          console.log("[dingtalk] 可重试错误，换新 Agent 会话重试一次", {
            conversationId: msg.conversationId,
            backend,
            hadResumeId,
          });
        }
        await this.sessions.setChatId(
          msg.conversationId,
          backend,
          undefined,
          this.config.defaultWorkspace,
        );
        const newChatId = await createAgentChat(
          this.config,
          backend,
          workspace,
        );
        if (newChatId) {
          await this.sessions.setChatId(
            msg.conversationId,
            backend,
            newChatId,
            this.config.defaultWorkspace,
          );
        }
        if (backend === "codex" && isStaleCodexThreadError(result.text)) {
          await sendText(
            msg.sessionWebhook,
            "⚠️ Codex 上一会话已失效，正在自动开新会话重试…",
            this.config.MAX_REPLY_CHARS,
          );
        }
        const retryChatId = this.sessions.getChatId(msg.conversationId, backend);
        result = await runAgent(this.config, backend, {
          prompt: agentPrompt,
          workspace,
          chatId: retryChatId,
          approveMcps,
          onProcess: (proc) => {
            this.runningProcess.set(msg.conversationId, proc);
          },
          onCodexItemCompleted:
            backend === "codex"
              ? async (brief) => {
                  await sendCodexItemNotify(
                    this.config,
                    msg.sessionWebhook,
                    startedAt,
                    workspace,
                    undefined,
                    codexItemNotifyState,
                    brief,
                    () => {
                      lastProgressAt = Date.now();
                      this.stallWarnedAt.delete(msg.conversationId);
                    },
                  );
                }
              : undefined,
        });
      }

      if (this.wasCancelled(msg.conversationId)) {
        return;
      }

      const prevChatId = this.sessions.getChatId(msg.conversationId, backend);
      const recoveredCodexStream =
        backend === "codex" &&
        isRecoverableCodexStreamFailure(result.text, result.exitCode);
      const recoveredStall = isRecoverableAgentStall(
        result.text,
        result.exitCode,
      );
      const nextChatId =
        backend === "codex"
          ? result.exitCode === 0 || recoveredCodexStream || recoveredStall
            ? result.chatId ?? prevChatId
            : isStaleCodexThreadError(result.text)
              ? undefined
              : prevChatId
          : result.chatId ?? prevChatId;

      await this.persistSession(msg, backend, nextChatId);

      const durSec = Math.round((Date.now() - startedAt) / 1000);
      await appendRunLog(
        workspace,
        `[单 Agent] ${backendLabel(backend)} 结束 exit=${result.exitCode ?? "null"} 耗时=${durSec}s`,
      );

      const finalWorkspace = this.workspaceFor(msg.conversationId);
      const elapsed = formatDuration(Date.now() - startedAt);
      const effectiveSuccess =
        result.exitCode === 0 || recoveredCodexStream || recoveredStall;
      taskFailed = !effectiveSuccess;
      const status =
        effectiveSuccess ? "✅ 完成" : `⚠️ 退出码 ${result.exitCode}`;
      const body = effectiveSuccess
        ? recoveredCodexStream
          ? stripTransientCodexLines(result.text) + CODEX_STREAM_DISCONNECT_FOOTNOTE
          : recoveredStall
            ? stripTransientCodexLines(
                result.text.replace(/\n\n\[Agent 已[\s\S]*$/, ""),
              ) + AGENT_STALL_FOOTNOTE
            : result.text
        : formatAgentErrorForUser(result.text);

      const preamble = `**${status}** · 耗时 ${elapsed} · \`${finalWorkspace}\``;
      let savedFileRelPath: string | null = null;
      if (body.length >= this.config.REPLY_SAVE_TO_FILE_MIN_CHARS) {
        try {
          savedFileRelPath = await saveReplyToWorkspace(finalWorkspace, body, {
            statusLine: status,
            elapsed,
          });
        } catch (err) {
          console.error("[dingtalk] 保存完整回复到工作区失败", err);
        }
      }

      const partCount = await sendLongMarkdown({
        sessionWebhook: msg.sessionWebhook,
        title: `${backendLabel(backend)} 回复`,
        preamble,
        body,
        maxCharsPerMessage: this.config.MAX_REPLY_CHARS,
        chunkDelayMs: this.config.REPLY_CHUNK_DELAY_MS,
        savedFileRelPath,
      });

      if (
        savedFileRelPath &&
        this.config.AUTO_SEND_SAVED_REPLY_FILE &&
        this.config.DINGTALK_SEND_FILES
      ) {
        try {
          const fileResult = await sendWorkspaceFile(
            this.config,
            msg.sessionWebhook,
            finalWorkspace,
            savedFileRelPath,
            {
              openConversationId: msg.conversationId,
              senderStaffId: msg.senderStaffId,
            },
          );
          if (fileResult.sent) {
            await sendText(
              msg.sessionWebhook,
              describeSendFileResult(fileResult),
              this.config.MAX_REPLY_CHARS,
            );
          } else if (fileResult.skippedReason) {
            await sendText(
              msg.sessionWebhook,
              `${describeSendFileResult(fileResult)}\n\n完整内容仍在工作区：\`${savedFileRelPath}\`\n可用 /file ${savedFileRelPath} 重试，或自行复制。`,
              this.config.MAX_REPLY_CHARS,
            );
          }
        } catch (err) {
          console.error("[dingtalk] 自动发送保存的回复文件失败", err);
          await sendText(
            msg.sessionWebhook,
            `完整回复已保存到 \`${savedFileRelPath}\`，但自动发送文件失败。\n可手动：/file ${savedFileRelPath}`,
            this.config.MAX_REPLY_CHARS,
          );
        }
      }

      if (this.config.DEBUG) {
        console.log("[dingtalk] 已发送最终结果", {
          conversationId: msg.conversationId,
          workspace: finalWorkspace,
          exitCode: result.exitCode,
          partCount,
          savedFile: savedFileRelPath,
          bodyLength: body.length,
        });
      }
    } catch (err) {
      taskFailed = true;
      if (!this.wasCancelled(msg.conversationId)) {
        const message = err instanceof Error ? err.message : String(err);
        await sendText(
          msg.sessionWebhook,
          `执行失败：${message}\n\n工作区：${workspace}\n可发送 /cancel 后重试。`,
          this.config.MAX_REPLY_CHARS,
        );
      }
    } finally {
      const cancelled = this.wasCancelled(msg.conversationId);
      if (cancelled || taskFailed) {
        await this.sendRevertAdviceIfNeeded(msg, workspace, {
          cancelled,
          failed: taskFailed && !cancelled,
        });
      }
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (stallWatchTimer) clearInterval(stallWatchTimer);
      this.runningProcess.delete(msg.conversationId);
      this.busy.delete(msg.conversationId);
      this.taskStartedAt.delete(msg.conversationId);
      this.taskPromptPreview.delete(msg.conversationId);
      this.taskActivity.delete(msg.conversationId);
      this.stallWarnedAt.delete(msg.conversationId);
      this.clearCancelled(msg.conversationId);
    }
  }
}
