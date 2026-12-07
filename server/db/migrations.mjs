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
