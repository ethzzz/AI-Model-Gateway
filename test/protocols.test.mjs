import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { extractAnthropicUsage } from "../server/proxy/adapters/anthropic.mjs";
import { resolveAdapter } from "../server/proxy/adapters/index.mjs";
import { Store } from "../server/store/index.mjs";

test("provider customHeaders validation blocks forbidden headers and CRLF injection", (context) => {
  const dir = mkdtempSync(join(tmpdir(), "mgw-headers-"));
  const store = new Store(dir, "88".repeat(32));
  context.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  assert.throws(
    () => store.saveProvider({
      name: "BadAuth",
      preset: "custom",
      baseUrl: "http://127.0.0.1:8080/v1",
      customHeaders: { Authorization: "Bearer leak" },
    }),
    /网关自动管理/,
  );

  assert.throws(
    () => store.saveProvider({
      name: "BadKey",
      preset: "custom_anthropic",
      baseUrl: "http://127.0.0.1:8080/v1",
      customHeaders: { "X-Api-Key": "leak" },
    }),
    /网关自动管理/,
  );

  assert.throws(
    () => store.saveProvider({
      name: "BadCRLF",
      preset: "custom",
      baseUrl: "http://127.0.0.1:8080/v1",
      customHeaders: { "X-Test": "ok\r\nInjected: 1" },
    }),
    /值无效/,
  );

  const saved = store.saveProvider({
    name: "OpenRouter",
    preset: "custom",
    baseUrl: "http://127.0.0.1:8080/v1",
    customHeaders: { "HTTP-Referer": "https://app.example", "X-Title": "Model Gateway" },
  });
  const loaded = store.getProvider(saved.id);
  assert.deepEqual(loaded.customHeaders, { "HTTP-Referer": "https://app.example", "X-Title": "Model Gateway" });
  assert.equal(loaded.protocol, "openai-compatible");

  // Clearing custom headers with {} removes them cleanly.
  store.saveProvider({
    name: "OpenRouter",
    preset: "custom",
    baseUrl: "http://127.0.0.1:8080/v1",
    customHeaders: {},
  }, saved.id, true);
  assert.deepEqual(store.getProvider(saved.id).customHeaders, {});
});

test("resolveAdapter selects anthropic vs openai-compatible and extractAnthropicUsage parses events", () => {
  assert.equal(resolveAdapter({ preset: "anthropic" }).id, "anthropic");
  assert.equal(resolveAdapter({ preset: "custom_anthropic" }).id, "anthropic");
  assert.equal(resolveAdapter({ preset: "openai" }).id, "openai-compatible");
  assert.equal(resolveAdapter({ preset: "deepseek" }).id, "openai-compatible");

  assert.deepEqual(
    extractAnthropicUsage({ usage: { input_tokens: 40, output_tokens: 15 } }),
    { total: 55, input: 40, output: 15 },
  );
  assert.deepEqual(
    extractAnthropicUsage({ type: "message_start", message: { usage: { input_tokens: 18 } } }),
    { total: null, input: 18, output: null },
  );
  assert.deepEqual(
    extractAnthropicUsage({ type: "message_delta", usage: { output_tokens: 22 } }),
    { total: null, input: null, output: 22 },
  );
});
