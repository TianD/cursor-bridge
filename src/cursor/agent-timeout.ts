import type { AppConfig } from "../config.js";

export interface AgentTimeoutController {
  /** 收到 Agent 流式事件时调用；滑动模式下重置空闲计时 */
  touch(): void;
  dispose(): void;
}

export function createAgentTimeoutController(
  config: AppConfig,
  startedAt: number,
  onTimeout: (reason: string) => void,
): AgentTimeoutController {
  let lastEventAt = startedAt;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let hardTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const limitMs = config.AGENT_TIMEOUT_MS;
  const maxMs = config.AGENT_TIMEOUT_MAX_MS;

  const fire = (message: string) => {
    if (disposed) return;
    disposed = true;
    if (idleTimer) clearTimeout(idleTimer);
    if (hardTimer) clearTimeout(hardTimer);
    onTimeout(message);
  };

  const scheduleIdle = () => {
    if (disposed || limitMs <= 0) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      const idleFor = Date.now() - lastEventAt;
      fire(
        config.AGENT_TIMEOUT_SLIDE
          ? `Agent 已 ${Math.round(idleFor / 1000)} 秒无新输出（空闲上限 ${Math.round(limitMs / 1000)} 秒），可能卡死，已终止。`
          : `Agent 执行超时（${Math.round(limitMs / 1000)} 秒），已终止。可发送 /cancel 后重试。`,
      );
    }, limitMs);
    idleTimer.unref?.();
  };

  if (config.AGENT_TIMEOUT_SLIDE) {
    scheduleIdle();
    if (maxMs > 0) {
      hardTimer = setTimeout(() => {
        fire(
          `Agent 总时长超过上限（${Math.round(maxMs / 1000)} 秒），已终止。可将任务拆步或调大 AGENT_TIMEOUT_MAX_MS。`,
        );
      }, maxMs);
      hardTimer.unref?.();
    }
  } else {
    hardTimer = setTimeout(() => {
      fire(`Agent 执行超时（${Math.round(limitMs / 1000)} 秒），已终止。可发送 /cancel 后重试。`);
    }, limitMs);
    hardTimer.unref?.();
  }

  return {
    touch() {
      if (disposed || !config.AGENT_TIMEOUT_SLIDE) return;
      lastEventAt = Date.now();
      scheduleIdle();
    },
    dispose() {
      disposed = true;
      if (idleTimer) clearTimeout(idleTimer);
      if (hardTimer) clearTimeout(hardTimer);
    },
  };
}
