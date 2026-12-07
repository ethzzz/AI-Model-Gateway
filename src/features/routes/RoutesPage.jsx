import { Button, ViewLink } from "../../shared/ui/Buttons.jsx";
import { Badge, Empty, Heading, Panel, Table } from "../../shared/ui/Content.jsx";

export function RoutesPage({ state, openDialog }) {
  const add = state.providers.length > 0
    ? <Button tone="primary" icon="plus" onClick={() => openDialog({ kind: "route" })}>创建模型别名</Button>
    : null;
  const providerName = (id) => state.providers.find((provider) => provider.id === id)?.name ?? "未知供应商";

  return (
    <>
      <Heading view="routes" action={add} />
      <Panel>
        {state.routes.length ? (
          <Table columns={["模型别名", "主上游", "备用链（Fallback）", "接口", "操作"]}>
            {state.routes.map((route) => {
              const fallbacks = route.fallbacks ?? [];
              return (
                <tr key={route.alias}>
                  <td><code>{route.alias}</code></td>
                  <td>
                    <div className="route-target">
                      <strong>{providerName(route.providerId)}</strong>
                      <code>{route.upstreamModel}</code>
                    </div>
                  </td>
                  <td>
                    {fallbacks.length > 0 ? (
                      <div className="route-fallbacks">
                        {fallbacks.map((fb, idx) => (
                          <div key={`${fb.providerId}-${fb.upstreamModel}`} className="route-fallback-item">
                            <Badge tone="amber">备 {idx + 1}</Badge>
                            <span>{providerName(fb.providerId)}</span>
                            <code>{fb.upstreamModel}</code>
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
