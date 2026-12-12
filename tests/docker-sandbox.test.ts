import { test, expect } from "bun:test";
import { existsSync, readFileSync, realpathSync, mkdtempSync, mkdirSync, symlinkSync, writeFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, basename, dirname } from "node:path";
import { SandboxSchema } from "../src/config/schema";
import { loadJsoncSettings } from "../src/config/settings-jsonc";
import { dockerCreateArguments, dockerExecutable, prepareDockerSandbox, requireDockerCapabilities } from "../src/utils/docker-sandbox";
import { subprocessEnv, spawnSubprocess } from "../src/utils/subprocess";
import { createBashTool, spawnArgs } from "../src/tools/bash";
import { createPermissionEngine } from "../src/permissions/modes";
import { executionApproval, RepositoryTrust } from "../src/permissions/repository-trust";
import { runVerify } from "../src/agent/verify";
import { runHooks } from "../src/agent/hooks";
import { runAgentLoop } from "../src/agent/loop";
import { z } from "zod";
import { mcpToolToTool } from "../src/mcp/adapter";
import { McpClient } from "../src/mcp/client";

const image = "sha256:" + "f".repeat(64);
const configured = () => SandboxSchema.parse({ mode: "docker", image, dockerPath: process.execPath });
const project = () => mkdtempSync(join(tmpdir(), "freecode-sandbox-test-"));

test("sandbox settings default to offline bounded isolation and require immutable images", () => {
  const value = SandboxSchema.parse({ mode: "docker", image });
  expect(value).toMatchObject({ network: "none", workspaceSource: "copy", workspace: "read-write", memoryMb: 1024, cpus: 2, pidsLimit: 128, tmpMb: 128 });
  for (const image of ["node:latest", "node:22", "--privileged", "sha256:bad"]) expect(SandboxSchema.safeParse({ mode: "docker", image }).success).toBe(false);
  expect(SandboxSchema.safeParse({ mode: "docker", image: "node@" + image }).success).toBe(true);
});

test("unknown modes, mounts, bypass flags, and invalid resource limits fail closed", () => {
  const file = join(project(), "settings.json");
  for (const sandbox of [{ mode: "automatic" }, { mode: "off", image }, { mode: "docker", image, workspaceSource: "all" }, { mode: "docker", image, mounts: ["/"] }, { mode: "docker", image, network: "host" }, { mode: "docker", image, privileged: true }, { mode: "docker", image, memoryMb: 0 }, { mode: "docker", image, pidsLimit: -1 }, { mode: "docker", image, cpus: 0 }]) {
    writeFileSync(file, JSON.stringify({ subprocess: { sandbox } }));
    expect(() => loadJsoncSettings(file)).toThrow(/Refusing/);
  }
});

test("container arguments enforce the declared boundary without interpreting command text", () => {
  const config = SandboxSchema.parse({ mode: "docker", image }); if (config.mode !== "docker") throw new Error();
  const command = "printf '%s' '--privileged; docker run -v /:/host'";
  const args = dockerCreateArguments(config, "/project with spaces", "/workspace/nested", "unique-name", "/private/child.env", "/bin/sh", ["-c", command]);
  for (const flag of ["--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pull=never", "--init", "--log-driver=none"]) expect(args).toContain(flag);
  expect(args[args.indexOf("--network") + 1]).toBe("none");
  expect(args[args.indexOf("--mount") + 1]).toBe("type=bind,source=/project with spaces,target=/workspace,bind-recursive=disabled");
  expect(args[args.indexOf("--user") + 1]).not.toMatch(/^0:/);
  expect(args.filter((arg) => arg === "--mount")).toHaveLength(1);
  expect(args.slice(-3)).toEqual([image, "-c", command]);
  expect(args).not.toContain("--privileged"); expect(args).not.toContain("--publish");
});

test("read-only workspace and explicit bridge access remain distinct policies", () => {
  const config = SandboxSchema.parse({ mode: "docker", image, network: "bridge", workspace: "read-only" }); if (config.mode !== "docker") throw new Error();
  const args = dockerCreateArguments(config, "/project", "/workspace", "name", "/env", "node", ["-v"]);
  expect(args[args.indexOf("--network") + 1]).toBe("bridge");
  expect(args[args.indexOf("--mount") + 1]).toEndWith(",readonly");
});

