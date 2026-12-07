import { APIS, HttpError, requiredText } from "../core.mjs";
import { json } from "../http/response.mjs";
import { resolveAdapter } from "./adapters/index.mjs";
import { checkUpstream, readUpstreamJson, upstreamFailure } from "./adapters/openai.mjs";
import { streamUpstream } from "./sse.mjs";

export async function proxyModel(
  { store, logger, hooks = [], now = Date.now },
  response,
  input,
  api,
  { project, timeout, debug = false, requestId },
) {
  const alias = requiredText(input.model, "模型别名", 64);
  if (input.stream !== undefined && typeof input.stream !== "boolean") {
    throw new HttpError(400, "stream 必须为布尔值。");
  }
  if (api === "embeddings" && input.stream) {
    throw new HttpError(400, "Embeddings 不支持流式响应。");
  }
  const route = store.resolveRoute(alias, project);
  if (api !== route.api) {
    throw new HttpError(400, `此别名使用 ${APIS[route.api]} 接口，请请求 /v1/${route.api}。`, "model_endpoint_mismatch");
  }

  const context = { alias, api, route, project, input, debug, requestId, response };
  for (const hook of hooks) {
    await hook(context);
  }

  const adapter = resolveAdapter(route.provider);
  const startTime = now();
  const call = {
    time: startTime,
    project: debug && project ? `${project.name} · 调试` : project?.name ?? "管理台调试",
    alias,
    provider: route.provider.name,
    api,
    status: 200,
    tokens: null,
  };

  const disconnect = new AbortController();
  const onClose = () => disconnect.abort();
  response.once("close", onClose);
  const signal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(timeout)]);

  try {
    const payload = adapter.buildPayload(input, route.upstreamModel);
    const upstream = await adapter.fetch(route.provider, api, signal, payload);
    await checkUpstream(upstream);
    if (input.stream) {
      await streamUpstream(upstream, response, signal, call, adapter);
    } else {
      const data = await readUpstreamJson(upstream);
      call.tokens = adapter.extractTokens(data);
      if (adapter.isResponseFailed(api, data)) call.status = 502;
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
    const finishedAt = now();
    try {
      store.recordCall({ ...call, duration: Math.max(0, finishedAt - startTime) });
    } catch (error) {
      logger?.error("record_call_failed", error, { requestId, alias, api });
    }
    if (project && !debug && typeof store.recordProjectUsage === "function") {
      try {
        store.recordProjectUsage(project.id, { requests: 1, tokens: call.tokens ?? 0 }, finishedAt);
      } catch (error) {
        logger?.error("record_project_usage_failed", error, { requestId, projectId: project.id, alias });
      }
    }
  }
}
