import { stripTransientCodexLines } from "../codex/transient.js";
import { stripAgentBridgeBlock } from "../orchestrator/parser.js";

/** agent 因空闲超时被动终止时的 exitCode（与 git 惯例一致） */
export const AGENT_STALL_EXIT_CODE = 124;

export const AGENT_STALL_FOOTNOTE =
  "\n\n---\n*注：本步因长时间无有效输出被桥接终止，以上为实现进度；请回复「继续」或拆成更小任务。*";

export function normalizeAgentOutput(text: string): string {
  return stripTransientCodexLines(stripAgentBridgeBlock(text))
    .replace(/\n\n\[Agent 已[\s\S]*$/, "")
    .trim();
}

/** 超时终止但已有足够正文，可当作本步部分完成 */
export function isRecoverableAgentStall(
  text: string,
  exitCode: number | null,
  minContentChars = 80,
): boolean {
  if (exitCode !== AGENT_STALL_EXIT_CODE) return false;
  return normalizeAgentOutput(text).length >= minContentChars;
}

export function isAgentStallExit(exitCode: number | null): boolean {
  return exitCode === AGENT_STALL_EXIT_CODE;
}
