export const MIGRATIONS = [
  {
    version: 1,
    name: "initial_schema",
    sql: `
      CREATE TABLE IF NOT EXISTS providers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        preset TEXT NOT NULL,
        baseUrl TEXT NOT NULL,
        encryptedKey TEXT
      );
      CREATE TABLE IF NOT EXISTS routes (
        alias TEXT PRIMARY KEY,
        api TEXT NOT NULL,
        createdAt INTEGER NOT NULL,
        providerId TEXT NOT NULL REFERENCES providers(id),
        upstreamModel TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        active INTEGER NOT NULL,
        keyHash TEXT NOT NULL UNIQUE,
        keyPreview TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS project_routes (
        projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        alias TEXT NOT NULL REFERENCES routes(alias),
        PRIMARY KEY (projectId, alias)
      );
      CREATE TABLE IF NOT EXISTS calls (
        id INTEGER PRIMARY KEY,
        time INTEGER NOT NULL,
        project TEXT NOT NULL,
        alias TEXT NOT NULL,
        provider TEXT NOT NULL,
        api TEXT NOT NULL,
        status INTEGER NOT NULL,
        duration INTEGER NOT NULL,
        tokens INTEGER
      );
      CREATE TABLE IF NOT EXISTS settings (
        name TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
  {
    version: 2,
    name: "calls_indexes",
    sql: `
      CREATE INDEX IF NOT EXISTS idx_calls_time ON calls(time DESC);
      CREATE INDEX IF NOT EXISTS idx_calls_project ON calls(project);
      CREATE INDEX IF NOT EXISTS idx_calls_alias ON calls(alias);
    `,
  },
  {
    version: 3,
    name: "project_quotas_and_usage",
    sql: `
      ALTER TABLE projects ADD COLUMN rpmLimit INTEGER;
      ALTER TABLE projects ADD COLUMN dailyTokenLimit INTEGER;
      ALTER TABLE projects ADD COLUMN monthlyTokenLimit INTEGER;
      CREATE TABLE IF NOT EXISTS project_usage (
        projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        periodType TEXT NOT NULL,
        periodKey TEXT NOT NULL,
        requests INTEGER NOT NULL DEFAULT 0,
        tokens INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (projectId, periodType, periodKey)
      );
      CREATE INDEX IF NOT EXISTS idx_project_usage_period ON project_usage(periodType, periodKey);
    `,
  },
  {
    version: 4,
    name: "route_fallbacks",
    sql: `
      CREATE TABLE IF NOT EXISTS route_fallbacks (
        alias TEXT NOT NULL REFERENCES routes(alias) ON DELETE CASCADE,
        priority INTEGER NOT NULL,
        providerId TEXT NOT NULL REFERENCES providers(id),
        upstreamModel TEXT NOT NULL,
        PRIMARY KEY (alias, priority)
      );
      CREATE INDEX IF NOT EXISTS idx_route_fallbacks_provider ON route_fallbacks(providerId);
      ALTER TABLE calls ADD COLUMN fallback INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 5,
    name: "calls_observability",
    sql: `
      ALTER TABLE calls ADD COLUMN upstreamModel TEXT;
      ALTER TABLE calls ADD COLUMN inputTokens INTEGER;
      ALTER TABLE calls ADD COLUMN outputTokens INTEGER;
      ALTER TABLE calls ADD COLUMN ttft INTEGER;
      ALTER TABLE calls ADD COLUMN errorCode TEXT;
      ALTER TABLE calls ADD COLUMN errorMessage TEXT;
      CREATE INDEX IF NOT EXISTS idx_calls_status ON calls(status);
    `,
  },
  {
    version: 6,
    name: "provider_custom_headers",
    sql: `
      ALTER TABLE providers ADD COLUMN customHeaders TEXT;
    `,
  },
  {
    version: 7,
    name: "playground_comparison_cases",
    sql: `
      CREATE TABLE IF NOT EXISTS playground_cases (
        id TEXT PRIMARY KEY,
        projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        sides TEXT NOT NULL,
        createdAt INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_playground_cases_project ON playground_cases(projectId, createdAt DESC);
      CREATE TABLE IF NOT EXISTS playground_case_runs (
        id TEXT PRIMARY KEY,
        caseId TEXT NOT NULL REFERENCES playground_cases(id) ON DELETE CASCADE,
        results TEXT NOT NULL,
        createdAt INTEGER NOT NULL,
        verdict TEXT CHECK (verdict IN ('passed', 'failed')),
        baseline INTEGER NOT NULL DEFAULT 0 CHECK (baseline IN (0, 1))
      );
      CREATE INDEX IF NOT EXISTS idx_playground_runs_case ON playground_case_runs(caseId, createdAt DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_playground_runs_baseline ON playground_case_runs(caseId) WHERE baseline = 1;
    `,
  },
  {
    version: 8,
    name: "playground_batch_history",
    sql: `
      CREATE TABLE IF NOT EXISTS playground_batch_items (
        batchId TEXT NOT NULL,
        projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        caseId TEXT NOT NULL REFERENCES playground_cases(id) ON DELETE CASCADE,
        createdAt INTEGER NOT NULL,
        baselineId TEXT REFERENCES playground_case_runs(id),
        runId TEXT UNIQUE REFERENCES playground_case_runs(id),
        status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','done','error','stopped')),
        error TEXT,
        PRIMARY KEY (batchId, caseId)
      );
      CREATE INDEX IF NOT EXISTS idx_batch_history ON playground_batch_items(projectId, createdAt DESC, batchId);
    `,
  },
  {
    version: 9,
    name: "playground_case_rules",
    sql: `
      CREATE TABLE IF NOT EXISTS playground_case_rules (
        caseId TEXT NOT NULL REFERENCES playground_cases(id) ON DELETE CASCADE,
        batchId TEXT NOT NULL DEFAULT '',
        rules TEXT NOT NULL,
        PRIMARY KEY (caseId, batchId)
      );
    `,
  },
  {
    version: 10,
    name: "pool_strategy_and_cost_accounting",
    run(db) {
      addColumnIfMissing(db, "routes", "strategy", "TEXT NOT NULL DEFAULT 'priority'");
      addColumnIfMissing(db, "routes", "inputPrice", "REAL");
      addColumnIfMissing(db, "routes", "outputPrice", "REAL");
      addColumnIfMissing(db, "route_fallbacks", "inputPrice", "REAL");
      addColumnIfMissing(db, "route_fallbacks", "outputPrice", "REAL");
      addColumnIfMissing(db, "calls", "cost", "REAL");
      addColumnIfMissing(db, "project_usage", "cost", "REAL NOT NULL DEFAULT 0");
    },
  },
];

function addColumnIfMissing(db, table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (columns.some((col) => col.name === column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

export const LATEST_SCHEMA_VERSION = MIGRATIONS.at(-1).version;

export function runMigrations(db) {
  const current = db.prepare("PRAGMA user_version").get().user_version;
  if (current > LATEST_SCHEMA_VERSION) {
    throw new Error(`数据库版本（v${current}）高于当前程序支持的版本（v${LATEST_SCHEMA_VERSION}）。`);
  }
  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;
    db.exec("BEGIN IMMEDIATE");
    try {
      if (typeof migration.run === "function") {
        migration.run(db);
      } else {
        db.exec(migration.sql);
      }
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return LATEST_SCHEMA_VERSION;
}
