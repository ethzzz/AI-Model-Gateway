import { APIS, HttpError, PROVIDERS, ROUTE_STRATEGIES } from "../core.mjs";
import { GatewayDatabase } from "../db/index.mjs";
import { CallRepository } from "./calls.mjs";
import { PlaygroundCaseRepository } from "./playground-cases.mjs";
import { ProjectRepository } from "./projects.mjs";
import { ProviderRepository } from "./providers.mjs";
import { RouteRepository } from "./routes.mjs";
import { exportTopology, importTopology } from "./topology.mjs";
import { UsageRepository } from "./usage.mjs";

export class Store {
  constructor(directory, masterKey, options = {}) {
    this.database = new GatewayDatabase(directory, masterKey);
    this.providers = new ProviderRepository(this.database);
    this.routes = new RouteRepository(this.database, this.providers);
    this.projects = new ProjectRepository(this.database);
    this.calls = new CallRepository(this.database, options.calls);
    this.playgroundCases = new PlaygroundCaseRepository(this.database);
    this.usage = new UsageRepository(this.database);
  }

  get schemaVersion() {
    return this.database.schemaVersion;
  }

  close() {
    this.database.close();
  }

  state(nowMs = Date.now()) {
    return {
      presets: PROVIDERS,
      apis: APIS,
      strategies: ROUTE_STRATEGIES,
      providers: this.providers.list(),
      routes: this.routes.list(),
      projects: this.projects.list(this.usage.listCurrentUsage(nowMs)),
      calls: this.calls.list({ limit: 100 }),
      summary: this.calls.summary(nowMs - 86_400_000),
    };
  }

  saveProvider(input, id, editing = false) { return this.providers.save(input, id, editing); }
  deleteProvider(id) { return this.providers.delete(id); }
  getProvider(id) { return this.providers.get(id); }

  saveRoute(input, alias = null) { return this.routes.save(input, alias); }
  deleteRoute(alias) { return this.routes.delete(alias); }
  resolveRoute(alias, project) { return this.routes.resolve(alias, project); }

  saveProject(input, id, editing = false) { return this.projects.save(input, id, editing); }
  rotateProjectKey(id) { return this.projects.rotateKey(id); }
  deleteProject(id) { return this.projects.delete(id); }
  authenticateProject(key) { return this.projects.authenticate(key); }
  getActiveProject(id) { return this.projects.getActive(id); }
  projectModels(id) { return this.projects.models(id); }

  recordCall(call) { return this.calls.record(call); }
  listCalls(query) { return this.calls.list(query); }
  queryCalls(query) { return this.calls.query(query); }

  getProjectUsage(projectId, nowMs) { return this.usage.getProjectUsage(projectId, nowMs); }
  recordProjectUsage(projectId, delta, nowMs) { return this.usage.addUsage(projectId, delta, nowMs); }
  getProjectUsageHistory(projectId, nowMs) {
    if (!this.projects.exists(projectId)) throw new HttpError(404, "项目不存在。", "project_not_found");
    return this.usage.listDailyUsage(projectId, nowMs);
  }

  exportTopology() { return exportTopology(this); }
  importTopology(input) { return importTopology(this, input); }
}
