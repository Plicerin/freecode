import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

async function nodeFixture(cwd: string, entry: string) {
  // Use the asynchronous Bun process API: Bun's Windows spawnSync timeout path
  // can return ETIMEDOUT immediately under a full-suite load.
  const child = Bun.spawn(["node", entry], { cwd, env: { ...process.env, NODE_ENV: "" }, stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => child.kill(), 10000);
  try {
    const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { status, stdout, stderr };
  } finally { clearTimeout(timer); }
}

test("the npm startup shim rejects Node 18 before loading application dependencies", async () => {
  const cwd = fixture();
  // A file-backed entry avoids Windows/Bun command-line eval quoting/spawn issues.
  writeFileSync(join(cwd, "node18.mjs"), 'Object.defineProperty(process.versions,"node",{value:"18.20.0"}); await import("./cli.js")');
  const result = await nodeFixture(cwd, "node18.mjs");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("requires Node.js 20 or newer");
  expect(result.stdout).not.toContain("MAIN_IMPORTED");
});

test("the npm startup shim loads the app in production on a supported Node runtime", async () => {
  const result = await nodeFixture(fixture(), "cli.js");
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("MAIN_IMPORTED:production");
});
