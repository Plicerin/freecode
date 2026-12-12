import { describe, test, expect } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SubprocessSchema } from "../src/config/schema";
import { spawn } from "node:child_process";
import { createProcessStopTool, processInventoryQuery, validateProcessIdentities, type ProcessIdentity, type ProcessBackend } from "../src/tools/process-stop";
import { prepareShellCommand } from "../src/tools/shell-contract";
import { createShellTool } from "../src/tools/bash";
import { createPermissionEngine, createApprovalRequest, type ApprovalRequest, type ApprovalDecision } from "../src/permissions/modes";
import { executionApproval, RepositoryTrust } from "../src/permissions/repository-trust";
import { approvalOptions, processStopSummary } from "../src/tui/approval-options";
import type { ApprovalAudit } from "../src/permissions/approval-audit";
import { runAgentLoop, type AgentEvent } from "../src/agent/loop";
import type { Tool, ToolContext } from "../src/tools/types";
import { appendEvent, type Session } from "../src/session/manager";

const identity = (extra: Partial<ProcessIdentity> = {}): ProcessIdentity => ({ pid: 20188, parentPid: 100, name: "DesktopCopilot", executable: "C:\\App\\DesktopCopilot.exe", startTicks: "639000000000000000", startedAt: "2026-12-10T06:17:00.000Z", ...extra });
const context = (): ToolContext => ({ cwd: process.cwd() });
function fixtureBackend() {
  let current = [identity()]; let stopped = 0;
  const backend: ProcessBackend = {
    async inspect() { return structuredClone(current); },
    async stop(targets, force) { stopped++; return { ok: true, output: `requested ${targets[0]?.pid} force=${force}`, metadata: { exitConfirmed: false } }; },
  };
  return { backend, tool: createProcessStopTool(backend), stopped: () => stopped, change: (value: ProcessIdentity[]) => { current = value; } };
}
const stopRequest = () => createApprovalRequest("ProcessStop", { pid: 20188, targets: [identity()] }, "danger", process.cwd());
function scripted(name: string, args: object) {
  let calls = 0;
  return { id: "mock", name: "fixture", models: () => ["test"], async *stream() {
    if (calls++ === 0) yield { type: "tool_call" as const, call: { id: "call", name, arguments: args as Record<string, unknown> } };
    else yield { type: "text_delta" as const, delta: "Inspection complete." };
    yield { type: "end" as const, reason: "end_turn" as const };
  } };
}
async function dispatch(tool: Tool, decision: ApprovalDecision = "deny", afterPrompt?: () => void) {
  const cwd = mkdtempSync(join(tmpdir(), "freecode-process-dispatch-"));
  const requests: ApprovalRequest[] = [], events: AgentEvent[] = [], audit: ApprovalAudit[] = [];
  const permission = createPermissionEngine("bypass", { cwd, audit: (event) => audit.push(event) });
  await runAgentLoop({ cwd, provider: scripted(tool.name, { pid: 20188, force: true }), tools: [tool], model: "test", prompt: "Why do you need to terminate? Do not close either application.", maxTurns: 3, permission,
    promptUser: (request) => { requests.push(request); afterPrompt?.(); return decision; }, onEvent: (event) => events.push(event) });
  return { requests, events, audit };
}