test("engines missing kernel limits or seccomp are refused", () => {
  const valid = { OSType: "linux", MemoryLimit: true, SwapLimit: true, CpuCfsQuota: true, PidsLimit: true, SecurityOptions: ["name=seccomp,profile=builtin"] };
  expect(() => requireDockerCapabilities(valid)).not.toThrow();
  for (const key of ["MemoryLimit", "SwapLimit", "CpuCfsQuota", "PidsLimit"]) expect(() => requireDockerCapabilities({ ...valid, [key]: false })).toThrow(/requires a Linux engine/);
  expect(() => requireDockerCapabilities({ ...valid, OSType: "windows" })).toThrow();
  expect(() => requireDockerCapabilities({ ...valid, SecurityOptions: [] })).toThrow();
});

test("project executables and relative Docker paths cannot become trusted launchers", () => {
  const cwd = project(); const file = join(cwd, "docker.exe"); writeFileSync(file, "untrusted");
  expect(() => dockerExecutable(file, cwd)).toThrow(/outside the project/);
  // Windows runners can supply a DOS short TEMP while file APIs expand it.
  expect(() => dockerExecutable(realpathSync.native(file), cwd)).toThrow(/outside the project/);
  expect(() => dockerExecutable(file, realpathSync.native(cwd))).toThrow(/outside the project/);
  expect(() => dockerExecutable("docker", cwd)).toThrow(/absolute executable/);
  expect(dockerExecutable(process.execPath, cwd)).toBeTruthy();
});

test("working-directory escapes and overbroad workspace roots are rejected", async () => {
  const cwd = project(), outside = project();
  const run = (root: string, directory: string) => prepareDockerSandbox(configured(), { file: "node", args: ["-v"], cwd: directory, projectRoot: root }, {}, subprocessEnv());
  await expect(run(cwd, outside)).rejects.toThrow(/inside the project/);
  await expect(run(homedir(), homedir())).rejects.toThrow(/home directory/);
});

test("direct bind escaping symlinks and Windows junctions are refused before Docker control execution", async () => {
  const cwd = project(), outside = project(); mkdirSync(join(outside, "private"));
  symlinkSync(outside, join(cwd, "escape"), process.platform === "win32" ? "junction" : "dir");
  await expect(prepareDockerSandbox(SandboxSchema.parse({ ...configured(), workspaceSource: "bind" }), { file: "node", args: ["-v"], cwd, projectRoot: cwd }, {}, subprocessEnv())).rejects.toThrow(/symbolic link.*outside/);
});

test("sandboxed shell invocation uses Linux syntax unchanged on every host", () => {
  expect(spawnArgs("cat a && echo $HOME", undefined, { sandbox: configured() })).toEqual({ file: "/bin/sh", args: ["-c", "cat a && echo $HOME"], useShell: false });
});

test("missing Docker fails closed for Bash and direct subprocess launches", async () => {
  const cwd = project(); const missing = join(cwd, "missing-docker"); const sandbox = SandboxSchema.parse({ mode: "docker", image, dockerPath: missing });
  const marker = join(cwd, "HOST_EXECUTED");
  const result = await createBashTool().run({ command: "node -e \"require('fs').writeFileSync('HOST_EXECUTED','yes')\"" }, { cwd, subprocess: { sandbox } });
  expect(result.ok).toBe(false); expect(result.error).toContain("dockerPath"); expect(existsSync(marker)).toBe(false);
  await expect(spawnSubprocess("node", ["-v"], { cwd, policy: { sandbox } })).rejects.toThrow(/dockerPath/);
});

test("a failed engine never falls back to host execution", async () => {
  const cwd = project();
  const result = await createBashTool().run({ command: "node -e \"require('fs').writeFileSync('HOST_EXECUTED','yes')\"" }, { cwd, subprocess: { sandbox: configured() } });
  expect(result.ok).toBe(false); expect(result.error).toContain("local Linux engine"); expect(existsSync(join(cwd, "HOST_EXECUTED"))).toBe(false);
}, 30000);

