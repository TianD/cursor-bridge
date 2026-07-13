import fs from "node:fs";
import path from "node:path";
import { config as dotenvConfig } from "dotenv";

export interface BootstrapEnvResult {
  projectRoot: string;
  instanceFile?: string;
  loadedFiles: string[];
}

function parseEnvFileArg(argv: string[], projectRoot: string): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--env-file" || arg === "-e") {
      const next = argv[i + 1];
      if (!next) {
        throw new Error("缺少 --env-file 路径，例如：npm run dev -- --env-file .env.local");
      }
      return path.resolve(projectRoot, next);
    }
    if (arg.startsWith("--env-file=")) {
      return path.resolve(projectRoot, arg.slice("--env-file=".length));
    }
  }

  const fromEnv = process.env.BRIDGE_ENV_FILE?.trim();
  if (fromEnv) {
    return path.resolve(projectRoot, fromEnv);
  }

  return undefined;
}

/**
 * 分层加载环境变量（须在 loadConfig 之前调用）：
 * 1. 项目根 `.env` — 默认配置
 * 2. `--env-file` / `BRIDGE_ENV_FILE` — 可选覆盖（如 `.env.local`）
 *
 * 后加载的覆盖先加载的同名键。
 */
export function bootstrapEnv(projectRoot: string): BootstrapEnvResult {
  const loadedFiles: string[] = [];
  const sharedPath = path.join(projectRoot, ".env");

  if (fs.existsSync(sharedPath)) {
    dotenvConfig({ path: sharedPath });
    loadedFiles.push(".env");
  }

  const instancePath = parseEnvFileArg(process.argv.slice(2), projectRoot);
  if (instancePath) {
    if (fs.existsSync(instancePath)) {
      dotenvConfig({ path: instancePath, override: true });
      loadedFiles.push(path.relative(projectRoot, instancePath) || instancePath);
    } else {
      console.warn(`[env] 实例配置文件不存在，已忽略: ${instancePath}`);
    }
  }

  return {
    projectRoot,
    instanceFile: instancePath,
    loadedFiles,
  };
}
