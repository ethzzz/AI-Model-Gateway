import type { QualityRow } from "./playground-types.ts";

function mean(values: number[]) {
  return values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;
}

export function batchQuality(rows: Iterable<QualityRow>) {
  const quality = {
    calls: 0, successes: 0, assertions: 0, passed: 0, compared: 0, degraded: 0,
    skipped: 0, unfinished: 0, newFailures: 0, unchecked: 0, changedTargets: 0,
  };
  const durations: number[] = [];
  const firstTokens: number[] = [];
  const tokens: number[] = [];
  for (const row of rows) {
    if (!row.current || row.saveError) {
      quality.unfinished++;
      continue;
    }
    for (const slot of ["a", "b"] as const) {
      const meta = row.current.results[slot].meta;
      const before = row.baseline?.results[slot].meta;
      if ((["provider", "model"] as const).some((key) => before?.[key] && meta[key] && before[key] !== meta[key])) {
        quality.changedTargets++;
      }
      quality.calls++;
      if (meta.outcome !== "success") {
        if (before?.outcome === "success") quality.newFailures++;
        continue;
      }
      quality.successes++;
      if (meta.duration != null && Number.isFinite(meta.duration)) durations.push(meta.duration);
      if (meta.ttft != null && Number.isFinite(meta.ttft)) firstTokens.push(meta.ttft);
      const total = meta.usage?.total;
      if (total != null && Number.isFinite(total)) tokens.push(total);
      if (!meta.checks?.length) quality.unchecked++;
      let compared = false;
      let degraded = false;
      for (const check of meta.checks ?? []) {
        if (check.status === "skip") {
          quality.skipped++;
          continue;
        }
        // Older runs only stored the display label.
        const performance = check.kind ? check.kind === "performance" : /^(总耗时|首字延迟|Token)增幅/.test(check.label);
        if (performance) {
          compared = true;
          if (check.status === "fail") degraded = true;
        } else {
          quality.assertions++;
          if (check.status === "pass") quality.passed++;
        }
      }
      if (compared) quality.compared++;
      if (degraded) quality.degraded++;
    }
  }
  return { ...quality, duration: mean(durations), ttft: mean(firstTokens), tokens: mean(tokens) };
}

export type BatchQuality = ReturnType<typeof batchQuality>;
