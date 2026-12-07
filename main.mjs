import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createGateway } from "./server.mjs";
import { localSecret, Store } from "./store.mjs";

const host = process.env.GATEWAY_HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 4178);
const timeout = Number(process.env.GATEWAY_TIMEOUT_MS ?? 180_000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT 必须为 1–65535。");
if (!Number.isInteger(timeout) || timeout < 1000 || timeout > 600_000) {
  throw new Error("GATEWAY_TIMEOUT_MS 必须为 1000–600000。");
}

const directory = resolve(process.env.GATEWAY_DATA_DIR ?? fileURLToPath(new URL("./data", import.meta.url)));
const store = new Store(directory, process.env.GATEWAY_MASTER_KEY);
const tokenPath = join(directory, "admin.token");
const adminToken = process.env.GATEWAY_ADMIN_TOKEN ?? localSecret(tokenPath, () => `mga_${randomBytes(32).toString("base64url")}`);
if (!/^[!-~]{24,4096}$/.test(adminToken)) throw new Error("GATEWAY_ADMIN_TOKEN 必须为 24–4096 个可打印、无空格的 ASCII 字符。");

const server = createGateway({ store, adminToken, timeout, adminSessionOrigin: process.env.GATEWAY_ADMIN_SESSION_ORIGIN });
server.on("close", () => store.close());
server.listen(port, host, () => {
  console.log(`管理台 http://${host.includes(":") ? `[${host}]` : host}:${port}`);
  if (!process.env.GATEWAY_ADMIN_TOKEN) console.log(`管理员令牌文件 ${tokenPath}`);
});
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
