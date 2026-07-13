# 命令总览

所有以 `/` 开头的消息为**指令**，在执行中也可发送（不会被「上一条仍在执行」拦截）。

## 指令列表

| 指令 | 别名 | 说明 |
|------|------|------|
| `/help` | `/h` | 显示内置帮助（与本文档摘要一致） |
| `/cursor` | — | 仅用 Cursor 执行：`/cursor <任务>` |
| `/codex` | — | 仅用 Codex 执行：`/codex <任务>` |
| `/confirm` | — | 确认待执行的大任务计划 |
| `/plan` | — | 查看 / 更新 `docs/agent/PLAN.md`（长期目标） |
| `/run` | — | 查看 `RUN.md`；`/run reset` 重置本轮清单 |
| `/runlog` | — | 查看 `docs/agent/RUNLOG.md` |
| `/workspace` | `/ws` | 查看或切换工作区，见 [workspace.md](workspace.md) |
| `/status` | — | 查看工作区、双后端 thread、执行状态 |
| `/new` | — | 清空 Agent 对话 thread（dual 清 Cursor+Codex） |
| `/cancel` | `/stop` | 取消正在执行的 Agent 任务 |

## `/help`

**用法**

```
/help
/h
```

**效果**  
返回钉钉内的简要指令说明与长任务建议。

---

## `/confirm`

**用法**

```
/confirm
```

**效果**

- 确认当前会话中**待执行**的大任务计划（见 [reliability.md](reliability.md)）
- 也可直接回复「确认」

---

## `/cursor` 与 `/codex`

**用法**

```
/cursor 给 README 补充安装说明
/codex 分析项目架构并列出重构建议
/cursor
/codex
```

**效果**

- 带任务描述：仅调用指定 Agent，**不**走自动编排
- 无任务描述：显示用法说明
- 直接发消息（不带前缀）：桥接自动 Codex ↔ Cursor 协作

---

## `/status`

**用法**

```
/status
```

**返回信息**

- 当前工作区路径
- 状态：空闲 / 执行中（含已运行时长）
- Cursor / Codex 会话 ID 与认证状态
- 编排：交接上限、调用上限
- 指定 Agent：`/cursor` · `/codex`

**示例**

```
/status
```

---

## `/new`

**用法**

```
/new
```

**效果**

- 取消当前正在执行的任务（若有）
- dual：清空 Cursor + Codex thread
- **不**修改工作区、`PLAN.md`；不自动重置 `RUN.md`（可用 `/run reset`）

**适用场景**

- 上下文过长、回答变慢或跑偏
- 开始一个与上文无关的新任务

**注意**  
下次发普通消息时会自动 `create-chat` 创建新会话。

---

## `/plan`、`/run` 与 `/runlog`

跨 Cursor/Codex 共享。详见 [agent-collaboration.md](agent-collaboration.md)。

```
/plan                    # 查看 docs/agent/PLAN.md（长期目标）
/plan set 新目标…        # 更新 PLAN
/run                     # 查看 RUN.md
/run reset 新任务描述    # 重置本轮 RUN.md
/runlog                  # 查看 RUNLOG.md
```

---

## `/cancel`

**用法**

```
/cancel
/stop
```

**效果**

- 终止本机正在运行的 `agent` 子进程
- 释放「忙碌」状态，可立即发送新消息

**回复**

- 有任务被取消：`已取消当前任务，可以发送新指令了。`
- 无任务：`当前没有正在执行的任务。`

---

## `/workspace` / `/ws`

详见 [workspace.md](workspace.md)。

**速查**

```
/workspace
/workspace WHATIF
/workspace /Users/you/Develop/my-app
/workspace list
/ws ~/Develop/my-app
```

---

## 非指令消息

不以 `/` 开头、且不符合「切换工作区」自然语言的消息，会交给 **Cursor Agent** 执行。

详见 [agent-tasks.md](agent-tasks.md)。

**忙碌时**  
若上一条 Agent 任务仍在执行，会提示：

> 上一条指令仍在执行，请稍后再发；或发送 /cancel 取消当前任务。

指令（`/status`、`/cancel` 等）不受此限制。
