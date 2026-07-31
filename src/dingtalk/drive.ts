import fs from "node:fs/promises";
import path from "node:path";
import type { AppConfig } from "../config.js";
import { getDingTalkAccessToken } from "./token.js";

/**
 * 钉盘（存储 1.0 convFile + storage）发送文件到会话。
 * 与用户手动上传群文件同链路，支持钉钉在线预览。
 *
 * 所需应用权限（开发者后台开通）：
 * - 通讯录个人信息读权限（userid → unionid）
 * - 群文件空间读权限（ConvFile.Space.Read）
 * - 群文件发送权限（ConvFile.File.Send）
 * - 企业存储文件上传信息读权限（Storage.UploadInfo.Read）
 * - 企业存储文件写权限（Storage.File.Write）
 */

const API_BASE = "https://api.dingtalk.com";

const unionIdCache = new Map<string, string>();

async function dingTalkApi<T>(
  config: AppConfig,
  method: "POST" | "GET",
  pathWithQuery: string,
  body?: unknown,
): Promise<T> {
  const accessToken = await getDingTalkAccessToken(config);
  const res = await fetch(`${API_BASE}${pathWithQuery}`, {
    method,
    headers: {
      "x-acs-dingtalk-access-token": accessToken,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text().catch(() => "");
  if (!res.ok) {
    throw new Error(`钉钉 API ${pathWithQuery} HTTP ${res.status}: ${text}`);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

/** userid（senderStaffId）→ unionId，带内存缓存 */
export async function getUnionIdByStaffId(
  config: AppConfig,
  staffId: string,
): Promise<string> {
  const cached = unionIdCache.get(staffId);
  if (cached) return cached;

  const accessToken = await getDingTalkAccessToken(config);
  const url = new URL("https://oapi.dingtalk.com/topapi/v2/user/get");
  url.searchParams.set("access_token", accessToken);
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userid: staffId }),
  });
  const json = (await res.json().catch(() => ({}))) as {
    errcode?: number;
    errmsg?: string;
    result?: { unionid?: string };
  };
  if (json.errcode !== 0 || !json.result?.unionid) {
    throw new Error(
      `获取 unionId 失败 errcode=${json.errcode} ${json.errmsg ?? ""}`,
    );
  }
  unionIdCache.set(staffId, json.result.unionid);
  return json.result.unionid;
}

/** 获取会话（群）的钉盘存储空间 ID */
async function getConversationSpaceId(
  config: AppConfig,
  unionId: string,
  openConversationId: string,
): Promise<string> {
  const json = await dingTalkApi<{ space?: { spaceId?: string } }>(
    config,
    "POST",
    `/v1.0/convFile/conversations/spaces/query?unionId=${encodeURIComponent(unionId)}`,
    { openConversationId },
  );
  if (!json.space?.spaceId) {
    throw new Error("获取会话存储空间失败：返回缺少 spaceId");
  }
  return json.space.spaceId;
}

/** 上传文件到指定钉盘空间根目录，返回 dentryId */
async function uploadFileToSpace(
  config: AppConfig,
  unionId: string,
  spaceId: string,
  absPath: string,
): Promise<string> {
  const buffer = await fs.readFile(absPath);
  const fileName = path.basename(absPath);

  const uploadInfo = await dingTalkApi<{
    uploadKey?: string;
    headerSignatureInfo?: {
      resourceUrls?: string[];
      headers?: Record<string, string>;
    };
  }>(
    config,
    "POST",
    `/v1.0/storage/spaces/${encodeURIComponent(spaceId)}/files/uploadInfos/query?unionId=${encodeURIComponent(unionId)}`,
    {
      protocol: "HEADER_SIGNATURE",
      multipart: false,
      option: { preCheckParam: { size: buffer.byteLength, name: fileName } },
    },
  );

  const resourceUrl = uploadInfo.headerSignatureInfo?.resourceUrls?.[0];
  const uploadKey = uploadInfo.uploadKey;
  if (!resourceUrl || !uploadKey) {
    throw new Error("获取钉盘上传信息失败：缺少 resourceUrls/uploadKey");
  }

  const putRes = await fetch(resourceUrl, {
    method: "PUT",
    headers: uploadInfo.headerSignatureInfo?.headers ?? {},
    body: buffer,
  });
  if (!putRes.ok) {
    const body = await putRes.text().catch(() => "");
    throw new Error(`钉盘 OSS 上传失败 HTTP ${putRes.status}: ${body}`);
  }

  const commit = await dingTalkApi<{ dentry?: { id?: string } }>(
    config,
    "POST",
    `/v1.0/storage/spaces/${encodeURIComponent(spaceId)}/files/commit?unionId=${encodeURIComponent(unionId)}`,
    {
      uploadKey,
      name: fileName,
      parentId: "0",
      option: { size: buffer.byteLength, conflictStrategy: "AUTO_RENAME" },
    },
  );
  if (!commit.dentry?.id) {
    throw new Error("钉盘提交文件失败：返回缺少 dentry.id");
  }
  return commit.dentry.id;
}

/** 把钉盘文件发送到会话（等同手动发群文件，可预览） */
async function sendSpaceFileToConversation(
  config: AppConfig,
  unionId: string,
  spaceId: string,
  dentryId: string,
  openConversationId: string,
): Promise<void> {
  await dingTalkApi(
    config,
    "POST",
    `/v1.0/convFile/conversations/files/send?unionId=${encodeURIComponent(unionId)}`,
    { spaceId, dentryId, openConversationId },
  );
}

/**
 * 完整流程：上传本地文件到会话钉盘空间并发送到该会话。
 * 任一步失败会抛错，调用方可回退到 media 附件方式。
 */
export async function sendFileViaDrive(
  config: AppConfig,
  absPath: string,
  openConversationId: string,
  senderStaffId: string,
): Promise<void> {
  const unionId = await getUnionIdByStaffId(config, senderStaffId);
  const spaceId = await getConversationSpaceId(
    config,
    unionId,
    openConversationId,
  );
  const dentryId = await uploadFileToSpace(config, unionId, spaceId, absPath);
  await sendSpaceFileToConversation(
    config,
    unionId,
    spaceId,
    dentryId,
    openConversationId,
  );
}
