/** 执行中也可立即响应、不排队等待 Agent 的指令 */
const PRIORITY_COMMANDS = new Set([
  "/help",
  "/h",
  "/status",
  "/cancel",
  "/stop",
  "/new",
  "/file",
  "/send",
]);

export function isPriorityCommand(text: string): boolean {
  const cmd = text.trim().split(/\s+/)[0]?.toLowerCase();
  return cmd !== undefined && PRIORITY_COMMANDS.has(cmd);
}
