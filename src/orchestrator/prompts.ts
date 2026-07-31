import type { AgentBackend } from "../agent/types.js";
import { backendLabel } from "../agent/types.js";

export const BRIDGE_PROTOCOL = `
【本地多 Agent 协作】你与另一 Agent（Cursor / Codex）由**同一钉钉机器人**桥接调度，共享工作区文件。

文档：
- **docs/agent/RUN.md**：本轮任务清单；\`update_plan\` **只写这里**
- **docs/agent/PLAN.md**：长期目标
- **docs/agent/RUNLOG.md**：桥接流水（自动追加每次调用记录）

分工：
- **Codex**：调研、架构、大范围改动
- **Cursor**：MCP/浏览器、精细调试、shell/git

需要切换执行者时，在回复**末尾**输出：

\`\`\`agent-bridge
{"action":"delegate","next":"cursor","task":"自包含任务描述","update_plan":"- [x] 本步完成","reason":"为何交接"}
\`\`\`

任务完成、可直接回复用户：

\`\`\`agent-bridge
{"action":"done","summary":"给用户的完整答复（以回答用户问题为主）","verification":"build：未运行：方案讨论\\nlint：未运行\\ntest：未运行","update_plan":"- [x] 最后一项"}
\`\`\`

## 规则

- **默认 done**；能自己完成就不要 delegate
- 本轮交接次数有限；禁止踢皮球、禁止重复同一 delegate
- delegate 的 task 必须自包含（接手方无需翻看你的上下文）

## 任务幂等（重要）

- 开始执行前**先读 \`docs/agent/RUN.md\` 任务清单**，识别 \`- [x]\` 已完成项
- 已完成项**不要重复做**；从第一个 \`- [ ]\` 开始
- 每完成一个原子步骤，立即用 \`update_plan\` 把对应项改为 \`- [x]\`
- 拆分新步骤时，新增 \`- [ ] 未完成项\`，**禁止把已 \`[x]\` 的回退为 \`[ ]\`**

## done 时 summary / verification（重要）

\`summary\` **就是给用户看的最终回复**，必须：
- **以回答用户问题为主**，写完整结论、建议与必要说明
- **不要**写成执行报告（不要堆「本轮进展 / 任务清单 / 步骤完成」）
- **不要**把 build/lint/test 清单塞进 summary

\`verification\`（可选）给桥接质量门看，用户默认看不到，格式示例：

\`\`\`
build：npm run build → 通过 / 未运行：本轮为方案讨论
lint：未运行：无代码变更
test：未运行：无测试变更
变更：docs/agent/RUN.md
\`\`\`

- 纯讨论 / 问答：verification 可写「未运行：方案讨论，无代码变更」
- 有代码改动：如实填 build/lint/test；失败时不要假装通过
- build/test 失败时**不要** \`action=done\`；改为 \`delegate\` 让另一 Agent 修，或在 verification 中如实标注后 done

## 退出码

- 退出码 \`0\` = 正常结束（无论是 done 还是 delegate）
- 桥接看门狗在长时间无输出时会用 \`124\` 终止你，这与你的代码无关
- 不要主动用特殊退出码表达业务结果；结果一律通过 \`agent-bridge\` 块传达
`.trim();

export function coordinatorPrompt(
  backend: AgentBackend,
  userTask: string,
  priorSteps: string,
): string {
  const prior = priorSteps
    ? `\n\n## 本轮已执行步骤\n${priorSteps}`
    : "";
  return `${BRIDGE_PROTOCOL}

你是 **协调者**（${backendLabel(backend)}）。用户任务：

---
${userTask}
---
${prior}

优先自己完成（done）；仅当确实需要另一 Agent 时才 delegate。`;
}

export function directPrompt(
  backend: AgentBackend,
  userTask: string,
  priorSteps: string,
): string {
  const prior = priorSteps
    ? `\n\n## 本轮已执行步骤\n${priorSteps}`
    : "";
  return `${BRIDGE_PROTOCOL}

你是 **${backendLabel(backend)}**。请直接完成：

---
${userTask}
---
${prior}

完成后 action=done；仅当缺另一 Agent 能力时才 delegate。`;
}

export function executorPrompt(
  backend: AgentBackend,
  delegatedTask: string,
  priorSteps: string,
  reason?: string,
): string {
  const prior = priorSteps
    ? `\n\n## 前序步骤摘要\n${priorSteps}`
    : "";
  const why = reason ? `\n协调者说明：${reason}` : "";
  return `${BRIDGE_PROTOCOL}

你是 **执行者**（${backendLabel(backend)}）。请完成：
${why}

---
${delegatedTask}
---
${prior}

完成后默认 action=done；浏览器/MCP 验证后立即结束并写 summary。`;
}

/** 看门狗 kill 后由另一 Agent 接管 */
export function takeoverPrompt(
  backend: AgentBackend,
  stalledBackend: AgentBackend,
  userTask: string,
  priorSteps: string,
  stallExcerpt: string,
): string {
  const prior = priorSteps
    ? `\n\n## 前序步骤摘要\n${priorSteps}`
    : "";
  const excerpt = stallExcerpt
    ? `\n\n## 上一步（${backendLabel(stalledBackend)}）被桥接终止前的输出片段\n${stallExcerpt.slice(0, 1500)}`
    : "";
  return `${BRIDGE_PROTOCOL}

你是 **接管者**（${backendLabel(backend)}）。上一执行者（${backendLabel(stalledBackend)}）因长时间无输出被桥接终止。

请：
1. 先读 \`docs/agent/RUN.md\` 看哪些项已完成，**跳过 [x]**
2. 继续未完成部分，不要重做已完成项
3. 完成后 \`action=done\`：summary 写给用户的完整答复，verification 写自检结果

---
原始任务：${userTask}
---
${prior}${excerpt}`;
}

export function qualityRetryPrompt(
  backend: import("../agent/types.js").AgentBackend,
  issues: string[],
  priorSummary: string,
): string {
  const list = issues.map((i) => `- ${i}`).join("\n");
  return `${BRIDGE_PROTOCOL}

你是 **${backendLabel(backend)}**。你上一步的 \`action=done\` **未通过桥接质量门**：

${list}

请：
1. 补跑缺失的 build/lint/test（或如实写「未运行：原因」）
2. 把**给用户的完整答复**写进 summary（不要写成执行报告）
3. 把验证信息写进 verification 字段
4. 再次 \`action=done\`

你之前的 summary（供参考）：
---
${priorSummary.slice(0, 1200)}
---`;
}

export function formatPriorSteps(
  steps: { backend: AgentBackend; role: string; text: string }[],
  maxChars: number,
): string {
  const parts: string[] = [];
  let used = 0;
  for (const s of steps) {
    const body = s.text.slice(0, 800);
    const block = `### ${backendLabel(s.backend)}（${s.role}）\n${body}`;
    if (used + block.length > maxChars) break;
    parts.push(block);
    used += block.length;
  }
  return parts.join("\n\n");
}
