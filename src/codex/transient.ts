/** Codex exec 运行中的瞬时网络/重连提示（非致命，不应作为用户可见回复） */

const TRANSIENT_PATTERNS = [
  /reconnecting/i,
  /request timed out/i,
  /falling back from websockets/i,
  /https transport/i,
  /websocket/i,
  /reading additional input from stdin/i,
];

/** Codex 收尾阶段流断开（常有实质输出，非全程失败） */
const STREAM_DISCONNECT_PATTERNS = [
  /stream disconnected before completion/i,
  /error sending request for url.*codex\/responses/i,
];

export function isCodexStreamDisconnectError(message: string): boolean {
  const t = message.trim();
  if (!t) return false;
  return STREAM_DISCONNECT_PATTERNS.some((re) => re.test(t));
}

export function isTransientCodexNotice(message: string): boolean {
  const t = message.trim();
  if (!t) return false;
  if (isCodexStreamDisconnectError(t)) return true;
  return TRANSIENT_PATTERNS.some((re) => re.test(t));
}

/** 钉钉进度条上展示的友好说明（替代 raw timeout 文本） */
export function friendlyCodexTransientSummary(message: string): string {
  if (/reconnecting/i.test(message)) {
    const m = message.match(/(\d+)\s*\/\s*(\d+)/);
    if (m) {
      return `正在连接 Codex 云端…（重试 ${m[1]}/${m[2]}，请稍候）`;
    }
    return "正在连接 Codex 云端…（网络重试中，请稍候）";
  }
  if (/falling back|websocket|https transport/i.test(message)) {
    return "正在连接 Codex 云端…（切换传输方式，请稍候）";
  }
  if (/request timed out/i.test(message)) {
    return "正在连接 Codex 云端…（等待响应，请稍候）";
  }
  if (isCodexStreamDisconnectError(message)) {
    return "Codex 正在收尾…（云端流短暂断开，若已有输出将自动保留）";
  }
  return "Codex 正在处理…";
}

/** 从混合文本中剔除瞬时提示行，保留 Agent 正文 */
export function stripTransientCodexLines(text: string): string {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !isTransientCodexNotice(line))
    .join("\n")
    .trim();
}

/** 流断开但 Agent 已产出足够正文时可继续编排 */
export function isRecoverableCodexStreamFailure(
  text: string,
  exitCode: number | null,
  minContentChars = 80,
): boolean {
  if (exitCode === 0 || exitCode === null) return false;
  if (!isCodexStreamDisconnectError(text)) return false;
  return stripTransientCodexLines(text).length >= minContentChars;
}

export const CODEX_STREAM_DISCONNECT_FOOTNOTE =
  "\n\n---\n*注：Codex 云端流在收尾时短暂断开，以上为实现进度；如需继续验证请回复「继续」。*";

export function isOnlyTransientCodexText(text: string): boolean {
  const stripped = stripTransientCodexLines(text);
  return !stripped && Boolean(text.trim());
}
