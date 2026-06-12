import { config as loadEnv } from "dotenv";
import { z } from "zod";
import path from "node:path";
import { parseWorkspaceAliases } from "./workspace/aliases.js";

loadEnv();

const envSchema = z.object({
  DINGTALK_CLIENT_ID: z.string().min(1, "钉钉应用 Client ID（AppKey）"),
  DINGTALK_CLIENT_SECRET: z.string().min(1, "钉钉应用 Client Secret（AppSecret）"),
  /** WebSocket ping/pong 保活（钉钉 SDK keepAlive，默认开启） */
  DINGTALK_KEEP_ALIVE: z
    .string()
    .optional()
    .default("true")
    .transform((v) => v === "1" || v === "true"),
  /** 断线后自动重连（钉钉 SDK autoReconnect，默认开启） */
  DINGTALK_AUTO_RECONNECT: z
    .string()
    .optional()
    .default("true")
    .transform((v) => v === "1" || v === "true"),
  /** 连接状态巡检间隔（毫秒），0=关闭；断连且未在重连时主动 connect */
  DINGTALK_CONNECTION_WATCH_MS: z.coerce.number().default(30_000),
  /** 未通过 /workspace 指定时的默认工作区 */
  CURSOR_WORKSPACE: z.string().default(process.cwd()),
  /** 可选：允许切换的根目录（逗号分隔），留空则不限制 */
  WORKSPACE_ALLOWED_ROOTS: z.string().optional(),
  /** 可选：项目别名种子（仅首次写入 data/workspace-aliases.json，之后用 /workspace add 管理） */
  WORKSPACE_ALIASES: z.string().optional(),
  CURSOR_AGENT_BIN: z.string().default("agent"),
  /** agent -p 放行 shell/git 等命令（--force） */
  CURSOR_AGENT_FORCE: z
    .string()
    .optional()
    .default("true")
    .transform((v) => v === "1" || v === "true"),
  /** agent -p 关闭沙箱（--sandbox disabled），否则终端命令常被拒绝 */
  CURSOR_AGENT_SANDBOX_DISABLED: z
    .string()
    .optional()
    .default("true")
    .transform((v) => v === "1" || v === "true"),
  /** true=每条消息都 --approve-mcps；false=仅提示词含 pencil/mcp/原型 等时启用 */
  CURSOR_AGENT_APPROVE_MCPS: z
    .string()
    .optional()
    .default("false")
    .transform((v) => v === "1" || v === "true"),
  /** agent -p 无头模式必填，见 https://cursor.com/dashboard/integrations */
  CURSOR_API_KEY: z.string().optional(),
  CURSOR_MODEL: z.string().optional(),
  ALLOWED_SENDER_IDS: z.string().optional(),
  ALLOWED_STAFF_IDS: z.string().optional(),
  PROGRESS_UPDATE_INTERVAL_MS: z.coerce.number().default(8000),
  /** 长任务心跳间隔（毫秒），0=关闭；无新输出时定期提醒仍在执行 */
  AGENT_HEARTBEAT_INTERVAL_MS: z.coerce.number().default(120_000),
  MAX_REPLY_CHARS: z.coerce.number().default(3800),
  /** 分段发送时两条消息之间的间隔（毫秒），降低钉钉限流 */
  REPLY_CHUNK_DELAY_MS: z.coerce.number().default(600),
  /** 回复超过该字符数时，全文另存 docs/dingtalk-replies/*.md */
  REPLY_SAVE_TO_FILE_MIN_CHARS: z.coerce.number().default(6000),
  /** 滑动模式：距上次 Agent 输出的最长空闲时间；关闭滑动时为总时长上限 */
  AGENT_TIMEOUT_MS: z.coerce.number().default(600_000),
  /** true=有输出则重置空闲计时（防长任务误杀）；false=从任务开始计总时长（旧行为） */
  AGENT_TIMEOUT_SLIDE: z
    .string()
    .optional()
    .default("true")
    .transform((v) => v === "1" || v === "true"),
  /** 滑动模式下的绝对总时长上限（毫秒），0=不限制 */
  AGENT_TIMEOUT_MAX_MS: z.coerce.number().default(0),
  /** 无 Agent 输出超过该时长时，钉钉提醒可能卡点（毫秒）；0=关闭 */
  AGENT_STALL_WARN_MS: z.coerce.number().default(180_000),
  /** 是否通过钉钉发送文件/视频（需 media/upload + sessionWebhook） */
  DINGTALK_SEND_FILES: z
    .string()
    .optional()
    .default("true")
    .transform((v) => v === "1" || v === "true"),
  /** 钉钉单文件大小上限（字节），官方 media 接口约 10MB */
  DINGTALK_FILE_MAX_BYTES: z.coerce.number().default(10 * 1024 * 1024),
  /** Agent 超长回复另存 .md 后，是否自动作为文件发到钉钉 */
  AUTO_SEND_SAVED_REPLY_FILE: z
    .string()
    .optional()
    .default("true")
    .transform((v) => v === "1" || v === "true"),
  DEBUG: z
    .string()
    .optional()
    .transform((v) => v === "1" || v === "true"),
});

export type AppConfig = z.infer<typeof envSchema> & {
  defaultWorkspace: string;
  allowedWorkspaceRoots: string[] | null;
  workspaceAliases: Map<string, string>;
  allowedSenderIds: Set<string> | null;
  allowedStaffIds: Set<string> | null;
};

export function loadConfig(): AppConfig {
  const parsed = envSchema.parse(process.env);
  const defaultWorkspace = path.resolve(parsed.CURSOR_WORKSPACE);

  const allowedWorkspaceRoots = parsed.WORKSPACE_ALLOWED_ROOTS
    ? parsed.WORKSPACE_ALLOWED_ROOTS.split(",")
        .map((s) => path.resolve(s.trim()))
        .filter(Boolean)
    : null;

  const allowedSenderIds = parsed.ALLOWED_SENDER_IDS
    ? new Set(
        parsed.ALLOWED_SENDER_IDS.split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      )
    : null;

  const allowedStaffIds = parsed.ALLOWED_STAFF_IDS
    ? new Set(
        parsed.ALLOWED_STAFF_IDS.split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      )
    : null;

  return {
    ...parsed,
    defaultWorkspace,
    allowedWorkspaceRoots,
    workspaceAliases: parseWorkspaceAliases(parsed.WORKSPACE_ALIASES),
    allowedSenderIds,
    allowedStaffIds,
  };
}
