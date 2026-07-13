import fs from "node:fs/promises";
import path from "node:path";
export const AGENT_DOCS_DIR = "docs/agent";
export const PLAN_REL = `${AGENT_DOCS_DIR}/PLAN.md`;
export const RUN_REL = `${AGENT_DOCS_DIR}/RUN.md`;
export const RUNLOG_REL = `${AGENT_DOCS_DIR}/RUNLOG.md`;
export const AGENTS_REL = "AGENTS.md";

const PLAN_TEMPLATE = `# 项目计划

> 长期目标与规范。钉钉：\`/plan\` 查看/更新。**本轮任务清单**见 \`docs/agent/RUN.md\`（每任务自动重置）。

## 当前目标

（请填写或由用户更新）

## 备注

`;

const AGENTS_TEMPLATE = `# Agent 协作指南

## 单机器人多 Agent（桥接内 delegate）

- **一个钉钉机器人**、**一个桥接进程**；默认自动调度 Codex ↔ Cursor
- 指定 Agent：/cursor 或 /codex 加任务描述
- **长期计划**：\`docs/agent/PLAN.md\`
- **本轮任务**：\`docs/agent/RUN.md\`（每任务自动重置；\`/run reset\` 手动重置）
- **执行日志**：\`docs/agent/RUNLOG.md\`
- 需要交接时在回复中使用 \`agent-bridge\` 块（桥接解析，无需用户 @ 多个机器人）

## 技术栈

（请补充项目栈、命令、目录结构）

## 规范

（编码风格、测试命令、禁止事项）

`;

function truncateForPrompt(text: string, maxChars: number): string {
  const t = text.trim();
  if (t.length <= maxChars) return t;
  return `${t.slice(0, maxChars - 20)}\n\n…（已截断，完整内容见仓库文件）`;
}

async function readIfExists(absPath: string): Promise<string | null> {
  try {
    return await fs.readFile(absPath, "utf8");
  } catch {
    return null;
  }
}

/** 确保 docs/agent 与模板文件存在（不覆盖已有内容） */
export async function ensureAgentDocs(workspace: string): Promise<void> {
  const dir = path.join(workspace, AGENT_DOCS_DIR);
  await fs.mkdir(dir, { recursive: true });

  const planPath = path.join(workspace, PLAN_REL);
  const agentsPath = path.join(workspace, AGENTS_REL);

  if (!(await readIfExists(planPath))) {
    await fs.writeFile(planPath, PLAN_TEMPLATE, "utf8");
  }
  if (!(await readIfExists(agentsPath))) {
    await fs.writeFile(agentsPath, AGENTS_TEMPLATE, "utf8");
  }
}

export interface PlanSections {
  goal: string;
  checklist: string[];
  userTask: string;
  raw: string;
}

/** 从 PLAN/RUN 提取章节（RUN 含「用户任务」） */
export function extractPlanSections(content: string | null): PlanSections {
  if (!content?.trim()) {
    return { goal: "", checklist: [], userTask: "", raw: "" };
  }

  const lines = content.split("\n");
  let goal = "";
  let userTask = "";
  const checklist: string[] = [];
  let section: "none" | "goal" | "usertask" | "checklist" | "notes" = "none";

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^##\s*当前目标/i.test(trimmed)) {
      section = "goal";
      continue;
    }
    if (/^##\s*用户任务/i.test(trimmed)) {
      section = "usertask";
      continue;
    }
    if (/^##\s*任务清单/i.test(trimmed)) {
      section = "checklist";
      continue;
    }
    if (/^##\s/.test(trimmed)) {
      section = "notes";
      continue;
    }

    if (section === "goal" && trimmed && !trimmed.startsWith("#")) {
      goal += (goal ? " " : "") + trimmed;
    }
    if (section === "usertask" && trimmed && !trimmed.startsWith("#")) {
      userTask += (userTask ? " " : "") + trimmed;
    }
    if (section === "checklist" && /^-\s*\[[ xX]\]/.test(trimmed)) {
      checklist.push(trimmed);
    }
  }

  return {
    goal: goal.trim(),
    userTask: userTask.trim(),
    checklist,
    raw: content.trim(),
  };
}

export async function readPlan(workspace: string): Promise<string | null> {
  return readIfExists(path.join(workspace, PLAN_REL));
}

export async function readRun(workspace: string): Promise<string | null> {
  return readIfExists(path.join(workspace, RUN_REL));
}

export async function writePlan(workspace: string, content: string): Promise<void> {
  await ensureAgentDocs(workspace);
  await fs.writeFile(path.join(workspace, PLAN_REL), content.trimEnd() + "\n", "utf8");
}

async function writeRun(workspace: string, content: string): Promise<void> {
  await fs.mkdir(path.join(workspace, AGENT_DOCS_DIR), { recursive: true });
  await fs.writeFile(path.join(workspace, RUN_REL), content.trimEnd() + "\n", "utf8");
}

/** 每个钉钉任务开始时重置本轮 RUN（不修改长期 PLAN） */
export async function initRunForTask(
  workspace: string,
  userTask: string,
): Promise<void> {
  await ensureAgentDocs(workspace);
  const task =
    userTask.trim().length > 800
      ? `${userTask.trim().slice(0, 800)}…`
      : userTask.trim();
  const now = new Date().toISOString();
  await writeRun(
    workspace,
    `# 本轮任务

> 自动创建于 ${now}；仅对应当前钉钉任务。Agent 用 \`update_plan\` 更新下方清单（勿写入 PLAN.md 历史）。

## 用户任务

${task || "（无）"}

## 任务清单

- [ ] （Agent 按本轮目标拆分）

`,
  );
}