describe("specific process approval", () => {
  for (const mode of ["manual", "auto", "bypass"] as const) test(`${mode} never skips one-time process-stop confirmation`, async () => {
    const engine = createPermissionEngine(mode); let prompts = 0;
    expect(await engine.decide(stopRequest(), () => { prompts++; return "allow"; })).toBe("allow");
    expect(await engine.decide(stopRequest(), () => { prompts++; return "deny"; })).toBe("deny");
    expect(prompts).toBe(2); expect(engine.listGrants()).toEqual([]); expect(engine.canGrantTool(stopRequest())).toBe(false);
  });
  for (const choice of ["allow-always", "allow-session", "allow-tool-session", "allow-tool-project"] as const) test(`rejects reusable ${choice} for ProcessStop`, async () => {
    const engine = createPermissionEngine("bypass");
    expect(await engine.decide(stopRequest(), () => choice)).toBe("deny"); expect(engine.listGrants()).toEqual([]);
  });
  test("a Shell session grant cannot authorize a process stop", async () => {
    const engine = createPermissionEngine("manual"); let prompts = 0;
    await engine.decide(createApprovalRequest("Shell", { command: "Get-Process" }, "confirm", process.cwd()), () => "allow-tool-session");
    expect(await engine.decide(stopRequest(), () => { prompts++; return "deny"; })).toBe("deny"); expect(prompts).toBe(1);
  });
  test("approval UI offers only once or deny", () => {
    const options = approvalOptions(stopRequest());
    expect(options.lines).toHaveLength(2); expect(options.lines[0]).toContain("[y]"); expect(options.lines[1]).toContain("[n]"); expect(options.warning).toContain("No session");
  });
  test("the fixed stop preview always identifies executable, PID, start time and force/tree effects", () => {
    const req = createApprovalRequest("ProcessStop", { pid: 20188, force: true, descendants: false, targets: [identity()] }, "danger", process.cwd());
    const text = processStopSummary(req)!;
    expect(text).toContain("FORCE STOP"); expect(text).toContain("20188"); expect(text).toContain("C:\\App\\DesktopCopilot.exe");
    expect(text).toContain("2026-12-10T06:17:00.000Z"); expect(text).toContain("descendants 0");
    expect(processStopSummary(createApprovalRequest("ProcessStop", {}, "danger", process.cwd()))).toContain("deny");
    expect(processStopSummary(createApprovalRequest("Shell", {}, "confirm", process.cwd()))).toBeUndefined();
  });
  test("the dispatcher does not stop anything after a denied clarification question", async () => {
    const f = fixtureBackend(); const result = await dispatch(f.tool);
    expect(f.stopped()).toBe(0); expect(result.requests).toHaveLength(1);
    const preview = JSON.parse(result.requests[0]!.argsSummary);
    expect(preview.targets[0]).toEqual(identity()); expect(preview.force).toBe(true); expect(preview.descendants).toBe(false);
    expect(result.audit.at(-1)?.decision).toBe("deny");
  });
  test("the dispatcher runs only after the exact prepared identity is approved", async () => {
    const f = fixtureBackend(); const result = await dispatch(f.tool, "allow");
    expect(f.stopped()).toBe(1); expect(result.events.some((e) => e.result?.ok && e.result.output.includes("20188"))).toBe(true);
  });
  test("a PID recycled while the approval is displayed cannot be stopped", async () => {
    const f = fixtureBackend(); const result = await dispatch(f.tool, "allow", () => f.change([identity({ startTicks: "639000000000000001", name: "OtherApp" })]));
    expect(f.stopped()).toBe(0); expect(result.events.some((e) => e.result?.output.includes("changed after approval"))).toBe(true);
  });
});

