import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MIME_TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".svg", "image/svg+xml"],
  [".ico", "image/x-icon"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
]);

function walkAssets(dir, prefix, files) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    const routePath = `${prefix}/${encodeURIComponent(entry.name)}`;
    if (entry.isDirectory()) {
      walkAssets(fullPath, routePath, files);
      continue;
    }
    const type = MIME_TYPES.get(extname(entry.name).toLowerCase());
    if (!entry.isFile() || !type) continue;
    files.set(routePath, { body: readFileSync(fullPath), type });
  }
}

export function loadFrontend(distDir = fileURLToPath(new URL("../../dist", import.meta.url))) {
  let index;
  try {
    index = readFileSync(join(distDir, "index.html"));
  } catch (error) {
    if (error.code === "ENOENT") return new Map();
    throw error;
  }

  const files = new Map([["/", { body: index, type: "text/html; charset=utf-8" }]]);
  walkAssets(join(distDir, "assets"), "/assets", files);
  return files;
}
