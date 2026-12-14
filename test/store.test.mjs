import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { calculateCallCost } from "../server/core.mjs";
import { extractUsage } from "../server/proxy/adapters/openai.mjs";
import { Store } from "../server/store/index.mjs";

test("extractUsage parses Chat Completions and Responses token breakdowns", () => {
  assert.deepEqual(
    extractUsage({ usage: { prompt_tokens: 12, completion_tokens: 34, total_tokens: 46 } }),
    { total: 46, input: 12, output: 34 },
  );
  assert.deepEqual(
    extractUsage({ response: { usage: { input_tokens: 100, output_tokens: 25 } } }),
    { total: 125, input: 100, output: 25 },
  );
  assert.deepEqual(extractUsage({}), { total: null, input: null, output: null });
});

test("store lists projects with aliases, filters calls, and prunes calls in batches", (context) => {
  const dir = mkdtempSync(join(tmpdir(), "mgw-store-"));
  const store = new Store(dir, "11".repeat(32), { calls: { maxCalls: 5, pruneInterval: 2 } });
  context.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const provider = store.saveProvider({ name: "Local", preset: "custom", baseUrl: "http://127.0.0.1:8080/v1" });
  store.saveRoute({ alias: "chat-a", api: "chat/completions", providerId: provider.id, upstreamModel: "m-a" });
  store.saveRoute({ alias: "chat-b", api: "chat/completions", providerId: provider.id, upstreamModel: "m-b" });

  const p1 = store.saveProject({ name: "Alpha", aliases: ["chat-b", "chat-a"] });
  const p2 = store.saveProject({ name: "Beta", aliases: ["chat-a"] });
  const state = store.state();
  assert.deepEqual(state.projects.find((p) => p.id === p1.id).aliases, ["chat-a", "chat-b"]);
  assert.deepEqual(state.projects.find((p) => p.id === p2.id).aliases, ["chat-a"]);

  const now = Date.now();
  for (let i = 1; i <= 8; i += 1) {
    store.recordCall({
      time: now + i,
      project: i % 2 === 0 ? "Beta" : "Alpha",
      alias: i % 3 === 0 ? "chat-b" : "chat-a",
      provider: "Local",
      api: "chat/completions",
      status: i === 7 ? 502 : 200,
      duration: 10 + i,
      tokens: 10,
    });
  }

  // Batched pruning (maxCalls=5, pruneInterval=2) ran at write #8.
  assert.equal(store.listCalls({ limit: 20 }).length, 5);
  assert.equal(store.listCalls({ status: "error" }).length, 1);
  assert.equal(store.listCalls({ status: 502 })[0].status, 502);
  assert.equal(store.listCalls({ status: "ok" }).length, 4);
  assert.equal(store.listCalls({ project: "Beta" }).every((c) => c.project === "Beta"), true);
  assert.equal(store.listCalls({ alias: "chat-b" }).every((c) => c.alias === "chat-b"), true);
  assert.equal(store.listCalls({ limit: 2, offset: 1 }).length, 2);

  const paged = store.queryCalls({ limit: 2, offset: 1 });
  assert.equal(paged.total, 5);
  assert.equal(paged.calls.length, 2);
});

test("calculateCallCost handles free, priced, unpriced, and input-only targets", () => {
  assert.equal(calculateCallCost({ inputPrice: null, outputPrice: null }, { inputTokens: 1000, outputTokens: 500 }), null);
  assert.equal(calculateCallCost({ inputPrice: 0, outputPrice: 0 }, { inputTokens: 1000, outputTokens: 500 }), 0);
  assert.equal(calculateCallCost({ inputPrice: 0, outputPrice: 0 }, { tokens: null }), 0);
  assert.equal(calculateCallCost({ inputPrice: 1, outputPrice: 2 }, { inputTokens: 500_000, outputTokens: 250_000 }), 1);
  assert.equal(calculateCallCost({ inputPrice: 0.5, outputPrice: null }, { tokens: 200_000 }), 0.1);
});

test("store persists route strategy, pricing, call costs, project usage costs, and topology compatibility", (context) => {
  const dir = mkdtempSync(join(tmpdir(), "mgw-cost-"));
  const store = new Store(dir, "22".repeat(32));
  context.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const p1 = store.saveProvider({ name: "GLM", preset: "zhipu", apiKey: "k1" });
  const p2 = store.saveProvider({ name: "SiliconFlow", preset: "siliconflow", apiKey: "k2" });
  store.saveRoute({
    alias: "free-pool",
    api: "chat/completions",
    providerId: p1.id,
    upstreamModel: "glm-4.5-flash",
    strategy: "round_robin",
    inputPrice: 0,
    outputPrice: 0,
    fallbacks: [{ providerId: p2.id, upstreamModel: "Qwen/Qwen2.5-7B-Instruct", inputPrice: 0, outputPrice: 0 }],
  });
  store.saveRoute({
    alias: "paid-chat",
    api: "chat/completions",
    providerId: p1.id,
    upstreamModel: "glm-4-plus",
    inputPrice: 2,
    outputPrice: 8,
  });

  const proj = store.saveProject({ name: "App", aliases: ["free-pool", "paid-chat"] });
  const now = Date.now();
  store.recordCall({
    time: now,
    project: "App",
    alias: "free-pool",
    provider: "GLM",
    api: "chat/completions",
    status: 200,
    duration: 120,
    tokens: 500,
    inputTokens: 300,
    outputTokens: 200,
    cost: 0,
  });
  store.recordCall({
    time: now + 1,
    project: "App",
    alias: "paid-chat",
    provider: "GLM",
    api: "chat/completions",
    status: 200,
    duration: 240,
    tokens: 1500,
    inputTokens: 1000,
    outputTokens: 500,
    cost: 0.006,
  });
  store.recordProjectUsage(proj.id, { requests: 1, tokens: 500, cost: 0 }, now);
  store.recordProjectUsage(proj.id, { requests: 1, tokens: 1500, cost: 0.006 }, now);

  const state = store.state(now);
  assert.equal(state.summary.cost, 0.006);
  assert.equal(state.summary.pricedCalls, 2);
  assert.equal(state.summary.freeCalls, 1);

  const usage = store.getProjectUsage(proj.id, now);
  assert.equal(usage.dayCost, 0.006);
  assert.equal(usage.monthCost, 0.006);

  const history = store.getProjectUsageHistory(proj.id, now);
  assert.equal(history.at(-1).cost, 0.006);

  // Topology export & import preserves strategy and pricing, and stays compatible with legacy v2 exports.
  const exported = store.exportTopology();
  const exportedPool = exported.routes.find((r) => r.alias === "free-pool");
  assert.equal(exportedPool.strategy, "round_robin");
  assert.equal(exportedPool.inputPrice, 0);
  assert.equal(exportedPool.fallbacks[0].outputPrice, 0);

  const dir2 = mkdtempSync(join(tmpdir(), "mgw-cost-import-"));
  const store2 = new Store(dir2, "33".repeat(32));
  context.after(() => {
    store2.close();
    rmSync(dir2, { recursive: true, force: true });
  });
  store2.importTopology(exported);
  const importedPool = store2.state().routes.find((r) => r.alias === "free-pool");
  assert.equal(importedPool.strategy, "round_robin");
  assert.equal(importedPool.inputPrice, 0);
  assert.equal(importedPool.fallbacks[0].outputPrice, 0);
});
