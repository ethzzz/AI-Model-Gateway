import { APIS, HttpError } from "../core.mjs";
import { proxyModel } from "../proxy/pipeline.mjs";
import { json, readApiKey, readJson } from "./response.mjs";

export async function handleV1(request, response, pathname, context) {
  const { store, timeout, requestId } = context;
  const project = store.authenticateProject(readApiKey(request));
  if (!project) throw new HttpError(401, "项目密钥无效或项目已停用。", "invalid_api_key");

  const method = request.method;
  if (method === "GET" && pathname === "/v1/models") {
    return json(response, 200, { object: "list", data: store.projectModels(project.id) });
  }
  if (method === "GET" && pathname.startsWith("/v1/models/")) {
    const target = pathname.slice("/v1/models/".length);
    const model = store.projectModels(project.id).find(({ id }) => id === target);
    if (model) return json(response, 200, model);
    throw new HttpError(404, "当前项目无法访问该模型别名。", "model_not_found");
  }

  const api = pathname.slice("/v1/".length);
  if (method === "POST" && Object.hasOwn(APIS, api)) {
    const input = await readJson(request);
    return proxyModel(context, response, input, api, {
      project,
      timeout,
      requestId,
      requestHeaders: request.headers,
    });
  }

  throw new HttpError(404, "接口不存在。", "not_found");
}
