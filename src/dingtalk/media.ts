import fs from "node:fs/promises";
import path from "node:path";
import type { AppConfig } from "../config.js";
import { replyViaSessionWebhook } from "./reply.js";
import { getDingTalkAccessToken } from "./token.js";

export type DingTalkMediaKind = "file" | "image" | "video";

const IMAGE_EXT = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".bmp",
  ".webp",
]);
const VIDEO_EXT = new Set([
  ".mp4",
  ".mov",
  ".avi",
  ".mkv",
  ".webm",
  ".m4v",
]);

export function detectMediaKind(filename: string): DingTalkMediaKind {
  const ext = path.extname(filename).toLowerCase();
  if (IMAGE_EXT.has(ext)) return "image";
  if (VIDEO_EXT.has(ext)) return "video";
  return "file";
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export async function uploadDingTalkMedia(
  config: AppConfig,
  filePath: string,
  kind: DingTalkMediaKind,
): Promise<string> {
  const accessToken = await getDingTalkAccessToken(config);
  const buffer = await fs.readFile(filePath);
  const filename = path.basename(filePath);
  const blob = new Blob([buffer]);
  const form = new FormData();
  form.append("media", blob, filename);

  const url = new URL("https://oapi.dingtalk.com/media/upload");
  url.searchParams.set("access_token", accessToken);
  url.searchParams.set("type", kind);

  const res = await fetch(url, { method: "POST", body: form });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`钉钉媒体上传失败 HTTP ${res.status}: ${body}`);
  }

  const json = (await res.json()) as {
    errcode?: number;
    errmsg?: string;
    media_id?: string;
  };

  if (json.errcode !== 0 || !json.media_id) {
    throw new Error(
      `钉钉媒体上传失败 errcode=${json.errcode} ${json.errmsg ?? ""}`,
    );
  }

  return json.media_id;
}

export function parseFileMeta(filePath: string): {
  fileName: string;
  fileType: string;
} {
  const fileName = path.basename(filePath);
  const fileType = path.extname(fileName).slice(1).toLowerCase() || "bin";
  return { fileName, fileType };
}

export async function sendMediaViaSessionWebhook(
  sessionWebhook: string,
  kind: DingTalkMediaKind,
  mediaId: string,
  filePath: string,
): Promise<void> {
  const { fileName, fileType } = parseFileMeta(filePath);

  // sessionWebhook 发文件需 mediaId + fileType + fileName（非官方文档的 media_id）
  // 图片/视频也统一走 file，避免 video 缺 picMediaId、image 缺 picURL 等问题
  if (kind === "image") {
    try {
      await replyViaSessionWebhook(sessionWebhook, {
        msgtype: "markdown",
        markdown: {
          title: fileName.slice(0, 64),
          text: `![${fileName}](${mediaId})`,
        },
      });
      return;
    } catch {
      // markdown 失败则降级为 file
    }
  }

  await replyViaSessionWebhook(sessionWebhook, {
    msgtype: "file",
    file: { mediaId, fileType, fileName },
  });
}
