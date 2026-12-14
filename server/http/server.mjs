import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { createAdminSessions } from "../auth/admin-sessions.mjs";
import { HttpError } from "../core.mjs";
import { digest } from "../crypto.mjs";
import { createLogger } from "../logger.mjs";
import { createUpstreamHealth } from "../proxy/health.mjs";
import { createQuotaGuard } from "../proxy/quota.mjs";
import { handleAdmin, handleAdminSession } from "./admin.mjs";
import { json, readBearer, securityHeaders } from "./response.mjs";
import { loadFrontend } from "./static.mjs";
import { handleV1 } from "./v1.mjs";

export function createGateway({
  store,
  adminToken,
  timeout = 180_000,
  adminSessionOrigin,
  now = Date.now,
  logger = createLogger(),
  proxyHooks = [],
  fallbackCooldownMs = 30_000,
  fallbackFailureThreshold = 2,
  distDir,
}) {
  const sessions = createAdminSessions(adminSessionOrigin, now);
  const adminDigest = digest(adminToken);
  const files = loadFrontend(distDir);
  const hooks = [createQuotaGuard({ store, now }), ...proxyHooks];
  const createHealth = () => createUpstreamHealth({
    now,
    cooldownMs: fallbackCooldownMs,
    failureThreshold: fallbackFailureThreshold,
  });
  const health = createHealth();
  const debugHealth = createHealth();

  return createServer({ requestTimeout: 30_000 }, async (request, response) => {
    const requestId = typeof request.headers["x-request-id"] === "string" && /^[\w.-]{1,64}$/.test(request.headers["x-request-id"])
      ? request.headers["x-request-id"]
      : randomUUID();
    response.setHeader("X-Request-Id", requestId);
    for (const [name, value] of Object.entries(securityHeaders)) response.setHeader(name, value);

    const url = new URL(request.url, "http://gateway.local");
    const { pathname } = url;
    const { method } = request;

    try {
      if (method === "GET" && pathname === "/healthz") {
        return json(response, 200, { status: "ok" });
      }
      if (method === "GET" && files.has(pathname)) {
        const file = files.get(pathname);
        response.writeHead(200, { "Content-Type": file.type });
        return response.end(file.body);
      }
      if (method === "GET" && pathname === "/") {
        throw new HttpError(
          503,
          "管理台前端尚未构建。请运行 npm run build 后重启网关，或使用 npm run dev 开发前端。",
          "frontend_not_built",
        );
      }
      if (pathname.startsWith("/admin/")) {
        const authorized = timingSafeEqual(adminDigest, digest(readBearer(request)));
        if (pathname === "/admin/session") {
          return handleAdminSession(request, response, { sessions, authorized, store });
        }
        if (!authorized && !sessions?.authenticated(request)) {
          throw new HttpError(401, "管理员令牌无效。", "invalid_admin_token");
        }
        return await handleAdmin(request, response, url, {
          store,
          timeout,
          logger,
          hooks,
          health,
          debugHealth,
          now,
          requestId,
        });
      }
      if (pathname.startsWith("/v1/")) {
        return await handleV1(request, response, pathname, {
          store,
          timeout,
          logger,
          hooks,
          health,
          now,
          requestId,
        });
      }
      throw new HttpError(404, "接口不存在。", "not_found");
    } catch (error) {
      if (response.destroyed) return;
      const known = error instanceof HttpError;
      if (!known) {
        logger.error("request_failed", error, { requestId, method, pathname });
      }
      if (response.headersSent) return response.destroy();
      if (known && error.headers) {
        for (const [name, value] of Object.entries(error.headers)) {
          response.setHeader(name, value);
        }
      }
      if (error.status === 401) response.setHeader("WWW-Authenticate", "Bearer");
      json(response, known ? error.status : 500, {
        error: {
          message: known ? error.message : "网关内部错误。",
          type: known && error.status < 500 ? "invalid_request_error" : "server_error",
          code: known ? error.code : "internal_error",
        },
      });
    }
  });
}
