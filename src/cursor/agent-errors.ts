/** Agent 输出是否像可重试的云端/限流错误 */
export function isRetryableAgentError(text: string): boolean {
  return /resource_exhausted|connection lost|rate.?limit|\b429\b|\b503\b|unavailable|overloaded/i.test(
    text,
  );
}

/** 钉钉里展示给用户的错误说明 */
export function formatAgentErrorForUser(text: string): string {
  if (/resource_exhausted/i.test(text)) {
    return (
      "**Cursor API 限流或配额用尽**（`resource_exhausted`）\n\n" +
      "常见原因：短时间内请求太多、账户额度用完，或云端暂时过载。\n\n" +
      "建议：\n" +
      "1. 等待 1～2 分钟后重试\n" +
      "2. 发送 `/new` 清空 Cursor 对话后再试\n" +
      "3. 打开 [Cursor Dashboard](https://cursor.com/dashboard) 查看用量\n\n" +
      "---\n" +
      "技术详情：\n```\n" +
      text.slice(0, 800) +
      "\n```"
    );
  }

  if (/connection lost/i.test(text)) {
    return (
      "**Cursor 云端连接中断**（多次重连后仍失败）\n\n" +
      "建议稍等后发送 `/new`，再重新描述任务。\n\n" +
      "---\n" +
      "技术详情：\n```\n" +
      text.slice(0, 800) +
      "\n```"
    );
  }

  return text;
}
