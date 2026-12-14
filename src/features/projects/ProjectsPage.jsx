import { formatMoney, numberFormat } from "../../shared/format.js";
import { Button, ViewLink } from "../../shared/ui/Buttons.jsx";
import { Badge, Empty, Heading, Panel, Table } from "../../shared/ui/Content.jsx";

function BudgetBar({ label, used, limit }) {
  const ratio = Math.min(100, Math.round((used / limit) * 100));
  const tone = used >= limit ? "danger" : ratio >= 80 ? "warn" : "";
  return (
    <div className="quota-item">
      <div className="quota-meta">
        <span className="muted">{label}</span>
        <code>{numberFormat.format(used)} / {numberFormat.format(limit)}</code>
      </div>
      <div className="quota-track" role="progressbar" aria-valuenow={ratio} aria-valuemin={0} aria-valuemax={100}>
        <div className={`quota-fill ${tone}`} style={{ width: `${ratio}%` }} />
      </div>
    </div>
  );
}

function ProjectQuotaCell({ project }) {
  const { rpmLimit, dailyTokenLimit, monthlyTokenLimit } = project;
  const usage = project.usage ?? { dayTokens: 0, monthTokens: 0, dayCost: 0, monthCost: 0 };
  const hasLimit = rpmLimit !== null || dailyTokenLimit !== null || monthlyTokenLimit !== null;
  const hasCost = (usage.dayCost ?? 0) > 0 || (usage.monthCost ?? 0) > 0;

  if (!hasLimit) {
    return (
      <div className="quota-summary">
        <span className="muted">不限</span>
        {(usage.dayTokens > 0 || usage.monthTokens > 0) && (
          <small className="muted">
            日 {numberFormat.format(usage.dayTokens)} · 月 {numberFormat.format(usage.monthTokens)}
          </small>
        )}
        {hasCost && (
          <small className="muted mono">
            预估 日 {formatMoney(usage.dayCost)} · 月 {formatMoney(usage.monthCost)}
          </small>
        )}
      </div>
    );
  }

  return (
    <div className="quota-summary">
      {rpmLimit !== null && <Badge tone="mono">RPM {numberFormat.format(rpmLimit)}</Badge>}
      {dailyTokenLimit !== null && <BudgetBar label="今日" used={usage.dayTokens} limit={dailyTokenLimit} />}
      {monthlyTokenLimit !== null && <BudgetBar label="本月" used={usage.monthTokens} limit={monthlyTokenLimit} />}
      {hasCost && (
        <small className="muted mono">
          预估 日 {formatMoney(usage.dayCost)} · 月 {formatMoney(usage.monthCost)}
        </small>
      )}
    </div>
  );
}

export function ProjectsPage({ state, openDialog }) {
  const add = state.routes.length > 0
    ? <Button tone="primary" icon="plus" onClick={() => openDialog({ kind: "project" })}>创建项目</Button>
    : null;

  return (
    <>
      <Heading view="projects" action={add} />
      <Panel>
        {state.projects.length ? (
          <Table columns={["项目", "密钥标识", "允许调用的别名", "限流 / 预算", "状态", "操作"]}>
            {state.projects.map((project) => (
              <tr key={project.id}>
                <td><strong>{project.name}</strong></td>
                <td><code>{project.keyPreview}</code></td>
                <td><div className="badge-list">{project.aliases.map((alias) => <Badge key={alias} tone="violet mono">{alias}</Badge>)}</div></td>
                <td><ProjectQuotaCell project={project} /></td>
                <td><Badge tone={project.active ? "green" : ""}>{project.active ? "启用" : "停用"}</Badge></td>
                <td><div className="row-actions">
                  <Button tone="quiet" onClick={() => openDialog({ kind: "access", project })}>接入示例</Button>
                  <Button tone="quiet" onClick={() => openDialog({ kind: "project-usage", project })}>用量趋势</Button>
                  <Button tone="quiet" onClick={() => openDialog({ kind: "project", project })}>编辑</Button>
                  <Button tone="quiet" onClick={() => openDialog({ kind: "rotate", project })}>轮换密钥</Button>
                  <Button tone="quiet danger" onClick={() => openDialog({ kind: "delete", resource: "projects", id: project.id, name: project.name })}>删除</Button>
                </div></td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty icon="key" title="还没有项目密钥" description="创建项目后即可在 OpenAI 兼容客户端中发起调用。"
            action={add ?? <ViewLink view="routes">创建模型别名</ViewLink>} />
        )}
      </Panel>
    </>
  );
}
