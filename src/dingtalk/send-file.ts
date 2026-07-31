import fs from "node:fs/promises";
import path from "node:path";
import type { AppConfig } from "../config.js";
import {
  assertWorkspaceAllowed,
  resolveWorkspacePath,
} from "../workspace/resolver.js";
import { sendFileViaDrive } from "./drive.js";
import {
  detectMediaKind,
  formatFileSize,
  sendMediaViaSessionWebhook,
  uploadDingTalkMedia,
  type DingTalkMediaKind,
} from "./media.js";

export interface SendFileConversationContext {
  /** 钉钉会话 openConversationId（机器人回调里的 conversationId） */
  openConversationId: string;
  /** 发送者 staffId（userid），用于换取 unionId 操作钉盘 */
  senderStaffId?: string;
}

export interface SendWorkspaceFileResult {
  sent: boolean;
  absPath: string;
  filename: string;
  kind: DingTalkMediaKind;
  sizeBytes: number;
  /** drive=钉盘群文件（可预览）；webhook=机器人附件（部分格式仅可下载） */
  via?: "drive" | "webhook";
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

/**
 * 发送工作区内的文件到钉钉会话。
 * 优先走钉盘群文件（与手动上传同链路，支持在线预览）；
 * 失败或缺少会话上下文时回退为机器人附件（sessionWebhook file 消息）。
 */
export async function sendWorkspaceFile(
  config: AppConfig,
  sessionWebhook: string,
  workspace: string,
  inputPath: string,
  conversation?: SendFileConversationContext,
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

  // 优先钉盘群文件：与手动上传同链路，钉钉内可在线预览
  if (
    config.DINGTALK_SEND_VIA_DRIVE &&
    conversation?.senderStaffId &&
    conversation.openConversationId
  ) {
    try {
      await sendFileViaDrive(
        config,
        absPath,
        conversation.openConversationId,
        conversation.senderStaffId,
      );
      return { sent: true, absPath, filename, kind, sizeBytes, via: "drive" };
    } catch (err) {
      console.error(
        "[dingtalk] 钉盘发送文件失败，回退为机器人附件",
        err instanceof Error ? err.message : err,
      );
    }
  }

  const mediaId = await uploadDingTalkMedia(config, absPath, kind);
  await sendMediaViaSessionWebhook(sessionWebhook, kind, mediaId, absPath);

  return { sent: true, absPath, filename, kind, sizeBytes, via: "webhook" };
}

export function describeSendFileResult(result: SendWorkspaceFileResult): string {
  if (result.sent) {
    const kindLabel =
      result.kind === "video"
        ? "视频"
        : result.kind === "image"
          ? "图片"
          : "文件";
    const viaNote = result.via === "drive" ? "（群文件，可在线预览）" : "";
    return `📎 已发送${kindLabel}：${result.filename}（${formatFileSize(result.sizeBytes)}）${viaNote}`;
  }
  return `未能发送文件：${result.skippedReason ?? "未知原因"}\n路径：\`${result.filename}\`（${formatFileSize(result.sizeBytes)}）`;
}
