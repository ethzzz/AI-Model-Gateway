import { useEffect, useState } from "react";
import { formatUnitPrice } from "../../shared/format.js";
import { Button, ViewLink } from "../../shared/ui/Buttons.jsx";
import { Badge, Empty, Heading, Panel, Table } from "../../shared/ui/Content.jsx";

function TargetPriceBadge({ inputPrice, outputPrice }) {
  const price = formatUnitPrice(inputPrice, outputPrice);
  if (!price) return null;
  if (price.free) return <Badge tone="green">免费</Badge>;
  return <small className="muted mono">{price.label}</small>;
}

const HEALTH_REFRESH_MS = 5_000;
const cooldownTimeFormat = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
});

function RouteTargetHealth({ status }) {
  if (!status) return null;
  const { failures, cooldownUntil } = status;
  return (
    <span className="route-health">
      <Badge tone={cooldownUntil ? "amber" : ""}>{cooldownUntil ? "冷却中" : "未冷却"}</Badge>
      {cooldownUntil && (
        <span className="muted">截止 <time dateTime={new Date(cooldownUntil).toISOString()}>{cooldownTimeFormat.format(cooldownUntil)}</time></span>
      )}
      {failures > 0 && <span className="muted">可重试失败 {failures} 次</span>}
    </span>
  );
}

export function RoutesPage({ state, openDialog, request }) {
  const { routes } = state;
  const [health, setHealth] = useState(null);
  const [healthError, setHealthError] = useState("");

  useEffect(() => {
    if (!routes.length) return;
    const controller = new AbortController();
    let timer;

    async function refreshHealth() {
      try {
        if (document.hidden) return;
        const data = await request("/route-health", { signal: controller.signal });
        if (controller.signal.aborted) return;
        setHealth(new Map(data.routes.map(({ alias, targets }) => [alias, targets])));
        setHealthError("");
      } catch (failure) {
        if (controller.signal.aborted) return;
        setHealth(null);
        setHealthError(failure.message);
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refreshHealth, HEALTH_REFRESH_MS);
      }
    }

    void refreshHealth();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [request, routes]);

  const add = state.providers.length > 0
    ? <Button tone="primary" icon="plus" onClick={() => openDialog({ kind: "route" })}>创建模型别名</Button>
    : null;
  const providerName = (id) => state.providers.find((provider) => provider.id === id)?.name ?? "未知供应商";

  return (
    <>
      <Heading view="routes" action={add} />
      {routes.length > 0 && !health && (
        healthError
          ? <p className="form-error" role="alert">无法读取上游状态。{healthError}</p>
          : <p className="muted" role="status">正在读取上游状态…</p>
      )}
      <Panel>
        {routes.length ? (
          <Table columns={["模型别名", "主上游", "备用链（Fallback）", "接口", "操作"]}>
            {routes.map((route) => {
              const fallbacks = route.fallbacks ?? [];
              const targets = health?.get(route.alias);
              const targetHealth = ({ providerId, upstreamModel }) => targets?.find((target) =>
                target.providerId === providerId && target.upstreamModel === upstreamModel,
              );
              return (
                <tr key={route.alias}>
                  <td>
                    <div className="route-target">
                      <code>{route.alias}</code>
                      {route.strategy === "round_robin" && <Badge tone="violet">池内轮询</Badge>}
                    </div>
                  </td>
                  <td>
                    <div className="route-target">
                      <div className="call-inline">
                        <strong>{providerName(route.providerId)}</strong>
                        <TargetPriceBadge inputPrice={route.inputPrice} outputPrice={route.outputPrice} />
                      </div>
                      <code>{route.upstreamModel}</code>
                      <RouteTargetHealth status={targetHealth(route)} />
                    </div>
                  </td>
                  <td>
                    {fallbacks.length > 0 ? (
                      <div className="route-fallbacks">
                        {fallbacks.map((fb, idx) => (
                          <div key={`${fb.providerId}-${fb.upstreamModel}`} className="route-fallback-item">
                            <Badge tone={route.strategy === "round_robin" ? "violet" : "amber"}>
                              {route.strategy === "round_robin" ? `池 ${idx + 2}` : `备 ${idx + 1}`}
                            </Badge>
                            <span>{providerName(fb.providerId)}</span>
                            <code>{fb.upstreamModel}</code>
                            <TargetPriceBadge inputPrice={fb.inputPrice} outputPrice={fb.outputPrice} />
                            <RouteTargetHealth status={targetHealth(fb)} />
                          </div>
                        ))}
                      </div>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td><Badge>{state.apis[route.api]}</Badge></td>
                  <td><div className="row-actions">
                    <Button tone="quiet" onClick={() => openDialog({ kind: "route", route })}>配置路由</Button>
                    <Button tone="quiet danger" onClick={() => openDialog({ kind: "delete", resource: "routes", id: route.alias, name: route.alias })}>删除</Button>
                  </div></td>
                </tr>
              );
            })}
          </Table>
        ) : (
          <Empty icon="route" title="还没有模型别名" description="例如，将 chat-default 指向 DeepSeek 的一个聊天模型。"
            action={add ?? <ViewLink view="providers">添加供应商</ViewLink>} />
        )}
      </Panel>
    </>
  );
}
