import { buildConversationPayload } from "./playgroundRequest.js";

export const emptyPlaygroundProject = {
  chat: { alias: "", system: "", stream: true, generation: {}, prompt: "", turns: [] },
  json: { alias: "", drafts: new Map() },
};

export function updateProjectMode(workspace, projectId, mode, update) {
  const project = workspace.projects.get(projectId) ?? emptyPlaygroundProject;
  const projects = new Map(workspace.projects);
  projects.set(projectId, { ...project, [mode]: update(project[mode]) });
  return { ...workspace, projects };
}

function routeTargets(route) {
  return [route, ...(route.fallbacks ?? [])].map(({ providerId, upstreamModel }) => [providerId, upstreamModel]);
}

export function capturePlaygroundRequest(route, projectId, payload) {
  return {
    route: { alias: route.alias, api: route.api },
    expectedTargets: routeTargets(route),
    projectId,
    payload,
  };
}

export function captureChatRequest(route, projectId, turns, content, options) {
  const history = turns.flatMap((turn) => {
    if (turn.role === "user") return [{ role: "user", content: turn.content }];
    if (turn.meta?.outcome === "success" && turn.text) return [{ role: "assistant", content: turn.text }];
    return [];
  });
  history.push({ role: "user", content });
  return capturePlaygroundRequest(route, projectId, buildConversationPayload(route.api, history, options));
}

export function canReplayPlaygroundRequest(snapshot, projectId, routes) {
  return Boolean(snapshot && snapshot.projectId === projectId && routes.some((route) =>
    route.alias === snapshot.route.alias && route.api === snapshot.route.api &&
    JSON.stringify(routeTargets(route)) === JSON.stringify(snapshot.expectedTargets),
  ));
}

export function updateChatReply(chat, id, update) {
  return { ...chat, turns: chat.turns.map((turn) => turn.id === id ? update(turn) : turn) };
}
