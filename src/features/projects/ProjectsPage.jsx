import { Button, ViewLink } from "../../shared/ui/Buttons.jsx";
import { Badge, Empty, Heading, Panel, Table } from "../../shared/ui/Content.jsx";

export function ProjectsPage({ state, openDialog }) {
  const add = state.routes.length > 0
    ? <Button tone="primary" icon="plus" onClick={() => openDialog({ kind: "project" })}>创建项目</Button>
    : null;

  return (
    <>
      <Heading view="projects" action={add} />
      <Panel>
        {state.projects.length ? (
          <Table columns={["项目", "密钥标识", "允许调用的别名", "状态", "操作"]}>
            {state.projects.map((project) => (
              <tr key={project.id}>
                <td><strong>{project.name}</strong></td>
                <td><code>{project.keyPreview}</code></td>
                <td><div className="badge-list">{project.aliases.map((alias) => <Badge key={alias} tone="violet mono">{alias}</Badge>)}</div></td>
                <td><Badge tone={project.active ? "green" : ""}>{project.active ? "启用" : "停用"}</Badge></td>
                <td><div className="row-actions">
                  <Button tone="quiet" onClick={() => openDialog({ kind: "access", project })}>接入示例</Button>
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
