/** Codex `codex exec --json` JSONL 事件解析 */

import type { AgentTaskActivity } from "../cursor/stream-events.js";
import {
  friendlyCodexTransientSummary,
  isTransientCodexNotice,
} from "./transient.js";
import {
  buildCodexItemCompletedEvent,
  type CodexItemCompletedEvent,
} from "./item-completed.js";

export type { CodexItemCompletedEvent };

export interface CodexStreamHandleResult {
  textDelta: string;
  threadId?: string;
  activity?: Pick<AgentTaskActivity, "summary" | "phase" | "toolName">;
  isStreamEvent: boolean;
  /** item.completed 时供钉钉短报 */
  itemCompleted?: CodexItemCompletedEvent;
}

interface CodexJsonLine {
  type?: string;
  thread_id?: string;
  item?: {
    id?: string;
    type?: string;
    command?: string;
    path?: string;
    action?: string;
    text?: string;
    message?: string;
    status?: string;
  };
  message?: string;
}

function truncate(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max - 1)}…`;
}

function describeCodexItem(
  item: CodexJsonLine["item"],
  started: boolean,
): Pick<AgentTaskActivity, "summary" | "phase" | "toolName"> | undefined {
  if (!item?.type) return undefined;
  const verb = started ? "正在" : "已完成";

  switch (item.type) {
    case "command_execution":
      return {
        phase: "tool",
        toolName: "bash",
        summary: `${verb}执行命令：${truncate(item.command ?? "?", 80)}`,
      };
    case "file_change":
      return {
        phase: "tool",
        toolName: "file",
        summary: `${verb}${item.action ?? "修改"}文件：${item.path ?? "?"}`,
      };
    case "agent_message":
      return item.text
        ? { phase: "responding", summary: "正在生成回复…" }
        : { phase: "thinking", summary: "正在思考…" };
    case "error": {
      const msg = item.message ?? item.text ?? "";
      if (isTransientCodexNotice(msg)) {
        return {
          phase: "thinking",
          summary: friendlyCodexTransientSummary(msg),
        };
      }
      return {
        phase: "responding",
        summary: truncate(msg || "Codex 警告", 80),
      };
    }
    case "reasoning":
      return { phase: "thinking", summary: started ? "正在思考…" : "思考完成" };
    case "todo_list":
      return { phase: "thinking", summary: "正在更新任务计划…" };
    case "mcp_tool_call":
      return {
        phase: "tool",
        toolName: "mcp",
        summary: `${verb}调用 MCP 工具`,
      };
    case "web_search":
      return {
        phase: "tool",
        toolName: "search",
        summary: `${verb}搜索网页`,
      };
    default:
      return {
        phase: "tool",
        toolName: item.type,
        summary: `${verb}使用 ${item.type}`,
      };
  }
}

export function handleCodexJsonLine(
  rawLine: string,
): CodexStreamHandleResult | null {
  const trimmed = rawLine.trim();
  if (!trimmed) return null;

  let line: CodexJsonLine;
  try {
    line = JSON.parse(trimmed) as CodexJsonLine;
  } catch {
    return null;
  }

  if (line.type === "thread.started" && line.thread_id) {
    return {
      textDelta: "",
      threadId: line.thread_id,
      isStreamEvent: true,
      activity: { phase: "init", summary: "Codex 会话已启动…" },
    };
  }

  if (line.type === "turn.started") {
    return {
      textDelta: "",
      isStreamEvent: true,
      activity: { phase: "thinking", summary: "Codex 正在处理…" },
    };
  }

  if (line.type === "item.started" && line.item) {
    return {
      textDelta: "",
      isStreamEvent: true,
      activity: describeCodexItem(line.item, true),
    };
  }

  if (line.type === "item.updated" && line.item) {
    return {
      textDelta: "",
      isStreamEvent: true,
      activity: describeCodexItem(line.item, true),
    };
  }

  if (line.type === "item.completed" && line.item) {
    const activity = describeCodexItem(line.item, false);
    const itemCompleted = buildCodexItemCompletedEvent(line.item) ?? undefined;
    let text = "";
    if (line.item.type === "agent_message" && typeof line.item.text === "string") {
      text = line.item.text;
    } else if (
      line.item.type === "error" &&
      typeof (line.item.message ?? line.item.text) === "string"
    ) {
      const errMsg = line.item.message ?? line.item.text ?? "";
      if (!isTransientCodexNotice(errMsg)) {
        text = errMsg;
      }
    }
    return {
      textDelta: text,
      isStreamEvent: true,
      activity,
      itemCompleted,
    };
  }

  if (line.type === "item.agent_message" && line.item?.text) {
    return {
      textDelta: line.item.text,
      isStreamEvent: true,
      activity: { phase: "responding", summary: "正在生成回复…" },
    };
  }

  if (line.type === "error") {
    const errMsg = line.message ?? "未知错误";
    if (isTransientCodexNotice(errMsg)) {
      return {
        textDelta: "",
        isStreamEvent: true,
        activity: {
          phase: "thinking",
          summary: friendlyCodexTransientSummary(errMsg),
        },
      };
    }
    return {
      textDelta: errMsg,
      isStreamEvent: true,
      activity: {
        phase: "done",
        summary: `Codex 报错：${truncate(errMsg, 120)}`,
      },
    };
  }

  if (line.type === "turn.completed" || line.type === "turn.failed") {
    return {
      textDelta: "",
      isStreamEvent: true,
      activity: {
        phase: "done",
        summary:
          line.type === "turn.failed" ? "Codex 回合失败" : "Codex 回合完成…",
      },
    };
  }

  return { textDelta: "", isStreamEvent: Boolean(line.type) };
}
