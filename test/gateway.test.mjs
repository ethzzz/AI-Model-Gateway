import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { HttpError } from "../server/core.mjs";
import { createGateway } from "../server/http/server.mjs";
import { Store } from "../server/store/index.mjs";

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

async function close(server) {
  const closed = once(server, "close");
  server.close();
  server.closeAllConnections();
  await closed;
}

test("projects switch upstreams, preserve stream data, and can revoke credentials", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "model-gateway-"));
  const masterKey = "ab".repeat(32);
  const store = new Store(directory, masterKey);
  const adminToken = "test-only-administrator-secret";
  const hookEvents = [];
  const gateway = createGateway({
    store,
    adminToken,
    proxyHooks: [
      (ctx) => {
        hookEvents.push({ alias: ctx.alias, api: ctx.api, debug: ctx.debug });
        if (ctx.input.metadata?.blockByHook) {
          throw new HttpError(429, "触发测试限流钩子。", "rate_limited");
        }
      },
    ],
  });
  const seen = [];
  const usage = { total_tokens: 7 };
  const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: "你好" } }] })}\n\ndata: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`;
  const upstream = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
    seen.push({ path: request.url, authorization: request.headers.authorization, body });
    if (body?.stream) {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      const event = Buffer.from(sse);
      const split = event.indexOf(Buffer.from("你")) + 1;
      response.write(event.subarray(0, split));
      return setImmediate(() => response.end(event.subarray(split)));
    }
    response.setHeader("Content-Type", "application/json");
    if (request.url.endsWith("/models")) return response.end(JSON.stringify({ data: [{ id: "upstream-model" }] }));
    if (body.model === "wrong-key") {
      response.statusCode = 401;
      return response.end(JSON.stringify({ error: { message: "sensitive-upstream-key" } }));
    }
    const toolCalls = body.tools?.map(({ function: fn }) => ({
      id: "lookup-1",
      type: "function",
      function: { name: fn.name, arguments: '{"city":"上海"}' },
    }));
    const choices = toolCalls && [{ finish_reason: "tool_calls", message: { tool_calls: toolCalls } }];
    response.end(JSON.stringify({ model: body.model, usage, choices }));
  });
  const upstreamOrigin = await listen(upstream);
  const origin = await listen(gateway);
  context.after(async () => {
    await close(gateway);
    await close(upstream);
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const request = (path, { key, method = "GET", data, headers = {} } = {}) => fetch(new URL(path, origin), {
    method,
    headers: { ...(key && { Authorization: `Bearer ${key}` }), "Content-Type": "application/json", ...headers },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const admin = async (path, method = "GET", data, expected = 200) => {
    const response = await request(`/admin${path}`, { key: adminToken, method, data });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  };

  const home = await request("/");
  assert.equal(home.status, 200);
  assert.ok(home.headers.get("x-request-id"));
  const html = await home.text();
  assert.match(html, /<div id="root"><\/div>/);
  for (const [pattern, type] of [
    [/<script[^>]+src="(\.\/assets\/[^"]+\.js)"/, /^text\/javascript/],
    [/<link[^>]+href="(\.\/assets\/[^"]+\.css)"/, /^text\/css/],
    [/<link[^>]+rel="icon"[^>]+href="(\.\/assets\/[^"]+\.png)"/, /^image\/png$/],
  ]) {
    const asset = html.match(pattern)?.[1];
    assert.ok(asset, "React entry references a built asset");
    const result = await request(asset);
    assert.equal(result.status, 200);
    assert.match(result.headers.get("content-type"), type);
  }
  const health = await request("/healthz", { headers: { "X-Request-Id": "req-custom-1" } });
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("x-request-id"), "req-custom-1");
  assert.equal((await request("/admin/state")).status, 401);

  const first = await admin("/providers", "POST", {
    name: "First", preset: "custom", baseUrl: `${upstreamOrigin}/first/v1/`, apiKey: "sensitive-upstream-key",
  }, 201);
  const second = await admin("/providers", "POST", {
    name: "Second", preset: "custom", baseUrl: `${upstreamOrigin}/second/v1`,
  }, 201);
  assert.deepEqual((await admin(`/providers/${first.id}/models`)).models, ["upstream-model"]);
  const routes = [
    { alias: "chat-default", api: "chat/completions", providerId: first.id, upstreamModel: "first-model" },
    { alias: "embed-default", api: "embeddings", providerId: second.id, upstreamModel: "embedding-model" },
    { alias: "assistant", api: "responses", providerId: second.id, upstreamModel: "response-model" },
  ];
  for (const route of routes) await admin("/routes", "POST", route, 201);
  const project = await admin("/projects", "POST", { name: "Docs", aliases: ["chat-default", "embed-default"] }, 201);
  const chat = (apiKey, data = {}) => request("/v1/chat/completions", {
    key: apiKey, method: "POST", data: { model: "chat-default", messages: [{ role: "user", content: "test" }], ...data },
  });
  const list = await request("/v1/models", { key: project.apiKey }).then((response) => response.json());
  assert.deepEqual(list.data.map(({ id }) => id), ["chat-default", "embed-default"]);
  assert.equal((await request("/v1/models/chat-default", { key: project.apiKey })).status, 200);
  assert.equal((await request("/v1/models/assistant", { key: project.apiKey })).status, 404);
  assert.equal((await chat(adminToken)).status, 401);
  assert.equal((await chat(project.apiKey, { model: "assistant" })).status, 404);
  assert.equal((await chat(project.apiKey, { model: "embed-default" })).status, 400);

  // Proxy hook can short-circuit before hitting upstream.
  const blocked = await chat(project.apiKey, { metadata: { blockByHook: true } });
  assert.equal(blocked.status, 429);
  assert.equal(seen.length, 1);

  const initial = await chat(project.apiKey).then((response) => response.json());
  assert.equal(initial.model, "first-model");
  assert.deepEqual(seen.at(-1), {
    path: "/first/v1/chat/completions", authorization: "Bearer sensitive-upstream-key",
    body: { model: "first-model", messages: [{ role: "user", content: "test" }] },
  });
  await admin(`/providers/${first.id}`, "DELETE", undefined, 409);
  await admin("/routes/chat-default", "DELETE", undefined, 409);
  await admin("/routes/chat-default", "PATCH", { providerId: second.id, upstreamModel: "next-model" });
  const streamed = await chat(project.apiKey, { stream: true });
  assert.equal(streamed.headers.get("content-type"), "text/event-stream; charset=utf-8");
  assert.equal(await streamed.text(), sse);
  assert.equal(seen.at(-1).path, "/second/v1/chat/completions");
  assert.equal(seen.at(-1).body.model, "next-model");
  assert.equal(seen.at(-1).authorization, undefined);
  const embeddings = await request("/v1/embeddings", {
    key: project.apiKey, method: "POST", data: { model: "embed-default", input: ["test"] },
  }).then((response) => response.json());
  assert.equal(embeddings.model, "embedding-model");
  await admin(`/projects/${project.id}`, "PATCH", { name: "Docs", aliases: ["assistant", "chat-default"] });
  const responses = await request("/v1/responses", {
    key: project.apiKey, method: "POST", data: { model: "assistant", input: "test" },
  }).then((response) => response.json());
  assert.equal(responses.model, "response-model");
  const { apiKey } = await admin(`/projects/${project.id}/rotate`, "POST");
  assert.equal((await chat(project.apiKey)).status, 401);
  assert.equal((await chat(apiKey)).status, 200);
  await admin("/routes/chat-default", "PATCH", { providerId: first.id, upstreamModel: "wrong-key" });
  const rejected = await chat(apiKey);
  assert.equal(rejected.status, 502);
  assert.doesNotMatch(await rejected.text(), /sensitive-upstream-key/);
  await admin(`/projects/${project.id}`, "PATCH", { name: "Docs", aliases: ["chat-default"], active: false });
  assert.equal((await chat(apiKey)).status, 401);

  const status = await admin("/state");
  assert.equal(status.summary.requests, 6);
  assert.equal(status.summary.succeeded, 5);
  assert.equal(status.summary.tokens, 35);
  assert.equal(status.calls.at(0).status, 502);
  assert.equal(status.calls.some((call) => call.provider === "Second" && call.tokens === 7), true);
  assert.doesNotMatch(JSON.stringify(status), /sensitive-upstream-key|keyHash|encryptedKey/);
  assert.equal(JSON.stringify(status).includes(apiKey), false);

  const failedCalls = await admin("/calls?status=error&alias=chat-default");
  assert.equal(failedCalls.calls.length, 1);
  assert.equal(failedCalls.calls[0].status, 502);

  const reopened = new Store(directory, masterKey);
  try {
    assert.equal(reopened.getProvider(first.id).apiKey, "sensitive-upstream-key");
    assert.equal(reopened.state().calls.length, 6);
    assert.equal(readFileSync(join(directory, "gateway.sqlite-wal")).includes("sensitive-upstream-key"), false);
  } finally {
    reopened.close();
  }
  assert.throws(() => new Store(directory, "cd".repeat(32)), /加密密钥与数据库不匹配/);

  await admin("/routes/chat-default", "PATCH", { providerId: second.id, upstreamModel: "next-model" });
  const playground = (data, key = adminToken) => request("/admin/playground", { key, method: "POST", data });
  const chatPreview = {
    model: "chat-default", api: "chat/completions", projectId: project.id,
    payload: {
      model: "ignored",
      messages: [{ role: "user", content: "test" }],
      tools: [{ type: "function", function: { name: "lookup_city" } }],
      stream: true,
    },
  };
  assert.equal((await playground(chatPreview, apiKey)).status, 401);
  assert.equal((await playground(chatPreview)).status, 404);
  await admin(`/projects/${project.id}`, "PATCH", { name: "Docs", aliases: ["chat-default", "assistant"], active: true });
  const beforeUnauthorized = seen.length;
  assert.equal((await playground({ ...chatPreview, model: "embed-default", api: "embeddings", payload: { input: "denied" } })).status, 404);
  assert.equal((await playground({ ...chatPreview, api: "responses" })).status, 400);
  assert.equal((await playground({ ...chatPreview, payload: [] })).status, 400);
  assert.equal(seen.length, beforeUnauthorized);

  const preview = await playground(chatPreview);
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get("content-type"), "text/event-stream; charset=utf-8");
  assert.equal(await preview.text(), sse);
  assert.equal(seen.at(-1).body.model, "next-model");
  assert.deepEqual(seen.at(-1).body.tools, chatPreview.payload.tools);
  const toolsPreview = await playground({ ...chatPreview, payload: { ...chatPreview.payload, stream: false } });
  assert.equal((await toolsPreview.json()).choices[0].message.tool_calls[0].function.name, "lookup_city");
  const responsePreview = await playground({
    model: "assistant", api: "responses", projectId: project.id, payload: { input: "preview" },
  });
  assert.equal((await responsePreview.json()).model, "response-model");
  const embeddingPreview = await playground({
    model: "embed-default", api: "embeddings", payload: { input: "preview" },
  });
  assert.equal((await embeddingPreview.json()).model, "embedding-model");
  const legacy = await playground({ model: "chat-default", prompt: "legacy preview" });
  assert.equal((await legacy.json()).model, "next-model");
  const current = await admin("/state");
  assert.ok(current.calls.some((call) => call.project === "Docs · 调试" && call.alias === "chat-default"));
  assert.equal(current.calls.filter((call) => call.project === "Docs").length, 6);
  assert.ok(hookEvents.length >= 12);
});

test("console sessions are isolated to the configured HTTPS origin and expire or revoke", async (context) => {
  const origin = "https://gateway.example.test";
  const token = "test-only-admin-session-secret";
  let time = 1_000_000;
  const stored = { routes: [], projects: [] };
  const gateway = createGateway({
    store: { state: () => stored, authenticateProject: () => null },
    adminToken: token,
    adminSessionOrigin: origin,
    now: () => time,
  });
  const local = await listen(gateway);
  context.after(() => close(gateway));

  const headers = { Host: "gateway.example.test", "X-Model-Gateway-Console": "1", "Sec-Fetch-Site": "same-origin" };
  const request = (path, options = {}) => new Promise((resolve, reject) => {
    const req = httpRequest(local + path, {
      method: options.method,
      headers: { ...headers, ...options.headers },
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => resolve(new Response(Buffer.concat(chunks), {
        status: res.statusCode,
        headers: new Headers(Object.entries(res.headers).map(([name, value]) => [name, [].concat(value).join(", ")])),
      })));
    });
    req.on("error", reject);
    req.end();
  });
  const login = (overrides = {}) => request("/admin/session", {
    method: "POST",
    headers: { Origin: origin, Authorization: "Bearer " + token, ...overrides },
  });
  const readSession = async (response) => {
    assert.equal(response.status, 200);
    const cookie = response.headers.get("Set-Cookie");
    assert.match(cookie, /^__Host-mgw_console=[\w-]{43}; Path=\/; Max-Age=28800; Secure; HttpOnly; SameSite=Strict$/);
    assert.deepEqual(await response.json(), stored);
    return cookie.split(";")[0];
  };

  assert.deepEqual(await (await request("/admin/session")).json(), { enabled: true, data: null });
  assert.deepEqual(await (await request("/admin/session", { headers: { Host: "www.example.test" } })).json(), { enabled: false });
  assert.equal((await login({ Origin: "https://www.example.test" })).status, 403);
  assert.equal((await login({ Authorization: "Bearer wrong" })).status, 401);

  const first = await readSession(await login());
  const cookie = { Cookie: first };
  assert.equal((await request("/admin/state", { headers: cookie })).status, 200);
  assert.deepEqual(await (await request("/admin/session", { headers: cookie })).json(), { enabled: true, data: stored });
  assert.equal((await request("/admin/state", { headers: { ...cookie, Host: "www.example.test" } })).status, 401);
  assert.equal((await request("/admin/state", { headers: { ...cookie, "Sec-Fetch-Site": "same-site" } })).status, 401);
  assert.equal((await request("/admin/state", { headers: { ...cookie, "X-Model-Gateway-Console": "" } })).status, 401);
  assert.equal((await request("/v1/models", { headers: cookie })).status, 401);

  const rejected = await request("/admin/session", { method: "DELETE", headers: { ...cookie, Origin: "https://www.example.test" } });
  assert.equal(rejected.status, 403);
  assert.equal((await request("/admin/state", { headers: cookie })).status, 200);

  const revoked = await request("/admin/session", { method: "DELETE", headers: { ...cookie, Origin: origin } });
  assert.equal(revoked.status, 200);
  assert.match(revoked.headers.get("Set-Cookie"), /Max-Age=0/);
  assert.equal((await request("/admin/state", { headers: cookie })).status, 401);

  const second = await readSession(await login());
  time += 8 * 60 * 60 * 1000;
  assert.equal((await request("/admin/state", { headers: { Cookie: second } })).status, 401);
  assert.equal((await request("/admin/state", { headers: { Host: "www.example.test", Authorization: "Bearer " + token } })).status, 200);
});

test("gateway enforces project RPM and daily token quotas over HTTP with standard headers", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "mgw-http-quota-"));
  const store = new Store(directory, "55".repeat(32));
  const adminToken = "test-only-quota-admin-secret";
  let currentTime = Date.UTC(2026, 11, 8, 1, 0, 0);
  const gateway = createGateway({ store, adminToken, now: () => currentTime });

  const upstream = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ model: body.model, usage: { total_tokens: 60 } }));
  });

  const upstreamOrigin = await listen(upstream);
  const origin = await listen(gateway);
  context.after(async () => {
    await close(gateway);
    await close(upstream);
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const callAdmin = async (path, method = "GET", data) => {
    const res = await fetch(new URL(`/admin${path}`, origin), {
      method,
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    return res.json();
  };

  const provider = await callAdmin("/providers", "POST", { name: "Mock", preset: "custom", baseUrl: `${upstreamOrigin}/v1` });
  await callAdmin("/routes", "POST", { alias: "chat", api: "chat/completions", providerId: provider.id, upstreamModel: "m1" });
  const project = await callAdmin("/projects", "POST", {
    name: "QuotaApp",
    aliases: ["chat"],
    rpmLimit: 2,
    dailyTokenLimit: 100,
    monthlyTokenLimit: 500,
  });

  const sendChat = () => fetch(new URL("/v1/chat/completions", origin), {
    method: "POST",
    headers: { Authorization: `Bearer ${project.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "chat", messages: [{ role: "user", content: "hi" }] }),
  });

  // 1st request succeeds (60 tokens used, 1 RPM remaining).
  const first = await sendChat();
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("x-ratelimit-limit-requests"), "2");
  assert.equal(first.headers.get("x-ratelimit-remaining-requests"), "1");
  assert.equal(first.headers.get("x-quota-limit-tokens-day"), "100");
  assert.equal(first.headers.get("x-quota-remaining-tokens-day"), "100");

  // 2nd request succeeds (60 -> 120 tokens used, 0 RPM remaining).
  currentTime += 5_000;
  const second = await sendChat();
  assert.equal(second.status, 200);
  assert.equal(second.headers.get("x-ratelimit-remaining-requests"), "0");
  assert.equal(second.headers.get("x-quota-remaining-tokens-day"), "40");

  // 3rd request blocked by daily token budget (120 >= 100).
  currentTime += 5_000;
  const third = await sendChat();
  assert.equal(third.status, 429);
  assert.equal((await third.json()).error.code, "project_daily_token_limit_exceeded");
  assert.equal(third.headers.get("x-quota-remaining-tokens-day"), "0");

  // State reflects persisted usage.
  const state = await callAdmin("/state");
  const projState = state.projects.find((p) => p.id === project.id);
  assert.equal(projState.usage.dayTokens, 120);
  assert.equal(projState.usage.monthTokens, 120);
  assert.equal(projState.usage.dayRequests, 2);

  // Raise daily limit and hit RPM limit within the same 60s window.
  await callAdmin(`/projects/${project.id}`, "PATCH", {
    name: "QuotaApp",
    aliases: ["chat"],
    rpmLimit: 2,
    dailyTokenLimit: 500,
    monthlyTokenLimit: 500,
  });
  const rpmBlocked = await sendChat();
  assert.equal(rpmBlocked.status, 429);
  assert.equal((await rpmBlocked.json()).error.code, "project_rpm_limit_exceeded");
  assert.ok(Number(rpmBlocked.headers.get("retry-after")) >= 1);
});

