import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export function expandHome(input: string): string {
  const trimmed = input.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

/** 将用户输入解析为绝对路径 */
export function resolveWorkspacePath(
  input: string,
  defaultWorkspace: string,
): string {
  const expanded = expandHome(input);
  if (path.isAbsolute(expanded)) {
    return path.resolve(expanded);
  }
  return path.resolve(defaultWorkspace, expanded);
}

/** 校验路径在允许的根目录下（未配置则跳过） */
export function assertWorkspaceAllowed(
  resolved: string,
  allowedRoots: string[] | null,
): void {
  if (!allowedRoots?.length) return;

  const normalized = path.resolve(resolved);
  const allowed = allowedRoots.some((root) => {
    const r = path.resolve(root);
    return normalized === r || normalized.startsWith(r + path.sep);
  });

  if (!allowed) {
    throw new Error(
      `路径不在允许范围内。\n允许根目录：\n${allowedRoots.map((r) => `  · ${r}`).join("\n")}`,
    );
  }
}

export async function validateWorkspaceDir(resolved: string): Promise<void> {
  let stat;
  try {
    stat = await fs.stat(resolved);
  } catch {
    throw new Error(`目录不存在：${resolved}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`不是有效目录：${resolved}`);
  }
}

export async function resolveAndValidateWorkspace(
  input: string,
  defaultWorkspace: string,
  allowedRoots: string[] | null,
): Promise<string> {
  const resolved = resolveWorkspacePath(input, defaultWorkspace);
  assertWorkspaceAllowed(resolved, allowedRoots);
  await validateWorkspaceDir(resolved);
  return resolved;
}
