import type { CaseRun, CheckKind, ResultMeta, RuleCheck } from "../../../server/playground-types.ts";

const SIDES = ["a", "b"] as const;

export const thresholds = { duration: "总耗时", ttft: "首字延迟", tokens: "Token" };

type Threshold = keyof typeof thresholds;
type CaseRules = Partial<Record<Threshold, number>> & {
  keyword?: string;
  tool?: string;
  jsonPath?: string;
  expected?: string;
};

interface ModelResult {
  text?: string;
  toolCalls?: { name: string }[];
  meta: ResultMeta;
}

function matchesJson(text: string, path: string, expected?: string) {
  try {
    let value: unknown = JSON.parse(text);
    for (const key of path.split(".")) {
      if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return false;
      value = (value as Record<string, unknown>)[key];
    }
    return expected === undefined || value === JSON.parse(expected);
  } catch {
    return false;
  }
}

export function checkResponse(rules: CaseRules, result: ModelResult, baseline?: ResultMeta | null) {
  const checks: RuleCheck[] = [];
  const { text = "", toolCalls = [], meta } = result;
  function add(label: string, passed: boolean | null, kind: CheckKind = "assertion") {
    let status: RuleCheck["status"] = passed ? "pass" : "fail";
    if (meta.outcome !== "success" || passed === null) status = "skip";
    checks.push({ status, label, kind });
  }
  if (rules.keyword) add(`包含「${rules.keyword}」`, text.includes(rules.keyword));
  if (rules.jsonPath) {
    const label = rules.expected === undefined ? "存在" : "= " + rules.expected;
    add(`JSON ${rules.jsonPath} ${label}`, matchesJson(text, rules.jsonPath, rules.expected));
  }
  if (rules.tool) add(`调用 ${rules.tool}`, toolCalls.some(({ name }) => name === rules.tool));
  for (const key of Object.keys(thresholds) as Threshold[]) {
    const title = thresholds[key];
    if (rules[key] === undefined) continue;
    const before = key === "tokens" ? baseline?.usage?.total : baseline?.[key];
    const after = key === "tokens" ? meta.usage?.total : meta[key];
    const comparable = baseline?.outcome === "success" && before != null && before > 0 && after != null && Number.isFinite(after);
    add(`${title}增幅 ≤ ${rules[key]}%`, comparable ? (after - before) * 100 <= before * rules[key] : null, "performance");
  }
  return checks;
}

function delta(current: number | null | undefined, baseline: number | null | undefined) {
  if (current == null || baseline == null) return null;
  return Number.isFinite(current) && Number.isFinite(baseline) ? current - baseline : null;
}

export function compareCaseRuns(baseline: CaseRun | null | undefined, current: CaseRun) {
  return SIDES.map((slot) => {
    const reference = baseline?.results?.[slot]?.meta;
    const actual = current.results[slot].meta;
    return {
      slot,
      before: reference?.outcome ?? null,
      after: actual.outcome,
      ...(actual.checks?.length && { checks: actual.checks }),
      duration: delta(actual.duration, reference?.duration),
      ttft: delta(actual.ttft, reference?.ttft),
      tokens: delta(actual.usage?.total, reference?.usage?.total),
    };
  });
}

interface BatchResult {
  comparison: ReturnType<typeof compareCaseRuns>;
  current?: CaseRun;
  saveError?: string;
}

type BatchUpdate =
  | { status: "running" | "stopped" }
  | { status: "error"; error: string }
  | ({ status: "done" } & BatchResult);

export async function executeCaseBatch<Item extends { id: string }>(
  items: readonly Item[],
  signal: AbortSignal,
  runCase: (item: Item, signal: AbortSignal) => Promise<BatchResult | null>,
  update: (id: string, change: BatchUpdate) => void,
) {
  for (const item of items) {
    if (signal.aborted) {
      update(item.id, { status: "stopped" });
      continue;
    }
    update(item.id, { status: "running" });
    try {
      const result = await runCase(item, signal);
      update(item.id, result ? { status: "done", ...result } : { status: "stopped" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      update(item.id, signal.aborted ? { status: "stopped" } : { status: "error", error: message });
    }
  }
}
