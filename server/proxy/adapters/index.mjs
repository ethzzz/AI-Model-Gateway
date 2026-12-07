import { openaiAdapter } from "./openai.mjs";

const registry = new Map([
  ["openai-compatible", openaiAdapter],
]);

export function resolveAdapter(provider) {
  return registry.get(provider?.protocol) ?? openaiAdapter;
}
