import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { localSecret } from "./crypto.mjs";

export function loadConfig(env = process.env, rootUrl = new URL("../", import.meta.url)) {
  const host = env.GATEWAY_HOST ?? "127.0.0.1";
  const port = Number(env.PORT ?? 4178);
  const timeout = Number(env.GATEWAY_TIMEOUT_MS ?? 180_000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT 必须为 1–65535。");
  }
  if (!Number.isInteger(timeout) || timeout < 1000 || timeout > 600_000) {
    throw new Error("GATEWAY_TIMEOUT_MS 必须为 1000–600000。");
  }

  const dataDir = resolve(env.GATEWAY_DATA_DIR ?? fileURLToPath(new URL("./data", rootUrl)));
  const tokenPath = join(dataDir, "admin.token");
  const hasEnvAdminToken = Boolean(env.GATEWAY_ADMIN_TOKEN);

  return {
    host,
    port,
    timeout,
    dataDir,
    tokenPath,
    hasEnvAdminToken,
    masterKey: env.GATEWAY_MASTER_KEY,
    adminSessionOrigin: env.GATEWAY_ADMIN_SESSION_ORIGIN,
    resolveAdminToken() {
      const token = env.GATEWAY_ADMIN_TOKEN ?? localSecret(tokenPath, () => `mga_${randomBytes(32).toString("base64url")}`);
      if (!/^[!-~]{24,4096}$/.test(token)) {
        throw new Error("GATEWAY_ADMIN_TOKEN 必须为 24–4096 个可打印、无空格的 ASCII 字符。");
      }
      return token;
    },
  };
}
