# 部署指南

在另一台机器上部署并长期运行 `cursor-bridge-dingding`，使钉钉机器人能遥控该机上的 Cursor Agent / Codex。

> Agent **在运行桥接服务的本机执行**（不是 Cursor 云端 VM）。钉钉走 Stream 长连接，**不需要公网 IP / 反向代理**。

## 1. 目标机器要求

| 项 | 要求 |
|----|------|
| 系统 | Windows 10/11、macOS、Linux（开发与生产以 **Windows** 最常见） |
| Node.js | ≥ 18.17（建议 LTS 20+） |
| 网络 | 能访问钉钉开放平台、Cursor / OpenAI（或你们内网代理） |
| 磁盘 | 代码仓 + `node_modules` + Agent 工作区；预留数 GB |
| 权限 | 本机可执行 shell / git（桥接默认 `--force` 无头模式） |

可选但推荐：

- **Git**（任务快照 `AGENT_GIT_SNAPSHOT` 需要）
- **Codex CLI**（默认 dual 编排会用到；仅 `/cursor` 可先不装）

## 2. 部署架构（心智模型）

```
钉钉用户 ↔ 钉钉机器人(Stream)
              ↕ WebSocket（出站）
         本机 Bridge（本仓库进程）
              ↕ 调用 CLI
         agent / codex → 本机工作区目录
```

- 一台机器 = 一个桥接进程 = 一个钉钉应用（机器人）
- 多个项目用 `/workspace` 或别名切换，不必多开机器人

## 3. 钉钉应用准备

