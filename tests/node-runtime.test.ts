import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

function fixture(): string {
  const build = readFileSync(join(import.meta.dir, "..", "build.mjs"), "utf8");
  const shim = /const shim = `([\s\S]*?)`;/.exec(build)?.[1];
  if (!shim) throw new Error("Build's startup shim is missing");
  const directory = mkdtempSync(join(tmpdir(), "freecode-node-runtime-"));
  writeFileSync(join(directory, "package.json"), '{"type":"module"}');
  writeFileSync(join(directory, "cli.js"), shim);
  writeFileSync(join(directory, "main.js"), 'console.log("MAIN_IMPORTED:" + process.env.NODE_ENV)');
  return directory;
}

test("the npm startup shim rejects Node 18 before loading application dependencies", () => {
  const result = spawnSync("node", ["--input-type=module", "-e", 'Object.defineProperty(process.versions,"node",{value:"18.20.0"}); await import("./cli.js")'], { cwd: fixture(), encoding: "utf8", env: { ...process.env, NODE_ENV: "" }, timeout: 10000 });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("requires Node.js 20 or newer");
  expect(result.stdout).not.toContain("MAIN_IMPORTED");
});

test("the npm startup shim loads the app in production on a supported Node runtime", () => {
  const result = spawnSync("node", ["cli.js"], { cwd: fixture(), encoding: "utf8", env: { ...process.env, NODE_ENV: "" }, timeout: 10000 });
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("MAIN_IMPORTED:production");
});
