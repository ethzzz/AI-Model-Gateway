import { APIS, HttpError, requiredText } from "../core.mjs";
import { json } from "../http/response.mjs";
import { resolveAdapter } from "./adapters/index.mjs";
import { checkUpstream, readUpstreamJson, upstreamFailure } from "./adapters/openai.mjs";
import { streamUpstream } from "./sse.mjs";

const NON_RETRYABLE_CODES = new Set(["upstream_invalid_request"]);

function isRetryableFailure(failure, response) {
  if (response.headersSent) return false;
  return !NON_RETRYABLE_CODES.has(failure.code);
}

export async function proxyModel(
  { store, logger, hooks = [], health, now = Date.now },
  response,
  input,
  api,
  { project, timeout, debug = false, requestId, requestHeaders = {} },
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

  const rawTargets = Array.isArray(route.targets) && route.targets.length > 0
    ? route.targets
    : [{ provider: route.provider, upstreamModel: route.upstreamModel, isFallback: false }];
  const targets = health ? health.orderTargets(rawTargets) : rawTargets;

  const startTime = now();
  const deadline = startTime + timeout;
  const call = {
    time: startTime,
    project: debug && project ? `${project.name} · 调试` : project?.name ?? "管理台调试",
    alias,
    provider: targets[0].provider.name,
    upstreamModel: targets[0].upstreamModel,
    api,
    status: 200,
    ttft: null,
    tokens: null,
    inputTokens: null,
    outputTokens: null,
    fallback: 0,
    errorCode: null,
    errorMessage: null,
  };

  const disconnect = new AbortController();
  const onClose = () => disconnect.abort();
  response.once("close", onClose);

  try {
    for (let index = 0; index < targets.length; index += 1) {
      const target = targets[index];
      const adapter = resolveAdapter(target.provider);
      const usedFallback = target.isFallback || index > 0;
      call.provider = target.provider.name;
      call.upstreamModel = target.upstreamModel;
      call.fallback = usedFallback ? 1 : 0;

      const remaining = Math.max(1000, Math.min(timeout, deadline - now()));
      const attemptSignal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(remaining)]);

      try {
        const payload = adapter.buildPayload(input, target.upstreamModel);
        const upstream = await adapter.fetch(target.provider, api, attemptSignal, payload, requestHeaders);
        await checkUpstream(upstream);

        if (input.stream) {
          if (usedFallback) response.setHeader("X-Gateway-Fallback", "1");
          await streamUpstream(upstream, response, attemptSignal, call, adapter, { startTime, now });
        } else {
          const data = await readUpstreamJson(upstream);
          const usage = typeof adapter.extractUsage === "function"
            ? adapter.extractUsage(data)
            : { total: adapter.extractTokens(data), input: null, output: null };
          call.tokens = usage.total;
          call.inputTokens = usage.input;
          call.outputTokens = usage.output;
          if (adapter.isResponseFailed(api, data)) {
            call.status = 502;
            call.errorCode = "upstream_response_failed";
            call.errorMessage = "上游 Responses 任务执行失败。";
          }
          if (usedFallback) response.setHeader("X-Gateway-Fallback", "1");
          json(response, upstream.status, data);
        }
        health?.markSuccess(target);
        return;
      } catch (error) {
        if (!response.headersSent) response.removeHeader("X-Gateway-Fallback");
        if (disconnect.signal.aborted) {
          call.status = 499;
          call.errorCode = "client_disconnected";
          call.errorMessage = "客户端在响应完成前断开连接。";
          return;
        }
        const failure = upstreamFailure(error, attemptSignal);
        const retryable = isRetryableFailure(failure, response);
        if (retryable) {
          health?.markFailure(target);
        }
        const hasNext = index + 1 < targets.length;
        if (retryable && hasNext && now() < deadline) {
          const next = targets[index + 1];
          logger?.warn("upstream_fallback", {
            requestId,
            alias,
            api,
            failedProvider: target.provider.name,
            failedModel: target.upstreamModel,
            code: failure.code,
            status: failure.status,
            nextProvider: next.provider.name,
            nextModel: next.upstreamModel,
          });
          continue;
        }
        call.status = failure.status;
        call.errorCode = failure.code;
        call.errorMessage = failure.message;
        throw failure;
      }
    }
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
