import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadFrontend } from "../server/http/static.mjs";

test("loadFrontend loads index and recursively discovers nested assets with proper MIME types", (context) => {
  const dir = mkdtempSync(join(tmpdir(), "mgw-static-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));

  mkdirSync(join(dir, "assets", "fonts"), { recursive: true });
  writeFileSync(join(dir, "index.html"), "<!doctype html><div id='root'></div>");
  writeFileSync(join(dir, "assets", "app.js"), "console.log('ok');");
  writeFileSync(join(dir, "assets", "logo.svg"), "<svg></svg>");
  writeFileSync(join(dir, "assets", "fonts", "inter.woff2"), "fontdata");
  writeFileSync(join(dir, "assets", "ignored.txt"), "skip");

  const files = loadFrontend(dir);
  assert.equal(files.get("/")?.type, "text/html; charset=utf-8");
  assert.equal(files.get("/assets/app.js")?.type, "text/javascript; charset=utf-8");
  assert.equal(files.get("/assets/logo.svg")?.type, "image/svg+xml");
  assert.equal(files.get("/assets/fonts/inter.woff2")?.type, "font/woff2");
  assert.equal(files.has("/assets/ignored.txt"), false);
});
