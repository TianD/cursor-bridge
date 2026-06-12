import type { RobotTextMessage } from "dingtalk-stream";

export type { RobotTextMessage };

export interface InboundMessage {
  conversationId: string;
  conversationType: "1" | "2";
  conversationTitle?: string;
  senderId: string;
  senderStaffId?: string;
  senderNick: string;
  text: string;
  sessionWebhook: string;
  sessionWebhookExpiredTime: number;
  msgId: string;
  robotCode: string;
  /** 原始钉钉 msgtype，便于调试 */
  msgtype: string;
}

type DingTalkRobotPayload = {
  msgtype: string;
  conversationId: string;
  conversationType: string;
  senderId: string;
  senderStaffId?: string;
  senderNick: string;
  sessionWebhook: string;
  sessionWebhookExpiredTime: number;
  msgId: string;
  robotCode: string;
  conversationTitle?: string;
  text?: { content?: string };
  content?: {
    richText?: Array<{ text?: string }>;
  };
};

/** 从钉钉机器人回调 JSON 提取可发送给 Agent 的纯文本 */
export function extractRobotMessageText(data: DingTalkRobotPayload): string | null {
  if (data.msgtype === "text" && data.text?.content) {
    return data.text.content.trim();
  }

  if (data.msgtype === "richText" && data.content?.richText?.length) {
    const joined = data.content.richText.map((part) => part.text ?? "").join("");
    const normalized = joined.replace(/\\n/g, "\n").replace(/\r\n/g, "\n").trim();
    return normalized || null;
  }

  return null;
}

export function parseRobotMessage(raw: string): InboundMessage | null {
  let data: DingTalkRobotPayload;
  try {
    data = JSON.parse(raw) as DingTalkRobotPayload;
  } catch {
    return null;
  }

  const text = extractRobotMessageText(data);
  if (!text) {
    return null;
  }

  if (!data.sessionWebhook || !data.conversationId) {
    return null;
  }

  return {
    conversationId: data.conversationId,
    conversationType: data.conversationType as "1" | "2",
    conversationTitle: (data as { conversationTitle?: string }).conversationTitle,
    senderId: data.senderId,
    senderStaffId: data.senderStaffId,
    senderNick: data.senderNick,
    text,
    sessionWebhook: data.sessionWebhook,
    sessionWebhookExpiredTime: data.sessionWebhookExpiredTime,
    msgId: data.msgId,
    robotCode: data.robotCode,
    msgtype: data.msgtype,
  };
}

/** 解析失败时仍尝试取出 webhook，用于提示用户 */
export function parseRobotMessageMeta(raw: string): {
  msgtype?: string;
  sessionWebhook?: string;
  senderNick?: string;
} | null {
  try {
    const data = JSON.parse(raw) as DingTalkRobotPayload;
    return {
      msgtype: data.msgtype,
      sessionWebhook: data.sessionWebhook,
      senderNick: data.senderNick,
    };
  } catch {
    return null;
  }
}

/** 去掉群聊里 @机器人 的前缀 */
export function stripAtBotPrefix(text: string): string {
  return text.replace(/^@[^\s]+\s*/u, "").trim();
}
