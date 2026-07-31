import type { AgentBackend } from "../agent/types.js";
import type { AgentBridgeDirective } from "./types.js";

const BRIDGE_BLOCK_RE = /```agent-bridge\s*\n([\s\S]*?)```/i;

function parseBackend(v: unknown): AgentBackend | undefined {
  if (v === "cursor" || v === "codex") return v;
  return undefined;
}

export function parseAgentBridgeDirective(
  text: string,
): AgentBridgeDirective | null {
  const match = BRIDGE_BLOCK_RE.exec(text);
  if (!match?.[1]) return null;

  try {
    const raw = JSON.parse(match[1].trim()) as Record<string, unknown>;
    const action =
      raw.action === "delegate" || raw.action === "done" ? raw.action : null;
    if (!action) return null;

    const directive: AgentBridgeDirective = {
      action,
      reason: typeof raw.reason === "string" ? raw.reason : undefined,
    };

    if (action === "delegate") {
      const next = parseBackend(raw.next);
      if (!next || typeof raw.task !== "string" || !raw.task.trim()) {
        return null;
      }
      directive.next = next;
      directive.task = raw.task.trim();
    } else {
      directive.summary =
        typeof raw.summary === "string" ? raw.summary.trim() : undefined;
      if (typeof raw.verification === "string" && raw.verification.trim()) {
        directive.verification = raw.verification.trim();
      }
    }

    if (typeof raw.update_plan === "string" && raw.update_plan.trim()) {
      directive.update_plan = raw.update_plan.trim();
    }

    return directive;
  } catch {
    return null;
  }
}

export function stripAgentBridgeBlock(text: string): string {
  return text.replace(BRIDGE_BLOCK_RE, "").trim();
}
