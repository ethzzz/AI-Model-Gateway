import assert from "node:assert/strict";
import test from "node:test";
import { batchQuality } from "../server/playground-quality.ts";

test("quality counts checked calls once, excludes skipped assertions and keeps missing samples distinct", () => {
  const a = { meta: { outcome: "success", duration: 30, usage: { total: 0 }, checks: [
    { status: "pass", kind: "assertion" }, { status: "skip", kind: "assertion" },
    { status: "fail", label: "总耗时增幅 ≤ 5%" }, { status: "fail", kind: "performance" },
  ] } };
  const b = { meta: { outcome: "failed", duration: 400 } };
  const current = { results: { a, b } };
  const baseline = { results: { a, b: a } };
  assert.deepEqual(batchQuality([{ current, baseline }, { current: null }]), {
    calls: 2, successes: 1, assertions: 1, passed: 1, compared: 1, degraded: 1,
    skipped: 1, unfinished: 1, newFailures: 1, unchecked: 0, changedTargets: 0, duration: 30, ttft: null, tokens: 0,
  });
});
import {
  buildConversationPayload,
  buildReplayCurl,
  examples,
  extractAssistantReply,
  formatTurnText,
  isNearBottom,
  parseSseEvent,
  playgroundRequestBody,
  readStream,
  runModelCall,
} from "../src/features/playground/playgroundRequest.js";
import {
  canReplayPlaygroundRequest,
  captureChatRequest,
  capturePlaygroundRequest,
  emptyPlaygroundProject,
  updateChatReply,
  updateProjectMode,
} from "../src/features/playground/playgroundSession.js";
import { formatToolArguments } from "../src/features/playground/playgroundTools.js";
import { checkResponse, compareCaseRuns, executeCaseBatch } from "../src/features/playground/playgroundBatch.ts";

test("case assertions use exact function names, nested JSON values and inclusive growth limits", () => {
  const rules = { keyword: "items", jsonPath: "items.0.enabled", expected: "false", tool: "lookup", duration: 10, ttft: 0, tokens: 20 };
  const response = {
    text: '{"items":[{"enabled":false}]}', toolCalls: [{ name: "lookup_extra" }, { name: "lookup" }],
    meta: { outcome: "success", duration: 110, ttft: 5, usage: { total: 13 } },
  };
  const baseline = { outcome: "success", duration: 100, ttft: 0, usage: { total: 10 } };
  const statuses = (result, before) => checkResponse(rules, result, before).map(({ status }) => status);
  assert.deepEqual(statuses(response, baseline), ["pass", "pass", "pass", "pass", "skip", "fail"]);
  assert.deepEqual(statuses({ ...response, text: "invalid", toolCalls: [{ name: "lookup_extra" }] }),
    ["fail", "fail", "fail", "skip", "skip", "skip"]);
  assert.deepEqual(statuses({ ...response, meta: { outcome: "failed" } }, baseline), Array(6).fill("skip"));
  assert.equal(checkResponse({ jsonPath: "items.0.enabled" }, response)[0].status, "pass");
  assert.equal(checkResponse({ jsonPath: "items.0.missing" }, response)[0].status, "fail");
  assert.equal(checkResponse({ jsonPath: "items.0.enabled", expected: '"false"' }, response)[0].status, "fail");
});

test("batch compares each side against its own baseline and preserves missing metrics", () => {
  const baseline = { results: {
    a: { meta: { outcome: "success", duration: 20, ttft: 0, usage: { total: 8 } } },
    b: { meta: { outcome: "failed", duration: 30, ttft: null, usage: null } },
  } };
  const current = { results: {
    a: { meta: { outcome: "incomplete", duration: 35, ttft: 5, usage: { total: 0 } } },
    b: { meta: { outcome: "success", duration: 20, ttft: 7, usage: { total: 9 } } },
  } };
  assert.deepEqual(compareCaseRuns(baseline, current), [
    { slot: "a", before: "success", after: "incomplete", duration: 15, ttft: 5, tokens: -8 },
    { slot: "b", before: "failed", after: "success", duration: -10, ttft: null, tokens: null },
  ]);
  assert.deepEqual(compareCaseRuns(null, current)[0],
    { slot: "a", before: null, after: "incomplete", duration: null, ttft: null, tokens: null });
});

