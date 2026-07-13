/** Agent 输出是否像可重试的云端/限流错误 */
import {
  isCodexStreamDisconnectError,
  isOnlyTransientCodexText,
  isRecoverableCodexStreamFailure,
  stripTransientCodexLines,
  CODEX_STREAM_DISCONNECT_FOOTNOTE,
} from "../codex/transient.js";
import {
  AGENT_STALL_FOOTNOTE,
} from "../agent/stall.js";

export function isRetryableAgentError(text: string): boolean {
  if (isRecoverableCodexStreamFailure(text, 1)) {
    return false;
  }
  return /resource_exhausted|connection lost|rate.?limit|\b429\b|\b503\b|unavailable|overloaded|failed to reach the cursor api|failed to reach.*api|econnrefused|etimedout|network|stream disconnected before completion/i.test(
    text,
  );
}

export function isStaleCodexThreadError(text: string): boolean {
  return /no rollout found for thread|thread\/resume failed|thread\/resume.*failed/i.test(
    text,
  );
}

export function isRetryableAgentRun(
  text: string,
  exitCode: number | null,
  options?: { backend?: "cursor" | "codex"; hadResumeId?: boolean },
): boolean {
  if (exitCode === 0) return false;
  if (isRecoverableCodexStreamFailure(text, exitCode)) return false;
  if (exitCode === 124) return false;
  if (isRetryableAgentError(text)) return true;
  if (
    options?.backend === "codex" &&
    options.hadResumeId &&
    isStaleCodexThreadError(text)
  ) {
    return true;
  }
  return false;
}

/** 钉钉里展示给用户的错误说明 */
export function formatAgentErrorForUser(text: string): string {
  if (/resource_exhausted/i.test(text)) {
    return (
      "**Cursor API 限流或配额用尽**（`resource_exhausted`）\n\n" +
      "常见原因：短时间内请求太多、账户额度用完，或云端暂时过载。\n\n" +
      "建议：\n" +
      "1. 等待 1～2 分钟后重试\n" +
      "2. 发送 `/new` 清空 Cursor 对话后再试\n" +
      "3. 打开 [Cursor Dashboard](https://cursor.com/dashboard) 查看用量\n\n" +
      "---\n" +
      "技术详情：\n```\n" +
      text.slice(0, 800) +
      "\n```"
    );
  }

  if (/failed to reach the cursor api|failed to reach.*api/i.test(text)) {
    return (
      "**无法连接 Agent API**\n\n" +
      "常见原因：本机网络无法访问 Cursor/Codex 云端，或需配置代理。\n\n" +
      "建议：\n" +
      "1. 在运行桥接的本机测试网络（如 `curl -I https://api2.cursor.sh`）\n" +
      "2. 在公司网络下于 `.env` 设置 `HTTPS_PROXY=http://host:port` 后重启\n" +
      "3. 检查 Cursor 与 Codex 认证是否均已配置\n\n" +
      "---\n" +
      "技术详情：\n```\n" +
      text.slice(0, 800) +
      "\n```"
    );
  }

  if (/connection lost/i.test(text)) {
    return (
      "**Cursor 云端连接中断**（多次重连后仍失败）\n\n" +
      "建议稍等后发送 `/new`，再重新描述任务。\n\n" +
      "---\n" +
      "技术详情：\n```\n" +
      text.slice(0, 800) +
      "\n```"
    );
  }

  if (/reconnecting|request timed out|falling back from websockets/i.test(text)) {
    if (isOnlyTransientCodexText(text)) {
      return (
        "**Codex 正在连接云端**\n\n" +
        "网络重试属于正常现象，任务通常仍会继续；请稍候或查看上一条进度。\n\n" +
        "若长时间无最终结果，可发送 `/cancel` 后重试。"
      );
    }
    return (
      "**Codex 连接云端较慢或超时**\n\n" +
      "Codex 可能在重试 WebSocket/HTTPS，首次请求可能需 1～3 分钟。\n\n" +
      "建议：\n" +
      "1. 稍等后重试；检查本机能否访问 OpenAI\n" +
      "2. 公司网络下于 `.env` 设置 `HTTPS_PROXY=...` 后重启桥接\n" +
      "3. 发送 `/new` 后换更短的任务试一次\n\n" +
      "---\n" +
      "技术详情：\n```\n" +
      text.slice(0, 800) +
      "\n```"
    );
  }

  if (isCodexStreamDisconnectError(text)) {
    const cleaned = stripTransientCodexLines(text);
    if (cleaned.length >= 80) {
      return cleaned + CODEX_STREAM_DISCONNECT_FOOTNOTE;
    }
    return (
      "**Codex 云端流中断**（`stream disconnected before completion`）\n\n" +
      "Codex 在收尾阶段与云端断开，本次可能未拿到完整回复。\n\n" +
      "建议：\n" +
      "1. 直接重发任务或回复「继续」（工作区改动通常已保留）\n" +
      "2. 检查本机能否访问 `chatgpt.com`；公司网络可设 `HTTPS_PROXY`\n" +
      "3. 发送 `/new` 后拆成更小步骤\n\n" +
      "---\n" +
      "技术详情：\n```\n" +
      text.slice(0, 800) +
      "\n```"
    );
  }

  if (
    /\n\n\[Agent 已 \d+ 秒无新输出/.test(text) ||
    /可能卡死，已终止/.test(text)
  ) {
    const cleaned = stripTransientCodexLines(
      text.replace(/\n\n\[Agent 已[\s\S]*$/, ""),
    );
    if (cleaned.length >= 80) {
      return cleaned + AGENT_STALL_FOOTNOTE;
    }
  }

  return stripTransientCodexLines(text) || text;
}
