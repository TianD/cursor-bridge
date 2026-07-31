# 配置参考

与钉钉使用相关的 `.env` 配置项。完整示例见项目根目录 `.env.example`。

## 必填

| 变量 | 说明 |
|------|------|
| `DINGTALK_CLIENT_ID` | 钉钉应用 AppKey |
| `DINGTALK_CLIENT_SECRET` | 钉钉应用 AppSecret |
| `CURSOR_API_KEY` | Cursor User API Key，[获取地址](https://cursor.com/dashboard/integrations) |

## 钉钉 Stream 连接

| 变量 | 说明 | 默认 |
|------|------|------|
| `DINGTALK_KEEP_ALIVE` | 启用 WebSocket ping/pong 保活（SDK `keepAlive`） | `true` |
| `DINGTALK_AUTO_RECONNECT` | 断线后指数退避自动重连 | `true` |
| `DINGTALK_CONNECTION_WATCH_MS` | 连接巡检间隔；未连接且未在重连时主动 `connect`；`0` 关闭 | `30000` |

长时间空闲或网络抖动导致收不到消息时，确认以上三项为默认即可；修改 `.env` 后需重启桥接。

> `agent login` 不能替代 `CURSOR_API_KEY`（无头 `-p` 模式必须配置 API Key）。

## 工作区

| 变量 | 说明 | 默认 |
|------|------|------|
| `CURSOR_WORKSPACE` | 默认工作区路径 | 当前目录 |
| `WORKSPACE_ALIASES` | 项目别名**种子**（首次导入 `data/workspace-aliases.json`） | 无 |
| `WORKSPACE_ALLOWED_ROOTS` | 允许切换的根目录（逗号分隔） | 不限制 |

别名运行时管理：`/workspace add`、`/workspace remove`、`/workspace list`（无需停服）。

## Agent 编排（单机器人，默认）

| 变量 | 说明 | 默认 |
|------|------|------|
| `AGENT_ORCHESTRATION_MAX_HANDOFFS` | 单任务内 Agent 交接次数上限 | `1` |
| `AGENT_ORCHESTRATION_MAX_RUNS` | 单任务 Agent 调用次数安全上限 | `8` |
| `AGENT_ORCHESTRATION_TASK_MAX_MS` | 整任务时长上限（毫秒）；`0` 不限制 | `0` |
| `AGENT_GIT_SNAPSHOT` | 任务前 `git stash create` 快照 | `true` |
| `AGENT_PLAN_CONFIRM_MIN_CHARS` | 超过该长度需用户确认后执行；`0` 关闭 | `200` |
| `AGENT_QUALITY_GATE` | 校验 done 摘要是否含验证结果 | `true` |
| `AGENT_STALL_TAKEOVER` | 看门狗 kill 后由另一 Agent 接管 | `true` |
| `BRIDGE_DATA_DIR` | sessions 等数据目录 | `data` |
| `AGENT_INJECT_SHARED_CONTEXT` | 任务前注入 PLAN + RUN | `true` |
| `AGENT_SHARED_CONTEXT_MAX_CHARS` | 共享文档注入上限（字符） | `4000` |

详见 [orchestration.md](orchestration.md) 与 [可靠交付](reliability.md)。

## Codex

| 变量 | 说明 | 默认 |
|------|------|------|
| `CODEX_BIN` | Codex 可执行文件 | `codex` |
| `CODEX_SANDBOX` | `read-only` / `workspace-write` / `danger-full-access` | `workspace-write` |
| `CODEX_MODEL` | 指定模型 | Codex 默认 |
| `CODEX_SKIP_GIT_REPO_CHECK` | 允许在非 Git / 未信任目录运行（钉钉遥控默认 `true`） | `true` |

**Codex 套餐用户**：在运行桥接的 Windows/Mac 本机执行一次 `codex login`（或 `codex login --device-auth`），登录信息缓存在 `~/.codex/`。

## Agent 行为

| 变量 | 说明 | 默认 |
|------|------|------|
| `CURSOR_AGENT_BIN` | `agent` 可执行文件路径 | `agent` |
| `CURSOR_AGENT_FORCE` | 无头模式 `--force`，放行 shell/git 等终端命令 | `true` |
| `CURSOR_AGENT_SANDBOX_DISABLED` | 无头模式 `--sandbox disabled` | `true` |
| `CURSOR_AGENT_APPROVE_MCPS` | `true` 时每条消息都 `--approve-mcps`；`false` 时仅提示词含 pencil/mcp/原型 等才启用 | `false` |
| `CURSOR_MODEL` | 指定模型，如 `composer-2` | Agent 默认 |

未开启 `FORCE` / `SANDBOX_DISABLED` 时，钉钉里的 Agent 常会报「无法执行 shell / git log」——命令在 Cursor 侧被拒绝，而非本机没有 git。

## MCP（如 Pencil）

CLI 与 Cursor 编辑器**共用** `~/.cursor/mcp.json`。桥接默认 **按消息自动判断** 是否加 `--approve-mcps`（`CURSOR_AGENT_APPROVE_MCPS=false`）。

**Pencil 已写入** `~/.cursor/mcp.json`（连接本机 Cursor + Pencil 扩展的 IPC）。

| 前提 | 说明 |
|------|------|
| Mac 上 **Cursor 已打开** | Pencil MCP 通过 `~/.pencil/socket/pencil-cursor.sock` 连扩展，纯无头 CLI 无法单独画图 |
| **Pencil 扩展已安装并启用** | 扩展：`highagency.pencildev` |
| 建议先打开目标 **`.pen` 文件** | 再让 Agent 调用 `batch_design` 等 |

验证：`agent mcp list-tools pencil` 应列出约 13 个工具。若报 `failed to connect to running Pencil app: cursor`，请先在本机打开 Cursor 并重试。
| `AGENT_TIMEOUT_MS` | 滑动模式：最长空闲毫秒数；关闭滑动时：总时长上限 | `600000`（10 分钟） |
| `AGENT_TIMEOUT_SLIDE` | `true` 时有 Agent 输出则续期（默认）；`false` 为旧的总时长计时 | `true` |
| `AGENT_TIMEOUT_MAX_MS` | 滑动模式下的绝对总时长上限；`0` 不限制 | `0` |
| `AGENT_STALL_WARN_MS` | 无 Agent 输出超过该时长则钉钉告警卡点；`0` 关闭 | `180000`（3 分钟） |
| `AGENT_HEARTBEAT_INTERVAL_MS` | 无新钉钉进度时心跳间隔；`0` 关闭 | `120000`（2 分钟） |
| `PROGRESS_UPDATE_INTERVAL_MS` | 有输出时进度推送最小间隔 | `8000` |
| `MAX_REPLY_CHARS` | 单条钉钉回复最大字符（超长会自动分段） | `3800` |
| `REPLY_CHUNK_DELAY_MS` | 分段发送间隔（毫秒） | `600` |
| `REPLY_SAVE_TO_FILE_MIN_CHARS` | 超过该长度另存 `docs/dingtalk-replies/*.md` | `6000` |
| `DINGTALK_SEND_FILES` | 是否启用 `/file` 发文件 | `true` |
| `DINGTALK_SEND_VIA_DRIVE` | 优先钉盘群文件（可在线预览）；失败回退机器人附件 | `true` |
| `DINGTALK_FILE_MAX_BYTES` | 单文件大小上限（字节） | `10485760` |
| `AUTO_SEND_SAVED_REPLY_FILE` | 超长回复另存后是否自动发到钉钉 | `true` |

**长任务推荐**

```env
AGENT_TIMEOUT_MS=1800000
AGENT_TIMEOUT_SLIDE=true
AGENT_STALL_WARN_MS=180000
AGENT_HEARTBEAT_INTERVAL_MS=120000
```

## 访问控制

| 变量 | 说明 |
|------|------|
| `ALLOWED_SENDER_IDS` | 仅允许这些钉钉 `senderId`（逗号分隔） |
| `ALLOWED_STAFF_IDS` | 仅允许这些员工 `staffId`（逗号分隔） |

未配置则所有能触达机器人的用户均可使用。

## 调试

| 变量 | 说明 |
|------|------|
| `DEBUG` | `1` 或 `true` 时输出详细日志 |

修改 `.env` 后需重启：`npm run dev`。

## 可选：覆盖配置

本地临时覆盖（不修改 `.env`）：

```bash
npm run dev -- --env-file .env.local
```

或通过环境变量 `BRIDGE_ENV_FILE=.env.local npm run dev`。
