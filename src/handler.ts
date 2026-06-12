import type { ChildProcess } from "node:child_process";
import type { AppConfig } from "./config.js";
import {
  type AgentTaskActivity,
  createAgentChat,
  killProcess,
  runCursorAgent,
} from "./cursor/agent-runner.js";
import { formatActivityForUser } from "./cursor/stream-events.js";
import {
  formatAgentErrorForUser,
  isRetryableAgentError,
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
import type { ConversationSession } from "./session/manager.js";
import { SessionManager } from "./session/manager.js";
import {
  parseWorkspaceAddArgs,
  parseWorkspaceRemoveArgs,
  WorkspaceAliasStore,
} from "./workspace/alias-store.js";
import { tryParseWorkspaceSwitchText } from "./workspace/aliases.js";
import { resolveAndValidateWorkspace } from "./workspace/resolver.js";
import { isPriorityCommand } from "./handler/commands.js";
import { formatDuration } from "./util/duration.js";

const HELP_TEXT = `Cursor 钉钉桥接 · 指令说明

直接发送文字：在当前工作区交给 Cursor Agent 执行。

/workspace — 查看当前工作区
/workspace <路径或别名> — 切换工作区（绝对路径无需别名）
/workspace add <别名> <路径> — 添加项目别名（即时生效，无需停服）
/workspace remove <别名> — 删除别名
/workspace list — 查看已配置的项目别名
/workspace reload — 重新读取 data/workspace-aliases.json
切换 — 也支持：切换到WHATIF / 切换到WHATIF项目路径
/ws — /workspace 简写
/new — 新建 Cursor 对话（保留工作区）
/status — 查看状态（含长任务已运行时长）
/file <相对或绝对路径> — 发送工作区内的文档/视频等到钉钉（≤10MB）
/cancel — 取消正在执行的任务
/help — 本帮助

【长任务建议】
1. 拆成多步：先「列出计划」再「执行第1步」
2. 用 /new 开新对话，避免上下文过长
3. 执行中可随时发 /status 看进度、/cancel 取消（无需等待当前任务结束）
4. 超时默认按「空闲」计：有输出会续期；发 /status 可看当前卡在哪一步
5. 极长任务可设 AGENT_TIMEOUT_MAX_MS 限制总时长`;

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
        `你好！钉钉 ↔ Cursor 桥接在线。\n当前工作区：${ws}\n\n直接发开发需求即可；发送 /help 查看指令。`,
        this.config.MAX_REPLY_CHARS,
      );
      return;
    }

    await this.runAgentTask(msg, text);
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
        const wasBusy = this.cancelRunning(msg.conversationId);
        await sendText(
          msg.sessionWebhook,
          wasBusy
            ? "已取消当前任务，可以发送新指令了。"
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
          `已新建 Cursor 对话（工作区未变）。\n当前工作区：${ws}`,
          this.config.MAX_REPLY_CHARS,
        );
        return;
      }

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
          session?.chatId
            ? `Cursor 会话：${session.chatId}`
            : "Cursor 会话：（尚未创建）",
          `默认工作区：${this.config.defaultWorkspace}`,
          ...aliasLines,
          `钉钉会话：${msg.conversationId}`,
          msg.conversationType === "2"
            ? `群聊：${msg.conversationTitle ?? "未知"}`
            : "单聊",
        ];
        await sendText(msg.sessionWebhook, lines.join("\n"), this.config.MAX_REPLY_CHARS);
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

  private async handleSendFileCommand(
    msg: InboundMessage,
    rest: string,
  ): Promise<void> {
    const fileArg = rest.trim();
    if (!fileArg) {
      await sendText(
        msg.sessionWebhook,
        "用法：/file <路径>\n示例：\n/file docs/dingtalk-replies/reply-20260101-120000.md\n/file demo.mp4\n\n路径相对当前工作区；单文件 ≤10MB（可在 .env 调整 DINGTALK_FILE_MAX_BYTES）。",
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

      const cleared = session.chatId === undefined;
      await sendText(
        msg.sessionWebhook,
        `✅ 已切换工作区：\n${resolved}${cleared ? "\n\n（已清空 Cursor 对话，下条消息在新项目中开始）" : ""}`,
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
    patch: Partial<Pick<ConversationSession, "chatId">>,
  ): Promise<void> {
    const workspace = this.workspaceFor(msg.conversationId);
    const existing = this.sessions.get(msg.conversationId);
    const session: ConversationSession = {
      conversationId: msg.conversationId,
      workspace,
      chatId: patch.chatId ?? existing?.chatId,
      updatedAt: Date.now(),
      lastSenderNick: msg.senderNick,
    };
    await this.sessions.set(session);
  }

  private async runAgentTask(msg: InboundMessage, prompt: string): Promise<void> {
    this.busy.add(msg.conversationId);
    const startedAt = Date.now();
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
          `⚠️ Cursor 可能卡住了（已 ${formatDuration(idleMs)} 无新输出）\n${formatStepLine()}\n工作区：${workspace}\n\n可发 /status 查看详情，或 /cancel 取消后拆成更小步骤重试。`,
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
      const workspace = this.workspaceFor(msg.conversationId);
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
        session.chatId = undefined;
      }

      if (!session.chatId) {
        session.chatId = await createAgentChat(this.config, workspace, (proc) => {
          this.runningProcess.set(msg.conversationId, proc);
        });
        if (this.wasCancelled(msg.conversationId)) {
          return;
        }
        await this.sessions.set(session);
      }

      const longHint =
        prompt.length > 100 ? "\n（任务较长，将定期发送进度心跳）" : "";
      await sendText(
        msg.sessionWebhook,
        `⏳ ${msg.senderNick}，Cursor 正在处理…${longHint}\n工作区：${workspace}\n${timeoutDesc}\n执行中会推送当前步骤；卡住时发 /status`,
        this.config.MAX_REPLY_CHARS,
      );
      if (this.config.DEBUG) {
        console.log("[dingtalk] 已发送「处理中」", {
          conversationId: msg.conversationId,
          workspace,
        });
      }

      const agentPrompt = wrapPromptForDingTalk(prompt);
      const approveMcps = resolveApproveMcps(this.config, prompt);
      if (this.config.DEBUG) {
        console.log("[dingtalk] agent 启动", {
          conversationId: msg.conversationId,
          approveMcps,
          promptPreview: prompt.slice(0, 80),
        });
      }

      let result = await runCursorAgent(this.config, {
        prompt: agentPrompt,
        workspace,
        chatId: session.chatId,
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
          const preview = accumulated.slice(-200).trim();
          if (!preview || preview === lastSentProgress) return;
          lastProgressAt = now;
          lastSentProgress = preview;
          const wsNow = this.workspaceFor(msg.conversationId);
          const elapsed = formatDuration(now - startedAt);
          const step = formatStepLine();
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
      });

      if (this.wasCancelled(msg.conversationId)) {
        return;
      }

      if (
        result.exitCode !== 0 &&
        isRetryableAgentError(result.text) &&
        session.chatId
      ) {
        if (this.config.DEBUG) {
          console.log("[dingtalk] 可重试错误，换新 Cursor 会话重试一次", {
            conversationId: msg.conversationId,
          });
        }
        session.chatId = undefined;
        await this.sessions.set(session);
        session.chatId = await createAgentChat(this.config, workspace);
        await this.sessions.set(session);
        result = await runCursorAgent(this.config, {
          prompt: agentPrompt,
          workspace,
          chatId: session.chatId,
          approveMcps,
          onProcess: (proc) => {
            this.runningProcess.set(msg.conversationId, proc);
          },
        });
      }

      if (this.wasCancelled(msg.conversationId)) {
        return;
      }

      await this.persistSession(msg, {
        chatId: result.chatId ?? session.chatId,
      });

      const finalWorkspace = this.workspaceFor(msg.conversationId);
      const elapsed = formatDuration(Date.now() - startedAt);
      const status =
        result.exitCode === 0 ? "✅ 完成" : `⚠️ 退出码 ${result.exitCode}`;
      const body =
        result.exitCode === 0 ? result.text : formatAgentErrorForUser(result.text);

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
        title: "Cursor 回复",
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
      if (!this.wasCancelled(msg.conversationId)) {
        const message = err instanceof Error ? err.message : String(err);
        await sendText(
          msg.sessionWebhook,
          `执行失败：${message}\n\n工作区：${this.workspaceFor(msg.conversationId)}\n可发送 /cancel 后重试。`,
          this.config.MAX_REPLY_CHARS,
        );
      }
    } finally {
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