test("verification, hooks, and MCP cannot escape a required but unavailable sandbox", async () => {
  const cwd = project(); const sandbox = SandboxSchema.parse({ mode: "docker", image, dockerPath: join(cwd, "missing") });
  const command = "node -e \"require('fs').writeFileSync('HOST_EXECUTED','yes')\"";
  const security = { permission: createPermissionEngine("bypass"), promptUser: () => "deny" as const, subprocess: { sandbox } };
  expect((await runVerify({ source: "config", commands: [command] }, cwd, undefined, undefined, security)).ok).toBe(false);
  expect((await runHooks("PreToolUse", { PreToolUse: [{ command }] }, { cwd }, undefined, undefined, { sandbox })).blocked).toBe(true);
  const client = new McpClient({ name: "required-sandbox", command: "node", args: ["-v"], cwd, subprocess: { sandbox } });
  await expect(client.start()).rejects.toThrow(/dockerPath/);
  expect(existsSync(join(cwd, "HOST_EXECUTED"))).toBe(false);
});

test("sandboxed background execution is refused rather than running on the host", async () => {
  const cwd = project(); const result = await createBashTool().run({ command: "echo unsafe", runInBackground: true }, { cwd, subprocess: { sandbox: configured() } });
  expect(result.ok).toBe(false); expect(result.error).toContain("Background Shell is unavailable");
});

test("approval previews include the actual host/container boundary and limits", async () => {
  const cwd = project(); let preview = "";
  await expect(executionApproval("node -v", cwd, { permission: createPermissionEngine("auto", { cwd }), trust: new RepositoryTrust(join(project(), "trust.json")), subprocess: { sandbox: configured() }, promptUser: (request) => { if (request.tool === "RepositoryTrust") return "allow"; preview = request.argsSummary; return "deny"; } })).rejects.toThrow(/approval was denied/);
  expect(JSON.parse(preview).sandboxBoundary).toMatchObject({ hostWorkspace: cwd, containerWorkspace: "/workspace", shell: "/bin/sh (Linux)", policy: { image, workspaceSource: "copy", network: "none", memoryMb: 1024, pidsLimit: 128 } });
});

async function withDockerFixture(name: "slow-docker" | "review-docker", run: (binary: string) => Promise<void>) {
  const tools = mkdtempSync(join(tmpdir(), "freecode-docker-fixture-"));
  const binary = join(tools, process.platform === "win32" ? name + ".exe" : name);
  try {
    const compiled = Bun.spawn([process.execPath, "build", "--compile", join(import.meta.dir, "fixtures", name + ".ts"), "--outfile", binary], { stderr: "pipe" });
    const timeout = setTimeout(() => compiled.kill(), 30000);
    try {
      const [status, error] = await Promise.all([compiled.exited, new Response(compiled.stderr).text()]);
      if (status !== 0) throw new Error("Docker fixture failed to compile: " + error);
    } finally { clearTimeout(timeout); }
    await run(binary);
  } finally {
    await removeBinary(binary);
    rmdirSync(tools);
  }
}

test("Shell exports changes only after confirmed container removal and cleans up the staged tree", async () => {
  await withDockerFixture("review-docker", async (binary) => {
    const cwd = project();
    const sandbox = SandboxSchema.parse({ mode: "docker", image, dockerPath: binary });
    writeFileSync(join(cwd, ".env"), "private");
    writeFileSync(join(cwd, "source.txt"), "original\n");
    const run = () => createBashTool().run({ command: "echo fixture" }, { cwd, subprocess: { sandbox } });
    const success = await run();
    expect(success.error).toBeUndefined();
    expect(success.ok).toBe(true);
    const patch = String(success.metadata?.reviewPatch);
    expect(readFileSync(patch, "utf8")).toContain("+changed");
    expect(readFileSync(join(cwd, "source.txt"), "utf8")).toBe("original\n");
    expect(existsSync(success.output.trim().split("\n").at(-1)!)).toBe(false);
    if (realpathSync.native(dirname(dirname(patch))) !== realpathSync.native(tmpdir()) || !basename(dirname(patch)).startsWith("freecode-review-") || basename(patch) !== "changes.patch") throw new Error("Unexpected patch path");
    unlinkSync(patch); rmdirSync(dirname(patch));
    writeFileSync(join(cwd, "fail-cleanup"), "");
    const failed = await run();
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain("confirm Docker cleanup");
    expect(failed.metadata?.reviewPatch).toBeUndefined();
  });
}, 60000);

