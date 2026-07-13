import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppConfig } from "../config.js";
import { killProcess } from "../agent/process.js";
import { AGENT_STALL_EXIT_CODE } from "../agent/stall.js";
import type { AgentRunOptions, AgentRunResult } from "../agent/types.js";
import { createAgentTimeoutController } from "../cursor/agent-timeout.js";
import type { AgentTaskActivity } from "../cursor/stream-events.js";
import { buildCodexEnv, codexSandboxArg } from "./env.js";
import { formatCodexItemCompletedMarkdown } from "./item-completed.js";
import { handleCodexJsonLine } from "./stream-events.js";
import {
  friendlyCodexTransientSummary,
  isOnlyTransientCodexText,
  isTransientCodexNotice,
  stripTransientCodexLines,
} from "./transient.js";

function buildCodexExecArgs(
  config: AppConfig,
  options: AgentRunOptions,
  lastMessageFile: string,
): string[] {
  const execArgs = [
    "exec",
    "--json",
    "--sandbox",
    codexSandboxArg(config),
    "--output-last-message",
    lastMessageFile,
  ];

  if (config.CODEX_MODEL) {
    execArgs.push("--model", config.CODEX_MODEL);
  }

  if (config.CODEX_SKIP_GIT_REPO_CHECK) {
    execArgs.push("--skip-git-repo-check");
  }

  if (config.CODEX_DANGEROUSLY_BYPASS) {
    execArgs.push("--dangerously-bypass-approvals-and-sandbox");
  }

  if (options.chatId) {
    execArgs.push("resume", options.chatId, options.prompt);
  } else {
    execArgs.push(options.prompt);
  }

  return execArgs;
}

function readLastMessageFile(filePath: string): string {
  try {
    return fs.readFileSync(filePath, "utf8").trim();
  } catch {
    return "";
  }
}

function removeLastMessageFile(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch {
    // ignore
  }
}

function resolveCodexFinalText(
  agentReply: string,
  lastMessage: string,
  stderr: string,
): string {
  const cleanedReply = stripTransientCodexLines(agentReply);
  const cleanedLast = stripTransientCodexLines(lastMessage);

  if (cleanedLast) return cleanedLast;
  if (cleanedReply) return cleanedReply;

  const cleanedStderr = stripTransientCodexLines(stderr);
  if (cleanedStderr && !isOnlyTransientCodexText(stderr)) {
    return cleanedStderr;
  }

  if (isOnlyTransientCodexText(agentReply) || isOnlyTransientCodexText(stderr)) {
    return "(Codex 已完成连接重试，但未捕获到文本回复；请重试或发送 /new)";
  }

  return "(无文本输出)";
}

export async function runCodexAgent(
  config: AppConfig,
  options: AgentRunOptions,
): Promise<AgentRunResult> {
  const lastMessageFile = path.join(
    os.tmpdir(),
    `codex-last-${process.pid}-${Date.now()}.txt`,
  );
  const args = buildCodexExecArgs(config, options, lastMessageFile);

  return new Promise((resolve, reject) => {
    const proc = spawn(config.CODEX_BIN, args, {
      cwd: options.workspace,
      env: buildCodexEnv(config),
      // Codex 检测到 stdin 为 pipe 时会一直等待额外输入，导致永不返回
      stdio: ["ignore", "pipe", "pipe"],
    });

    options.onProcess?.(proc);

    const startedAt = Date.now();
    /** 仅 Agent 正文（不含网络重试日志） */
    let agentReply = "";
    let resolvedThreadId = options.chatId;
    let stderr = "";
    let stdoutBuffer = "";
    let settled = false;
    let activity: AgentTaskActivity = {
      summary: "正在启动 Codex…",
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
        if (settled) return;
        settled = true;
        timeoutCtrl.dispose();
        killProcess(proc);
        const partial = stripTransientCodexLines(agentReply);
        resolve({
          text: partial ? `${partial}\n\n[${reason}]` : reason,
          chatId: resolvedThreadId,
          exitCode: AGENT_STALL_EXIT_CODE,
        });
      },
    );

    const touchProgress = () => timeoutCtrl.touch();

    const flushLine = (line: string, fromStdout: boolean) => {
      if (fromStdout) {
        const handled = handleCodexJsonLine(line);
        if (!handled) return;

        if (handled.threadId) resolvedThreadId = handled.threadId;

        if (handled.activity) {
          emitActivity(handled.activity);
          if (
            handled.activity.phase === "tool" ||
            handled.activity.phase === "done"
          ) {
            touchProgress();
          }
        } else if (handled.isStreamEvent) {
          activity = {
            ...activity,
            lastEventAt: Date.now(),
            eventCount: activity.eventCount + 1,
          };
          options.onActivity?.({ ...activity });
        }

        if (handled.textDelta) {
          agentReply += handled.textDelta;
          options.onPartial?.(agentReply);
          touchProgress();
        }

        if (handled.itemCompleted && options.onCodexItemCompleted) {
          options.onCodexItemCompleted(
            formatCodexItemCompletedMarkdown(handled.itemCompleted),
          );
        }
        return;
      }

      // stderr 不参与用户可见回复；瞬时网络提示仅刷新活动状态（不续期超时）
      const chunk = line.trim();
      if (!chunk || isTransientCodexNotice(chunk)) {
        if (chunk && isTransientCodexNotice(chunk)) {
          emitActivity({
            phase: "thinking",
            summary: friendlyCodexTransientSummary(chunk),
          });
        }
        return;
      }
      stderr += stderr ? `\n${chunk}` : chunk;
    };

    proc.stdout.on("data", (chunk: Buffer) => {
      stdoutBuffer += chunk.toString("utf8");
      const lines = stdoutBuffer.split("\n");
      stdoutBuffer = lines.pop() ?? "";
      for (const line of lines) flushLine(line, true);
    });

    proc.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      const lines = text.split("\n");
      for (const line of lines) flushLine(line, false);
    });

    proc.on("error", (err) => fail(err));

    proc.on("close", (code) => {
      if (stdoutBuffer.trim()) flushLine(stdoutBuffer, true);
      const lastMessage = readLastMessageFile(lastMessageFile);
      removeLastMessageFile(lastMessageFile);
      const text = resolveCodexFinalText(agentReply, lastMessage, stderr);
      finish({
        text,
        chatId: resolvedThreadId,
        exitCode: code,
      });
    });
  });
}

export { killProcess };
