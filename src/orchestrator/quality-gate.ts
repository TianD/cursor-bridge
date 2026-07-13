/** done 摘要质量门：桥接侧校验 Agent 是否附验证结果 */

export interface QualityGateResult {
  pass: boolean;
  issues: string[];
}

export function validateDoneQuality(summary?: string): QualityGateResult {
  if (!summary?.trim()) {
    return { pass: false, issues: ["done 缺少 summary"] };
  }

  const s = summary.trim();
  const issues: string[] = [];

  if (!/验证\s*[:：]/i.test(s) && !/^验证$/m.test(s)) {
    issues.push("summary 应包含「验证」小节（build/lint/test 结果）");
  }

  const hasBuild = /build\s*[:：→]/i.test(s);
  const hasLint = /lint\s*[:：→]/i.test(s);
  const hasTest = /test\s*[:：→]/i.test(s);
  const hasSkipNote = /未运行/i.test(s);

  if (!hasBuild && !hasSkipNote) {
    issues.push("应报告 build 结果，或注明「未运行：…」");
  }

  if (!hasLint && !hasTest && !hasSkipNote && (hasBuild || /验证/i.test(s))) {
    issues.push("建议报告 lint/test，或注明未运行原因");
  }

  if (!/完成|结论|变更摘要|✅/i.test(s)) {
    issues.push("应包含完成结论或变更摘要");
  }

  return { pass: issues.length === 0, issues };
}

export function qualityGateFootnote(issues: string[]): string {
  return (
    "\n\n---\n*注：本步 done 未完全通过质量门校验，已按 Agent 摘要交付。*\n" +
    issues.map((i) => `- ${i}`).join("\n")
  );
}
