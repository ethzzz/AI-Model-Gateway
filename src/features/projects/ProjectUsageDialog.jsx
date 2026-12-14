import { useEffect, useState } from "react";
import { formatMoney, numberFormat } from "../../shared/format.js";
import { Table } from "../../shared/ui/Content.jsx";
import { Dialog } from "../../shared/ui/Dialog.jsx";

function DailyUsage({ days }) {
  const totalRequests = days.reduce((total, day) => total + day.requests, 0);
  const totalTokens = days.reduce((total, day) => total + day.tokens, 0);
  const totalCost = days.reduce((total, day) => total + (day.cost ?? 0), 0);
  const peakTokens = Math.max(1, ...days.map((day) => day.tokens));

  return (
    <>
      <p className="muted">
        近 30 天（UTC，含今天）共 {numberFormat.format(totalRequests)} 次请求 · {numberFormat.format(totalTokens)} Token
        {totalCost > 0 ? ` · 预估 ${formatMoney(totalCost)}` : ""}
      </p>
      {totalRequests || totalTokens ? (
        <Table columns={["日期（UTC）", "请求数", "Token", "预估费用"]}>
          {days.toReversed().map(({ date, requests, tokens, cost }) => (
            <tr key={date}>
              <td><time dateTime={date}>{date}</time></td>
              <td>{numberFormat.format(requests)}</td>
              <td>
                <div className="quota-item">
                  <span>{numberFormat.format(tokens)}</span>
                  <div className="quota-track" aria-hidden="true">
                    <div className="quota-fill" style={{ width: `${tokens / peakTokens * 100}%` }} />
                  </div>
                </div>
              </td>
              <td className={cost > 0 ? "mono" : "muted"}>{cost > 0 ? formatMoney(cost) : "—"}</td>
            </tr>
          ))}
        </Table>
      ) : <p className="muted">所选项目暂无用量记录。</p>}
    </>
  );
}

export function ProjectUsageDialog({ project, request, ...surface }) {
  const [days, setDays] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    request(`/projects/${project.id}/usage`, { signal: controller.signal }).then(
      (data) => { if (!controller.signal.aborted) setDays(data.days); },
      (failure) => { if (!controller.signal.aborted) setError(failure.message); },
    );
    return () => controller.abort();
  }, [project.id, request]);

  return (
    <Dialog {...surface} title={`${project.name} · 用量趋势`}>
      <div className="dialog-body">
        {error && <p className="form-error" role="alert">{error}</p>}
        {!error && !days && <p className="muted" role="status">正在读取项目用量…</p>}
        {days && <DailyUsage days={days} />}
      </div>
    </Dialog>
  );
}
