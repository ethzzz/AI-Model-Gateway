import { ImportTopologyDialog } from "../features/overview/ImportTopologyDialog.jsx";
import { ProjectFormDialog } from "../features/projects/ProjectFormDialog.jsx";
import { ProjectAccessDialog, RotateKeyDialog } from "../features/projects/ProjectKeyDialogs.jsx";
import { ProjectUsageDialog } from "../features/projects/ProjectUsageDialog.jsx";
import { ProviderFormDialog } from "../features/providers/ProviderFormDialog.jsx";
import { ProviderModelsDialog } from "../features/providers/ProviderModelsDialog.jsx";
import { RouteFormDialog } from "../features/routes/RouteFormDialog.jsx";
import { FormDialog } from "../shared/ui/Form.jsx";

export function ConsoleDialogs({ dialog, state, request, refresh, open, close, notify, copy, feedback }) {
  const surface = { close, feedback };

  async function refreshAfter(message, showSuccess = false) {
    try {
      await refresh();
      if (showSuccess) notify(message);
    } catch (error) {
      notify(`${message}。刷新失败：${error.message}`, true);
    }
  }

  async function saved(message) {
    close();
    await refreshAfter(message, true);
  }

  async function showKey(project, apiKey) {
    open({ kind: "access", project, apiKey });
    await refreshAfter("项目密钥已生成");
  }

  switch (dialog.kind) {
    case "provider":
      return <ProviderFormDialog {...surface} provider={dialog.provider} presets={state.presets} request={request} saved={saved} />;
    case "models":
      return <ProviderModelsDialog {...surface} provider={dialog.provider} request={request} copy={copy} />;
    case "route":
      return <RouteFormDialog {...surface} route={dialog.route} state={state} request={request} saved={saved} />;
    case "project":
      return <ProjectFormDialog {...surface} project={dialog.project} state={state} request={request} saved={saved} showKey={showKey} />;
    case "project-usage":
      return <ProjectUsageDialog {...surface} project={dialog.project} request={request} />;
    case "access":
      return <ProjectAccessDialog {...surface} project={dialog.project} apiKey={dialog.apiKey} state={state} copy={copy} />;
    case "rotate":
      return <RotateKeyDialog {...surface} project={dialog.project} request={request} showKey={showKey} />;
    case "import-topology":
      return <ImportTopologyDialog {...surface} request={request} refresh={refresh} copy={copy} notify={notify} />;
    case "delete":
      return (
        <FormDialog {...surface} title="确认删除" label="确认删除" tone="destructive" submit={async () => {
          await request(`/${dialog.resource}/${dialog.id}`, { method: "DELETE" });
          await saved("已删除");
        }}>
          <p>确认删除「{dialog.name}」？{dialog.resource === "projects" ? "该项目的密钥会立即失效。" : "仍被使用的配置需要先解除关联。"}</p>
        </FormDialog>
      );
    default:
      return null;
  }
}