test("batch continues after a case error and stops queued cases after cancellation", async () => {
  const controller = new AbortController();
  const items = ["broken", "complete", "in-flight", "queued"].map((id) => ({ id }));
  const calls = [];
  const updates = [];
  const report = { comparison: [{ slot: "a", after: "success" }] };
  await executeCaseBatch(items, controller.signal, async ({ id }, signal) => {
    calls.push(id);
    if (id === "broken") throw new Error("case missing");
    if (id === "complete") return report;
    controller.abort();
    signal.throwIfAborted();
  }, (id, change) => updates.push({ id, ...change }));
  assert.deepEqual(calls, ["broken", "complete", "in-flight"]);
  assert.deepEqual(updates, [
    { id: "broken", status: "running" }, { id: "broken", status: "error", error: "case missing" },
    { id: "complete", status: "running" }, { id: "complete", status: "done", ...report },
    { id: "in-flight", status: "running" }, { id: "in-flight", status: "stopped" },
    { id: "queued", status: "stopped" },
  ]);
});

test("form parameters are mapped per protocol and the preview matches the submitted body", async () => {
  const history = [{ role: "user", content: "Hi" }];
  const generation = { temperature: "0", top_p: "0.85", maxTokens: "256" };
  const shared = { temperature: 0, top_p: 0.85 };
  assert.deepEqual(buildConversationPayload("chat/completions", history, { stream: false, generation }),
    { messages: history, stream: false, max_completion_tokens: 256, ...shared });
  assert.deepEqual(buildConversationPayload("messages", history, { stream: false, generation }),
    { messages: history, stream: false, max_tokens: 256, ...shared });
  const payload = buildConversationPayload("responses", history, { stream: false, generation });
  assert.deepEqual(payload, { input: history, stream: false, max_output_tokens: 256, ...shared });
  assert.throws(() => buildConversationPayload("messages", history, { generation: { temperature: "1.1" } }), /Temperature/);
  assert.throws(() => buildConversationPayload("responses", history, { generation: { top_p: "-0.5" } }), /Top P/);
  assert.throws(() => buildConversationPayload("chat/completions", history, { generation: { maxTokens: "1.5" } }), /正整数/);

  const snapshot = capturePlaygroundRequest({ alias: "responses", api: "responses", providerId: "provider", upstreamModel: "upstream" }, "project", payload);
  const preview = JSON.stringify(playgroundRequestBody(snapshot));
  const result = await runModelCall({
    ...snapshot,
    request: async (path, { data }) => {
      assert.equal(path, "/playground");
      assert.equal(JSON.stringify(data), preview);
      return Response.json({ output_text: "Hi" });
    },
  });
  assert.equal(result.meta.outcome, "success");
});

test("JSON replies expose function calls separately and tool examples match each protocol", () => {
  const args = { city: "上海" };
  const cases = [
    ["chat/completions", { choices: [{ message: { tool_calls: [{ id: "chat-id", function: { name: "lookup_city", arguments: JSON.stringify(args) } }] } }] }, "chat-id"],
    ["messages", { content: [{ type: "tool_use", id: "claude-id", name: "lookup_city", input: args }] }, "claude-id"],
    ["responses", { output: [{ type: "function_call", call_id: "response-id", name: "lookup_city", arguments: JSON.stringify(args) }] }, "response-id"],
  ];
  for (const [api, data, id] of cases) {
    const result = extractAssistantReply(api, data);
    assert.equal(result.text, "");
    assert.equal(result.toolCalls.length, 1);
    assert.equal(result.toolCalls[0].id, id);
    assert.equal(result.toolCalls[0].name, "lookup_city");
    assert.equal(formatToolArguments(result.toolCalls[0].arguments), JSON.stringify(args, null, 2));
    assert.deepEqual(result.toolCalls[0].events, []);
    const example = JSON.parse(examples(api, true));
    assert.equal(example.stream, true);
    assert.equal((example.tools[0].function ?? example.tools[0]).name, "lookup_city");
    if (api === "responses") assert.equal(typeof example.input, "string");
  }
  assert.equal(formatToolArguments('{"city":'), '{"city":');
});

test("SSE assembles parallel Chat Completions tool calls without mixing their arguments", async () => {
  const event = (data) => `data: ${JSON.stringify(data)}\n\n`;
  const chunk = (toolCalls) => event({ choices: [{ index: 0, delta: { tool_calls: toolCalls } }] });
  const raw = chunk([
    { index: 0, id: "a", function: { name: "lookup_city", arguments: '{"city":' } },
    { index: 1, id: "b", function: { name: "lookup_date", arguments: '{"day":' } },
  ]) + chunk([{ index: 1, function: { arguments: '"Friday"}' } }, { index: 0, function: { arguments: '"Shanghai"}' } }])
    + event({ choices: [{ index: 0, finish_reason: "tool_calls" }] }) + "data: [DONE]\n\n";
  const result = await readStream(new Response(raw), undefined, { api: "chat/completions" });
  assert.equal(result.ttft, null);
  assert.equal(result.issue, null);
  assert.deepEqual(result.toolCalls.map((call) => [call.id, call.name, JSON.parse(call.arguments)]), [
    ["a", "lookup_city", { city: "Shanghai" }], ["b", "lookup_date", { day: "Friday" }],
  ]);
  assert.deepEqual(result.toolCalls[1].events.map((entry) => entry.type), ["delta.tool_calls", "delta.tool_calls", "finish_reason"]);
});

