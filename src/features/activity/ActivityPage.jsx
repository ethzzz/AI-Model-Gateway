import { numberFormat } from "../../shared/format.js";
import { ViewLink } from "../../shared/ui/Buttons.jsx";
import { Empty, Heading, Panel } from "../../shared/ui/Content.jsx";
import { CallTable } from "./CallTable.jsx";

export function ActivityPage({ state }) {
  const { summary, calls, apis } = state;
  return (
    <>
      <Heading view="activity" />
      <div className="summary panel">
        <div><span className="muted">近 24 小时调用</span><strong>{numberFormat.format(summary.requests)}</strong></div>
        <div><span className="muted">成功</span><strong>{numberFormat.format(summary.succeeded)}</strong></div>
        <div><span className="muted">已报告 Token</span><strong>{summary.tokens === null ? "—" : numberFormat.format(summary.tokens)}</strong></div>
      </div>
      <Panel>
        {calls.length > 0 ? <CallTable calls={calls} apis={apis} />
          : <Empty icon="log" title="暂无调用" description="完成一次模型调用后即可查看记录。"
              action={<ViewLink view="playground">打开调试台</ViewLink>} />}
      </Panel>
    </>
  );
}
