import { spawn } from "node:child_process";
import path from "node:path";

export interface GitSnapshot {
  sha: string;
  branch: string;
  createdAt: number;
  /** 工作区是否有未提交改动（决定是否值得提示 revert） */
  hadUncommittedChanges: boolean;
}

export interface SnapshotResult {
  snapshot: GitSnapshot | null;
  /** 非 git 仓库 / git 不可用 / 无改动 */
  skippedReason?: string;
}

function runGit(workspace: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn("git", args, {
      cwd: workspace,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    proc.stdout.on("data", (c) => (out += c.toString()));
    proc.stderr.on("data", (c) => (err += c.toString()));
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve(out.trim());
      else reject(new Error(err.trim() || `git ${args.join(" ")} exit ${code}`));
    });
  });
}

/**
 * 任务开始前创建快照。
 *
 * 用 `git stash create`：不会真的移动工作区，只在 git 对象库留下一个
 * 悬空 commit；失败时可通过 `git stash apply <sha>` 或 `git reset --hard <sha>`
 * 回滚到任务开始前的状态。
 */
export async function createTaskSnapshot(
  workspace: string,
): Promise<SnapshotResult> {
  try {
    // 确认是 git 仓库
    const toplevel = await runGit(workspace, [
      "rev-parse",
      "--show-toplevel",
    ]);
    if (!toplevel) {
      return { snapshot: null, skippedReason: "非 git 仓库" };
    }

    const status = await runGit(workspace, ["status", "--porcelain"]);
    if (!status.trim()) {
      // 无未提交改动：用当前 HEAD 作为快照点
      const head = await runGit(workspace, ["rev-parse", "HEAD"]);
      const branch = await runGit(workspace, [
        "rev-parse",
        "--abbrev-ref",
        "HEAD",
      ]);
      return {
        snapshot: {
          sha: head,
          branch: branch || "HEAD",
          createdAt: Date.now(),
          hadUncommittedChanges: false,
        },
      };
    }

    const sha = await runGit(workspace, ["stash", "create"]);
    if (!sha) {
      // stash create 偶尔会返回空（无改动可 stash），降级用 HEAD
      const head = await runGit(workspace, ["rev-parse", "HEAD"]);
      const branch = await runGit(workspace, [
        "rev-parse",
        "--abbrev-ref",
        "HEAD",
      ]);
      return {
        snapshot: {
          sha: head,
          branch: branch || "HEAD",
          createdAt: Date.now(),
          hadUncommittedChanges: false,
        },
      };
    }
    const branch = await runGit(workspace, [
      "rev-parse",
      "--abbrev-ref",
      "HEAD",
    ]);
    return {
      snapshot: {
        sha,
        branch: branch || "HEAD",
        createdAt: Date.now(),
        hadUncommittedChanges: true,
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      snapshot: null,
      skippedReason: `git 不可用：${message}`,
    };
  }
}

export interface RevertAdvice {
  /** 给钉钉用户的回滚提示（markdown） */
  message: string;
  /** 是否真的值得提示（无改动时为 false） */
  actionable: boolean;
}

export function buildRevertAdvice(
  snapshot: GitSnapshot,
  workspace: string,
  options: { failed?: boolean; cancelled?: boolean } = {},
): RevertAdvice {
  const wsName = path.basename(workspace);
  const verb = options.cancelled
    ? "已取消"
    : options.failed
      ? "失败"
      : "异常结束";
  if (!snapshot.hadUncommittedChanges) {
    return {
      actionable: false,
      message: `本次任务${verb}。任务开始前工作区无未提交改动，快照点为 HEAD \`${snapshot.sha.slice(0, 8)}\`，无需回滚。`,
    };
  }
  return {
    actionable: true,
    message:
      `⚠️ 本次任务${verb}。如需回滚到任务开始前状态，请在 \`${wsName}\` 工作区执行：\n\n` +
      "```bash\n" +
      `# 方案 A：保留当前改动，仅对照快照\n` +
      `git stash apply ${snapshot.sha}\n\n` +
      `# 方案 B：丢弃本次所有改动，完全回到任务前\n` +
      `git checkout -- . && git clean -fd && git stash apply ${snapshot.sha}\n` +
      "```\n" +
      `\n快照 SHA：\`${snapshot.sha}\`（分支 \`${snapshot.branch}\`，创建于 ${new Date(snapshot.createdAt).toLocaleString()}）`,
  };
}
