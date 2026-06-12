import type { AppConfig } from "../config.js";

interface TokenCache {
  token: string;
  expiresAt: number;
}

let cache: TokenCache | undefined;

/** 获取企业内部应用 access_token（带内存缓存） */
export async function getDingTalkAccessToken(
  config: AppConfig,
): Promise<string> {
  const now = Date.now();
  if (cache && cache.expiresAt > now + 60_000) {
    return cache.token;
  }

  const url = new URL("https://oapi.dingtalk.com/gettoken");
  url.searchParams.set("appkey", config.DINGTALK_CLIENT_ID);
  url.searchParams.set("appsecret", config.DINGTALK_CLIENT_SECRET);

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`获取钉钉 access_token 失败 HTTP ${res.status}`);
  }

  const json = (await res.json()) as {
    errcode?: number;
    errmsg?: string;
    access_token?: string;
    expires_in?: number;
  };

  if (json.errcode !== 0 || !json.access_token) {
    throw new Error(
      `获取钉钉 access_token 失败 errcode=${json.errcode} ${json.errmsg ?? ""}`,
    );
  }

  const ttlSec = json.expires_in ?? 7200;
  cache = {
    token: json.access_token,
    expiresAt: now + ttlSec * 1000,
  };

  return json.access_token;
}

/** 测试用：清空 token 缓存 */
export function clearDingTalkTokenCache(): void {
  cache = undefined;
}
