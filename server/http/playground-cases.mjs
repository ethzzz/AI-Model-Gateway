import { HttpError } from "../core.mjs";
import { json, readJson } from "./response.mjs";

export const PLAYGROUND_CASE_PATH = /^\/admin\/projects\/([^/]+)\/playground-cases(?:\/(?:batches(?:\/([\w.-]+)(?:\/([\w.-]+))?)?|([\w.-]+)(?:\/(runs)(?:\/([\w.-]+))?)?))?$/;

export async function handlePlaygroundCases(request, response, match, { store, now }) {
  const [path, encodedProjectId, batchId, reviewId, caseId, runs, runId] = match;
  let projectId;
  try {
    projectId = decodeURIComponent(encodedProjectId);
  } catch {
    throw new HttpError(400, "项目 ID 无效。", "invalid_project_id");
  }
  if (!store.getActiveProject(projectId)) throw new HttpError(404, "项目不存在或已停用。", "project_not_found");
  const cases = store.playgroundCases;
  if (batchId || path.endsWith("/batches")) {
    if (request.method === "GET") {
      if (reviewId) return json(response, 200, cases.batchReview(projectId, batchId, reviewId));
      return json(response, 200, batchId ? cases.batch(projectId, batchId) : { batches: cases.batches(projectId) });
    }
    if (!batchId && request.method === "POST") {
      return json(response, 201, cases.startBatch(projectId, (await readJson(request, 256 * 1024)).ids, now()));
    }
    if (batchId && !reviewId && request.method === "PATCH") {
      return json(response, 200, cases.finishBatch(projectId, batchId, (await readJson(request, 512 * 1024)).items));
    }
    throw new HttpError(405, "请求方法不受支持。", "method_not_allowed");
  }

  if (!caseId && request.method === "GET") return json(response, 200, { cases: cases.list(projectId) });
  if (!caseId && request.method === "POST") {
    return json(response, 201, cases.create(projectId, await readJson(request, 96 * 1024), now()));
  }
  if (caseId && !runs && request.method === "GET") return json(response, 200, cases.detail(projectId, caseId));
  if (caseId && !runs && request.method === "PATCH") {
    return json(response, 200, cases.saveRules(projectId, caseId, await readJson(request, 8192)));
  }
  if (runs && !runId && request.method === "POST") {
    const input = await readJson(request, 256 * 1024);
    return json(response, 200, cases.recordRun(projectId, caseId, input.id, input.results, now(), input.batchId));
  }
  if (runId && request.method === "PATCH") {
    return json(response, 200, cases.reviewRun(projectId, caseId, runId, await readJson(request, 4096)));
  }
  throw new HttpError(405, "请求方法不受支持。", "method_not_allowed");
}