test("Responses and Messages retain parsed tool arguments and their native SSE event names", async () => {
  const stream = (events) => new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
  const item = { type: "function_call", id: "fc-1", call_id: "call-1", name: "lookup_city", arguments: '{"city":"Shanghai"}' };
  const responses = await readStream(stream([
    { type: "response.output_item.added", output_index: 0, item: { ...item, arguments: "" } },
    { type: "response.function_call_arguments.delta", output_index: 0, item_id: item.id, delta: '{"city":' },
    { type: "response.function_call_arguments.done", output_index: 0, item_id: item.id, arguments: item.arguments },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { output: [item] } },
  ]), undefined, { api: "responses" });
  assert.equal(responses.toolCalls.length, 1);
  assert.equal(responses.toolCalls[0].id, "call-1");
  assert.equal(responses.toolCalls[0].arguments, item.arguments);
  assert.equal(responses.toolCalls[0].events[1].type, "response.function_call_arguments.delta");
  assert.equal(responses.toolCalls[0].events.at(-1).type, "response.completed");

  const messages = await readStream(stream([
    { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu-1", name: "lookup_city", input: {} } },
    { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"city":' } },
    { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '"Shanghai"}' } },
    { type: "content_block_stop", index: 2 },
    { type: "message_stop" },
  ]), undefined, { api: "messages" });
  assert.equal(messages.issue, null);
  assert.equal(messages.toolCalls[0].arguments, item.arguments);
  assert.deepEqual(messages.toolCalls[0].events.map((entry) => entry.type), ["content_block_start", "content_block_delta", "content_block_delta", "content_block_stop"]);
});

test("retry snapshots retain the original request and replace only the failed reply", () => {
  const route = {
    alias: "chat", api: "messages", providerId: "primary", upstreamModel: "one",
    fallbacks: [{ providerId: "backup", upstreamModel: "two" }],
  };
  const history = [
    { id: "u1", role: "user", content: "earlier question" },
    { id: "a1", role: "assistant", text: "earlier answer", meta: { outcome: "success" } },
  ];
  const snapshot = captureChatRequest(route, "project-a", history, "question to retry", { system: "old system", stream: false });
  const failed = { id: "a2", role: "assistant", snapshot, error: "failed" };
  const chat = {
    system: "new system", stream: true, prompt: "current draft",
    turns: [...history, { id: "u2", role: "user", content: "question to retry" }, failed],
  };
  const retried = updateChatReply(chat, "a2", (turn) => ({ ...turn, text: "recovered", error: "" }));
  assert.deepEqual(retried.turns.map(({ id }) => id), ["u1", "a1", "u2", "a2"]);
  assert.equal(retried.turns.at(-1).snapshot, snapshot);
  assert.equal(retried.prompt, "current draft");
  assert.deepEqual(snapshot.payload, {
    system: "old system", stream: false, max_tokens: 1024,
    messages: [
      { role: "user", content: "earlier question" },
      { role: "assistant", content: "earlier answer" },
      { role: "user", content: "question to retry" },
    ],
  });
  assert.equal(canReplayPlaygroundRequest(snapshot, "project-a", [route]), true);
  assert.equal(canReplayPlaygroundRequest(snapshot, "project-b", [route]), false);
  assert.equal(canReplayPlaygroundRequest(snapshot, "project-a", []), false);
  assert.equal(canReplayPlaygroundRequest(snapshot, "project-a", [{ ...route, upstreamModel: "remapped" }]), false);
});

