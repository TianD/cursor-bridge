import fs from "node:fs/promises";
import path from "node:path";
import { resolveAliasInput } from "./aliases.js";

/** data/workspace-aliases.json 持久化格式 */
type AliasFile = Record<string, string>;

export class WorkspaceAliasStore {
  private readonly filePath: string;
  private cache = new Map<string, string>();

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, "workspace-aliases.json");
  }

  /** 启动时加载；env 中的别名仅作种子（文件中已有的不被覆盖） */
  async load(envSeed: Map<string, string>): Promise<void> {
    await this.readFile();
    let changed = false;

    for (const [name, dir] of envSeed) {
      const key = normalizeAliasName(name);
      if (!this.cache.has(key)) {
        this.cache.set(key, path.resolve(dir));
        changed = true;
      }
    }

    if (changed) {
      await this.persist();
    }
  }

  /** 从磁盘重新加载 */
  async reload(): Promise<void> {
    await this.readFile();
  }

  getAll(): Map<string, string> {
    return new Map(this.cache);
  }

  resolve(input: string): string {
    return resolveAliasInput(input, this.cache);
  }

  async set(name: string, dir: string): Promise<void> {
    const key = normalizeAliasName(name);
    if (!key) {
      throw new Error("别名不能为空，仅支持字母、数字、下划线、连字符");
    }
    this.cache.set(key, path.resolve(dir));
    await this.persist();
  }

  async remove(name: string): Promise<boolean> {
    const key = normalizeAliasName(name);
    const deleted = this.cache.delete(key);
    if (deleted) await this.persist();
    return deleted;
  }

  private async readFile(): Promise<void> {
    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      const data = JSON.parse(raw) as AliasFile;
      this.cache = new Map(
        Object.entries(data).map(([k, v]) => [
          normalizeAliasName(k),
          path.resolve(v),
        ]),
      );
    } catch {
      this.cache = new Map();
    }
  }

  private async persist(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const obj: AliasFile = {};
    for (const [k, v] of [...this.cache.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      obj[k] = v;
    }
    await fs.writeFile(this.filePath, JSON.stringify(obj, null, 2), "utf8");
  }
}

function normalizeAliasName(name: string): string {
  return name.trim().toUpperCase();
}

/** 解析 /workspace add … */
export function parseWorkspaceAddArgs(
  rest: string,
): { name: string; path: string } | null {
  const trimmed = rest.trim();
  const m = trimmed.match(/^add\s+([A-Za-z0-9_-]+)\s*:\s*(.+)$/i);
  if (m) {
    return { name: m[1]!, path: m[2]!.trim() };
  }

  const m2 = trimmed.match(/^add\s+([A-Za-z0-9_-]+)\s+(.+)$/i);
  if (m2) {
    return { name: m2[1]!, path: m2[2]!.trim() };
  }

  return null;
}

export function parseWorkspaceRemoveArgs(rest: string): string | null {
  const m = rest.trim().match(/^(?:remove|del|rm)\s+([A-Za-z0-9_-]+)$/i);
  return m?.[1] ?? null;
}
