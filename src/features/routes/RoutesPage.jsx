import { Button, ViewLink } from "../../shared/ui/Buttons.jsx";
import { Badge, Empty, Heading, Panel, Table } from "../../shared/ui/Content.jsx";

export function RoutesPage({ state, openDialog }) {
  const add = state.providers.length > 0
    ? <Button tone="primary" icon="plus" onClick={() => openDialog({ kind: "route" })}>创建模型别名</Button>
    : null;

  return (
    <>
      <Heading view="routes" action={add} />
      <Panel>
        {state.routes.length ? (
          <Table columns={["模型别名", "供应商", "真实模型 ID", "接口", "操作"]}>
            {state.routes.map((route) => (
              <tr key={route.alias}>
                <td><code>{route.alias}</code></td>
                <td>{state.providers.find(({ id }) => id === route.providerId)?.name}</td>
                <td><code>{route.upstreamModel}</code></td>
                <td><Badge>{state.apis[route.api]}</Badge></td>
                <td><div className="row-actions">
                  <Button tone="quiet" onClick={() => openDialog({ kind: "route", route })}>切换模型</Button>
                  <Button tone="quiet danger" onClick={() => openDialog({ kind: "delete", resource: "routes", id: route.alias, name: route.alias })}>删除</Button>
                </div></td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty icon="route" title="还没有模型别名" description="例如，将 chat-default 指向 DeepSeek 的一个聊天模型。"
            action={add ?? <ViewLink view="providers">添加供应商</ViewLink>} />
        )}
      </Panel>
    </>
  );
}
