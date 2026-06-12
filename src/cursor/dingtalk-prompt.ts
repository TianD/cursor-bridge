/** 钉钉通道输出约束（附在较长任务提示后，引导 Agent 精炼 + 写文档） */
const DINGTALK_OUTPUT_HINT = `

---
【钉钉回复格式】单条消息有长度限制。请：
1. 先用 3～10 行给出结论与下一步；
2. 长文、代码块、清单等完整内容写入 \`docs/dingtalk-replies/\` 下的 .md 文件；
3. 在结论末尾注明该文件的相对路径（桥接会自动尝试发到钉钉；用户也可 /file 路径 手动索取）。`;

/** 过短寒暄、单句指令不附加 */
export function wrapPromptForDingTalk(prompt: string): string {
  const trimmed = prompt.trim();
  if (trimmed.length < 120) {
    return prompt;
  }
  if (trimmed.startsWith("/")) {
    return prompt;
  }
  return `${prompt}${DINGTALK_OUTPUT_HINT}`;
}
