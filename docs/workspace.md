# 工作区切换

工作区决定 Cursor Agent **读写代码、执行命令** 的本地目录。每个钉钉会话（单聊或群聊）单独记住当前工作区。

## `/workspace`（`/ws`）

### 查看当前工作区

```
/workspace
/ws
```

### 切换到路径

```
/workspace <路径或别名>
/ws <路径或别名>
```

**路径形式**

| 形式 | 示例 |
|------|------|
| 绝对路径（macOS/Linux） | `/Users/you/Develop/WHATIF` |
| 绝对路径（Windows） | `D:\projects\WHATIF` |
| 相对路径 | `../WHATIF`（相对默认工作区解析） |
| 用户目录 | `~/Develop/WHATIF` |
| 项目别名 | `WHATIF`（见下方「管理别名」） |

**切换成功后**

- 回复：`✅ 已切换工作区：…`
- 自动清空该会话的 Cursor 对话上下文（`chatId`）
- 若有正在执行的任务，会先取消

> **开新项目不必停服**：可直接 `/workspace /绝对/路径` 切换；需要短名时用 `/workspace add` 添加别名。

### 管理别名（无需停服）

别名保存在 `data/workspace-aliases.json`，可通过钉钉指令随时增删：

```
/workspace add MYPROJ ~/Develop/my-app
/workspace add MYPROJ:/Users/you/Develop/my-app
/workspace remove MYPROJ
/workspace list
/workspace reload
```

| 指令 | 说明 |
|------|------|
| `add` | 添加或覆盖别名（路径须存在且在允许根目录内） |
| `remove` / `del` / `rm` | 删除别名 |
| `list` | 列出所有别名 |
| `reload` | 从磁盘重新加载（手动改 JSON 后使用） |

### 查看别名列表

```
/workspace list
```

---

## 自然语言切换

以下格式**无需** `/` 前缀，会直接切换工作区（不调用 Agent）：

| 示例 |
|------|
| `切换到WHATIF` |
| `切换到 WHATIF 项目` |
| `切换到WHATIF项目路径` |
| `switch to WHATIF` |
| `工作区切换到WHATIF` |
| `workspace WHATIF` |

解析规则：提取「切换到」后的项目名或路径，再按别名/路径规则解析。

---

## `.env` 中的 `WORKSPACE_ALIASES`（可选）

仅作**首次启动种子**：启动时若 `data/workspace-aliases.json` 里没有对应项，会从 `.env` 导入一次。

之后请用 `/workspace add` 管理，**不必再改 `.env` 或重启服务**。

```env
WORKSPACE_ALIASES=WHATIF:/Users/you/Develop/WHATIF,bridge:/Users/you/Develop/cursor-bridge-dingding
```

---

## 限制可切换范围（可选）

```env
WORKSPACE_ALLOWED_ROOTS=/Users/you/Develop,D:\projects
```

仅允许切换到这些根目录及其子目录。未配置则不限制（目录必须存在）。

---

## 默认工作区

未切换过时，使用：

```env
CURSOR_WORKSPACE=/path/to/default
```

`/status` 中会同时显示「当前工作区」与「默认工作区」。

---

## 与 `/new` 的区别

| 操作 | 工作区 | Cursor 对话 |
|------|--------|-------------|
| `/workspace <path>` | 改变 | 清空 |
| `/new` | 不变 | 清空 |
