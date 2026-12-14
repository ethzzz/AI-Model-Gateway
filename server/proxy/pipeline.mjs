import { APIS, calculateCallCost, HttpError, requiredText } from "../core.mjs";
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
  { project, timeout, debug = false, requestId, requestHeaders = {}, expectedTargets },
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
  if (expectedTargets !== undefined && (
    !Array.isArray(expectedTargets) || expectedTargets.length !== rawTargets.length ||
    rawTargets.some(({ provider, upstreamModel }, index) => {
      const expected = expectedTargets[index];
      return !Array.isArray(expected) || expected[0] !== provider.id || expected[1] !== upstreamModel;
    })
  )) {
    throw new HttpError(409, "原上游配置已变更，请刷新路由后重新发送。", "debug_route_changed");
  }
  const strategy = route.strategy || "priority";
  const targets = health ? health.orderTargets(rawTargets, { strategy, key: alias }) : rawTargets;

  const startTime = now();
  const deadline = startTime + timeout;
  let activeTarget = targets[0];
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
    cost: null,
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
      activeTarget = target;
      const adapter = resolveAdapter(target.provider);
      const usedFallback = strategy === "round_robin" ? index > 0 : (target.isFallback || index > 0);
      call.provider = target.provider.name;
      call.upstreamModel = target.upstreamModel;
      call.fallback = usedFallback ? 1 : 0;
      if (debug) {
        response.setHeader("X-Gateway-Upstream-Provider", encodeURIComponent(call.provider.toWellFormed()));
        response.setHeader("X-Gateway-Upstream-Model", encodeURIComponent(call.upstreamModel.toWellFormed()));
        if (usedFallback) response.setHeader("X-Gateway-Fallback", "1");
        else response.removeHeader("X-Gateway-Fallback");
      }

      const remaining = Math.max(1000, Math.min(timeout, deadline - now()));
      const attemptSignal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(remaining)]);

      try {
        const payload = adapter.buildPayload(input, target.upstreamModel);
        const upstream = await adapter.fetch(target.provider, api, attemptSignal, payload, requestHeaders);
        await checkUpstream(upstream);

        if (input.stream) {
          if (!debug && usedFallback) response.setHeader("X-Gateway-Fallback", "1");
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
          if (!debug && usedFallback) response.setHeader("X-Gateway-Fallback", "1");
          json(response, upstream.status, data);
        }
        if (call.status < 400) health?.markSuccess(target);
        return;
      } catch (error) {
        if (!debug && !response.headersSent) response.removeHeader("X-Gateway-Fallback");
        if (disconnect.signal.aborted) {
          call.status = 499;
          call.errorCode = "client_disconnected";
          call.errorMessage = "客户端在响应完成前断开连接。";
          return;
        }
        const failure = upstreamFailure(error, attemptSignal);
        const retryable = isRetryableFailure(failure, response);
        if (retryable) {
          health?.markFailure(target, { immediate: strategy === "round_robin" && failure.code === "upstream_rate_limit" });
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
    if (call.status < 400) {
      call.cost = calculateCallCost(activeTarget, call);
    }
    try {
      store.recordCall({ ...call, duration: Math.max(0, finishedAt - startTime) });
    } catch (error) {
      logger?.error("record_call_failed", error, { requestId, alias, api });
    }
    if (project && !debug && typeof store.recordProjectUsage === "function") {
      try {
        store.recordProjectUsage(project.id, { requests: 1, tokens: call.tokens ?? 0, cost: call.cost ?? 0 }, finishedAt);
      } catch (error) {
        logger?.error("record_project_usage_failed", error, { requestId, projectId: project.id, alias });
      }
    }
  }
}
