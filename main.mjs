import { loadConfig } from "./server/config.mjs";
import { createGateway } from "./server/http/server.mjs";
import { createLogger } from "./server/logger.mjs";
import { Store } from "./server/store/index.mjs";

const config = loadConfig();
const logger = createLogger();
const store = new Store(config.dataDir, config.masterKey);
const adminToken = config.resolveAdminToken();

const server = createGateway({
  store,
  adminToken,
  timeout: config.timeout,
  adminSessionOrigin: config.adminSessionOrigin,
  logger,
});

server.on("close", () => store.close());
server.listen(config.port, config.host, () => {
  const hostDisplay = config.host.includes(":") ? `[${config.host}]` : config.host;
  console.log(`管理台 http://${hostDisplay}:${config.port}`);
  if (!config.hasEnvAdminToken) console.log(`管理员令牌文件 ${config.tokenPath}`);
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("gateway_stopping", { signal });
  server.close();
  server.closeIdleConnections?.();
  const forceTimer = setTimeout(() => {
    server.closeAllConnections?.();
  }, 5_000);
  forceTimer.unref();
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => shutdown(signal));
}
