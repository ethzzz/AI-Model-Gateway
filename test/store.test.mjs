import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Store } from "../server/store/index.mjs";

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
});
