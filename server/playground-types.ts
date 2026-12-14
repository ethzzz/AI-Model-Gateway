export type Slot = "a" | "b";
export type Outcome = "success" | "failed" | "incomplete" | "stopped" | "pending";
export type CheckKind = "assertion" | "performance";

export interface RuleCheck {
  status: "pass" | "fail" | "skip";
  label: string;
  // Historical runs predate explicit check categories.
  kind?: CheckKind;
}

export interface ResultMeta {
  outcome: Outcome;
  model?: string;
  provider?: string;
  duration?: number | null;
  ttft?: number | null;
  usage?: { input?: number | null; output?: number | null; total?: number | null } | null;
  checks?: RuleCheck[];
}

export interface CaseRun {
  results: Record<Slot, { meta: ResultMeta }>;
}

export interface QualityRow {
  current?: CaseRun | null;
  baseline?: CaseRun | null;
  saveError?: string;
}