test("comparison cURL uses the captured protocol and alias with a project key placeholder", () => {
  const route = { alias: "claude", api: "messages", providerId: "provider-id", upstreamModel: "real-model" };
  const content = "你好\nIt's $HOME and `literal`";
  const payload = buildConversationPayload(route.api, [{ role: "user", content }], { system: "Original", stream: true });
  const snapshot = capturePlaygroundRequest(route, "project-id", payload);
  const curl = buildReplayCurl("https://user:token@gateway.example/ai-gateway/v1/?key=secret#fragment", snapshot);
  assert.match(curl, /^curl --no-buffer --request POST 'https:\/\/gateway\.example\/ai-gateway\/v1\/messages'/);
  assert.match(curl, /Authorization: Bearer <PROJECT_API_KEY>/);
  assert.doesNotMatch(curl, /project-id|provider-id|real-model|key=secret|user:token|expectedTargets/);
  const lastArg = curl.split("\n").at(-1).trimStart().slice("--data-binary ".length);
  assert.ok(lastArg.startsWith("'") && lastArg.endsWith("'"));
  assert.deepEqual(JSON.parse(lastArg.slice(1, -1).replaceAll("'\"'\"'", "'")), { ...payload, model: "claude" });
  assert.doesNotMatch(buildReplayCurl("http://localhost/v1", { ...snapshot, payload: { ...payload, stream: false } }), /--no-buffer/);
});

test("project workspaces keep independent conversation and JSON drafts", () => {
  const initial = { projectId: "", tab: null, projects: new Map() };
  const chat = updateProjectMode(initial, "a", "chat", (current) => ({ ...current, prompt: "A draft" }));
  const a = updateProjectMode(chat, "a", "json", (current) => ({ ...current, drafts: new Map([["api:model", ""]]) }));
  const b = updateProjectMode(a, "b", "json", (current) => ({ ...current, drafts: new Map([["api:model", "{invalid draft"]]) }));
  assert.equal(b.projects.get("a").chat.prompt, "A draft");
  assert.equal(b.projects.get("a").json.drafts.get("api:model"), "");
  assert.equal(b.projects.get("b").chat.prompt, "");
  assert.equal(b.projects.get("b").json.drafts.get("api:model"), "{invalid draft");
  assert.equal(b.projects.has(""), false);
  assert.equal(emptyPlaygroundProject.json.drafts.size, 0);
  assert.equal(initial.projects.size, 0);
});

test("buildConversationPayload formats chat/completions, messages, and responses with system prompt", () => {
  const history = [
    { role: "user", content: "你好" },
    { role: "assistant", content: "你好！" },
    { role: "user", content: "继续" },
  ];

  assert.deepEqual(
    buildConversationPayload("chat/completions", history, { system: "简洁回答", stream: true }),
    { messages: [{ role: "system", content: "简洁回答" }, ...history], stream: true },
  );

  assert.deepEqual(
    buildConversationPayload("messages", history, { system: "简洁回答", stream: false }),
    { max_tokens: 1024, system: "简洁回答", messages: history, stream: false },
  );

  assert.deepEqual(
    buildConversationPayload("responses", history, { system: "简洁回答", stream: true }),
    { input: history, instructions: "简洁回答", stream: true },
  );
});

test("extractAssistantReply and parseSseEvent handle OpenAI, Anthropic, and Responses payloads", () => {
  const openaiReply = extractAssistantReply("chat/completions", {
    choices: [{ message: { content: "Hi!" } }],
    usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
  });
  assert.equal(openaiReply.text, "Hi!");
  assert.deepEqual(openaiReply.usage, { input: 4, output: 2, total: 6 });

  const anthropicReply = extractAssistantReply("messages", {
    content: [{ type: "text", text: "Hello " }, { type: "text", text: "Claude" }],
    usage: { input_tokens: 10, output_tokens: 5 },
  });
  assert.equal(anthropicReply.text, "Hello Claude");
  assert.deepEqual(anthropicReply.usage, { input: 10, output: 5, total: 15 });

  const responsesReply = extractAssistantReply("responses", {
    output_text: "Done",
    usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 },
  });
  assert.equal(responsesReply.text, "Done");
  assert.deepEqual(responsesReply.usage, { input: 7, output: 3, total: 10 });

  assert.equal(parseSseEvent({ choices: [{ delta: { content: "A" } }] }).delta, "A");
  assert.equal(parseSseEvent({ type: "content_block_delta", delta: { text: "B" } }).delta, "B");
  assert.equal(parseSseEvent({ type: "response.output_text.delta", delta: "C" }).delta, "C");

  const toolSample = JSON.parse(examples("messages", true));
  assert.equal(toolSample.tools[0].name, "lookup_city");
});

test("readStream accumulates Anthropic SSE text deltas and input/output usage", async () => {
  const sseText = [
    `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 12, output_tokens: 0 } } })}\n\n`,
    `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "你好" } })}\n\n`,
    `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "世界" } })}\n\n`,
    `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", usage: { output_tokens: 8 } })}\n\n`,
  ].join("");

  const response = new Response(sseText, { headers: { "Content-Type": "text/event-stream" } });
  const updates = [];
  const final = await readStream(response, (u) => updates.push(u));
  assert.equal(final.text, "你好世界");
  assert.deepEqual(final.usage, { input: 12, output: 8, total: 20 });
  assert.equal(typeof final.ttft, "number");
  assert.ok(updates.length >= 1);
});

