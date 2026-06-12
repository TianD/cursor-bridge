import fs from "node:fs/promises";
import path from "node:path";
import type { AppConfig } from "../config.js";
import {
  assertWorkspaceAllowed,
  resolveWorkspacePath,
} from "../workspace/resolver.js";
import {
  detectMediaKind,
  formatFileSize,
  sendMediaViaSessionWebhook,
  uploadDingTalkMedia,
  type DingTalkMediaKind,
} from "./media.js";

export interface SendWorkspaceFileResult {
  sent: boolean;
  absPath: string;
  filename: string;
  kind: DingTalkMediaKind;
  sizeBytes: number;
  skippedReason?: string;
}

async function validateReadableFile(absPath: string): Promise<number> {
  let stat;
  try {
    stat = await fs.stat(absPath);
  } catch {
    throw new Error(`文件不存在：${absPath}`);
  }
  if (!stat.isFile()) {
    throw new Error(`不是文件：${absPath}`);
  }
  return stat.size;
}

export function resolveWorkspaceFilePath(
  inputPath: string,
  workspace: string,
  allowedRoots: string[] | null,
): string {
  const resolved = resolveWorkspacePath(inputPath, workspace);
  assertWorkspaceAllowed(resolved, allowedRoots);
  return resolved;
}

/** 上传并通过 sessionWebhook 发送工作区内的文件 */
export async function sendWorkspaceFile(
  config: AppConfig,
  sessionWebhook: string,
  workspace: string,
  inputPath: string,
): Promise<SendWorkspaceFileResult> {
  if (!config.DINGTALK_SEND_FILES) {
    const absPath = resolveWorkspaceFilePath(
      inputPath,
      workspace,
      config.allowedWorkspaceRoots,
    );
    return {
      sent: false,
      absPath,
      filename: path.basename(absPath),
      kind: detectMediaKind(absPath),
      sizeBytes: 0,
      skippedReason: "已关闭文件发送（DINGTALK_SEND_FILES=false）",
    };
  }

  const absPath = resolveWorkspaceFilePath(
    inputPath,
    workspace,
    config.allowedWorkspaceRoots,
  );
  const sizeBytes = await validateReadableFile(absPath);
  const filename = path.basename(absPath);
  const kind = detectMediaKind(filename);

  if (sizeBytes > config.DINGTALK_FILE_MAX_BYTES) {
    return {
      sent: false,
      absPath,
      filename,
      kind,
      sizeBytes,
      skippedReason: `文件 ${formatFileSize(sizeBytes)} 超过钉钉单文件上限 ${formatFileSize(config.DINGTALK_FILE_MAX_BYTES)}`,
    };
  }

  const mediaId = await uploadDingTalkMedia(config, absPath, kind);
  await sendMediaViaSessionWebhook(sessionWebhook, kind, mediaId, absPath);

  return { sent: true, absPath, filename, kind, sizeBytes };
}

export function describeSendFileResult(result: SendWorkspaceFileResult): string {
  if (result.sent) {
    const kindLabel =
      result.kind === "video"
        ? "视频"
        : result.kind === "image"
          ? "图片"
          : "文件";
    return `📎 已发送${kindLabel}：${result.filename}（${formatFileSize(result.sizeBytes)}）`;
  }
  return `未能发送文件：${result.skippedReason ?? "未知原因"}\n路径：\`${result.filename}\`（${formatFileSize(result.sizeBytes)}）`;
}
