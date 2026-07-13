# 可靠交付机制

单机器人多 Agent 编排的七项可靠性增强（均已接入桥接）。

## 1. 变更可回滚（git 快照）

任务开始前（自动协作与 `/cursor` `/codex` 均适用）：

- 调用 `git stash create` 生成悬空快照（不移动工作区文件）
- SHA 写入 `docs/agent/RUNLOG.md`
- **失败**或 **/cancel** 后，若有未提交改动，钉钉推送回滚命令

配置：`AGENT_GIT_SNAPSHOT=true`（默认开启）

## 2. 质量门（done 前自检）

Agent 的 `action=done` 的 `summary` 须含：

- 「验证」小节
- build / lint / test 结果（或「未运行：原因」）
- 完成结论或变更摘要

桥接校验不通过时：**同一步重试一次**；仍不通过则交付并附注。

配置：`AGENT_QUALITY_GATE=true`（默认开启）

## 3. 任务幂等（RUN 清单）

- 每任务重置 `RUN.md`
- prompt 注入「已完成 X / 待办 Y」与下一项建议
- Agent 协议要求跳过 `[x]`、只更新 `[ ]` → `[x]`

## 4. 审计日志

`RUNLOG.md` 记录：

- 每步 prompt 摘要、exit code、耗时、chatId
- git 快照 SHA
- 质量门 / 看门狗 / 接管事件

## 5. 超时升级（Agent 接管）

某步因空闲看门狗被 kill（exit 124）时：

- 若另一 Agent 可用 → **接管本步一次**（`takeoverPrompt`）
- 钉钉通知接管方

配置：`AGENT_STALL_TAKEOVER=true`（默认开启）

## 6. 大任务计划确认

任务描述 ≥ `AGENT_PLAN_CONFIRM_MIN_CHARS`（默认 200）时：

1. 生成 `RUN.md` 与计划预览
2. 等待用户 **确认** / **/confirm**
3. 确认后才开始编排（不重复推送计划）

取消：回复 **取消** 或 **/cancel**

配置：`AGENT_PLAN_CONFIRM_MIN_CHARS=200`（`0` 关闭）

## 7. 退出码契约

| 码 | 含义 |
|----|------|
| `0` | Agent 正常结束 |
| `124` | 桥接看门狗因空闲超时 kill（可触发接管） |
| 其他 | 失败；可重试或回滚提示 |

业务结果（完成 / 交接）**一律**通过 `agent-bridge` JSON 块表达，不靠退出码区分。

---

## 推荐 `.env`

```env
AGENT_GIT_SNAPSHOT=true
AGENT_PLAN_CONFIRM_MIN_CHARS=200
AGENT_QUALITY_GATE=true
AGENT_STALL_TAKEOVER=true
AGENT_ORCHESTRATION_MAX_HANDOFFS=1
AGENT_ORCHESTRATION_MAX_RUNS=8
AGENT_TIMEOUT_MS=600000
AGENT_STALL_WARN_MS=180000
```
