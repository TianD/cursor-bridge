import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.js";
import { hasAgentAuth } from "./cursor/env.js";
import { startDingTalkStream } from "./dingtalk/stream.js";
import { MessageHandler } from "./handler.js";
import { SessionManager } from "./session/manager.js";
import { WorkspaceAliasStore } from "./workspace/alias-store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, "..", "data");

async function main(): Promise<void> {
  const config = loadConfig();
  const sessions = new SessionManager(DATA_DIR);
  await sessions.load();

  const aliases = new WorkspaceAliasStore(DATA_DIR);
  await aliases.load(config.workspaceAliases);

  console.log("cursor-bridge-dingding 启动");
  console.log(`  默认工作区: ${config.defaultWorkspace}`);
  console.log(`  项目别名: ${aliases.getAll().size} 个（data/workspace-aliases.json）`);
  if (config.allowedWorkspaceRoots?.length) {
    console.log(`  允许根目录: ${config.allowedWorkspaceRoots.join(", ")}`);
  }
  console.log(`  Agent 命令: ${config.CURSOR_AGENT_BIN}`);

  if (!hasAgentAuth(config)) {
    console.error(
      "\n错误: 未配置 CURSOR_API_KEY。\n" +
        "  agent -p 无头模式不支持仅靠 agent login。\n" +
        "  请在 .env 中设置 CURSOR_API_KEY（获取: https://cursor.com/dashboard/integrations）\n",
    );
    process.exit(1);
  }
  console.log("  Cursor API Key: 已配置");
  console.log(
    `  Agent 无头: force=${config.CURSOR_AGENT_FORCE}, sandboxDisabled=${config.CURSOR_AGENT_SANDBOX_DISABLED}, mcp=${config.CURSOR_AGENT_APPROVE_MCPS ? "always" : "auto"}`,
  );

  const handler = new MessageHandler(config, sessions, aliases);
  const stream = startDingTalkStream(config, handler);

  console.log(
    `  钉钉连接: keepAlive=${config.DINGTALK_KEEP_ALIVE}, autoReconnect=${config.DINGTALK_AUTO_RECONNECT}, watch=${config.DINGTALK_CONNECTION_WATCH_MS}ms`,
  );

  const shutdown = () => {
    console.log("\n正在关闭…");
    stream.stop();
    stream.client.disconnect();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("启动失败:", err);
  process.exit(1);
});
