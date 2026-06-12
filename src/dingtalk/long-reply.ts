import fs from "node:fs/promises";
import path from "node:path";
import { sendMarkdown } from "./reply.js";

/** 在段落/换行/空格边界切分，避免截断半行 */
export function chunkText(text: string, maxChars: number): string[] {
  if (maxChars < 200) {
    throw new Error("maxChars too small for chunking");
  }
  if (text.length <= maxChars) return [text];

  const chunks: string[] = [];
  let rest = text;

  while (rest.length > 0) {
    if (rest.length <= maxChars) {
      chunks.push(rest);
      break;
    }

    const window = rest.slice(0, maxChars);
    let cut = window.lastIndexOf("\n\n");
    if (cut < 0) cut = window.lastIndexOf("\n");
    if (cut < 0) cut = window.lastIndexOf(" ");
    if (cut < maxChars * 0.25) {
      cut = maxChars;
    }

    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }

  return chunks.filter((c) => c.length > 0);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatReplyFilename(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `reply-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.md`;
}

/** 超长回复写入工作区 docs/dingtalk-replies/ */
export async function saveReplyToWorkspace(
  workspace: string,
  body: string,
  meta: { statusLine: string; elapsed: string },
): Promise<string | null> {
  const dir = path.join(workspace, "docs", "dingtalk-replies");
  await fs.mkdir(dir, { recursive: true });
  const filename = formatReplyFilename();
  const absPath = path.join(dir, filename);
  const fileBody = [
    "# Cursor Agent 完整回复",
    "",
    `- ${meta.statusLine}`,
    `- 耗时：${meta.elapsed}`,
    `- 保存时间：${new Date().toISOString()}`,
    "",
    "---",
    "",
    body,
    "",
  ].join("\n");
  await fs.writeFile(absPath, fileBody, "utf8");
  return path.join("docs", "dingtalk-replies", filename);
}

export interface SendLongMarkdownOptions {
  sessionWebhook: string;
  title: string;
  /** 首条前的状态行（耗时、工作区等） */
  preamble: string;
  body: string;
  maxCharsPerMessage: number;
  chunkDelayMs: number;
  /** 相对工作区的文档路径（可选） */
  savedFileRelPath?: string | null;
}

/**
 * 超长 Markdown 分段发送；首条含 preamble，每条标注 [n/m]。
 */
export async function sendLongMarkdown(
  options: SendLongMarkdownOptions,
): Promise<number> {
  const {
    sessionWebhook,
    title,
    preamble,
    body,
    maxCharsPerMessage,
    chunkDelayMs,
    savedFileRelPath,
  } = options;

  const fileNote = savedFileRelPath
    ? `\n\n📄 **完整内容已保存到工作区**\n\`${savedFileRelPath}\``
    : "";

  const fullText = `${body}${fileNote}`;
  const partLabelReserve = 20;
  const chunkSize = Math.max(
    600,
    maxCharsPerMessage - partLabelReserve - (preamble.length > 0 ? 0 : 0),
  );

  const parts = chunkText(fullText, chunkSize);
  const total = parts.length;

  for (let i = 0; i < total; i++) {
    const partLabel = total > 1 ? `**[${i + 1}/${total}]**\n\n` : "";
    const head = i === 0 ? `${preamble}\n\n` : "";
    const segment = head + partLabel + parts[i]!;

    await sendMarkdown(
      sessionWebhook,
      total > 1 ? `${title} (${i + 1}/${total})` : title,
      segment,
      maxCharsPerMessage,
    );

    if (i < total - 1 && chunkDelayMs > 0) {
      await sleep(chunkDelayMs);
    }
  }

  return total;
}
