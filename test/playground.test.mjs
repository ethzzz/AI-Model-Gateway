import assert from "node:assert/strict";
import test from "node:test";
import {
  buildConversationPayload,
  examples,
  extractAssistantReply,
  parseSseEvent,
  readStream,
} from "../src/features/playground/playgroundRequest.js";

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
    `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 12 } } })}\n\n`,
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
