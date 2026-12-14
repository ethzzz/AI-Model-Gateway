import { APIS, HttpError, requiredText } from "../core.mjs";
import { resolveAdapter } from "../proxy/adapters/index.mjs";
import { proxyModel } from "../proxy/pipeline.mjs";
import { handlePlaygroundCases, PLAYGROUND_CASE_PATH } from "./playground-cases.mjs";
import { json, readJson } from "./response.mjs";

function handlePlayground(input, response, context) {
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
    project = context.store.getActiveProject(requiredText(input.projectId, "项目 ID", 80));
    if (!project) throw new HttpError(404, "项目不存在或已停用。", "project_not_found");
  }
  return proxyModel(
    { ...context, health: context.debugHealth },
    response,
    { ...payload, model: input.model },
    api,
    { project, timeout: context.timeout, debug: true, requestId: context.requestId, expectedTargets: input.expectedTargets },
  );
}

export function handleAdminSession(request, response, { sessions, authorized, store }) {
  if (!sessions?.enabledFor(request)) {
    if (request.method === "GET") return json(response, 200, { enabled: false });
    throw new HttpError(404, "管理会话未启用。", "not_found");
  }

  sessions.requireConsole(request);
  if (request.method === "GET") {
    return json(response, 200, {
      enabled: true,
      data: sessions.authenticated(request) ? store.state() : null,
    });
  }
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

function parseCallsQuery(searchParams) {
  const rawStatus = searchParams.get("status");
  let status;
  if (rawStatus === "ok" || rawStatus === "error") {
    status = rawStatus;
  } else if (rawStatus && /^\d{3}$/.test(rawStatus)) {
    status = Number(rawStatus);
  }
  const rawFallback = searchParams.get("fallback");
  return {
    project: searchParams.get("project") || undefined,
    alias: searchParams.get("alias") || undefined,
    status,
    fallback: rawFallback === "1" || rawFallback === "true" ? true : undefined,
    limit: searchParams.get("limit") || undefined,
    offset: searchParams.get("offset") || undefined,
  };
}

export async function handleAdmin(request, response, url, context) {
  const { store, timeout } = context;
  const method = request.method;
  const pathname = url.pathname;

  if (method === "GET" && pathname === "/admin/state") {
    return json(response, 200, store.state(context.now?.()));
  }
  if (method === "GET" && pathname === "/admin/calls") {
    return json(response, 200, store.queryCalls(parseCallsQuery(url.searchParams)));
  }
  if (method === "GET" && pathname === "/admin/route-health") {
    const checkedAt = context.now();
    const routes = store.routes.list().map((route) => ({
      alias: route.alias,
      targets: [route, ...route.fallbacks].map(({ providerId, upstreamModel }) => ({
        providerId,
        upstreamModel,
        ...context.health.getStatus({ provider: { id: providerId }, upstreamModel }, checkedAt),
      })),
    }));
    return json(response, 200, { checkedAt, routes });
  }
  if (method === "GET" && pathname === "/admin/export") {
    return json(response, 200, store.exportTopology());
  }
  if (method === "POST" && pathname === "/admin/import") {
    return json(response, 200, store.importTopology(await readJson(request, 512 * 1024)));
  }
  if (method === "POST" && pathname === "/admin/playground") {
    return handlePlayground(await readJson(request, 32 * 1024), response, context);
  }

  const caseMatch = PLAYGROUND_CASE_PATH.exec(pathname);
  if (caseMatch) return handlePlaygroundCases(request, response, caseMatch, context);

  const match = /^\/admin\/(providers|routes|projects)(?:\/([\w.-]+))?(?:\/(models|rotate|usage))?$/.exec(pathname);
  if (!match) throw new HttpError(404, "接口不存在。", "not_found");
  const [, resource, id, action] = match;

  if (resource === "providers" && id && action === "models" && method === "GET") {
    const provider = store.getProvider(id);
    const adapter = resolveAdapter(provider);
    return json(response, 200, await adapter.listModels(provider, timeout));
  }
  if (resource === "projects" && id && action === "rotate" && method === "POST") {
    return json(response, 200, store.rotateProjectKey(id));
  }
  if (resource === "projects" && id && action === "usage" && method === "GET") {
    return json(response, 200, { days: store.getProjectUsageHistory(id, context.now?.()) });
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
