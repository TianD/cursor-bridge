# 命令总览

所有以 `/` 开头的消息为**指令**，在执行中也可发送（不会被「上一条仍在执行」拦截）。

## 指令列表

| 指令 | 别名 | 说明 |
|------|------|------|
| `/help` | `/h` | 显示内置帮助（与本文档摘要一致） |
| `/workspace` | `/ws` | 查看或切换工作区，见 [workspace.md](workspace.md) |
| `/status` | — | 查看当前工作区、执行状态、Cursor 会话 ID、项目别名 |
| `/new` | — | 新建 Cursor 对话（清空上下文，**不**改变工作区） |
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

## `/status`

**用法**

```
/status
```

**返回信息**

- 当前工作区路径
- 状态：空闲 / 执行中（含已运行时长）
- 执行中时：当前任务内容摘要（前 60 字）
- Cursor 会话 ID（`chatId`）
- 默认工作区（`.env` 中 `CURSOR_WORKSPACE`）
- 已配置的 `WORKSPACE_ALIASES` 列表
- 钉钉会话 ID、单聊/群聊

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
- 清空当前钉钉会话对应的 Cursor `chatId`
- **不**修改工作区路径

**适用场景**

- 上下文过长、回答变慢或跑偏
- 开始一个与上文无关的新任务

**注意**  
下次发普通消息时会自动 `create-chat` 创建新会话。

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
