export function examples(api, withTool = false) {
  const messages = [{ role: "user", content: "请只回复 OK。" }];
  let payload;
  if (api === "embeddings") {
    payload = { input: "模型网关连通性测试" };
  } else if (api === "responses") {
    payload = { input: messages[0].content };
  } else if (api === "messages") {
    payload = { max_tokens: 256, messages };
    if (withTool) {
      payload.messages = [{ role: "user", content: "请调用 lookup_city 查询上海的城市信息。" }];
      payload.tools = [{
        name: "lookup_city",
        description: "按名称查询城市信息",
        input_schema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
      }];
    }
    return JSON.stringify(payload, null, 2);
  } else {
    payload = { messages };
  }

  if (withTool) {
    payload.messages = [{ role: "user", content: "请调用 lookup_city 查询上海的城市信息。" }];
    payload.tools = [{
      type: "function",
      function: {
        name: "lookup_city",
        description: "按名称查询城市信息",
        parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
      },
    }];
    payload.tool_choice = "auto";
  }
  return JSON.stringify(payload, null, 2);
}

export function readPayload(mode, fields, api = "chat/completions") {
  if (mode === "text") {
    const content = fields.get("prompt").trim();
    if (!content) throw new Error("请输入消息。");
    const payload = { messages: [{ role: "user", content }], stream: fields.has("stream") };
    if (api === "messages") payload.max_tokens = 1024;
    return payload;
  }

  let payload;
  try {
    payload = JSON.parse(fields.get("json"));
  } catch {
    throw new Error("请求 JSON 的格式有误。");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("请求 JSON 必须是一个对象。");
  }
  return payload;
}

export async function readStream(response, onOutput) {
  const limit = 128 * 1024;
  let output = "";
  let truncated = false;
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    output += chunk;
    if (output.length > limit) {
      truncated = true;
      output = output.slice(-limit);
    }
    onOutput(truncated ? "【仅显示最近的流式内容】\n" + output : output);
  }
}
