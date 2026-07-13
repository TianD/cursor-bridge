import type { AgentBackend } from "../agent/types.js";

export type OrchestrationAction = "delegate" | "done";

export interface AgentBridgeDirective {
  action: OrchestrationAction;
  next?: AgentBackend;
  task?: string;
  update_plan?: string;
  summary?: string;
  reason?: string;
}

export interface OrchestrationStepResult {
  step: number;
  backend: AgentBackend;
  role: string;
  text: string;
  exitCode: number | null;
  chatId?: string;
  directive?: AgentBridgeDirective | null;
}

export interface OrchestrationResult {
  steps: OrchestrationStepResult[];
  finalText: string;
  success: boolean;
}

export interface RunBackendParams {
  backend: AgentBackend;
  prompt: string;
  workspace: string;
  chatId?: string;
  role: string;
  stepIndex: number;
  approveMcps?: boolean;
}

export interface RunBackendResult {
  text: string;
  exitCode: number | null;
  chatId?: string;
}

export interface DualOrchestrationCallbacks {
  runBackend(params: RunBackendParams): Promise<RunBackendResult>;
  onStepStart?(step: number, backend: AgentBackend, role: string): Promise<void>;
  onStepComplete?(step: OrchestrationStepResult): Promise<void>;
  isCancelled?(): boolean;
  onPlanUpdate?(markdown: string): Promise<void>;
  onRunLog?(entry: string): Promise<void>;
}
