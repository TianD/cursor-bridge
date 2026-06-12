import fs from "node:fs/promises";
import path from "node:path";

export interface ConversationSession {
  conversationId: string;
  workspace: string;
  chatId?: string;
  updatedAt: number;
  lastSenderNick?: string;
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
      this.cache = new Map(list.map((s) => [s.conversationId, s]));
    } catch {
      this.cache = new Map();
    }
  }

  private async persist(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const list = [...this.cache.values()];
    await fs.writeFile(this.filePath, JSON.stringify(list, null, 2), "utf8");
  }

  get(conversationId: string): ConversationSession | undefined {
    return this.cache.get(conversationId);
  }

  getWorkspace(conversationId: string, defaultWorkspace: string): string {
    return this.cache.get(conversationId)?.workspace ?? defaultWorkspace;
  }

  /** 切换工作区；路径变化时清空 Cursor chatId */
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
      chatId: workspaceChanged ? undefined : existing?.chatId,
      updatedAt: Date.now(),
      lastSenderNick: senderNick ?? existing?.lastSenderNick,
    };
    this.cache.set(conversationId, session);
    await this.persist();
    return session;
  }

  async set(session: ConversationSession): Promise<void> {
    this.cache.set(session.conversationId, session);
    await this.persist();
  }

  async clearChat(conversationId: string): Promise<boolean> {
    const existing = this.cache.get(conversationId);
    if (!existing) return false;
    existing.chatId = undefined;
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