describe("identity and dispatch checks", () => {
  test("single-target inspection restricts the CIM query to the validated PID", () => {
    expect(processInventoryQuery(20188, false)).toBe("SELECT ProcessId, ParentProcessId FROM Win32_Process WHERE ProcessId = 20188");
    for (const pid of [0, -1, 1.5, NaN, 2147483648]) expect(() => processInventoryQuery(pid, false)).toThrow();
  });
  test("tree inspection still collects parent links across the process table", () => {
    expect(processInventoryQuery(20188, true)).toBe("SELECT ProcessId, ParentProcessId FROM Win32_Process");
  });
  test("executable replacement and newly spawned descendants require fresh approval", async () => {
    for (const changed of [[identity({ executable: "C:\\Other\\App.exe" })], [identity(), identity({ pid: 20189, parentPid: 20188 })]]) {
      const f = fixtureBackend(); const prepared = await f.tool.prepareApproval!({ pid: 20188, force: true, descendants: true }, context());
      f.change(changed); expect((await prepared.run()).ok).toBe(false); expect(f.stopped()).toBe(0);
    }
  });
  test("a prepared stop is single-use and the unprepared public runner fails closed", async () => {
    const f = fixtureBackend(); const args = { pid: 20188, force: true, descendants: false };
    expect((await f.tool.run(args, context())).ok).toBe(false);
    const prepared = await f.tool.prepareApproval!(args, context());
    expect((await prepared.run()).ok).toBe(true); expect((await prepared.run()).ok).toBe(false); expect(f.stopped()).toBe(1);
  });
  test("abort after approval prevents the backend from running", async () => {
    const f = fixtureBackend(), controller = new AbortController();
    const prepared = await f.tool.prepareApproval!({ pid: 20188, force: true, descendants: false }, { ...context(), signal: controller.signal });
    controller.abort(); await expect(prepared.run()).rejects.toThrow(); expect(f.stopped()).toBe(0);
  });
  test("sandboxed runs cannot inspect or stop host processes", async () => {
    const f = fixtureBackend();
    await expect(f.tool.prepareApproval!({ pid: 20188, force: true, descendants: false }, { ...context(), subprocess: SubprocessSchema.parse({ sandbox: { mode: "docker", image: "sha256:" + "a".repeat(64) } }) })).rejects.toThrow("sandboxed");
    expect(f.stopped()).toBe(0);
  });
  test("rejects missing identities, duplicate PIDs, invalid trees and the harness itself", () => {
    for (const targets of [[], [identity({ executable: "" })], [identity({ startTicks: "unknown" })], [identity(), identity()], [identity(), identity({ pid: 20189, parentPid: 99 })], [identity({ pid: process.pid })]]) {
      expect(() => validateProcessIdentities(targets, targets[0]?.pid ?? 20188, true)).toThrow();
    }
  });
  test("rejects invalid PID arguments before inspection", () => {
    const f = fixtureBackend();
    for (const pid of [0, 4, -1, 1.5, "20188"]) expect(f.tool.schema.safeParse({ pid }).success).toBe(false);
    expect(f.tool.schema.safeParse({ pid: 20188, command: "taskkill" }).success).toBe(false);
  });
});

describe("Shell termination policy", () => {
  for (const command of ["taskkill /PID 20188 /T /F", "TASKKILL.EXE /IM copilot.exe /F", "Stop-Process -Id 20188", "spps 20188", "kill -9 20188", "pkill -f copilot", "killall node", "[Diagnostics.Process]::GetProcessById(20188).Kill()", "Invoke-CimMethod -InputObject $p -MethodName Terminate", "node -e 'process.kill(20188)'", "python -c 'import os;os.kill(20188,9)'"]) test(`blocks ${command} before any subprocess starts`, () => {
    expect(() => prepareShellCommand(command)).toThrow("ProcessStop");
  });
  test("even bypass cannot dispatch a raw termination command", async () => {
    await expect(executionApproval("taskkill /PID 20188 /F", process.cwd(), { permission: createPermissionEngine("bypass"), promptUser: () => "allow" })).rejects.toThrow("ProcessStop");
    const result = await createShellTool().run({ command: "taskkill /PID 20188 /F" }, context()); expect(result.ok).toBe(false);
  });
  test("ordinary process inspection is still available", () => {
    expect(prepareShellCommand("Get-Process | Select-Object Id, ProcessName, Path").effectiveCommand).toContain("Get-Process");
  });
});

