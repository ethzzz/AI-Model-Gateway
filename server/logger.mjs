export function createLogger(stream = console) {
  function write(level, event, details = {}) {
    const entry = {
      time: new Date().toISOString(),
      level,
      event,
      ...details,
    };
    const method = level === "error" ? "error" : level === "warn" ? "warn" : "log";
    stream[method](JSON.stringify(entry));
  }

  return {
    info: (event, details) => write("info", event, details),
    warn: (event, details) => write("warn", event, details),
    error: (event, error, details = {}) => write("error", event, {
      ...details,
      error: error instanceof Error
        ? { name: error.name, message: error.message, stack: error.stack }
        : String(error),
    }),
  };
}
