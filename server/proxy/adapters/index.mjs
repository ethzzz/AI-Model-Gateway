import { PROVIDERS } from "../../core.mjs";
import { anthropicAdapter } from "./anthropic.mjs";
import { openaiAdapter } from "./openai.mjs";

const registry = new Map([
  ["openai-compatible", openaiAdapter],
  ["anthropic", anthropicAdapter],
]);

export function resolveAdapter(provider) {
  const protocol = provider?.protocol ?? PROVIDERS[provider?.preset]?.protocol ?? "openai-compatible";
  return registry.get(protocol) ?? openaiAdapter;
}
