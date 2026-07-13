# 多 Agent 协作说明

> **默认**：一个钉钉机器人，桥接内自动编排 Codex ↔ Cursor。见 [orchestration.md](orchestration.md)。

## 共享层（仓库内）

| 文件 | 作用 |
|------|------|
| `AGENTS.md` | 跨 Agent 总纲 |
| `docs/agent/PLAN.md` | 长期目标 |
| `docs/agent/RUN.md` | 本轮任务清单（每任务重置） |
| `docs/agent/RUNLOG.md` | 编排流水 |

## 协作方式

| 发消息方式 | 行为 |
|------------|------|
| 普通任务描述 | 自动 Codex ↔ Cursor 编排 |
| `/cursor <任务>` | 仅 Cursor |
| `/codex <任务>` | 仅 Codex |

## 会话

`data/sessions.json` 保存 `cursorChatId`、`codexThreadId` 供各自续聊。

## 配置示例

```env
AGENT_ORCHESTRATION_MAX_HANDOFFS=1
BRIDGE_DATA_DIR=data
AGENT_INJECT_SHARED_CONTEXT=true
```
