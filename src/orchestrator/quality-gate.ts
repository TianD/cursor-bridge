/** done 摘要质量门：桥接侧校验交付物是否面向用户 */

export interface QualityGateResult {
  pass: boolean;
  issues: string[];
}

/** 从旧式「完成报告」summary 中剥离验证/清单等过程元数据 */
export function stripProcessMeta(text: string): string {
  let s = text.trim();
  if (!s) return "";

  // 从「验证：」起整段丢弃（含其后的变更摘要等）
  s = s.replace(/\n+验证\s*[:：][\s\S]*$/i, "").trim();
  // 行内残留
  s = s.replace(/\n+(变更摘要|未完成|本轮进展|本轮任务清单|执行进度)\s*[:：][\s\S]*$/i, "").trim();
  // 去掉仅作标题的「✅ 完成：」前缀，保留结论正文
  s = s.replace(/^✅\s*完成\s*[:：]\s*/u, "").trim();
  return s;
}

/**
 * 选取给用户看的最终正文：
 * - 优先用完整回答（summary 或更长的正文）
 * - 剥离验证/清单等过程噪音
 */
export function pickUserFacingDoneText(
  summary: string | undefined,
  bodyText: string,
): string {
  const fromSummary = stripProcessMeta(summary ?? "");
  const fromBody = stripProcessMeta(bodyText);

  if (fromBody.length > Math.max(280, fromSummary.length * 1.4)) {
    return fromBody;
  }
  if (fromSummary) return fromSummary;
  if (fromBody) return fromBody;
  return (summary ?? bodyText).trim() || "(无输出)";
}

export function validateDoneQuality(
  summary?: string,
  verification?: string,
): QualityGateResult {
  if (!summary?.trim()) {
    return { pass: false, issues: ["done 缺少 summary（应为给用户的完整答复）"] };
  }

  const answer = stripProcessMeta(summary);
  const issues: string[] = [];

  if (answer.length < 40) {
    issues.push(
      "summary 过短：请把对用户问题的完整答复写进 summary，不要只写一句话结论",
    );
  }

  // 过程报告式 summary：答案被挤进一行，主体是验证清单
  if (
    /验证\s*[:：]/i.test(summary) &&
    answer.length < 120 &&
    summary.length > answer.length + 80
  ) {
    issues.push(
      "summary 写成了执行报告：请把用户答案放在 summary，验证信息放到 verification 字段",
    );
  }

  const v = (verification ?? "").trim() || summary;
  const hasBuild = /build\s*[:：→]/i.test(v);
  const hasLint = /lint\s*[:：→]/i.test(v);
  const hasTest = /test\s*[:：→]/i.test(v);
  const hasSkipNote = /未运行/i.test(v);
  const hasVerifySection = /验证\s*[:：]/i.test(v);

  // 有代码改动迹象时才强制验证信息；纯讨论可跳过
  const looksLikeCodeWork =
    /变更摘要|改了|修改了|\.ts|\.js|\.py|commit|PR|实现|修复/i.test(
      `${summary}\n${verification ?? ""}`,
    ) && !/无代码|方案讨论|仅讨论|无变更/i.test(v);

  if (looksLikeCodeWork) {
    if (!hasVerifySection && !verification?.trim()) {
      issues.push("涉及代码改动时应在 verification 中写 build/lint/test 结果");
    } else if (!hasBuild && !hasSkipNote) {
      issues.push("verification 应报告 build，或注明「未运行：…」");
    } else if (!hasLint && !hasTest && !hasSkipNote && hasBuild) {
      issues.push("建议在 verification 中报告 lint/test，或注明未运行原因");
    }
  }

  return { pass: issues.length === 0, issues };
}

export function qualityGateFootnote(issues: string[]): string {
  return (
    "\n\n---\n*注：本步 done 未完全通过质量门校验，已按 Agent 摘要交付。*\n" +
    issues.map((i) => `- ${i}`).join("\n")
  );
}
