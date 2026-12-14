import { useState } from "react";
import { batchQuality, type BatchQuality } from "../../../server/playground-quality.ts";
import type { QualityRow } from "../../../server/playground-types.ts";
import "./quality.css";

const metrics = {
  success: ["模型成功率", "successes", "calls"],
  assertions: ["断言通过率", "passed", "assertions"],
  degradation: ["性能退化率", "degraded", "compared"],
  duration: ["平均总耗时"],
  ttft: ["平均首字延迟"],
  tokens: ["平均 Token"],
} as const;
type MetricKey = keyof typeof metrics;

interface QualityBoardProps {
  rows: QualityRow[];
  history: { batchId: string; createdAt: number; total: number; quality?: BatchQuality }[];
  batchId: string;
  running: boolean;
  disabled: boolean;
  selectBatch: (id: string) => void;
}
const decimal = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

function metric(quality: BatchQuality | undefined, key: MetricKey) {
  const label = metrics[key][0];
  if (key === "success" || key === "assertions" || key === "degradation") {
    const [, numerator, denominator] = metrics[key];
    const total = quality?.[denominator] ?? 0;
    const count = quality?.[numerator] ?? 0;
    const value = total ? count / total * 100 : null;
    return { label, value, text: value == null ? "—" : decimal.format(value) + "%", sample: total ? `${count}/${total}` : "暂无样本" };
  }
  const value = quality?.[key];
  return { label, value, text: value == null ? "—" : decimal.format(value) + (key === "tokens" ? "" : " ms") };
}

function conclusion(q: BatchQuality) {
  const issues = [];
  if (q.calls > q.successes) issues.push(`${q.calls - q.successes} 次调用未成功，其中 ${q.newFailures} 次较基线新增`);
  if (q.assertions > q.passed) issues.push(`${q.assertions - q.passed} 项断言未通过`);
  if (q.degraded) issues.push(`${q.degraded} 次调用性能超限`);
  if (q.unfinished) issues.push(`${q.unfinished} 个用例缺少已保存结果`);
  if (q.skipped) issues.push(`${q.skipped} 项检查跳过`);
  if (q.unchecked) issues.push(`${q.unchecked} 次调用无规则结果`);
  if (issues.length) return "需复查 · " + issues.join("，");
  return "本批次调用成功，已执行的规则全部通过。";
}

export function QualityBoard({ rows, history, batchId, running, disabled, selectBatch }: QualityBoardProps) {
  const [key, setKey] = useState<MetricKey>("assertions");
  const quality = batchQuality(rows);
  const trend = history.slice(0, 10).map((entry) => {
    const sample = entry.batchId === batchId ? quality : entry.quality;
    return { ...entry, ...metric(sample, key) };
  });
  const maximum = metrics[key][1] ? 100 : Math.max(1, ...trend.map((point) => point.value ?? 0));
  return (
    <section className="quality-board" aria-label="回归质量看板">
      <h3>回归质量看板</h3>
      <p role="status">{running ? "批次运行中，指标随已保存结果更新。" : conclusion(quality)}</p>
      {quality.changedTargets > 0 && <p>与基线相比，{quality.changedTargets} 次调用的实际供应商或模型发生变化。</p>}
      <div className="quality-metrics">
        {(Object.keys(metrics) as MetricKey[]).map((name) => {
          const { label, text, sample } = metric(quality, name);
          return (
            <button key={name} type="button" aria-pressed={key === name} onClick={() => setKey(name)}>
              <span>{label}</span><strong>{text}</strong>{sample && <small>{sample}</small>}
            </button>
          );
        })}
      </div>
      <p className="muted">按 A/B 两侧调用统计。断言通过率排除跳过项，性能退化率统计有可比阈值的调用中任一指标超限的比例。均值仅计成功调用的有效数据。</p>
      <strong>{metrics[key][0]}趋势 · 最近 {trend.length} 批（最新在左）</strong>
      <div className="quality-trend">
        {trend.map(({ batchId: id, createdAt, total, value, text }) => (
          <button type="button" key={id} disabled={disabled} aria-current={id === batchId}
            title={new Date(createdAt).toLocaleString("zh-CN") + " · " + id.slice(0, 6)}
            onClick={() => selectBatch(id)}>
            <strong>{text}</strong>
            <span className="quality-bar">{value != null && <i style={{ height: value / maximum * 100 + "%" }} />}</span>
            <span>{date.format(createdAt)}</span>
            <small>{total} 个用例{id === batchId && " · 当前"}</small>
          </button>
        ))}
      </div>
    </section>
  );
}
