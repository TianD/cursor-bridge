import fs from "node:fs/promises";
import path from "node:path";
import type { AgentBackend } from "../agent/types.js";

export interface ConversationSession {
  conversationId: string;
  workspace: string;
  cursorChatId?: string;
  codexThreadId?: string;
  updatedAt: number;
  lastSenderNick?: string;
  /** 大任务待用户确认后再执行 */
  pendingTaskConfirm?: {
    prompt: string;
    workspace: string;
    createdAt: number;
  };
  /** @deprecated 单机器人多实例遗留 */
  agentChatId?: string;
  chatId?: string;
}

function migrateSession(raw: ConversationSession): ConversationSession {
  if (raw.cursorChatId || raw.codexThreadId) {
    const { agentChatId: _a, chatId: _c, ...rest } = raw;
    return rest;
  }
  const legacy = raw.agentChatId ?? raw.chatId;
  if (legacy) {
    const { agentChatId: _a, chatId: _c, ...rest } = raw;
    return { ...rest, cursorChatId: legacy };
  }
  return raw;
}

function stripLegacyForPersist(session: ConversationSession): ConversationSession {
  const { agentChatId: _a, chatId: _c, ...rest } = session;
  return rest;
}

export class SessionManager {
  private readonly filePath: string;
  private cache = new Map<string, ConversationSession>();

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, "sessions.json");
  }

  async load(): Promise<void> {
    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      const list = JSON.parse(raw) as ConversationSession[];
      this.cache = new Map(
        list.map((s) => [s.conversationId, migrateSession(s)]),
      );
    } catch {
      this.cache = new Map();
    }
  }

  private async persist(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const list = [...this.cache.values()].map(stripLegacyForPersist);
    await fs.writeFile(this.filePath, JSON.stringify(list, null, 2), "utf8");
  }

  get(conversationId: string): ConversationSession | undefined {
    return this.cache.get(conversationId);
  }

  getWorkspace(conversationId: string, defaultWorkspace: string): string {
    return this.cache.get(conversationId)?.workspace ?? defaultWorkspace;
  }

  getChatId(conversationId: string, backend: AgentBackend): string | undefined {
    const s = this.cache.get(conversationId);
    if (!s) return undefined;
    return backend === "codex" ? s.codexThreadId : s.cursorChatId;
  }

  getPendingTaskConfirm(conversationId: string) {
    return this.cache.get(conversationId)?.pendingTaskConfirm;
  }

  async setPendingTaskConfirm(
    conversationId: string,
    data: { prompt: string; workspace: string },
    defaultWorkspace: string,
    senderNick?: string,
  ): Promise<void> {
    const existing = this.cache.get(conversationId);
    const session: ConversationSession = {
      conversationId,
      workspace: data.workspace,
      cursorChatId: existing?.cursorChatId,
      codexThreadId: existing?.codexThreadId,
      pendingTaskConfirm: {
        prompt: data.prompt,
        workspace: data.workspace,
        createdAt: Date.now(),
      },
      updatedAt: Date.now(),
      lastSenderNick: senderNick ?? existing?.lastSenderNick,
    };
    if (!existing) {
      session.workspace = data.workspace || defaultWorkspace;
    }
    this.cache.set(conversationId, session);
    await this.persist();
  }

  async clearPendingTaskConfirm(conversationId: string): Promise<void> {
    const existing = this.cache.get(conversationId);
    if (!existing?.pendingTaskConfirm) return;
    const { pendingTaskConfirm: _p, ...rest } = existing;
    this.cache.set(conversationId, { ...rest, updatedAt: Date.now() });
    await this.persist();
  }

  async setWorkspace(
    conversationId: string,
    workspace: string,
    senderNick?: string,
  ): Promise<ConversationSession> {
    const existing = this.cache.get(conversationId);
    const workspaceChanged =
      existing !== undefined && existing.workspace !== workspace;

    const session: ConversationSession = {
      conversationId,
      workspace,
      cursorChatId: workspaceChanged ? undefined : existing?.cursorChatId,
      codexThreadId: workspaceChanged ? undefined : existing?.codexThreadId,
      pendingTaskConfirm: workspaceChanged
        ? undefined
        : existing?.pendingTaskConfirm,
      updatedAt: Date.now(),
      lastSenderNick: senderNick ?? existing?.lastSenderNick,
    };
    this.cache.set(conversationId, session);
    await this.persist();
    return session;
  }

  async setChatId(
    conversationId: string,
    backend: AgentBackend,
    chatId: string | undefined,
    defaultWorkspace: string,
  ): Promise<ConversationSession> {
    const existing = this.cache.get(conversationId);
    const session: ConversationSession = {
      conversationId,
      workspace: existing?.workspace ?? defaultWorkspace,
      cursorChatId:
        backend === "cursor" ? chatId : existing?.cursorChatId,
      codexThreadId:
        backend === "codex" ? chatId : existing?.codexThreadId,
      updatedAt: Date.now(),
      lastSenderNick: existing?.lastSenderNick,
    };
    this.cache.set(conversationId, session);
    await this.persist();
    return session;
  }

  async set(session: ConversationSession): Promise<void> {
    this.cache.set(session.conversationId, migrateSession(session));
    await this.persist();
  }

  async clearChat(
    conversationId: string,
    backend?: AgentBackend,
  ): Promise<boolean> {
    const existing = this.cache.get(conversationId);
    if (!existing) return false;
    if (!backend) {
      existing.cursorChatId = undefined;
      existing.codexThreadId = undefined;
    } else if (backend === "cursor") {
      existing.cursorChatId = undefined;
    } else {
      existing.codexThreadId = undefined;
    }
    existing.updatedAt = Date.now();
    await this.persist();
    return true;
  }

  async clear(conversationId: string): Promise<boolean> {
    const deleted = this.cache.delete(conversationId);
    if (deleted) await this.persist();
    return deleted;
  }
}
