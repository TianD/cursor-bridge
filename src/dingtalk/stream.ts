import { DWClient, TOPIC_ROBOT } from "dingtalk-stream";
import type { AppConfig } from "../config.js";
import type { MessageHandler } from "../handler.js";
import { parseRobotMessage, parseRobotMessageMeta } from "./types.js";
import { sendText } from "./reply.js";

export interface DingTalkStreamHandle {
  client: DWClient;
  /** 停止连接巡检（退出前调用） */
  stop: () => void;
}

export function startDingTalkStream(
  config: AppConfig,
  handler: MessageHandler,
): DingTalkStreamHandle {
  // SDK 运行时合并 defaultConfig（含 autoReconnect），构造参数类型未完整导出
  const client = new DWClient({
    clientId: config.DINGTALK_CLIENT_ID,
    clientSecret: config.DINGTALK_CLIENT_SECRET,
    debug: config.DEBUG,
    keepAlive: config.DINGTALK_KEEP_ALIVE,
    autoReconnect: config.DINGTALK_AUTO_RECONNECT,
  } as ConstructorParameters<typeof DWClient>[0] & {
    autoReconnect?: boolean;
  });

  let stopping = false;
  let watchTimer: ReturnType<typeof setInterval> | undefined;

  client.registerCallbackListener(TOPIC_ROBOT, (res) => {
    const messageId = res.headers.messageId;
    const inbound = parseRobotMessage(res.data);

    if (!inbound) {
      const meta = parseRobotMessageMeta(res.data);
      if (meta?.msgtype) {
        console.warn("[dingtalk] 无法解析的消息类型", {
          msgtype: meta.msgtype,
          from: meta.senderNick,
        });
        if (meta.sessionWebhook) {
          void sendText(
            meta.sessionWebhook,
            `暂不支持的消息类型「${meta.msgtype}」。\n请改用纯文本发送（Windows 钉钉粘贴长文时可选「纯文本」），或拆成多条短消息。`,
            config.MAX_REPLY_CHARS,
          ).catch((err) => {
            console.error("[dingtalk] 发送解析失败提示失败", err);
          });
        }
      }
      client.socketCallBackResponse(messageId, { response: null });
      return;
    }

    if (config.DEBUG) {
      console.log("[dingtalk] inbound", {
        from: inbound.senderNick,
        conversationId: inbound.conversationId,
        msgtype: inbound.msgtype,
        text: inbound.text.slice(0, 120),
        textLength: inbound.text.length,
      });
    }

    // 先 ACK，避免超时重推；业务异步处理
    client.socketCallBackResponse(messageId, { response: null });

    void handler.handle(inbound).catch((err) => {
      console.error("[dingtalk] handle error", err);
    });
  });

  void client.connect().then(() => {
    logConnectionState(client, "Stream 已连接，等待机器人消息…");
  });

  if (config.DINGTALK_CONNECTION_WATCH_MS > 0) {
    watchTimer = setInterval(() => {
      if (stopping) return;
      watchConnection(client, config);
    }, config.DINGTALK_CONNECTION_WATCH_MS);
  }

  const stop = () => {
    stopping = true;
    if (watchTimer) {
      clearInterval(watchTimer);
      watchTimer = undefined;
    }
  };

  return { client, stop };
}

function logConnectionState(
  client: DWClient,
  message: string,
  extra?: Record<string, unknown>,
): void {
  console.log(
    `[dingtalk] ${message}`,
    {
      connected: client.connected,
      registered: client.registered,
      reconnecting: client.reconnecting,
      keepAlive: client.config.keepAlive,
      autoReconnect: client.config.autoReconnect,
      ...extra,
    },
  );
}

function watchConnection(client: DWClient, config: AppConfig): void {
  const { connected, registered, reconnecting } = client;

  if (connected && registered) {
    if (config.DEBUG) {
      logConnectionState(client, "连接巡检：正常");
    }
    return;
  }

  logConnectionState(client, "连接巡检：异常，检查重连");

  if (!connected && !reconnecting) {
    console.log("[dingtalk] 主动触发重连…");
    void client.connect().catch((err) => {
      console.error("[dingtalk] 主动重连失败", err);
    });
  }
}
