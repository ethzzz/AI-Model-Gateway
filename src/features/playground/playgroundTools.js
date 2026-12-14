const MAX_TOOL_EVENTS = 80;
const MAX_EVENT_CHARS = 4096;

function list(value) {
  return Array.isArray(value) ? value : [];
}

function chatFunctions(message) {
  const calls = list(message?.tool_calls).filter((call) => call?.function);
  return calls.length || !message?.function_call ? calls : [{ index: 0, function: message.function_call }];
}

function toolCall(key, id, name, args) {
  return {
    key, id: typeof id === "string" ? id : "", name: typeof name === "string" ? name : "",
    arguments: typeof args === "string" ? args : jsonArgument(args), events: [], droppedEvents: 0,
  };
}

function jsonArgument(input) {
  return input === undefined ? "" : JSON.stringify(input);
}

export function extractToolCalls(api, data) {
  if (api === "messages") {
    return list(data?.content).flatMap((block, index) => block?.type === "tool_use"
      ? [toolCall(`block:${index}`, block.id, block.name, jsonArgument(block.input))] : []);
  }
  if (api === "responses") {
    return list(data?.output).flatMap((item, index) => item?.type === "function_call"
      ? [toolCall(`item:${index}`, item.call_id ?? item.id, item.name, item.arguments)] : []);
  }
  if (api === "chat/completions") {
    return list(data?.choices).flatMap((choice, position) => chatFunctions(choice?.message).map((call, index) =>
      toolCall(`choice:${choice?.index ?? position}:${call.index ?? index}`, call.id, call.function.name, call.function.arguments),
    ));
  }
  return [];
}

export function createToolStream(api) {
  const calls = new Map();

  function record(key, type, { id, name, nameDelta, args, delta, replaceInitial = false, detail } = {}) {
    const previous = calls.get(key) ?? toolCall(key, "", "", "");
    const hasDelta = typeof delta === "string" && delta !== "";
    const prefix = replaceInitial && !previous.hasDelta ? "" : previous.arguments;
    const value = detail ?? delta ?? args ?? "";
    const fragment = typeof value === "string" ? value : jsonArgument(value);
    const events = [...previous.events.slice(-(MAX_TOOL_EVENTS - 1)), {
      type,
      detail: fragment.length > MAX_EVENT_CHARS ? fragment.slice(0, MAX_EVENT_CHARS) + "…" : fragment,
    }];
    const nextName = name ?? (previous.name + (typeof nameDelta === "string" ? nameDelta : ""));
    calls.set(key, {
      ...toolCall(key, id ?? previous.id, nextName, args ?? (hasDelta ? prefix + delta : previous.arguments)),
      hasDelta: previous.hasDelta || hasDelta,
      events,
      droppedEvents: previous.droppedEvents + Number(previous.events.length === MAX_TOOL_EVENTS),
    });
  }

  function observe(event, type) {
    if (api === "messages") {
      const key = `block:${event.index}`;
      const block = event.content_block;
      if (type === "content_block_start" && block?.type === "tool_use") {
        record(key, type, { id: block.id, name: block.name, args: jsonArgument(block.input), detail: block.name });
      } else if (type === "content_block_delta" && event.delta?.type === "input_json_delta") {
        record(key, type, { delta: event.delta.partial_json, replaceInitial: true });
      } else if (type === "content_block_stop" && calls.has(key)) {
        record(key, type);
      }
    } else if (api === "responses") {
      const item = event.item;
      const key = `item:${event.output_index ?? item?.id ?? event.item_id}`;
      if (item?.type === "function_call" && (type === "response.output_item.added" || type === "response.output_item.done")) {
        record(key, type, { id: item.call_id ?? item.id, name: item.name, args: item.arguments, detail: item.arguments || item.name });
      } else if (type === "response.function_call_arguments.delta") {
        record(key, type, { delta: event.delta });
      } else if (type === "response.function_call_arguments.done") {
        record(key, type, { name: event.name, args: event.arguments });
      } else if (type === "response.completed" || type === "response.incomplete" || type === "response.failed") {
        for (const call of extractToolCalls(api, event.response)) {
          record(call.key, type, { id: call.id, name: call.name, args: call.arguments, detail: "" });
        }
      }
    } else if (api === "chat/completions") {
      list(event.choices).forEach((choice, position) => {
        const prefix = `choice:${choice?.index ?? position}:`;
        chatFunctions(choice?.delta).forEach((call, index) => {
          record(prefix + (call.index ?? index), "delta.tool_calls", {
            id: call.id, nameDelta: call.function.name, delta: call.function.arguments,
            detail: call.function.arguments || call.function.name,
          });
        });
        if (choice?.finish_reason === "tool_calls" || choice?.finish_reason === "function_call") {
          for (const key of calls.keys()) if (key.startsWith(prefix)) record(key, "finish_reason", { detail: choice.finish_reason });
        }
      });
    }
  }

  return { observe, snapshot: () => [...calls.values()] };
}

export function formatToolArguments(text) {
  if (!text) return "";
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}
