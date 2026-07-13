/** Codex `item.completed` 事件 → 钉钉短报文案 */

import { isTransientCodexNotice } from "./transient.js";

export interface CodexItemCompletedEvent {
  itemType: string;
  title: string;
  body?: string;
}

function truncate(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max - 1)}…`;
}

function basename(path: string): string {
  const norm = path.replace(/\\/g, "/");
  const i = norm.lastIndexOf("/");
  return i >= 0 ? norm.slice(i + 1) : path;
}

/** 从 item.completed 的 item 构造短报；无需推送时返回 null */
export function buildCodexItemCompletedEvent(
  item: {
    type?: string;
    command?: string;
    path?: string;
    action?: string;
    text?: string;
    message?: string;
    status?: string;
  } | undefined,
): CodexItemCompletedEvent | null {
  if (!item?.type) return null;

  switch (item.type) {
    case "command_execution": {
      const cmd = item.command?.trim();
      if (!cmd) return null;
      const status =
        item.status && item.status !== "completed"
          ? ` · ${item.status}`
          : "";
      return {
        itemType: item.type,
        title: `✅ 命令执行完成${status}`,
        body: truncate(cmd, 220),
      };
    }
    case "file_change": {
      const path = item.path?.trim();
      if (!path) return null;
      const action = item.action ?? "修改";
      return {
        itemType: item.type,
        title: `✅ 文件已${action}`,
        body: `${basename(path)}\n\`${truncate(path, 120)}\``,
      };
    }
    case "agent_message": {
      const text = item.text?.trim();
      if (!text) return null;
      return {
        itemType: item.type,
        title: "💬 Codex 回复片段",
        body: truncate(text, 500),
      };
    }
    case "mcp_tool_call":
      return {
        itemType: item.type,
        title: "✅ MCP 工具调用完成",
        body: item.message?.trim() || undefined,
      };
    case "web_search":
      return {
        itemType: item.type,
        title: "✅ 网页搜索完成",
        body: item.message?.trim() || undefined,
      };
    case "todo_list":
      return {
        itemType: item.type,
        title: "📋 任务计划已更新",
        body: item.text?.trim() ? truncate(item.text, 300) : undefined,
      };
    case "error": {
      const msg = (item.message ?? item.text ?? "").trim();
      if (!msg || isTransientCodexNotice(msg)) return null;
      return {
        itemType: item.type,
        title: "⚠️ Codex 警告",
        body: truncate(msg, 300),
      };
    }
    case "reasoning":
      // 思考完成太频繁，不单独推送
      return null;
    default:
      return {
        itemType: item.type,
        title: `✅ ${item.type} 完成`,
        body: item.text?.trim() ? truncate(item.text, 200) : undefined,
      };
  }
}

/** 格式化为钉钉 Markdown 短报 */
export function formatCodexItemCompletedMarkdown(
  event: CodexItemCompletedEvent,
  stepPrefix?: string,
): string {
  const lines = [event.title];
  if (stepPrefix?.trim()) {
    lines.unshift(stepPrefix.trim());
  }
  if (event.body) {
    lines.push("", event.body);
  }
  return lines.join("\n");
}
