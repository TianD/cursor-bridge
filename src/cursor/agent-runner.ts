import { type ChildProcess, spawn } from "node:child_process";
import type { AppConfig } from "../config.js";
import { createAgentTimeoutController } from "./agent-timeout.js";
import { agentExtraArgs, agentHeadlessFlags, buildAgentEnv } from "./env.js";
import {
  type AgentTaskActivity,
  handleStreamJsonLine,
} from "./stream-events.js";

export interface AgentRunOptions {
  prompt: string;
  workspace: string;
  chatId?: string;
  /** 为 true 时附加 --approve-mcps（由桥接按提示词推断，非每条消息默认开启） */
  approveMcps?: boolean;
  onPartial?: (accumulated: string) => void;
  onActivity?: (activity: AgentTaskActivity) => void;
  onProcess?: (proc: ChildProcess) => void;
}

export interface AgentRunResult {
  text: string;
  chatId?: string;
  exitCode: number | null;
}

const CHAT_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function findChatIdInOutput(text: string): string | undefined {
  for (const token of text.split(/\s+/)) {
    const id = token.trim();
    if (CHAT_ID_RE.test(id)) return id;
  }
  return undefined;
}

function killProcess(proc: ChildProcess): void {
  if (proc.exitCode !== null || proc.killed) return;
  proc.kill("SIGTERM");
  setTimeout(() => {
    if (proc.exitCode === null && !proc.killed) {
      proc.kill("SIGKILL");
    }
  }, 3000).unref();
}

export async function createAgentChat(
  config: AppConfig,
  workspace: string,
  onProcess?: (proc: ChildProcess) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      config.CURSOR_AGENT_BIN,
      [...agentExtraArgs(config), "create-chat"],
      {
        cwd: workspace,
        env: buildAgentEnv(config),
      },
    );

    onProcess?.(proc);

    let out = "";
    let settled = false;

    const finish = (id: string) => {
      if (settled) return;
      settled = true;
      killProcess(proc);
      resolve(id);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      killProcess(proc);
      reject(err);
    };

    const timer = setTimeout(() => {
      fail(new Error("create-chat 超时（15秒）"));
    }, 15_000);
    timer.unref();

    proc.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
      const id = findChatIdInOutput(out);
      if (id) {
        clearTimeout(timer);
        finish(id);
      }
    });

    proc.stderr.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
    });

    proc.on("error", (err) => {
      clearTimeout(timer);
      fail(err);
    });

    proc.on("close", (code) => {
      clearTimeout(timer);
      if (settled) return;
      const id = findChatIdInOutput(out);
      if (id) {
        finish(id);
        return;
      }
      fail(new Error(`create-chat 失败 (code=${code}): ${out.trim() || "无输出"}`));
    });
  });
}

export async function runCursorAgent(
  config: AppConfig,
  options: AgentRunOptions,
): Promise<AgentRunResult> {
  const args = [
    ...agentExtraArgs(config),
    "-p",
    "--output-format",
    "stream-json",
    "--stream-partial-output",
    ...agentHeadlessFlags(config),
    ...(options.approveMcps ? ["--approve-mcps"] : []),
    "--workspace",
    options.workspace,
  ];

  if (config.CURSOR_MODEL) {
    args.push("--model", config.CURSOR_MODEL);
  }

  if (options.chatId) {
    args.push("--resume", options.chatId);
  }

  args.push(options.prompt);

  return new Promise((resolve, reject) => {
    const proc = spawn(config.CURSOR_AGENT_BIN, args, {
      cwd: options.workspace,
      env: buildAgentEnv(config),
    });

    options.onProcess?.(proc);

    const startedAt = Date.now();
    let accumulated = "";
    let resolvedChatId = options.chatId;
    let stderr = "";
    let buffer = "";
    let settled = false;
    let activity: AgentTaskActivity = {
      summary: "正在启动 Agent…",
      phase: "init",
      lastEventAt: startedAt,
      eventCount: 0,
    };

    const emitActivity = (patch?: Partial<AgentTaskActivity>) => {
      if (patch) {
        activity = {
          ...activity,
          ...patch,
          lastEventAt: Date.now(),
          eventCount: activity.eventCount + 1,
        };
      }
      options.onActivity?.({ ...activity });
    };

    emitActivity();

    const finish = (result: AgentRunResult) => {
      if (settled) return;
      settled = true;
      timeoutCtrl.dispose();
      resolve(result);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      timeoutCtrl.dispose();
      killProcess(proc);
      reject(err);
    };

    const timeoutCtrl = createAgentTimeoutController(
      config,
      startedAt,
      (reason) => {
        fail(new Error(`${reason} 可发送 /cancel 后重试。`));
      },
    );

    const flushLine = (line: string) => {
      const handled = handleStreamJsonLine(line);
      if (!handled) return;

      if (handled.chatId) resolvedChatId = handled.chatId;
      if (handled.isStreamEvent) timeoutCtrl.touch();

      if (handled.activity) {
        emitActivity(handled.activity);
      } else if (handled.isStreamEvent) {
        activity = { ...activity, lastEventAt: Date.now(), eventCount: activity.eventCount + 1 };
        options.onActivity?.({ ...activity });
      }

      if (handled.textDelta) {
        accumulated += handled.textDelta;
        options.onPartial?.(accumulated);
      }
    };

    proc.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) flushLine(line);
    });

    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      timeoutCtrl.touch();
    });

    proc.on("error", (err) => fail(err));

    proc.on("close", (code) => {
      if (buffer.trim()) flushLine(buffer);
      const text =
        accumulated.trim() ||
        stderr.trim() ||
        buffer.trim() ||
        "(无文本输出)";
      finish({
        text,
        chatId: resolvedChatId,
        exitCode: code,
      });
    });
  });
}

export { killProcess };
export type { AgentTaskActivity } from "./stream-events.js";
