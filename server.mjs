import { timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname } from "node:path";
import { APIS, HttpError, requiredText } from "./core.mjs";
import { createAdminSessions } from "./admin-sessions.mjs";
import { digest } from "./store.mjs";

function loadFrontend() {
  const dist = new URL("./dist/", import.meta.url);
  let index;
  try {
    index = readFileSync(new URL("index.html", dist));
  } catch (error) {
    if (error.code === "ENOENT") return new Map();
    throw error;
  }

  const files = new Map([["/", { body: index, type: "text/html; charset=utf-8" }]]);
  const assets = new URL("assets/", dist);
  const types = new Map([
    [".js", "text/javascript; charset=utf-8"],
    [".css", "text/css; charset=utf-8"],
    [".png", "image/png"],
  ]);
  for (const asset of readdirSync(assets, { withFileTypes: true })) {
    const type = types.get(extname(asset.name));
    if (!asset.isFile() || !type) continue;
    const name = encodeURIComponent(asset.name);
    files.set(`/assets/${name}`, { body: readFileSync(new URL(name, assets)), type });
  }
  return files;
}

const securityHeaders = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

function json(response, status, body) {
  const payload = JSON.stringify(body);
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(payload) });
  response.end(payload);
}

async function readJson(request, limit = 8 * 1024 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      request.resume();
      throw new HttpError(413, "请求内容过大。", "body_too_large");
    }
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw new HttpError(400, "请求体必须为 JSON 对象。", "invalid_json");
  }
}

function readBearer(request) {
  return /^Bearer (\S+)$/i.exec(request.headers.authorization ?? "")?.[1] ?? "";
}

