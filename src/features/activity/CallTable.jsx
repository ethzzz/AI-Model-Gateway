import { formatCost, numberFormat } from "../../shared/format.js";
import { Badge, Table } from "../../shared/ui/Content.jsx";

const dateTime = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function CallTable({ calls, apis, compact = false }) {
  const columns = compact
    ? ["项目", "模型别名", "状态", "耗时"]
    : ["时间", "项目", "模型别名", "上游目标", "接口", "状态与诊断", "耗时", "Token", "预估费用"];
  return (
    <Table columns={columns}>
      {calls.map((call) => (
        <tr key={call.id}>
          {!compact && <td className="muted">{dateTime.format(call.time)}</td>}
          <td>{call.project}</td>
          <td>
            <div className="call-inline">
              <code>{call.alias}</code>
              {compact && Boolean(call.fallback) && <Badge tone="amber">备选</Badge>}
            </div>
          </td>
          {!compact && (
            <>
              <td>
                <div className="call-stack">
                  <div className="call-inline">
                    <span>{call.provider}</span>
                    {Boolean(call.fallback) && <Badge tone="amber">备选</Badge>}
                  </div>
                  {call.upstreamModel && <small className="muted mono">{call.upstreamModel}</small>}
                </div>
              </td>
              <td><Badge>{apis[call.api]}</Badge></td>
            </>
          )}
          <td>
            <div className="call-stack">
              <div className="call-inline">
                <Badge tone={call.status < 400 ? "green" : "red"}>{call.status}</Badge>
                {!compact && call.errorCode && <code className="call-error-code">{call.errorCode}</code>}
              </div>
              {!compact && call.errorMessage && <small className="call-error-msg">{call.errorMessage}</small>}
            </div>
          </td>
          <td className={compact ? "muted" : undefined}>
            <div className="call-stack">
              <span>{numberFormat.format(call.duration)} ms</span>
              {!compact && call.ttft !== null && call.ttft !== undefined && (
                <small className="muted">首字 {numberFormat.format(call.ttft)} ms</small>
              )}
            </div>
          </td>
          {!compact && (
            <>
              <td className={call.tokens === null ? "muted" : undefined}>
                <div className="call-stack">
                  <span>{call.tokens === null ? "—" : numberFormat.format(call.tokens)}</span>
                  {(call.inputTokens !== null && call.inputTokens !== undefined) || (call.outputTokens !== null && call.outputTokens !== undefined) ? (
                    <small className="muted">
                      入 {call.inputTokens ?? "—"} / 出 {call.outputTokens ?? "—"}
                    </small>
                  ) : null}
                </div>
              </td>
              <td className={call.cost === null || call.cost === undefined ? "muted" : "mono"}>
                {call.cost === 0
                  ? <Badge tone="green">免费</Badge>
                  : formatCost(call.cost)}
              </td>
            </>
          )}
        </tr>
      ))}
    </Table>
  );
}
