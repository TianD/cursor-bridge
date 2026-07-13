# 单机器人多 Agent 编排

**企业推荐**：一个钉钉机器人 + 一个桥接进程，本机自动调度 **Codex ↔ Cursor**。

## 使用方式

| 方式 | 说明 |
|------|------|
| **直接发消息** | 自动协作（Codex ↔ Cursor delegate） |
| **`/cursor <任务>`** | 仅 Cursor 执行，不走编排 |
| **`/codex <任务>`** | 仅 Codex 执行，不走编排 |

## 配置

```env
AGENT_ORCHESTRATION_MAX_HANDOFFS=1   # Codex↔Cursor 交接次数上限
AGENT_ORCHESTRATION_MAX_RUNS=8        # 单任务 Agent 调用次数安全上限
AGENT_ORCHESTRATION_TASK_MAX_MS=0     # 0=不限制整任务时长
```

## 流程（自动协作）

1. 用户 @ 机器人发任务  
2. 桥接重置/初始化 `docs/agent/RUN.md`（本轮清单）  
3. 推送 **执行计划**（RUN + PLAN 摘要）  
4. 循环：组 prompt → 调 Cursor/Codex CLI → 解析 ` ```agent-bridge` 块  
5. 每步推送中间结果；最终合并回复  

## 共享文档

| 文件 | 作用 |
|------|------|
| `docs/agent/PLAN.md` | 长期目标（跨任务保留） |
| `docs/agent/RUN.md` | **本轮**任务清单（每任务重置） |
| `docs/agent/RUNLOG.md` | 编排流水 |

## 防死循环

- `AGENT_ORCHESTRATION_MAX_HANDOFFS`  
- `AGENT_ORCHESTRATION_MAX_RUNS`  
- 语义 guards（重复 delegate、乒乓等）

## 认证

自动协作需要 **Cursor API Key** 与 **Codex 登录** 同时可用。  
若只配了一个，可用 `/cursor` 或 `/codex` 指定已配置的 Agent。

完整机制见 [reliability.md](reliability.md)。