function parseChecklistLine(line: string): { done: boolean; text: string } | null {
  const m = line.trim().match(/^-\s*\[([ xX])\]\s*(.+)$/);
  if (!m?.[2]) return null;
  return { done: m[1].toLowerCase() === "x", text: m[2].trim() };
}

function mergeChecklistLines(
  existing: string[],
  incoming: string[],
): string[] {
  const map = new Map<string, boolean>();
  for (const line of existing) {
    const p = parseChecklistLine(line);
    if (p) map.set(p.text, p.done);
  }
  for (const line of incoming) {
    const p = parseChecklistLine(line);
    if (p) map.set(p.text, p.done);
  }
  return [...map.entries()].map(
    ([text, done]) => `- [${done ? "x" : " "}] ${text}`,
  );
}

/** Agent update_plan：只合并进 RUN.md 任务清单 */
export async function mergeRunPlanUpdate(
  workspace: string,
  markdown: string,
): Promise<void> {
  const run = (await readRun(workspace)) ?? "";
  if (!run.trim()) {
    await initRunForTask(workspace, markdown.slice(0, 200));
  }
  const current = extractPlanSections(await readRun(workspace));
  const incoming = markdown
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^-\s*\[[ xX]\]/.test(l));

  if (incoming.length === 0) {
    return;
  }

  const merged = mergeChecklistLines(current.checklist, incoming);
  const sections = splitRunSections((await readRun(workspace)) ?? "");
  sections.checklist = merged;
  await writeRun(workspace, assembleRunDocument(sections));
}

interface RunDocumentSections {
  header: string;
  userTask: string;
  checklist: string[];
  footer: string;
}

function splitRunSections(content: string): RunDocumentSections {
  const { userTask, checklist } = extractPlanSections(content);
  return {
    header: `# 本轮任务\n\n> 仅当前钉钉任务；勿累积历史清单。\n`,
    userTask,
    checklist,
    footer: "",
  };
}

function assembleRunDocument(sections: RunDocumentSections): string {
  const lines = [
    sections.header.trimEnd(),
    "",
    "## 用户任务",
    "",
    sections.userTask || "（无）",
    "",
    "## 任务清单",
    "",
    ...(sections.checklist.length > 0
      ? sections.checklist
      : ["- [ ] （待 Agent 拆分）"]),
    "",
  ];
  return lines.join("\n");
}

/** @deprecated 不再追加 PLAN；保留别名以免遗漏调用 */
export async function appendPlanUpdate(
  workspace: string,
  markdown: string,
): Promise<void> {
  await mergeRunPlanUpdate(workspace, markdown);
}

export async function appendRunLog(
  workspace: string,
  line: string,
): Promise<void> {
  await ensureAgentDocs(workspace);
  const logPath = path.join(workspace, RUNLOG_REL);
  const entry = `- ${new Date().toISOString()} ${line}\n`;
  try {
    await fs.access(logPath);
    await fs.appendFile(logPath, entry, "utf8");
  } catch {
    await fs.writeFile(
      logPath,
      `# Agent 执行日志\n\n${entry}`,
      "utf8",
    );
  }
}

export async function readRunLog(workspace: string): Promise<string | null> {
  return readIfExists(path.join(workspace, RUNLOG_REL));
}

export function formatChecklistProgress(content: string | null): string | null {
  const { checklist } = extractPlanSections(content);
  if (checklist.length === 0) return null;
  let done = 0;
  let pending = 0;
  let nextPending: string | null = null;
  for (const line of checklist) {
    const p = parseChecklistLine(line);
    if (!p) continue;
    if (p.done) done++;
    else {
      pending++;
      if (!nextPending) nextPending = p.text;
    }
  }
  const lines = [
    `本轮清单进度：已完成 ${done} 项，待办 ${pending} 项`,
  ];
  if (nextPending) {
    lines.push(`建议从下一项开始：- [ ] ${nextPending}`);
  }
  return lines.join("\n");
}

/** 注入 Agent prompt：长期 PLAN 目标 + 本轮 RUN（不含 PLAN 历史进展） */
export async function buildSharedContextPrefix(
  workspace: string,
  maxCharsPerFile: number,
): Promise<string> {
  const [plan, run] = await Promise.all([
    readPlan(workspace),
    readRun(workspace),
  ]);

  const goal = extractPlanSections(plan).goal;
  if (!goal?.trim() && !run?.trim()) {
    return "";
  }

  const parts: string[] = [
    "【项目共享上下文】执行用户任务前，请先对齐以下文档（Cursor/Codex 共用）：",
    "",
  ];

  if (goal?.trim()) {
    parts.push(
      `--- ${PLAN_REL}（长期目标，勿在此重复堆清单）---`,
      truncateForPrompt(goal, Math.min(800, maxCharsPerFile)),
      "",
    );
  }

  if (run?.trim()) {
    const progress = formatChecklistProgress(run);
    parts.push(
      `--- ${RUN_REL}（本轮任务，update_plan 只更新此文件）---`,
      truncateForPrompt(run, maxCharsPerFile),
      "",
    );
    if (progress) {
      parts.push(progress, "");
    }
  }

  parts.push("---", "");
  return parts.join("\n");
}

export function formatDocPreview(
  relPath: string,
  content: string | null,
  maxChars: number,
): string {
  if (!content?.trim()) {
    return `（${relPath} 不存在或为空，将自动创建模板）`;
  }
  const body =
    content.length > maxChars
      ? `${content.slice(0, maxChars)}\n\n…（共 ${content.length} 字，完整内容见仓库）`
      : content;
  return `\`${relPath}\`：\n\n${body}`;
}
