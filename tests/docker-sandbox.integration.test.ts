import { describe, test, expect } from "bun:test";
import { mkdtempSync, existsSync, writeFileSync, readFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { SandboxSchema } from "../src/config/schema";
import { createBashTool } from "../src/tools/bash";
import { runVerify } from "../src/agent/verify";
import { runHooks } from "../src/agent/hooks";
import { createPermissionEngine } from "../src/permissions/modes";
import { McpClient } from "../src/mcp/client";

const enabled = process.env.FREECODE_SANDBOX_INTEGRATION === "1";
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const quote = (text: string) => "'" + text.replace(/'/g, "'\\''") + "'";
const node = (text: string) => "node -e " + quote(text);
function context(readonly = false, workspaceSource: "bind" | "copy" = "copy") {
  const cwd = mkdtempSync(join(tmpdir(), "freecode-container-integration-"));
  const sandbox = SandboxSchema.parse({ mode: "docker", image: process.env.FREECODE_SANDBOX_IMAGE, workspaceSource, workspace: readonly ? "read-only" : "read-write", memoryMb: 256, pidsLimit: 32 });
  return { cwd, subprocess: { sandbox } };
}
async function waitFor(file: string) { const end = Date.now() + 20000; while (!existsSync(file) && Date.now() < end) await sleep(50); expect(existsSync(file)).toBe(true); }

// CI explicitly enables these tests. Missing Docker/image/capabilities then
// FAIL rather than skipping, so mocked checks cannot stand in for isolation.
describe.skipIf(!enabled)("real Docker containment", () => {
  test("project writes work while external host files and rootfs writes are denied", async () => {
    const ctx = context(false, "bind"); const outside = mkdtempSync(join(tmpdir(), "freecode-host-private-"));
    const secret = join(outside, "host-secret"); writeFileSync(secret, "must-not-be-readable");
    const result = await createBashTool().run({ command: node(`const fs=require('fs'),a=require('assert');a.throws(()=>fs.readFileSync(${JSON.stringify(secret)}));a.throws(()=>fs.writeFileSync('/etc/freecode-denied','x'));fs.writeFileSync('/workspace/result','allowed');fs.writeFileSync('/tmp/allowed','tmp');`) }, ctx);
    expect(result.ok).toBe(true); expect(readFileSync(join(ctx.cwd, "result"), "utf8")).toBe("allowed");
  }, 60000);

  test("default copy hides private files and returns a review patch without touching the host", async () => {
    const ctx = context();
    for (const file of [".git", ".env", "hidden.txt"]) writeFileSync(join(ctx.cwd, file), "private");
    writeFileSync(join(ctx.cwd, ".gitignore"), "hidden.txt\n");
    writeFileSync(join(ctx.cwd, "visible.txt"), "before\n");
    const result = await createBashTool().run({ command: node("const fs=require('fs'),a=require('assert'); for(const p of ['.git','.env','hidden.txt'])a(!fs.existsSync(p));a.equal(fs.readFileSync('visible.txt','utf8'),'before\\n');fs.writeFileSync('visible.txt','after\\n')") }, ctx);
    expect(result.ok).toBe(true);
    expect(readFileSync(join(ctx.cwd, "visible.txt"), "utf8")).toBe("before\n");
    expect(readFileSync(String(result.metadata?.reviewPatch), "utf8")).toContain("+after");
  }, 60000);

  test("default network blocks outbound access", async () => {
    const ctx = context();
    const result = await createBashTool().run({ command: node("const s=require('net').createConnection({host:'1.1.1.1',port:443});s.on('connect',()=>process.exit(9));s.on('error',()=>process.exit(0));setTimeout(()=>process.exit(0),1500);") }, ctx);
    expect(result.ok).toBe(true);
  }, 60000);

  test("nonroot identity, seccomp, no-new-privileges and cgroup ceilings are active", async () => {
    const ctx = context();
    const result = await createBashTool().run({ command: node("const fs=require('fs'),a=require('assert');a.notEqual(process.getuid(),0);const s=fs.readFileSync('/proc/self/status','utf8');a.match(s,/NoNewPrivs:\\s+1/);a.match(s,/Seccomp:\\s+2/);a.match(s,/CapEff:\\s+0+\\n/);if(fs.existsSync('/sys/fs/cgroup/memory.max'))a.equal(fs.readFileSync('/sys/fs/cgroup/memory.max','utf8').trim(),'268435456');if(fs.existsSync('/sys/fs/cgroup/pids.max'))a.equal(fs.readFileSync('/sys/fs/cgroup/pids.max','utf8').trim(),'32');") }, ctx);
    expect(result.ok).toBe(true);
  }, 60000);

  test("read-only workspace rejects project mutations", async () => {
    const ctx = context(true);
    const result = await createBashTool().run({ command: "touch /workspace/denied" }, ctx);
    expect(result.ok).toBe(false); expect(existsSync(join(ctx.cwd, "denied"))).toBe(false);
  }, 60000);

  test("verification and hook stdin run in disposable filtered workspaces", async () => {
    const ctx = context();
    const security = { permission: createPermissionEngine("bypass"), promptUser: () => "deny" as const, repositoryRoot: ctx.cwd, subprocess: ctx.subprocess };
    const verified = await runVerify({ source: "config", commands: [node("require('fs').writeFileSync('/workspace/verified','yes')")] }, ctx.cwd, undefined, undefined, security);
    expect(verified.ok).toBe(true); expect(existsSync(join(ctx.cwd, "verified"))).toBe(false);
    const hook = await runHooks("PreToolUse", { PreToolUse: [{ command: node("let s='';process.stdin.on('data',b=>s+=b);process.stdin.on('end',()=>{require('assert').equal(JSON.parse(s).event,'PreToolUse');require('fs').writeFileSync('/workspace/hook','yes')});") }] }, { cwd: ctx.cwd, event: "PreToolUse" }, undefined, undefined, ctx.subprocess);
    expect(hook.blocked).toBe(false); expect(existsSync(join(ctx.cwd, "hook"))).toBe(false);
  }, 60000);

  test("cancellation stops detached descendants inside the container", async () => {
    const ctx = context(false, "bind"); const controller = new AbortController(); const heartbeat = join(ctx.cwd, "heartbeat");
    const command = node("require('child_process').spawn('node',['-e',\"setInterval(()=>require('fs').appendFileSync('/workspace/heartbeat','.'),30)\"],{detached:true,stdio:'ignore'}).unref();setInterval(()=>{},1000);");
    const pending = createBashTool().run({ command }, { ...ctx, signal: controller.signal });
    try {
      await waitFor(heartbeat); controller.abort(); expect((await pending).ok).toBe(false);
      await sleep(200); const size = readFileSync(heartbeat).length; await sleep(250); expect(readFileSync(heartbeat).length).toBe(size);
    } finally { controller.abort(); await pending; }
  }, 60000);

  test("stdio MCP commands map project paths and retain only explicit credentials", async () => {
    const ctx = context(); const server = join(ctx.cwd, "server.cjs");
    copyFileSync(join(import.meta.dir, "fixtures", "process-tree.cjs"), server);
    const client = new McpClient({ name: "container", command: "node", args: [server, "mcp"], cwd: ctx.cwd, subprocess: ctx.subprocess, env: { EXPLICIT_VALUE: "chosen" } });
    const previous = process.env.FREECODE_TEST_SECRET; process.env.FREECODE_TEST_SECRET = "fixture-parent-only";
    try { await client.start(); expect(JSON.parse((await client.callTool("env", {})).text)).toEqual({ secretPresent: false, explicit: "chosen" }); }
    finally { await client.close(); if (previous === undefined) delete process.env.FREECODE_TEST_SECRET; else process.env.FREECODE_TEST_SECRET = previous; }
  }, 60000);

  test("the final authorization guard prevents a prepared container from starting", async () => {
    const ctx = context(); let checked = false;
    const result = await createBashTool().run({ command: "echo unsafe > /workspace/EXECUTED" }, { ...ctx, beforeSubprocessStart: async () => { checked = true; throw new Error("repository changed during setup"); } });
    expect(checked).toBe(true); expect(result.ok).toBe(false); expect(result.error).toContain("repository changed during setup");
    expect(existsSync(join(ctx.cwd, "EXECUTED"))).toBe(false);
  }, 60000);

  test("host IPC sockets are refused before execution", async () => {
    const ctx = context(false, "bind"); const server = createServer(); const socket = join(ctx.cwd, "host.sock");
    await new Promise<void>((done, fail) => { server.once("error", fail); server.listen(socket, done); });
    try { const result = await createBashTool().run({ command: "echo denied > /workspace/EXECUTED" }, ctx); expect(result.ok).toBe(false); expect(result.error).toContain("host IPC"); expect(existsSync(join(ctx.cwd, "EXECUTED"))).toBe(false); }
    finally { await new Promise<void>((done) => server.close(() => done())); }
  }, 60000);
});
