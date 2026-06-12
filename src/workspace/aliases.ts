import path from "node:path";

/** 解析 WORKSPACE_ALIASES：WHATIF:/path/a,bridge:/path/b */
export function parseWorkspaceAliases(raw: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!raw?.trim()) return map;

  for (const part of raw.split(",")) {
    const segment = part.trim();
    if (!segment) continue;
    const colon = segment.indexOf(":");
    if (colon <= 0) continue;
    const name = segment.slice(0, colon).trim();
    const dir = path.resolve(segment.slice(colon + 1).trim());
    if (name) map.set(name.toUpperCase(), dir);
  }
  return map;
}

export function resolveAliasInput(
  input: string,
  aliases: Map<string, string>,
): string {
  const trimmed = input.trim();
  const upper = trimmed.toUpperCase();
  return aliases.get(upper) ?? aliases.get(trimmed) ?? trimmed;
}

/** 自然语言：切换到 WHATIF / 切换到WHATIF项目路径 */
const SWITCH_PATTERNS = [
  /^(?:切换(?:到)?|switch\s+to)\s*(.+?)(?:\s*项目)?(?:\s*路径)?\s*$/i,
  /^(?:工作区|workspace)\s*(?:切换(?:到)?)?\s*(.+)\s*$/i,
];

export function tryParseWorkspaceSwitchText(text: string): string | null {
  const trimmed = text.trim();
  for (const re of SWITCH_PATTERNS) {
    const m = trimmed.match(re);
    if (m?.[1]) return m[1].trim();
  }
  return null;
}
