import { numberFormat } from "../../shared/format.js";
import { Badge, Table } from "../../shared/ui/Content.jsx";

const dateTime = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function CallTable({ calls, apis, compact = false }) {
  const columns = compact ? ["项目", "模型别名", "状态", "耗时"] : ["时间", "项目", "模型别名", "供应商", "接口", "状态", "耗时", "Token"];
  return (
    <Table columns={columns}>
      {calls.map((call) => (
        <tr key={call.id}>
          {!compact && <td className="muted">{dateTime.format(call.time)}</td>}
          <td>{call.project}</td>
          <td><code>{call.alias}</code></td>
          {!compact && <><td>{call.provider}</td><td><Badge>{apis[call.api]}</Badge></td></>}
          <td><Badge tone={call.status < 400 ? "green" : "red"}>{call.status}</Badge></td>
          <td className={compact ? "muted" : undefined}>{numberFormat.format(call.duration)} ms</td>
          {!compact && <td className={call.tokens === null ? "muted" : undefined}>{call.tokens === null ? "—" : numberFormat.format(call.tokens)}</td>}
        </tr>
      ))}
    </Table>
  );
}