test("gateway fails over to fallback targets on retryable errors, respects cooldown, and skips failover on 400", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "mgw-http-fallback-"));
  const store = new Store(directory, "77".repeat(32));
  const adminToken = "test-only-fallback-admin-secret";
  let currentTime = Date.UTC(2026, 11, 8, 2, 0, 0);
  const gateway = createGateway({
    store,
    adminToken,
    now: () => currentTime,
    fallbackCooldownMs: 30_000,
    fallbackFailureThreshold: 2,
  });

  let primaryMode = "rate_limit";
  const hits = [];
  const sseBody = `data: ${JSON.stringify({ choices: [{ delta: { content: "来自备选" } }] })}\n\ndata: ${JSON.stringify({ choices: [], usage: { total_tokens: 11 } })}\n\ndata: [DONE]\n\n`;

  const upstream = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    hits.push({ path: request.url, model: body.model, stream: Boolean(body.stream) });

    if (request.url.startsWith("/primary/")) {
      if (primaryMode === "rate_limit") {
        response.writeHead(429, { "Content-Type": "application/json" });
        return response.end(JSON.stringify({ error: { message: "busy" } }));
      }
      if (primaryMode === "bad_request") {
        response.writeHead(400, { "Content-Type": "application/json" });
        return response.end(JSON.stringify({ error: { message: "bad param" } }));
      }
      response.writeHead(200, { "Content-Type": "application/json" });
      return response.end(JSON.stringify({ model: body.model, source: "primary", usage: { total_tokens: 9 } }));
    }

    if (body.stream) {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      return response.end(sseBody);
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    return response.end(JSON.stringify({
      model: body.model,
      source: "backup",
      usage: { prompt_tokens: 5, completion_tokens: 10, total_tokens: 15 },
    }));
  });

  const upstreamOrigin = await listen(upstream);
  const origin = await listen(gateway);
  context.after(async () => {
    await close(gateway);
    await close(upstream);
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const callAdmin = async (path, method = "GET", data) => {
    const res = await fetch(new URL(`/admin${path}`, origin), {
      method,
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    return res.json();
  };

  const primary = await callAdmin("/providers", "POST", { name: "Primary", preset: "custom", baseUrl: `${upstreamOrigin}/primary/v1` });
  const backup = await callAdmin("/providers", "POST", { name: "Backup", preset: "custom", baseUrl: `${upstreamOrigin}/backup/v1` });
  await callAdmin("/routes", "POST", {
    alias: "chat-ha",
    api: "chat/completions",
    providerId: primary.id,
    upstreamModel: "primary-model",
    fallbacks: [{ providerId: backup.id, upstreamModel: "backup-model" }],
  });
  const project = await callAdmin("/projects", "POST", { name: "HAApp", aliases: ["chat-ha"] });

  const sendChat = (extra = {}) => fetch(new URL("/v1/chat/completions", origin), {
    method: "POST",
    headers: { Authorization: `Bearer ${project.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "chat-ha", messages: [{ role: "user", content: "hi" }], ...extra }),
  });

  // 1st request: primary returns 429 -> falls back to backup JSON.
  const first = await sendChat();
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("x-gateway-fallback"), "1");
  assert.equal((await first.json()).source, "backup");

  // 2nd request (SSE): primary returns 429 again (hits failureThreshold=2 -> enters cooldown) -> falls back to backup SSE.
  const second = await sendChat({ stream: true });
  assert.equal(second.status, 200);
  assert.equal(second.headers.get("x-gateway-fallback"), "1");
  assert.equal(await second.text(), sseBody);

  // 3rd request: primary is cooling down, so gateway routes directly to backup without hitting primary!
  const hitsBefore = hits.length;
  const third = await sendChat();
  assert.equal(third.status, 200);
  assert.equal(third.headers.get("x-gateway-fallback"), "1");
  assert.equal(hits.length - hitsBefore, 1);
  assert.equal(hits.at(-1).path, "/backup/v1/chat/completions");

  // Advance time past cooldown and verify primary is restored.
  currentTime += 31_000;
  primaryMode = "ok";
  const recovered = await sendChat();
  assert.equal(recovered.status, 200);
  assert.equal(recovered.headers.get("x-gateway-fallback"), null);
  assert.equal((await recovered.json()).source, "primary");

  // Client 400 error from primary should NOT trigger failover to backup.
  primaryMode = "bad_request";
  const hitsBeforeBad = hits.length;
  const badReq = await sendChat();
  assert.equal(badReq.status, 400);
  assert.equal(badReq.headers.get("x-gateway-fallback"), null);
  assert.equal(hits.length - hitsBeforeBad, 1);

  // Verify call records accurately mark fallback vs primary, diagnostics, and paginated /admin/calls filtering.
  const state = await callAdmin("/state");
  assert.equal(state.calls.filter((c) => c.fallback === 1 && c.provider === "Backup").length, 3);
  assert.equal(state.calls.filter((c) => c.fallback === 0 && c.provider === "Primary").length, 2);
  assert.equal(state.summary.fallbacks, 3);

  const badCall = state.calls.find((c) => c.status === 400);
  assert.equal(badCall.errorCode, "upstream_invalid_request");
  assert.ok(badCall.errorMessage.includes("上游拒绝了请求"));
  assert.equal(badCall.upstreamModel, "primary-model");

  const sseCall = state.calls.find((c) => c.tokens === 11);
  assert.equal(typeof sseCall.ttft, "number");
  assert.equal(sseCall.upstreamModel, "backup-model");

  const jsonBackupCall = state.calls.find((c) => c.tokens === 15);
  assert.equal(jsonBackupCall.inputTokens, 5);
  assert.equal(jsonBackupCall.outputTokens, 10);
  assert.equal(state.summary.inputTokens, 10);
  assert.equal(state.summary.outputTokens, 20);

  const fallbackPage = await callAdmin("/calls?fallback=1&limit=2&offset=0");
  assert.equal(fallbackPage.total, 3);
  assert.equal(fallbackPage.calls.length, 2);
  assert.equal(fallbackPage.calls.every((c) => c.fallback === 1), true);
});

test("gateway proxies Anthropic /v1/messages with x-api-key auth, custom headers, and SSE token accumulation", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "mgw-http-anthropic-"));
  const store = new Store(directory, "99".repeat(32));
  const adminToken = "test-only-anthropic-admin-secret";
  const gateway = createGateway({ store, adminToken });

  const received = [];
  const anthropicSse = [
    `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "msg_1", usage: { input_tokens: 18 } } })}\n\n`,
    `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "你好" } })}\n\n`,
    `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", usage: { output_tokens: 22 } })}\n\n`,
    `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
  ].join("");

  const upstream = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
    received.push({ url: request.url, headers: request.headers, body });

    if (request.url.endsWith("/models")) {
      response.writeHead(200, { "Content-Type": "application/json" });
      return response.end(JSON.stringify({ data: [{ id: "claude-sonnet-4-5" }] }));
    }
    if (body?.stream) {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      return response.end(anthropicSse);
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    return response.end(JSON.stringify({
      id: "msg_json",
      type: "message",
      model: body.model,
      content: [{ type: "text", text: "OK" }],
      usage: { input_tokens: 20, output_tokens: 30 },
    }));
  });

  const upstreamOrigin = await listen(upstream);
  const origin = await listen(gateway);
  context.after(async () => {
    await close(gateway);
    await close(upstream);
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const callAdmin = async (path, method = "GET", data) => {
    const res = await fetch(new URL(`/admin${path}`, origin), {
      method,
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    return res.json();
  };

  const claude = await callAdmin("/providers", "POST", {
    name: "Claude Upstream",
    preset: "custom_anthropic",
    baseUrl: `${upstreamOrigin}/anthropic/v1`,
    apiKey: "sk-ant-upstream-secret",
    customHeaders: { "X-Team": "core-ai" },
  });
  const models = await callAdmin(`/providers/${claude.id}/models`);
  assert.deepEqual(models.models, ["claude-sonnet-4-5"]);
  assert.equal(received.at(-1).headers["x-api-key"], "sk-ant-upstream-secret");
  assert.equal(received.at(-1).headers["anthropic-version"], "2023-06-01");
  assert.equal(received.at(-1).headers["x-team"], "core-ai");
  assert.equal(received.at(-1).headers.authorization, undefined);

  await callAdmin("/routes", "POST", {
    alias: "claude-default",
    api: "messages",
    providerId: claude.id,
    upstreamModel: "claude-sonnet-4-5",
  });
  const project = await callAdmin("/projects", "POST", {
    name: "ClaudeCode",
    aliases: ["claude-default"],
    dailyTokenLimit: 1000,
  });

  // Authenticate using Anthropic's x-api-key header (like Claude Code / Anthropic SDK).
  const jsonRes = await fetch(new URL("/v1/messages", origin), {
    method: "POST",
    headers: {
      "x-api-key": project.apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "prompt-caching-2024-07-31",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "claude-default",
      max_tokens: 128,
      messages: [{ role: "user", content: "hi" }],
    }),
  });
  assert.equal(jsonRes.status, 200);
  assert.equal((await jsonRes.json()).model, "claude-sonnet-4-5");
  assert.equal(received.at(-1).url, "/anthropic/v1/messages");
  assert.equal(received.at(-1).headers["x-api-key"], "sk-ant-upstream-secret");
  assert.equal(received.at(-1).headers["anthropic-beta"], "prompt-caching-2024-07-31");
  assert.equal(received.at(-1).headers["x-team"], "core-ai");

  // Streamed Anthropic SSE accumulates input_tokens (message_start) + output_tokens (message_delta).
  const sseRes = await fetch(new URL("/v1/messages", origin), {
    method: "POST",
    headers: {
      "x-api-key": project.apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "claude-default",
      max_tokens: 128,
      stream: true,
      messages: [{ role: "user", content: "stream" }],
    }),
  });
  assert.equal(sseRes.status, 200);
  assert.equal(await sseRes.text(), anthropicSse);

  const state = await callAdmin("/state");
  const sseCall = state.calls[0];
  assert.equal(sseCall.inputTokens, 18);
  assert.equal(sseCall.outputTokens, 22);
  assert.equal(sseCall.tokens, 40);
  assert.equal(typeof sseCall.ttft, "number");

  const jsonCall = state.calls[1];
  assert.equal(jsonCall.inputTokens, 20);
  assert.equal(jsonCall.outputTokens, 30);
  assert.equal(jsonCall.tokens, 50);

  // Project usage reflects both JSON (50) and SSE (40) = 90 tokens.
  const projState = state.projects.find((p) => p.id === project.id);
  assert.equal(projState.usage.dayTokens, 90);

  // Admin export/import roundtrip over HTTP preserves secrets and merges cleanly.
  const exported = await callAdmin("/export");
  assert.equal(exported.version, 1);
  assert.equal(exported.providers.length, 1);
  assert.equal(exported.routes.length, 1);
  assert.doesNotMatch(JSON.stringify(exported), /sk-ant-upstream-secret/);

  exported.projects[0].rpmLimit = 25;
  const imported = await callAdmin("/import", "POST", exported);
  assert.equal(imported.providers.updated, 1);
  assert.equal(imported.routes.updated, 1);
  assert.equal(imported.projects.updated, 1);
  assert.equal(imported.createdKeys.length, 0);
  assert.equal(store.getProvider(claude.id).apiKey, "sk-ant-upstream-secret");
});
