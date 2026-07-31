# cursor-bridge-dingding

在钉钉中与机器人对话，远程驱动本机 **Cursor Agent** 进行开发，交互方式类似 OpenClaw 的 Channel（如飞书机器人遥控 OpenClaw）。

**完整命令与使用说明见 [docs/](docs/README.md)。**  
**在新机器部署常驻运行见 [docs/deploy.md](docs/deploy.md)。**

## 功能特性

- **钉钉 Stream 长连接**：无需公网 IP；默认开启 `keepAlive`、自动重连与连接巡检，网络抖动后自动恢复。
- **多工作区**：钉钉内 `/workspace` 切换项目；别名持久化在 `data/workspace-aliases.json`，支持 `/workspace add|remove|list|reload`，也支持「切换到 XXXX 项目」等自然语言。
- **单机器人多 Agent**：默认自动 Codex ↔ Cursor；`/cursor`、`/codex` 指定单 Agent，见 [docs/orchestration.md](docs/orchestration.md)
- **MCP 按需加载**：默认仅当消息含 pencil / mcp / 原型 等关键词时才 `--approve-mcps`（可在 `.env` 改为每条都启用）。
- **长任务可观测**：解析 `stream-json`，推送当前步骤（读文件、执行命令等）；滑动空闲超时（有输出自动续期）；卡点告警与心跳；执行中 `/status`、`/cancel` 优先响应、不排队。
- **长回复**：Markdown 分段发送；超长内容另存工作区 `docs/dingtalk-replies/*.md`，并尝试自动发到钉钉。
- **发文件到钉钉**：`/file` / `/send` 发送工作区内的文档、图片、视频（单文件 ≤10MB）。优先走钉盘群文件（可在线预览），失败回退机器人附件。
- **消息兼容**：支持 Windows 钉钉 `richText` 长消息；简单寒暄（如「你好」）秒回、不走 Agent。

## 架构

```mermaid
flowchart LR
  subgraph dingtalk [钉钉]
    User[用户]
    Bot[企业内部机器人]
  end
  subgraph bridge [本机 Bridge 服务]
    Stream[Stream WebSocket]
    Handler[消息路由 / 会话]
    AgentCLI[agent CLI]
  end
  subgraph cursor [Cursor]
    Workspace[本地工作区]
  end
  User --> Bot
  Bot <-->|Stream 模式| Stream
  Stream --> Handler
  Handler --> AgentCLI
  AgentCLI --> Workspace
  Handler -->|sessionWebhook| Bot
```

| 组件 | 作用 |
|------|------|
| **钉钉 Stream** | 长连接接收机器人消息（保活 + 自动重连） |
| **sessionWebhook** | 回复文本 / Markdown / 文件 |
| **agent CLI** | 调用 Cursor Agent（`-p` 无头、`stream-json`、`--resume` 多轮） |
| **sessions.json** | 钉钉 `conversationId` ↔ Cursor `chatId` 映射 |
| **workspace-aliases.json** | 项目别名 ↔ 本地路径 |

## 前置条件

1. **Node.js** ≥ 18.17
2. **Cursor Agent CLI** 已安装，并配置 **API Key**（无头模式必须）：
   ```bash
   # 安装见 https://cursor.com/docs/cli
   # 在 https://cursor.com/dashboard/integrations 创建 User API Key
   # 写入 .env：CURSOR_API_KEY=cursor_xxxx
   ```
   > `agent login` 仅适用于交互式 CLI；钉钉桥接使用 `agent -p`，**必须**设置 `CURSOR_API_KEY`。
