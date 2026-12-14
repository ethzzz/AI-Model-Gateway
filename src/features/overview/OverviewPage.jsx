import { CallTable } from "../activity/CallTable.jsx";
import { formatMoney, numberFormat } from "../../shared/format.js";
import { baseUrl } from "../../shared/gatewayApi.js";
import { Button, Icon, ViewLink } from "../../shared/ui/Buttons.jsx";
import { Empty, Heading, Panel } from "../../shared/ui/Content.jsx";

function Metric({ label, value, icon, color, view, detail }) {
  return (
    <a className="metric panel" href={`#${view}`}>
      <div className="metric-top">
        <span className={`metric-icon ${color}`}><Icon name={icon} /></span>
        <span className="muted">{label}</span>
      </div>
      <div className="metric-value">{typeof value === "number" ? numberFormat.format(value) : value}</div>
      {detail && <span className="metric-detail muted">{detail}</span>}
    </a>
  );
}

function StartStep({ icon, title, description, view, done }) {
  return (
    <a href={`#${view}`} className="start-item">
      <span className={done ? "step-icon done" : "step-icon"}><Icon name={done ? "check" : icon} /></span>
      <span><strong>{title}</strong><small>{description}</small></span>
    </a>
  );
}

export function OverviewPage({ state, copy, request, openDialog, notify }) {
  const { providers, routes, projects, summary, calls, apis } = state;

  async function exportConfig() {
    try {
      const data = await request("/export");
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `model-gateway-topology-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
      notify?.("已导出拓扑配置（不含密钥）");
    } catch (error) {
      notify?.(error.message, true);
    }
  }

  return (
    <>
      <Heading view="overview" action={
        <div className="row-actions">
          <Button tone="quiet" onClick={() => void exportConfig()}>导出配置</Button>
          <Button tone="quiet" onClick={() => openDialog({ kind: "import-topology" })}>导入配置</Button>
        </div>
      } />
      <section className="endpoint">
        <div className="endpoint-info">
          <span className="endpoint-tag">OpenAI 兼容 API</span>
          <h2>统一接入地址</h2>
          <p>在业务项目中配置此地址、项目密钥和模型别名。</p>
        </div>
        <div className="endpoint-copy">
          <div className="endpoint-value"><span>BASE URL</span><code>{baseUrl}</code></div>
          <Button tone="glass" icon="copy" onClick={() => copy(baseUrl)}>复制</Button>
        </div>
      </section>
      <div className="metrics">
        <Metric label="供应商" value={providers.length} icon="provider" color="violet" view="providers" />
        <Metric label="模型别名" value={routes.length} icon="route" color="blue" view="routes" />
        <Metric label="项目" value={projects.length} icon="key" color="amber" view="projects" />
        <Metric label="调用次数 · 近 24 小时" value={summary.requests} icon="log" color="green" view="activity"
          detail={summary.requests ? `${numberFormat.format(summary.succeeded)} 次成功` : ""} />
        <Metric label="预估费用 · 近 24 小时" value={formatMoney(summary.cost ?? 0)} icon="log" color="violet" view="activity"
          detail={summary.freeCalls > 0
            ? `免费调用 ${numberFormat.format(summary.freeCalls)} 次`
            : summary.pricedCalls > 0 ? `已核算 ${numberFormat.format(summary.pricedCalls)} 次` : "配置单价后自动核算"} />
      </div>
      <div className="overview-grid">
        <Panel title="最近调用" action={<ViewLink view="activity" tone="quiet">查看记录</ViewLink>}>
          {calls.length > 0
            ? <CallTable calls={calls.slice(0, 5)} apis={apis} compact />
            : <Empty icon="log" title="暂无调用" description="从调试台或已接入的项目发起一次模型调用。"
                action={<ViewLink view="playground">打开调试台</ViewLink>} />}
        </Panel>
        <Panel title="接入步骤">
          <div className="start-list">
            <StartStep icon="provider" title="添加供应商" description="保存上游地址与 API Key" view="providers" done={providers.length > 0} />
            <StartStep icon="route" title="创建模型别名" description="把项目使用的名称指向上游模型" view="routes" done={routes.length > 0} />
            <StartStep icon="key" title="签发项目密钥" description="选择项目获准调用的模型别名" view="projects" done={projects.length > 0} />
          </div>
        </Panel>
      </div>
    </>
  );
}
