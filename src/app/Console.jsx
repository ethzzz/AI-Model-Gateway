import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityPage } from "../features/activity/ActivityPage.jsx";
import { OverviewPage } from "../features/overview/OverviewPage.jsx";
import { PlaygroundPage } from "../features/playground/PlaygroundPage.jsx";
import { ProjectsPage } from "../features/projects/ProjectsPage.jsx";
import { ProvidersPage } from "../features/providers/ProvidersPage.jsx";
import { RoutesPage } from "../features/routes/RoutesPage.jsx";
import { adminRequest } from "../shared/gatewayApi.js";
import { readView } from "../shared/navigation.js";
import { Feedback } from "../shared/ui/Dialog.jsx";
import { ConsoleDialogs } from "./ConsoleDialogs.jsx";
import { ConsoleLayout } from "./ConsoleLayout.jsx";

const pages = {
  overview: OverviewPage,
  providers: ProvidersPage,
  routes: RoutesPage,
  projects: ProjectsPage,
  playground: PlaygroundPage,
  activity: ActivityPage,
};

export function Console({ session, logout, expire }) {
  const [state, setState] = useState(session.data);
  const [view, setView] = useState(readView);
  const [dialog, setDialog] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [playgroundWorkspace, setPlaygroundWorkspace] = useState(() => ({ projectId: "", tab: null, projects: new Map() }));
  const refreshCount = useRef(0);

  useEffect(() => {
    function updateView() { setView(readView()); }
    window.addEventListener("hashchange", updateView);
    return () => window.removeEventListener("hashchange", updateView);
  }, []);

  useEffect(() => {
    if (!feedback) return;
    const timeout = setTimeout(() => setFeedback(null), 3500);
    return () => clearTimeout(timeout);
  }, [feedback]);

  const request = useCallback(async (path, options) => {
    try {
      return await adminRequest(session.token, path, options);
    } catch (error) {
      if (error.status === 401) expire();
      throw error;
    }
  }, [session.token, expire]);

  async function refresh() {
    const id = ++refreshCount.current;
    const updated = await request("/state");
    if (id === refreshCount.current) setState(updated);
  }

  function notify(text, error = false) { setFeedback({ text, error }); }

  function openDialog(nextDialog) {
    setFeedback(null);
    setDialog(nextDialog);
  }

  async function copy(value) {
    try {
      await navigator.clipboard.writeText(value);
      notify("已复制");
    } catch {
      notify("此页面无法访问剪贴板，请选择并手动复制。", true);
    }
  }

  async function refreshView() {
    try {
      await refresh();
      notify("已刷新");
    } catch (error) {
      notify(error.message, true);
    }
  }

  const Page = pages[view];
  const overlay = dialog
    ? <ConsoleDialogs key={dialog.kind} dialog={dialog} state={state} request={request} refresh={refresh} open={openDialog}
        close={() => setDialog(null)} notify={notify} copy={copy} feedback={feedback} />
    : <Feedback message={feedback} className="toast" />;

  return (
    <ConsoleLayout view={view} onRefresh={refreshView} onLogout={() => logout().catch((error) => notify(error.message, true))} overlay={overlay}>
      <Page state={state} openDialog={openDialog} request={request} copy={copy} notify={notify}
        playgroundWorkspace={playgroundWorkspace} setPlaygroundWorkspace={setPlaygroundWorkspace} />
    </ConsoleLayout>
  );
}
