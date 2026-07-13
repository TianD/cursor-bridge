import path from "node:path";
import { fileURLToPath } from "node:url";
import { bootstrapEnv } from "./bootstrap-env.js";
import { loadConfig } from "./config.js";
import { backendLabel, hasBackendAuth } from "./agent/index.js";
import { codexAuthLabel, getCodexAuthInfo } from "./codex/env.js";
import { startDingTalkStream } from "./dingtalk/stream.js";
import { MessageHandler } from "./handler.js";
import { SessionManager } from "./session/manager.js";
import { WorkspaceAliasStore } from "./workspace/alias-store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.join(__dirname, "..");

async function main(): Promise<void> {
  const envBoot = bootstrapEnv(PROJECT_ROOT);
  const config = loadConfig();
  const dataDir = path.isAbsolute(config.bridgeDataDir)
    ? config.bridgeDataDir
    : path.join(PROJECT_ROOT, config.bridgeDataDir);

  const sessions = new SessionManager(dataDir);
  await sessions.load();

  const aliases = new WorkspaceAliasStore(dataDir);
  await aliases.load(config.workspaceAliases);

  const cursorOk = hasBackendAuth(config, "cursor");
  const codexOk = hasBackendAuth(config, "codex");
  const codexAuth = getCodexAuthInfo(config);

  console.log("cursor-bridge-dingding 启动");
  if (envBoot.loadedFiles.length > 0) {
    console.log(`  环境配置: ${envBoot.loadedFiles.join(" + ")}`);
  }
  console.log(
    `  协作: Codex+Cursor 自动编排（交接上限 ${config.AGENT_ORCHESTRATION_MAX_HANDOFFS}；/cursor /codex 指定单 Agent）`,
  );
  console.log(`  数据目录: ${dataDir}`);
  console.log(`  默认工作区: ${config.defaultWorkspace}`);
  console.log(`  Cursor (${config.CURSOR_AGENT_BIN}): ${cursorOk ? "API Key 已配置" : "未配置"}`);
  console.log(
    `  Codex (${config.CODEX_BIN}): ${codexOk ? codexAuthLabel(codexAuth) : "未登录"}`,
  );

  if (!cursorOk || !codexOk) {
    console.warn(
      "\n警告: 自动协作需要 Cursor 与 Codex 同时可用；可发 /cursor 或 /codex 指定已配置的 Agent。\n",
    );
  }

  if (!cursorOk && !codexOk) {
    console.error(
      "\n错误: Cursor 与 Codex 均未配置认证，至少配置其一。\n",
    );
    process.exit(1);
  }

  const handler = new MessageHandler(config, sessions, aliases);
  startDingTalkStream(config, handler);

  const shutdown = () => process.exit(0);
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("启动失败:", err);
  process.exit(1);
});