test("formatTurnText renders user content and assistant streaming/raw states", () => {
  assert.equal(formatTurnText({ role: "user", content: "你好，请翻译这句话" }), "你好，请翻译这句话");
  assert.equal(formatTurnText({ role: "user", content: "多行\n输入" }, true), "多行\n输入");
  assert.equal(formatTurnText({ role: "assistant", text: "", pending: true }), "思考中…");
  assert.equal(formatTurnText({ role: "assistant", text: "Hello", raw: "{\"raw\":1}", pending: false }), "Hello");
  assert.equal(formatTurnText({ role: "assistant", text: "Hello", raw: "{\"raw\":1}", pending: false }, true), "{\"raw\":1}");
});

test("stream timing starts at submission and waits for the first visible text", async () => {
  const encoder = new TextEncoder();
  const result = new Response(new ReadableStream({
    start(controller) {
      for (const chunk of [
        'event: message_start\r\ndata: {"type":"message_start"}\r\n\r\n',
        'data: {"type":"content_block_delta","delta":{"text":" "}}\n\n',
        'data: {"type":"content_block_delta","delta":{"text":"visible"}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  }));
  const updates = [];
  const final = await readStream(result, (update) => updates.push(update), { api: "messages", startedAt: 100, now: () => 375 });
  assert.equal(updates[0].ttft, null);
  assert.equal(updates[1].ttft, null);
  assert.equal(final.ttft, 275);
  assert.equal(final.text, " visible");
  assert.equal(final.issue, null);
});

test("playground diagnostics distinguish HTTP success from response failure for JSON and SSE", async () => {
  const headers = {
    "X-Request-Id": "debug-123",
    "X-Gateway-Fallback": "1",
    "X-Gateway-Upstream-Provider": encodeURIComponent("备用供应商"),
    "X-Gateway-Upstream-Model": "backup-model",
  };
  const route = { alias: "chat", api: "responses" };
  const run = (response, stream) => runModelCall({
    request: async (path, options) => {
      assert.equal(path, "/playground");
      assert.equal(options.rawResponse, true);
      return response;
    },
    route,
    payload: { stream },
  });
  const jsonFailure = await run(Response.json({ status: "failed", error: { message: "failure" } }, { headers }), false);
  assert.equal(jsonFailure.meta.outcome, "failed");
  assert.equal(jsonFailure.meta.ttft, null);
  assert.equal(jsonFailure.meta.status, 200);
  assert.equal(jsonFailure.meta.fallback, true);
  assert.equal(jsonFailure.meta.requestId, "debug-123");
  assert.equal(jsonFailure.meta.provider, "备用供应商");
  assert.equal(jsonFailure.meta.model, "backup-model");

  const streamHeaders = { ...headers, "Content-Type": "text/event-stream" };
  const partial = 'data: {"type":"response.output_text.delta","delta":"partial"}\n\n';
  const failed = await run(new Response(partial + 'event: response.failed\ndata: {"type":"response.failed"}\n\n', { headers: streamHeaders }), true);
  assert.equal(failed.meta.outcome, "failed");
  assert.equal(failed.meta.status, 200);
  assert.equal(failed.meta.fallback, true);
  assert.equal(failed.text, "partial");
  assert.match(failed.raw, /response.failed/);
  const interrupted = await run(new Response(partial, { headers: streamHeaders }), true);
  assert.equal(interrupted.meta.outcome, "incomplete");
  const incomplete = await run(new Response(partial + 'data: {"type":"response.incomplete"}\n\n', { headers: streamHeaders }), true);
  assert.equal(incomplete.meta.outcome, "incomplete");
  const complete = await run(new Response(partial + 'data: {"type":"response.completed"}\n\n', { headers: streamHeaders }), true);
  assert.equal(complete.meta.outcome, "success");
});

test("isNearBottom detects sticky bottom threshold for streaming auto-scroll", () => {
  assert.equal(isNearBottom({ scrollHeight: 1000, scrollTop: 500, clientHeight: 500 }), true);
  assert.equal(isNearBottom({ scrollHeight: 1000, scrollTop: 465, clientHeight: 500 }), true);
  assert.equal(isNearBottom({ scrollHeight: 1000, scrollTop: 400, clientHeight: 500 }), false);
});