在 [钉钉开发者后台](https://open-dev.dingtalk.com/)：

1. 创建**企业内部应用**，记下：
   - **Client ID（AppKey）** → `DINGTALK_CLIENT_ID`
   - **Client Secret（AppSecret）** → `DINGTALK_CLIENT_SECRET`
2. **添加能力 → 机器人** → 消息接收模式选 **Stream** → 发布应用
3. 把机器人拉进目标群；群聊必须 **@机器人** 才会推消息
4. （可选，发群文件预览）为应用开通：
   - 通讯录个人信息读权限
   - 群文件空间读 / 群文件发送
   - 企业存储上传信息读 / 企业存储文件写  
   未开通时 `/file` 会回退为「仅可下载」的机器人附件

同一套钉钉凭证可在新机器复用；**不要**在两台机器同时用同一应用跑两个桥接（会话会抢连）。

## 4. 安装运行时依赖

### 4.1 Node.js

- Windows：从 [nodejs.org](https://nodejs.org/) 安装 LTS，或 `winget install OpenJS.NodeJS.LTS`
- 验证：`node -v`、`npm -v`

### 4.2 Cursor Agent CLI

文档：[Cursor CLI 安装](https://cursor.com/docs/cli/installation)

```powershell
# Windows PowerShell
irm 'https://cursor.com/install?win32=true' | iex
agent --version
```

```bash
# macOS / Linux / WSL
curl https://cursor.com/install -fsS | bash
# 按提示把 ~/.local/bin 加入 PATH
agent --version
```

无头模式**必须**配置 User API Key（`agent login` 不够）：

1. 打开 [Cursor Integrations](https://cursor.com/dashboard/integrations) → User API Keys
2. 创建 Key，写入目标机 `.env` 的 `CURSOR_API_KEY`

若 `agent` 不在 PATH，在 `.env` 写绝对路径，例如：

```env
CURSOR_AGENT_BIN=C:\Users\你\.local\bin\agent.exe
```

### 4.3 Codex CLI（默认 dual 编排需要）

二选一认证：

1. **ChatGPT 套餐（推荐）**：在目标机安装 Codex 后执行 `codex login`（或 `codex login --device-auth`）
2. **API 计费**：`.env` 中设置 `OPENAI_API_KEY=sk-...`

可执行文件不在 PATH 时：

```env
CODEX_BIN=C:\path\to\codex.exe
```

仅用 Cursor、不跑 Codex 时，可在钉钉用 `/cursor <任务>`；长期建议仍装好 Codex，否则 dual 任务会缺一侧能力。

## 5. 拉取代码并配置

在目标机选择固定目录（示例 Windows）：

```powershell
cd D:\services
git clone <你的仓库地址> cursor-bridge-dingding
cd cursor-bridge-dingding
npm install
copy .env.example .env
notepad .env
```

macOS / Linux：

```bash
cd ~/services
git clone <你的仓库地址> cursor-bridge-dingding
cd cursor-bridge-dingding
npm install
cp .env.example .env
# 编辑 .env
```

### 5.1 `.env` 必填 / 强烈建议

```env
DINGTALK_CLIENT_ID=你的AppKey
DINGTALK_CLIENT_SECRET=你的AppSecret

# 默认工作区（Agent 落盘目录；可用钉钉 /workspace 再切）
CURSOR_WORKSPACE=D:\projects\my-app

CURSOR_API_KEY=cursor_xxxxxxxx

# 建议限制可切换的根目录（安全）
# WORKSPACE_ALLOWED_ROOTS=D:\projects,D:\work

# 建议限制可用用户
# ALLOWED_SENDER_IDS=
# ALLOWED_STAFF_IDS=
```

其余项见 [configuration.md](configuration.md) 与根目录 `.env.example`。

### 5.2 首次导入项目别名（可选）

```env
WORKSPACE_ALIASES=MYAPP:D:\projects\my-app,BRIDGE:D:\services\cursor-bridge-dingding
```

启动后会写入 `data/workspace-aliases.json`；之后用钉钉 `/workspace add` 管理即可。

## 6. 启动方式

### 6.1 开发 / 临时验证

```bash
npm run dev
```

看到 Stream 连接成功日志后，在钉钉发：

```
/help
帮我列出当前工作区根目录文件
```

### 6.2 生产：编译后运行

```bash
npm run build
npm start
```

### 6.3 Windows 后台常驻（任选其一）

**A. NSSM（推荐简单）**

1. 安装 [NSSM](https://nssm.cc/)
2. 安装服务（路径按实际修改）：

```cmd
nssm install CursorBridgeDingDing "C:\Program Files\nodejs\node.exe" "D:\services\cursor-bridge-dingding\dist\index.js"
nssm set CursorBridgeDingDing AppDirectory "D:\services\cursor-bridge-dingding"
nssm set CursorBridgeDingDing AppEnvironmentExtra "NODE_ENV=production"
nssm set CursorBridgeDingDing Start SERVICE_AUTO_START
nssm start CursorBridgeDingDing
```

修改代码或 `.env` 后：先 `npm run build`，再 `nssm restart CursorBridgeDingDing`。

**B. pm2**

```bash
npm install -g pm2
npm run build
pm2 start dist/index.js --name cursor-bridge-dingding
pm2 save
# Windows 上再用 pm2-windows-service 或开机任务保证重启后拉起
```

**C. 任务计划程序**

- 触发器：登录时 / 开机时
- 操作：启动 `node.exe`，参数 `D:\services\cursor-bridge-dingding\dist\index.js`
- 起始于：`D:\services\cursor-bridge-dingding`

### 6.4 macOS / Linux 后台

可用 `systemd` 用户服务、`pm2` 或 `screen`/`tmux`。示例 systemd 用户单元：

```ini
[Unit]
Description=cursor-bridge-dingding
After=network-online.target

[Service]
WorkingDirectory=/home/you/services/cursor-bridge-dingding
ExecStart=/usr/bin/node dist/index.js
Restart=on-failure
RestartSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=default.target
```

先 `npm run build`，再 `systemctl --user enable --now cursor-bridge-dingding`。

## 7. 部署验收清单

| 步骤 | 期望 |
|------|------|
| `node -v` ≥ 18.17 | 通过 |
| `agent --version` | 能输出版本 |
| `codex --version`（若启用 dual） | 能输出版本 |
| `npm run build && npm start` | 日志出现 Stream 连接成功 |
| 钉钉 `/help` | 机器人有回复 |
| 发一句简单任务 | 有进度或最终答复 |
| `/workspace list` | 能看到别名/当前工作区 |
| `/file` 小文件（可选） | 能收到文件；钉盘权限齐则提示「可在线预览」 |

## 8. 从旧机器迁移

1. 在新机器完成第 4–6 节安装
2. 复制旧机 **`.env`**（注意路径改成新机器盘符/目录）
3. 可选复制运行时数据（保留会话与别名）：
   - `data/sessions.json`
   - `data/workspace-aliases.json`
4. **先停旧机桥接**，再启新机，避免同一钉钉应用双连
5. 用钉钉 `/workspace` 核对路径是否在新机器上真实存在

不要把 `.env`、`data/` 提交进 Git。

## 9. 更新版本

```bash
cd <桥接目录>
git pull
npm install
npm run build
# 再重启进程 / 服务（nssm restart / pm2 restart / systemctl restart）
```

## 10. 安全建议

- 桥接跑在**你信任的机器**上；Agent 可改文件、跑命令
- 生产务必配置 `ALLOWED_SENDER_IDS` 或 `ALLOWED_STAFF_IDS`
- 配置 `WORKSPACE_ALLOWED_ROOTS`，防止切到任意目录
- `.env` 仅本机可读；不要发到群聊或贴进工单明文
- 公司电脑注意锁屏与磁盘加密；共享账号机器慎开 `--force`

## 11. 常见问题

| 现象 | 处理 |
|------|------|
| `Authentication required` / create-chat 失败 | 检查 `CURSOR_API_KEY`，不要只靠 `agent login` |
| 收不到消息 | 机器人是否 Stream 并已发布；群聊是否 @；是否两台机器抢连 |
| `agent` / `codex` 找不到 | 配 `CURSOR_AGENT_BIN` / `CODEX_BIN` 绝对路径，或修 PATH 后重启服务（服务环境可能没有用户 PATH） |
| Windows 长消息无回复 | 粘贴选纯文本；桥接已支持 `richText` |
| 发文件只能下载 | 开通钉盘相关权限，确认 `DINGTALK_SEND_VIA_DRIVE=true` |
| 开机不自启 | 检查 NSSM / 任务计划 / pm2 是否设为自动启动 |
| 工作区路径错误 | Windows 用 `D:\...`；别名里的旧 Mac 路径需用 `/workspace add` 重建 |

更多排障见根目录 [README.md](../README.md)「故障排查」。

## 12. 相关文档

| 文档 | 说明 |
|------|------|
| [configuration.md](configuration.md) | 全部 `.env` 项 |
| [commands.md](commands.md) | 钉钉指令 |
| [orchestration.md](orchestration.md) | Codex + Cursor 协作 |
| [reliability.md](reliability.md) | 快照、质量门、接管 |
| [workspace.md](workspace.md) | 工作区与别名 |
