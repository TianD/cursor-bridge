export type DingTalkMsgType =
  | "text"
  | "markdown"
  | "file"
  | "image"
  | "video";

export interface ReplyPayload {
  msgtype: DingTalkMsgType;
  text?: { content: string };
  markdown?: { title: string; text: string };
  file?: { mediaId: string; fileType: string; fileName: string };
  image?: { mediaId: string };
  video?: { videoMediaId: string; duration: string; picMediaId?: string };
}

export async function replyViaSessionWebhook(
  sessionWebhook: string,
  payload: ReplyPayload,
): Promise<void> {
  const res = await fetch(sessionWebhook, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`钉钉回复失败 HTTP ${res.status}: ${body}`);
  }

  const json = (await res.json().catch(() => ({}))) as {
    errcode?: number;
    errmsg?: string;
  };
  if (json.errcode !== undefined && json.errcode !== 0) {
    throw new Error(`钉钉回复失败 errcode=${json.errcode} ${json.errmsg ?? ""}`);
  }
}

export function truncateForDingTalk(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 20)}\n\n…（内容已截断）`;
}

export async function sendText(
  sessionWebhook: string,
  content: string,
  maxChars: number,
): Promise<void> {
  await replyViaSessionWebhook(sessionWebhook, {
    msgtype: "text",
    text: { content: truncateForDingTalk(content, maxChars) },
  });
}

export async function sendMarkdown(
  sessionWebhook: string,
  title: string,
  text: string,
  maxChars: number,
): Promise<void> {
  await replyViaSessionWebhook(sessionWebhook, {
    msgtype: "markdown",
    markdown: {
      title: title.slice(0, 64),
      text: truncateForDingTalk(text, maxChars),
    },
  });
}