function fetchProvider(provider, path, signal, data) {
  const headers = { Accept: data?.stream ? "text/event-stream" : "application/json" };
  if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey}`;
  if (data) headers["Content-Type"] = "application/json";
  return fetch(`${provider.baseUrl}/${path}`, {
    method: data ? "POST" : "GET",
    headers,
    body: data && JSON.stringify(data),
    redirect: "error",
    signal,
  });
}

async function checkUpstream(upstream) {
  if (upstream.ok) return;
  await upstream.body?.cancel();
  const status = upstream.status;
  if (status === 401 || status === 403) {
    throw new HttpError(502, "上游鉴权失败或无权访问该模型。请检查供应商 API Key 和模型权限。", "upstream_auth_failed");
  }
  if (status === 404) throw new HttpError(502, "上游接口或模型不存在。请检查 Base URL、接口类型和真实模型 ID。", "upstream_not_found");
  if (status === 429) throw new HttpError(429, "上游限流或额度不足。", "upstream_rate_limit");
  if ([400, 413, 422].includes(status)) {
    throw new HttpError(status, "上游拒绝了请求。请检查参数和目标模型的能力。", "upstream_invalid_request");
  }
  throw new HttpError(502, `上游请求失败（HTTP ${status}）。`, "upstream_error");
}

async function readUpstreamJson(upstream) {
  const chunks = [];
  let size = 0;
  if (upstream.body) {
    for await (const chunk of upstream.body) {
      size += chunk.byteLength;
      if (size > 32 * 1024 * 1024) throw new HttpError(502, "上游响应过大。", "invalid_upstream_response");
      chunks.push(chunk);
    }
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!data || typeof data !== "object" || data.error) throw new Error();
    return data;
  } catch {
    throw new HttpError(502, "上游返回了无效的 JSON 响应。", "invalid_upstream_response");
  }
}

function totalTokens(data) {
  const count = data?.usage?.total_tokens ?? data?.response?.usage?.total_tokens;
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

async function streamUpstream(upstream, response, signal, call) {
  if (!upstream.body || !upstream.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream")) {
    await upstream.body?.cancel();
    throw new HttpError(502, "上游未返回 SSE，请检查目标接口的流式支持。", "invalid_upstream_response");
  }
  response.writeHead(upstream.status, { "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no" });
  response.flushHeaders();
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of upstream.body) {
    // Forward the original SSE bytes. Inspect only small events for usage and error status.
    const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
    pending = lines.pop();
    if (pending.length > 256 * 1024) pending = "";
    for (const line of lines) {
      if (!line.startsWith("data:") || line.length > 256 * 1024) continue;
      try {
        const event = JSON.parse(line.slice(5));
        call.tokens = totalTokens(event) ?? call.tokens;
        if (event?.error || ["error", "response.failed"].includes(event?.type)) call.status = 502;
      } catch {
        // SSE terminators and non-JSON events contain no usage.
      }
    }
    if (!response.write(chunk)) await once(response, "drain", { signal });
  }
  response.end();
}

function upstreamFailure(error, signal) {
  if (error instanceof HttpError) return error;
  if (signal.reason?.name === "TimeoutError") return new HttpError(504, "上游请求超时。", "upstream_timeout");
  return new HttpError(502, "无法连接上游供应商。请检查 Base URL 和网络。", "upstream_unreachable");
}

async function listProviderModels(provider, timeout) {
  const signal = AbortSignal.timeout(Math.min(timeout, 15_000));
  try {
    const upstream = await fetchProvider(provider, "models", signal);
    await checkUpstream(upstream);
    const result = await readUpstreamJson(upstream);
    if (!Array.isArray(result.data)) throw new HttpError(502, "上游未返回兼容的模型列表。", "invalid_upstream_response");
    const models = result.data.map((model) => model?.id).filter((id) => typeof id === "string");
    return { models: models.slice(0, 100), total: models.length };
  } catch (error) {
    throw upstreamFailure(error, signal);
  }
}

async function proxyModel(store, response, input, api, { project, timeout, debug = false }) {
  const alias = requiredText(input.model, "模型别名", 64);
  if (input.stream !== undefined && typeof input.stream !== "boolean") {
    throw new HttpError(400, "stream 必须为布尔值。");
  }
  if (api === "embeddings" && input.stream) throw new HttpError(400, "Embeddings 不支持流式响应。");
  const route = store.resolveRoute(alias, project);
  if (api !== route.api) {
    throw new HttpError(400, `此别名使用 ${APIS[route.api]} 接口，请请求 /v1/${route.api}。`, "model_endpoint_mismatch");
  }
  const call = {
    time: Date.now(), project: debug && project ? `${project.name} · 调试` : project?.name ?? "管理台调试", alias,
    provider: route.provider.name, api, status: 200, tokens: null,
  };
  const disconnect = new AbortController();
  const onClose = () => disconnect.abort();
  response.once("close", onClose);
  const signal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(timeout)]);
  try {
    const upstream = await fetchProvider(route.provider, api, signal, { ...input, model: route.upstreamModel });
    await checkUpstream(upstream);
    if (input.stream) {
      await streamUpstream(upstream, response, signal, call);
    } else {
      const data = await readUpstreamJson(upstream);
      call.tokens = totalTokens(data);
      if (api === "responses" && data.status === "failed") call.status = 502;
      json(response, upstream.status, data);
    }
  } catch (error) {
    if (disconnect.signal.aborted) {
      call.status = 499;
      return;
    }
    const failure = upstreamFailure(error, signal);
    call.status = failure.status;
    throw failure;
  } finally {
    response.off("close", onClose);
    try {
      store.recordCall({ ...call, duration: Date.now() - call.time });
    } catch {
      console.error("无法写入调用记录。");
    }
  }
}

function handlePlayground(input, response, store, timeout) {
  let payload = input.payload;
  if (payload === undefined) {
    const content = requiredText(input.prompt, "调试消息", 6000);
    payload = { messages: [{ role: "user", content }] };
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new HttpError(400, "调试请求体必须是 JSON 对象。");
  }
  const api = input.api ?? "chat/completions";
  if (typeof api !== "string" || !Object.hasOwn(APIS, api)) {
    throw new HttpError(400, "不支持的调试接口。");
  }
  let project = null;
  if (input.projectId !== undefined) {
    project = store.getActiveProject(requiredText(input.projectId, "项目 ID", 80));
    if (!project) throw new HttpError(404, "项目不存在或已停用。", "project_not_found");
  }
  return proxyModel(store, response, { ...payload, model: input.model }, api, { project, timeout, debug: true });
}

async function handleAdmin(request, response, pathname, store, timeout) {
  const method = request.method;
  if (method === "GET" && pathname === "/admin/state") return json(response, 200, store.state());
  if (method === "POST" && pathname === "/admin/playground") {
    return handlePlayground(await readJson(request, 32 * 1024), response, store, timeout);
  }
  const match = /^\/admin\/(providers|routes|projects)(?:\/([\w.-]+))?(?:\/(models|rotate))?$/.exec(pathname);
  if (!match) throw new HttpError(404, "接口不存在。", "not_found");
  const [, resource, id, action] = match;
  if (resource === "providers" && id && action === "models" && method === "GET") {
    return json(response, 200, await listProviderModels(store.getProvider(id), timeout));
  }
  if (resource === "projects" && id && action === "rotate" && method === "POST") {
    return json(response, 200, store.rotateProjectKey(id));
  }
  if (!action && ((!id && method === "POST") || (id && method === "PATCH"))) {
    const input = await readJson(request, 64 * 1024);
    let result;
    if (resource === "providers") result = store.saveProvider(input, id, Boolean(id));
    if (resource === "routes") result = store.saveRoute(input, id);
    if (resource === "projects") result = store.saveProject(input, id, Boolean(id));
    return json(response, id ? 200 : 201, result);
  }
  if (!action && id && method === "DELETE") {
    if (resource === "providers") store.deleteProvider(id);
    if (resource === "routes") store.deleteRoute(id);
    if (resource === "projects") store.deleteProject(id);
    return json(response, 200, { deleted: true });
  }
  throw new HttpError(404, "接口不存在。", "not_found");
}

function handleAdminSession(request, response, { sessions, authorized, store }) {
  if (!sessions?.enabledFor(request)) {
    if (request.method === "GET") return json(response, 200, { enabled: false });
    throw new HttpError(404, "管理会话未启用。", "not_found");
  }

  sessions.requireConsole(request);
  if (request.method === "GET") return json(response, 200, {
    enabled: true,
    data: sessions.authenticated(request) ? store.state() : null,
  });
  if (request.method === "POST") {
    if (!authorized) throw new HttpError(401, "管理员令牌无效。", "invalid_admin_token");
    const data = store.state();
    sessions.signIn(request, response);
    return json(response, 200, data);
  }
  if (request.method === "DELETE") {
    sessions.signOut(request, response);
    return json(response, 200, { loggedOut: true });
  }
  throw new HttpError(405, "请求方法不受支持。", "method_not_allowed");
}

export function createGateway({ store, adminToken, timeout = 180_000, adminSessionOrigin, now }) {
  const sessions = createAdminSessions(adminSessionOrigin, now);
  const adminDigest = digest(adminToken);
  const files = loadFrontend();
  return createServer({ requestTimeout: 30_000 }, async (request, response) => {
    for (const [name, value] of Object.entries(securityHeaders)) response.setHeader(name, value);
    try {
      const pathname = request.url.split("?")[0];
      const { method } = request;
      if (method === "GET" && pathname === "/healthz") return json(response, 200, { status: "ok" });
      if (method === "GET" && files.has(pathname)) {
        const file = files.get(pathname);
        response.writeHead(200, { "Content-Type": file.type });
        return response.end(file.body);
      }
      if (method === "GET" && pathname === "/") {
        throw new HttpError(503, "管理台前端尚未构建。请运行 npm run build 后重启网关，或使用 npm run dev 开发前端。", "frontend_not_built");
      }
      if (pathname.startsWith("/admin/")) {
        const authorized = timingSafeEqual(adminDigest, digest(readBearer(request)));
        if (pathname === "/admin/session") return handleAdminSession(request, response, { sessions, authorized, store });
        if (!authorized && !sessions?.authenticated(request)) {
          throw new HttpError(401, "管理员令牌无效。", "invalid_admin_token");
        }
        return await handleAdmin(request, response, pathname, store, timeout);
      }
      if (pathname.startsWith("/v1/")) {
        const project = store.authenticateProject(readBearer(request));
        if (!project) throw new HttpError(401, "项目密钥无效或项目已停用。", "invalid_api_key");
        if (method === "GET" && pathname === "/v1/models") {
          return json(response, 200, { object: "list", data: store.projectModels(project.id) });
        }
        if (method === "GET" && pathname.startsWith("/v1/models/")) {
          const model = store.projectModels(project.id).find(({ id }) => id === pathname.slice("/v1/models/".length));
          if (model) return json(response, 200, model);
          throw new HttpError(404, "当前项目无法访问该模型别名。", "model_not_found");
        }
        const api = pathname.slice("/v1/".length);
        if (method === "POST" && Object.hasOwn(APIS, api)) {
          const input = await readJson(request);
          return await proxyModel(store, response, input, api, { project, timeout });
        }
      }
      throw new HttpError(404, "接口不存在。", "not_found");
    } catch (error) {
      if (response.destroyed) return;
      const known = error instanceof HttpError;
      if (!known) console.error("网关处理请求时发生内部错误。");
      if (response.headersSent) return response.destroy();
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