describe("approval auditing", () => {
  test("records the complete request, explicit choice and subsequent reused grant", async () => {
    const events: ApprovalAudit[] = []; const engine = createPermissionEngine("manual", { audit: (e) => events.push(e) });
    const req = createApprovalRequest("Shell", { command: "echo " + "x".repeat(2500) + "TAIL" }, "confirm", process.cwd());
    await engine.decide(req, () => "allow-session"); await engine.decide(req, () => { throw new Error("must reuse"); });
    expect(events).toHaveLength(4); expect(events[0]!.argsSummary).toContain("TAIL");
    expect(events[1]!.decision).toBe("allow-session"); expect(events[1]!.source).toBe("prompt"); expect(events[3]!.source).toBe("resource-grant");
    expect(events[0]!.id).toBe(events[1]!.id); expect(events[2]!.id).not.toBe(events[0]!.id);
  });
  test("records bypass, auto-safe and explicit denial decisions", async () => {
    for (const [mode, tool, reason, source] of [["bypass", "Shell", "confirm", "bypass"], ["auto", "FileRead", "safe", "safe-tool"], ["manual", "Shell", "confirm", "prompt"]] as const) {
      const events: ApprovalAudit[] = []; const engine = createPermissionEngine(mode, { audit: (e) => events.push(e) });
      await engine.decide(createApprovalRequest(tool, {}, reason, process.cwd()), () => "deny"); expect(events.at(-1)?.source).toBe(source);
    }
  });
  test("cancelled confirmations are recorded as denied, never as approvals", async () => {
    const events: ApprovalAudit[] = [], controller = new AbortController();
    const engine = createPermissionEngine("manual", { audit: (e) => events.push(e) });
    const req = createApprovalRequest("ProcessStop", { pid: 20188 }, "danger", process.cwd(), controller.signal);
    const decision = engine.decide(req, () => { controller.abort(); return "allow"; });
    await expect(decision).rejects.toThrow();
    expect(events.at(-1)?.source).toBe("aborted"); expect(events.at(-1)?.decision).toBe("deny");
  });
  test("blocked raw stop commands record the policy denial even in bypass", async () => {
    const events: ApprovalAudit[] = [];
    await expect(executionApproval("taskkill /PID 20188 /T /F", process.cwd(), { permission: createPermissionEngine("bypass", { audit: (e) => events.push(e) }), promptUser: () => "allow" })).rejects.toThrow("ProcessStop");
    expect(events.at(-1)?.source).toBe("process-policy"); expect(events.at(-1)?.decision).toBe("deny");
  });
  test("audit write failure prevents authorization from returning", async () => {
    const engine = createPermissionEngine("bypass", { audit: (e) => { if (e.phase === "resolved") throw new Error("audit unavailable"); } });
    await expect(engine.decide(stopRequest(), () => "allow")).rejects.toThrow("audit unavailable");
  });
  test("repository-trust prompts and process decisions use the same redacted session writer", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "freecode-process-audit-")); writeFileSync(join(cwd, "file.txt"), "test");
    const session: Session = { id: "audit", cwd, path: join(cwd, "audit.jsonl") };
    const permission = createPermissionEngine("manual", { cwd, audit: (audit) => appendEvent(session, { kind: "approval", audit, ts: audit.ts }) });
    await executionApproval("echo safe", cwd, { permission, repositoryRoot: cwd, trust: new RepositoryTrust(join(cwd, "trust.json")), promptUser: () => "allow" });
    await permission.decide(createApprovalRequest("ProcessStop", { note: "sk-" + "A".repeat(48), targets: [identity()] }, "danger", cwd), () => "deny");
    const log = readFileSync(session.path, "utf8"); const events = log.trim().split("\n").map((line) => JSON.parse(line));
    expect(events.some((e) => e.audit.tool === "RepositoryTrust" && e.audit.phase === "resolved")).toBe(true);
    expect(events.some((e) => e.audit.tool === "ProcessStop" && e.audit.decision === "deny")).toBe(true);
    expect(log).not.toContain("sk-" + "A".repeat(48));
  });
});

test.skipIf(process.platform !== "win32")("native ProcessStop targets only an owned disposable Node fixture", async () => {
  const child = spawn("node", ["-e", "console.log('ready'); setInterval(()=>{},1000)"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  async function phase<T>(name: string, limit: number, task: () => Promise<T>): Promise<T> {
    const start = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(name + " exceeded " + limit + "ms")), limit);
      });
      return await Promise.race([task(), deadline]);
    } finally {
      clearTimeout(timer);
      console.info("[native consent]", name, Math.round(performance.now() - start), "ms");
    }
  }
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  try {
    await phase("child startup", 10000, () => new Promise<void>((resolve, reject) => {
      child.stdout!.once("data", () => resolve());
      child.once("error", reject);
      void exited.then(() => reject(new Error("Fixture exited before ready")));
    }));
    const tool = createProcessStopTool(); const pid = child.pid!;
    const prepared = await phase("inspect identity", 17000, () => tool.prepareApproval!({ pid, force: true, descendants: false }, context()));
    expect(prepared.preview).toMatchObject({ targets: [{ pid, parentPid: process.pid, name: "node" }] });
    const result = await phase("recheck identity and stop", 32000, () => prepared.run());
    expect(result.error).toBeUndefined(); expect(result.ok).toBe(true); expect(result.metadata?.affectedPids).toEqual([pid]);
    await phase("confirm exit", 5000, () => exited);
  } finally { if (child.exitCode === null && child.signalCode === null) child.kill(); }
}, 70000);
