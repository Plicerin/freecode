import { describe, test, expect } from "bun:test";
import { mkdtempSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { subprocessEnv, spawnSubprocess, terminateSubprocess } from "../src/utils/subprocess";
import { createBashTool } from "../src/tools/bash";
import { runVerify } from "../src/agent/verify";
import { runHooks } from "../src/agent/hooks";
import { createPermissionEngine } from "../src/permissions/modes";
import { loadJsoncSettings } from "../src/config/settings-jsonc";
import { writeFileSync } from "node:fs";
import { McpClient } from "../src/mcp/client";

const fixture = join(import.meta.dir, "fixtures", "process-tree.cjs");
const quoted = (path: string) => `"${path.replace(/\\/g, "/")}"`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(path: string) { const end = Date.now() + 10000; while (!existsSync(path) && Date.now() < end) await sleep(25); expect(existsSync(path)).toBe(true); }
function paths() { const cwd = mkdtempSync(join(tmpdir(), "freecode-process-tree-")); return { cwd, pid: join(cwd, "pids.json"), heartbeat: join(cwd, "heartbeat") }; }
async function stopped(heartbeat: string) { await sleep(150); const size = readFileSync(heartbeat).length; await sleep(200); expect(readFileSync(heartbeat).length).toBe(size); }
const bypass = { permission: createPermissionEngine("bypass"), promptUser: () => "deny" as const };

describe("minimal subprocess environments", () => {
  test("credentials and interpreter startup controls are absent by default", () => {
    const env = subprocessEnv({}, {}, { PATH: "bin", HOME: "/home", ANTHROPIC_API_KEY: "secret", GITHUB_TOKEN: "secret", SSH_AUTH_SOCK: "/socket", NODE_OPTIONS: "--require bad.js", BASH_ENV: "/bad", GIT_CONFIG_COUNT: "1", CUSTOM_SECRET: "secret" });
    expect(env).toEqual({ PATH: "bin", HOME: "/home" });
  });
  test("user-named inheritance and explicit child values are deliberate opt-ins", () => {
    const env = subprocessEnv({ EXPLICIT_KEY: "chosen" }, { inheritEnv: ["CUSTOM_SECRET"] }, { PATH: "bin", CUSTOM_SECRET: "allowed", OTHER_SECRET: "blocked" });
    expect(env.CUSTOM_SECRET).toBe("allowed"); expect(env.EXPLICIT_KEY).toBe("chosen"); expect(env.OTHER_SECRET).toBeUndefined();
  });
  test("Bash strips a parent secret and supports explicit forwarding", async () => {
    const previous = process.env.FREECODE_TEST_SECRET; process.env.FREECODE_TEST_SECRET = "fake-fixture-value";
    try {
      const command = "node -e \"process.stdout.write(process.env.FREECODE_TEST_SECRET?'present':'absent')\"";
      expect((await createBashTool().run({ command }, { cwd: process.cwd() })).output).toMatch(/\nabsent$/);
      expect((await createBashTool().run({ command }, { cwd: process.cwd(), subprocess: { inheritEnv: ["FREECODE_TEST_SECRET"] } })).output).toMatch(/\npresent$/);
    } finally { if (previous === undefined) delete process.env.FREECODE_TEST_SECRET; else process.env.FREECODE_TEST_SECRET = previous; }
  }, 30000);
  test("hooks use the same filtered environment", async () => {
    const previous = process.env.FREECODE_TEST_SECRET; process.env.FREECODE_TEST_SECRET = "fake-fixture-value";
    try {
      const hooks = { PreToolUse: [{ command: "node -e \"process.exit(process.env.FREECODE_TEST_SECRET?2:0)\"" }] };
      expect((await runHooks("PreToolUse", hooks, {})).blocked).toBe(false);
      expect((await runHooks("PreToolUse", hooks, {}, undefined, undefined, { inheritEnv: ["FREECODE_TEST_SECRET"] })).blocked).toBe(true);
    } finally { if (previous === undefined) delete process.env.FREECODE_TEST_SECRET; else process.env.FREECODE_TEST_SECRET = previous; }
  }, 30000);
  test("MCP does not inherit parent secrets but receives explicit server env", async () => {
    const previous = process.env.FREECODE_TEST_SECRET; process.env.FREECODE_TEST_SECRET = "fake-fixture-value";
    const client = new McpClient({ name: "env-test", command: "node", args: [fixture, "mcp"], env: { EXPLICIT_VALUE: "chosen" } });
    try { await client.start(); expect(JSON.parse((await client.callTool("env", {})).text)).toEqual({ secretPresent: false, explicit: "chosen" }); }
    finally { await client.close(); if (previous === undefined) delete process.env.FREECODE_TEST_SECRET; else process.env.FREECODE_TEST_SECRET = previous; }
  }, 30000);
});

describe("owned process cancellation", () => {
  test("already canceled subprocesses never launch", async () => {
    const controller = new AbortController(); controller.abort(new Error("do not start"));
    await expect(spawnSubprocess("node", ["-e", "process.exit(0)"], { signal: controller.signal })).rejects.toThrow("do not start");
  });
  test("managed cancellation stops descendant activity", async () => {
    const p = paths(); const controller = new AbortController();
    const child = await spawnSubprocess("node", [fixture, "tree", p.pid, p.heartbeat], { signal: controller.signal, stdio: "ignore" });
    try { await waitFor(p.heartbeat); controller.abort(); await terminateSubprocess(child); await stopped(p.heartbeat); }
    finally { await terminateSubprocess(child); }
  }, 30000);
  test("verification cancellation kills its shell's descendants", async () => {
    const p = paths(); const controller = new AbortController();
    const pending = runVerify({ source: "config", commands: [`node ${quoted(fixture)} tree ${quoted(p.pid)} ${quoted(p.heartbeat)}`] }, p.cwd, controller.signal, undefined, bypass);
    try { await waitFor(p.heartbeat); controller.abort(); expect((await pending).ok).toBe(false); await stopped(p.heartbeat); }
    finally { controller.abort(); await pending; }
  }, 30000);
  test("verification deadlines stop commands and never run the next one", async () => {
    const p = paths();
    const result = await runVerify({ source: "config", commands: ["node -e \"setInterval(()=>{},1000)\"", "exit 0"] }, p.cwd, undefined, undefined, { ...bypass, subprocess: { timeoutMs: 150 } });
    expect(result.ok).toBe(false); expect(result.ranCommands).toHaveLength(1); expect(result.output).toContain("timed out");
  }, 30000);
  test("closing an MCP server stops its descendant activity", async () => {
    const p = paths(); const client = new McpClient({ name: "tree-test", command: "node", args: [fixture, "mcp", p.pid, p.heartbeat] });
    try { await client.start(); await waitFor(p.heartbeat); await client.close(); await stopped(p.heartbeat); }
    finally { await client.close(); }
  }, 30000);
});


test("oversized MCP protocol data fails closed and stops the server", async () => {
  const client = new McpClient({ name: "oversized", command: "node", args: [fixture, "oversize"] });
  try { await expect(client.start(5000)).rejects.toThrow(/8 MiB safety limit/); }
  finally { await client.close(); }
}, 30000);

test("user subprocess deadline caps model-selected Bash and hook timeouts", async () => {
  const command = "node -e \"setInterval(()=>{},1000)\"";
  const result = await createBashTool().run({ command, timeoutMs: 600000 }, { cwd: process.cwd(), subprocess: { timeoutMs: 150 } });
  expect(result.ok).toBe(false); expect(result.error).toContain("150ms");
  const hook = await runHooks("PreToolUse", { PreToolUse: [{ command, timeoutMs: 600000 }] }, {}, undefined, undefined, { timeoutMs: 150 });
  expect(hook.blocked).toBe(true); expect(hook.reason).toContain("150ms");
}, 30000);

test("invalid subprocess and permission settings fail closed", () => {
  const file = join(paths().cwd, "settings.json");
  for (const text of ['{"subprocess":{"timeoutMs":0}}', '{"subprocess":{"inheritEnv":["BAD-NAME"]}}', '{"subprocess": {', '{"permissions":{"readRoots":"*"}}', '{"trustedProviderOrigins":{"openai":["invalid"]}}']) {
    writeFileSync(file, text); expect(() => loadJsoncSettings(file)).toThrow(/Refusing/);
  }
});