test("verification deadline includes asynchronous sandbox startup", async () => {
  const cwd = project();
  await withDockerFixture("slow-docker", async (binary) => {
    const sandbox = SandboxSchema.parse({ mode: "docker", image, dockerPath: binary });
    const started = Date.now();
    const result = await runVerify({ source: "config", commands: ["echo NEVER_RUN"] }, cwd, undefined, undefined, { permission: createPermissionEngine("bypass"), promptUser: () => "deny", subprocess: { sandbox, timeoutMs: 50 } });
    expect(result.ok).toBe(false); expect(result.output).toContain("timed out");
    expect(Date.now() - started).toBeLessThan(5000);
  });
}, 60000);

async function removeBinary(binary: string) {
  // On Windows execFile's abort callback can precede executable-handle release.
  // Keep the deadline assertion above strict; only bounded fixture cleanup waits.
  const cleanupDeadline = Date.now() + 5000;
  while (existsSync(binary)) {
    try { unlinkSync(binary); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (process.platform !== "win32" || !["EPERM", "EBUSY"].includes(code ?? "") || Date.now() >= cleanupDeadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

test("closing MCP while its sandbox is starting cancels startup", async () => {
  const client = new McpClient({ name: "cancel-start", command: "node", args: ["-v"], cwd: project(), subprocess: { sandbox: configured() } });
  const pending = client.start().then(() => undefined, (error: Error) => error);
  await client.close(); const error = await pending;
  expect(error).toBeInstanceOf(Error); expect(error?.message).toMatch(/cancel/i);
});

test("an existing host MCP server cannot service calls under a newly enabled sandbox", async () => {
  const cwd = project(); const client = new McpClient({ name: "old-host-server", command: process.execPath, args: [join(import.meta.dir, "fixtures", "fake-mcp-server.ts")], cwd });
  try {
    await client.start(); const tool = mcpToolToTool(client, { name: "echo" });
    const result = await tool.run({ text: "must not be sent" }, { cwd, subprocess: { sandbox: configured() } });
    expect(result.ok).toBe(false); expect(result.error).toContain("sandbox policy changed");
    await expect(client.callTool("echo", { text: "closed" })).rejects.toThrow(/not running/);
  } finally { await client.close(); }
});

test("the agent rechecks repository trust immediately before deferred shell dispatch", async () => {
  const cwd = project(); writeFileSync(join(cwd, "source.txt"), "approved");
  let dispatched = false, guarded = false, turn = 0;
  await runAgentLoop({ cwd, provider: { id: "mock", name: "mock", models: () => ["m"], async *stream() { if (turn++ === 0) yield { type: "tool_call", call: { id: "one", name: "Bash", arguments: { command: "echo approved" } } }; else yield { type: "text_delta", delta: "done" }; yield { type: "end", reason: "end_turn" }; } }, model: "m", prompt: "test", maxTurns: 3, permission: createPermissionEngine("manual", { cwd }), promptUser: () => "allow", tools: [{ name: "Bash", description: "deferred", permission: "confirm", schema: z.object({ command: z.string() }), async run(_args, ctx) {
    writeFileSync(join(cwd, "source.txt"), "changed during container setup");
    try { guarded = true; await ctx.beforeSubprocessStart?.(); dispatched = true; return { ok: true, output: "executed" }; }
    catch (error) { return { ok: false, output: String(error) }; }
  } }], onEvent: () => {} });
  expect(guarded).toBe(true); expect(dispatched).toBe(false);
});