3. **钉钉企业内部应用**（[开发者后台](https://open-dev.dingtalk.com/)）：
   - 记录 **Client ID（AppKey）**、**Client Secret（AppSecret）**
   - 添加能力 → **机器人** → 选择 **Stream 模式** 并发布
   - 将机器人加入测试群；群聊需 **@机器人** 才会推送消息

## 快速开始（Windows / macOS / Linux）

```bash
git clone <your-repo> cursor-bridge-dingding
cd cursor-bridge-dingding
npm install
cp .env.example .env
# 编辑 .env，填写钉钉凭证、CURSOR_API_KEY、CURSOR_WORKSPACE
npm run dev
```

在钉钉单聊机器人或群里 @ 机器人发送：

```
帮我列出当前项目根目录下的文件
```

常用操作：

```
/workspace add MYPROJ ~/Develop/my-app   # 添加项目别名
/workspace MYPROJ                        # 切换工作区
/file docs/dingtalk-replies/reply-xxx.md # 发送文件到钉钉
/status                                  # 长任务中查看当前步骤
/cancel                                  # 取消当前任务
```

## 配置说明

见 [.env.example](.env.example) 与 [docs/configuration.md](docs/configuration.md)。常用项：

| 变量 | 说明 |
|------|------|
| `DINGTALK_CLIENT_ID` / `DINGTALK_CLIENT_SECRET` | 钉钉应用凭证 |
| `CURSOR_API_KEY` | Cursor User API Key（dual 模式必填） |
| Codex 认证 | **ChatGPT 套餐**：本机 `codex login`；可选 `OPENAI_API_KEY`（API 计费） |
| `CODEX_BIN` / `CODEX_SANDBOX` | Codex 可执行文件与沙箱级别 |
| `CURSOR_WORKSPACE` | 默认工作区；也可用 `/workspace` 在钉钉里随时切换 |
| `WORKSPACE_ALLOWED_ROOTS` | 可选，限制可切换的目录范围 |
| `AGENT_TIMEOUT_MS` | 滑动模式下为「最长空闲时间」；有 Agent 输出则续期 |
| `AGENT_TIMEOUT_SLIDE` | 默认 `true`；关闭则按总时长硬超时 |
| `AGENT_STALL_WARN_MS` | 无输出超过该时长则钉钉告警可能卡点 |
| `DINGTALK_SEND_FILES` | 是否启用 `/file` 发文件（默认开启） |
| `DINGTALK_SEND_VIA_DRIVE` | 优先钉盘群文件发送（可在线预览，默认开启） |
| `ALLOWED_SENDER_IDS` / `ALLOWED_STAFF_IDS` | 可选，限制可用用户 |

运行时数据（**勿提交 Git**）：`.env`、`data/sessions.json`、`data/workspace-aliases.json`。

## 机器人指令

详见 [docs/commands.md](docs/commands.md)。

| 指令 | 说明 |
|------|------|
| 普通文本 | @ 本机器人 发任务 |
| `/run reset` | 重置本轮 RUN.md 清单 |
| `/plan` | 查看/更新共享计划 |
| `/runlog` | 查看协作执行日志 |
| `/workspace` | 查看 / 切换工作区，管理别名 |
| `/file` / `/send` | 发送工作区内的文件到钉钉 |
| `/new` | 新建 Cursor 对话（保留工作区） |
| `/status` | 查看状态、当前步骤、运行时长 |
| `/cancel` | 取消任务（执行中优先响应） |
| `/help` | 帮助 |

## 安全建议

- Bridge 跑在**你信任的本机**上，Agent 具备写文件、执行 shell 能力（`--force` 无头模式）。
- 生产环境务必配置 `ALLOWED_SENDER_IDS` 或 `ALLOWED_STAFF_IDS`。
- 勿将 `.env`、`data/` 提交到仓库。

## 与 OpenClaw Channel 的对应关系

| OpenClaw（飞书） | 本项目（钉钉） |
|------------------|----------------|
| Feishu WebSocket / Webhook | 钉钉 Stream WebSocket |
| Session / Agent 路由 | `SessionManager` + `conversationId` |
| Reply dispatcher | `sessionWebhook` 回复（文本 / 文件） |
| 多 Agent / 广播 | 可扩展（当前单 Agent 单工作区） |

## 可选：@cursor/sdk

若环境可安装 `@cursor/sdk`（依赖 sqlite3 原生模块），可将 `src/cursor/agent-runner.ts` 替换为 SDK 的 `Agent.create` + `run.stream()`，获得更稳定的流式事件。当前默认使用官方 **`agent` CLI**，在 Windows 上通常更易部署。

## 脚本

| 命令 | 说明 |
|------|------|
| `npm run dev` | 开发模式运行 |
| `npm run build` | 编译到 `dist/` |
| `npm start` | 运行编译产物 |

## 故障排查

1. **`Authentication required` / create-chat 失败** → 检查 `.env` 中 `CURSOR_API_KEY`，不能仅靠 `agent login`。
2. **收不到消息** → 确认机器人为 Stream 模式、已发布；群聊需 @ 机器人；查看连接日志或调 `DEBUG=1`。
3. **Windows 长消息无回复** → 粘贴时选「纯文本」，或依赖桥接对 `richText` 的解析（已内置）。
4. **长任务超时** → 默认滑动空闲超时，有输出会续期；可发 `/status` 看卡在哪一步，或拆成多步发送。
5. **发文件失败** → 单文件 ≤10MB；确认 `DINGTALK_SEND_FILES=true`。
6. **文件只能下载不能预览** → 确认 `DINGTALK_SEND_VIA_DRIVE=true`，并在钉钉开发者后台为应用开通：通讯录读、群文件空间读、群文件发送、企业存储上传/写权限；成功时回复会带「群文件，可在线预览」。若仍回退附件，查看日志 `[dingtalk] 钉盘发送文件失败`。
7. **钉钉限流** → 调大 `PROGRESS_UPDATE_INTERVAL_MS`，避免频繁进度推送。

## License

[MIT](LICENSE)
