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
];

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
      db.exec(migration.sql);
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return LATEST_SCHEMA_VERSION;
}
