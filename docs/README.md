# 使用文档

通过钉钉机器人遥控本机 Cursor Agent 的完整说明。

## 文档目录

| 文档 | 说明 |
|------|------|
| [**部署指南**](deploy.md) | 在新机器安装、配置、常驻运行与验收 |
| [命令总览](commands.md) | 所有 `/` 指令速查 |
| [工作区切换](workspace.md) | `/workspace`、别名与自然语言切换 |
| [开发任务](agent-tasks.md) | 发送普通消息、长任务与进度通知 |
| [可靠交付](reliability.md) | 快照、质量门、计划确认、接管等 |
| [编排模式](orchestration.md) | 单机器人 Codex+Cursor 自动协作 |
| [Agent 协作](agent-collaboration.md) | 共享 PLAN/RUN 与协作约定 |
| [配置参考](configuration.md) | `.env` 中与使用相关的配置项 |

## 快速开始

1. 单聊机器人直接发消息；群聊需 **@机器人**。
2. 发送 `/help` 查看钉钉内的简要帮助。
3. 切换项目：`/workspace WHATIF` 或 `切换到WHATIF项目`。
4. 发送开发需求，例如：`给 README 补充安装说明`。
5. 任务卡住时：`/cancel` 后重试。

## 运行环境说明

- Agent 在**运行桥接服务的本机**执行（非 Cursor 云 VM）。
- 使用 `agent -p` 无头模式，需配置 `CURSOR_API_KEY`。
