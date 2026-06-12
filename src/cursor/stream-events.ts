/** Agent stream-json 事件解析：提取当前步骤描述，供钉钉状态/卡点通知使用 */

export interface AgentTaskActivity {
  /** 人类可读：正在做什么 */
  summary: string;
  /** 粗粒度阶段 */
  phase: "init" | "thinking" | "tool" | "responding" | "done";
  toolName?: string;
  lastEventAt: number;
  eventCount: number;
}

export interface StreamLineHandleResult {
  textDelta: string;
  chatId?: string;
  activity?: Pick<AgentTaskActivity, "summary" | "phase" | "toolName">;
  isStreamEvent: boolean;
}

interface StreamJsonLine {
  type?: string;
  subtype?: string;
  text?: string;
  result?: string;
  content?: string;
  chatId?: string;
  session_id?: string;
  timestamp_ms?: number;
  model_call_id?: string;
  message?: {
    content?: Array<{ type?: string; text?: string }>;
  };
  tool_call?: Record<string, unknown>;
}

function basename(path: string): string {
  const norm = path.replace(/\\/g, "/");
  const i = norm.lastIndexOf("/");
  return i >= 0 ? norm.slice(i + 1) : norm;
}

function truncate(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max - 1)}…`;
}

function parseJsonArgs(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return undefined;
    }
  }
  if (raw && typeof raw === "object") return raw as Record<string, unknown>;
  return undefined;
}

function describeToolCall(
  toolCall: Record<string, unknown> | undefined,
  subtype: string | undefined,
): Pick<AgentTaskActivity, "summary" | "phase" | "toolName"> | undefined {
  if (!toolCall) return undefined;

  for (const [key, value] of Object.entries(toolCall)) {
    if (key === "function" && value && typeof value === "object") {
      const fn = value as { name?: string; arguments?: unknown };
      const name = fn.name ?? "tool";
      const args = parseJsonArgs(fn.arguments);
      const detail =
        typeof args?.command === "string"
          ? truncate(args.command, 80)
          : typeof args?.path === "string"
            ? basename(args.path)
            : typeof args?.query === "string"
              ? truncate(args.query, 60)
              : "";
      const verb = subtype === "completed" ? "已完成" : "正在调用";
      return {
        phase: "tool",
        toolName: name,
        summary: detail
          ? `${verb} MCP/工具 ${name}：${detail}`
          : `${verb} MCP/工具 ${name}`,
      };
    }

    if (!key.endsWith("ToolCall") || !value || typeof value !== "object") continue;

    const toolName = key.replace(/ToolCall$/, "");
    const block = value as { args?: Record<string, unknown> };
    const args = block.args ?? {};
    const verb = subtype === "completed" ? "已完成" : "正在";

    switch (toolName) {
      case "read":
        return {
          phase: "tool",
          toolName: "read",
          summary: `${verb}读取文件 ${basename(String(args.path ?? "?"))}`,
        };
      case "write":
        return {
          phase: "tool",
          toolName: "write",
          summary: `${verb}写入文件 ${basename(String(args.path ?? "?"))}`,
        };
      case "bash":
      case "shell":
        return {
          phase: "tool",
          toolName: toolName,
          summary: `${verb}执行命令：${truncate(String(args.command ?? args.cmd ?? "?"), 80)}`,
        };
      case "list":
        return {
          phase: "tool",
          toolName: "list",
          summary: `${verb}列出目录 ${basename(String(args.path ?? "."))}`,
        };
      case "search":
      case "grep":
        return {
          phase: "tool",
          toolName: toolName,
          summary: `${verb}搜索代码：${truncate(String(args.pattern ?? args.query ?? "?"), 60)}`,
        };
      case "delete":
        return {
          phase: "tool",
          toolName: "delete",
          summary: `${verb}删除 ${basename(String(args.path ?? "?"))}`,
        };
      default:
        return {
          phase: "tool",
          toolName,
          summary: `${verb}使用工具 ${toolName}`,
        };
    }
  }

  return undefined;
}

function extractTextFromLine(line: StreamJsonLine): string {
  if (typeof line.text === "string" && line.text) return line.text;
  if (typeof line.result === "string" && line.result) return line.result;
  if (typeof line.content === "string" && line.content) return line.content;
  if (line.type === "assistant" && line.message?.content) {
    return line.message.content
      .filter((b) => b.type === "text" && b.text)
      .map((b) => b.text!)
      .join("");
  }
  return "";
}

/** 按 Cursor 文档过滤 stream-partial-output 的重复 assistant 事件 */
function shouldSkipAssistantDelta(line: StreamJsonLine): boolean {
  if (line.type !== "assistant") return false;
  // 有 model_call_id = 工具调用前的缓冲刷新（重复文本）
  if (line.model_call_id) return true;
  // 无 timestamp_ms = 回合结束时的最终刷新（重复文本）
  if (line.timestamp_ms === undefined && line.message?.content?.length) return true;
  return false;
}

export function handleStreamJsonLine(
  rawLine: string,
  now = Date.now(),
): StreamLineHandleResult | null {
  const trimmed = rawLine.trim();
  if (!trimmed) return null;

  let line: StreamJsonLine;
  try {
    line = JSON.parse(trimmed) as StreamJsonLine;
  } catch {
    return null;
  }

  const chatId =
    line.chatId ??
    (typeof line.session_id === "string" ? line.session_id : undefined);

  if (line.type === "system" && line.subtype === "init") {
    return {
      textDelta: "",
      chatId,
      isStreamEvent: true,
      activity: {
        phase: "init",
        summary: `Agent 已启动（模型：${(line as { model?: string }).model ?? "默认"}）`,
      },
    };
  }

  if (line.type === "tool_call") {
    const activity = describeToolCall(line.tool_call, line.subtype);
    return {
      textDelta: "",
      chatId,
      isStreamEvent: true,
      activity,
    };
  }

  if (line.type === "assistant") {
    if (shouldSkipAssistantDelta(line)) {
      return { textDelta: "", chatId, isStreamEvent: true };
    }
    const delta = extractTextFromLine(line);
    return {
      textDelta: delta,
      chatId,
      isStreamEvent: true,
      activity: delta
        ? { phase: "responding", summary: "正在生成回复…" }
        : { phase: "thinking", summary: "正在思考…" },
    };
  }

  if (line.type === "result") {
    const delta = extractTextFromLine(line);
    return {
      textDelta: delta,
      chatId,
      isStreamEvent: true,
      activity: { phase: "done", summary: "即将完成…" },
    };
  }

  return { textDelta: "", chatId, isStreamEvent: false };
}

export function formatActivityForUser(
  activity: AgentTaskActivity,
  idleMs: number,
): string {
  const idleSec = Math.floor(idleMs / 1000);
  if (idleSec < 60) {
    return activity.summary;
  }
  const idleMin = Math.floor(idleSec / 60);
  return `${activity.summary}\n（已 ${idleMin} 分钟无新输出，可能卡在此步骤）`;
}
