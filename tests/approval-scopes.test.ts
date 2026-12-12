import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createApprovalRequest, createPermissionEngine, approvalDecisionForKey, type ApprovalDecision, type ApprovalRequest } from "../src/permissions/modes";
import { makeGrantStore, readGrants, projectToolGrantKey } from "../src/config/permission-grants";
import { canonicalPath } from "../src/permissions/scope";
import { RepositoryTrust, repositoryIdentity, executionApproval } from "../src/permissions/repository-trust";
import { runVerify } from "../src/agent/verify";
import { runAgentLoop } from "../src/agent/loop";
import { createApprovalQueue } from "../src/tui/approval-queue";
import { approvalOptions } from "../src/tui/approval-options";
import { z } from "zod";

const dirs: string[] = [];
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "freecode-approval-scopes-")); dirs.push(dir);
  const cwd = join(dir, "project"), outside = join(dir, "outside"); mkdirSync(cwd); mkdirSync(outside); mkdirSync(join(cwd, "src"));
  writeFileSync(join(cwd, "App.cs"), "initial"); writeFileSync(join(outside, "outside.txt"), "private");
  const grantsPath = join(dir, "permissions.json"), trustPath = join(dir, "trust.json");
  const store = makeGrantStore(cwd, grantsPath);
  return { dir, cwd, outside, grantsPath, trustPath, store, engine: createPermissionEngine("manual", { cwd, grants: store }), trust: new RepositoryTrust(trustPath) };
}
afterEach(() => { for (const dir of dirs.splice(0)) { if (dirname(resolve(dir)) !== resolve(tmpdir()) || !basename(dir).startsWith("freecode-approval-scopes-")) throw new Error("Invalid cleanup target"); rmSync(dir, { recursive: true, force: true }); } });
const bash = (cwd: string, command: string, extra: object = {}) => createApprovalRequest("Bash", { command, ...extra }, "danger", cwd);

describe("explicit approval choices", () => {
  test("keypresses distinguish once, resource/session, tool/session and saved project", () => {
    expect(approvalDecisionForKey("y", false)).toBe("allow"); expect(approvalDecisionForKey("r", false)).toBe("allow-session");
    expect(approvalDecisionForKey("S", false)).toBe("allow-tool-session"); expect(approvalDecisionForKey("p", false)).toBe("allow-tool-project");
    expect(approvalDecisionForKey("a", false)).toBe("allow-always"); expect(approvalDecisionForKey("n", false)).toBe("deny");
  });
  test("Shell and Bash display exact command choices, never a blanket grant", () => {
    const f = fixture();
    for (const name of ["Shell", "Bash"]) {
      const request = createApprovalRequest(name, { command: "echo test" }, "confirm", f.cwd);
      expect(f.engine.canGrantTool(request)).toBe(false);
      const text = approvalOptions(request, false);
      expect(text.lines.join("\n")).toContain("[s] repeat this exact command for this session");
      expect(text.lines.join("\n")).toContain("[p] save this exact command for this project snapshot");
      expect(text.warning).toContain("outside the project");
      expect(text.lines.some(line => line.startsWith("[a]"))).toBe(false);
    }
  });
  test("external file choices omit broad tool grants and trust choices mention future edits", () => {
    const f = fixture(); const req = createApprovalRequest("FileRead", { path: join(f.outside, "outside.txt") }, "safe", f.cwd);
    expect(approvalOptions(req, false).lines.some(line => /^\[[sp]\]/.test(line))).toBe(false);
    expect(approvalOptions(createApprovalRequest("RepositoryTrust", {}, "confirm", f.cwd)).lines.join("\n")).toContain("including future edits");
  });
});

describe("project-tool grants", () => {
  test("Y remains once, R repeats an exact command but does not authorize a different command", async () => {
    const f = fixture(); const req = bash(f.cwd, "echo one");
    await f.engine.decide(req, () => "allow"); expect(await f.engine.decide(req, () => "deny")).toBe("deny");
    await f.engine.decide(req, () => "allow-session"); expect(await f.engine.decide(req, () => "deny")).toBe("allow");
    expect(await f.engine.decide(bash(f.cwd, "echo two"), () => "deny")).toBe("deny"); expect(readGrants(f.cwd, f.grantsPath)).toEqual([]);
  });
  test("S binds the command and working directory for this session", async () => {
    const f = fixture(); await f.engine.decide(bash(f.cwd, "echo one"), () => "allow-tool-session");
    expect(await f.engine.decide(bash(f.cwd, "echo one"), () => "deny")).toBe("allow");
    expect(await f.engine.decide(bash(f.cwd, "echo two"), () => "deny")).toBe("deny");
    expect(await f.engine.decide(bash(join(f.cwd, "src"), "echo one"), () => "deny")).toBe("deny");
    expect(await f.engine.decide(bash(f.outside, "echo one"), () => "deny")).toBe("deny");
    expect(await f.engine.decide(createApprovalRequest("WebSearch", { query: "query" }, "confirm", f.cwd), () => "deny")).toBe("deny");
    expect(readGrants(f.cwd, f.grantsPath)).toEqual([]);
    expect(await createPermissionEngine("manual", { cwd: f.cwd, grants: f.store }).decide(bash(f.cwd, "echo one"), () => "deny")).toBe("deny");
  });
  test("P survives a fresh engine, keeps canonical project identity, and can be revoked", async () => {
    const f = fixture(); await f.engine.decide(bash(f.cwd, "echo one"), () => "allow-tool-project");
    const stored = readGrants(f.cwd, f.grantsPath); expect(stored).toHaveLength(1); expect(stored[0]).toMatch(/^Bash::command-v1:[a-f0-9]{64}$/);
    const fresh = createPermissionEngine("manual", { cwd: f.cwd, grants: f.store });
    expect(await fresh.decide(bash(f.cwd, "echo different"), () => "deny")).toBe("deny");
    expect(await fresh.decide(bash(f.cwd, "echo one"), () => "deny")).toBe("allow");
    expect(fresh.listGrants()[0]?.scope).toContain("exact command and snapshot");
    fresh.revoke("Bash"); expect(fresh.listGrants()).toEqual([]); expect(readGrants(f.cwd, f.grantsPath)).toEqual([]);
    expect(await createPermissionEngine("manual", { cwd: f.cwd, grants: f.store }).decide(bash(f.cwd, "echo different"), () => "deny")).toBe("deny");
  });
  test("a project grant copied under another cwd cannot expand authority", async () => {
    const f = fixture(); await f.engine.decide(bash(f.cwd, "echo one"), () => "allow-tool-project");
    const key = readGrants(f.cwd, f.grantsPath)[0]!;
    writeFileSync(f.grantsPath, JSON.stringify({ byCwd: { [f.outside]: [key] } }));
    expect(key).not.toContain("echo one");
    const outside = createPermissionEngine("manual", { cwd: f.outside, grants: makeGrantStore(f.outside, f.grantsPath) });
    expect(await outside.decide(bash(f.outside, "echo one"), () => "deny")).toBe("deny");
  });
  test("project aliases share grants and revocation clears their saved entries", async () => {
    const f = fixture(); const alias = join(f.dir, "alias"); symlinkSync(f.cwd, alias, process.platform === "win32" ? "junction" : "dir");
    await f.engine.decide(bash(f.cwd, "echo one"), () => "allow-tool-project");
    const viaAlias = createPermissionEngine("manual", { cwd: alias, grants: makeGrantStore(alias, f.grantsPath) });
    expect(await viaAlias.decide(bash(alias, "echo one"), () => "deny")).toBe("allow");
    viaAlias.revoke(); expect(readGrants(f.cwd, f.grantsPath)).toEqual([]);
  });
  test("FileRead grants cover other project files but cannot bypass sensitive files or outside roots", async () => {
    const f = fixture(); const req = (path: string) => createApprovalRequest("FileRead", { path }, "safe", f.cwd);
    await f.engine.decide(req("App.cs"), () => "allow-tool-session");
    expect(await f.engine.decide(req("src/Another.cs"), () => "deny")).toBe("allow");
    expect(await f.engine.decide(req(".env"), () => "allow")).toBe("deny");
    expect(await f.engine.decide(req(join(f.outside, "outside.txt")), () => "allow")).toBe("deny");
    f.engine.setScopes({ readRoots: [f.cwd, f.outside] });
    expect(await f.engine.decide(req(join(f.outside, "outside.txt")), () => "deny")).toBe("deny");
  });
  test("FileWrite approval does not approve FileEdit or an escaping junction", async () => {
    const f = fixture(); await f.engine.decide(createApprovalRequest("FileWrite", { path: "one.txt", content: "one" }, "confirm", f.cwd), () => "allow-tool-session");
    expect(await f.engine.decide(createApprovalRequest("FileWrite", { path: "two.txt", content: "two" }, "confirm", f.cwd), () => "deny")).toBe("allow");
    expect(await f.engine.decide(createApprovalRequest("FileEdit", { path: "App.cs" }, "confirm", f.cwd), () => "deny")).toBe("deny");
    symlinkSync(f.outside, join(f.cwd, "escape"), process.platform === "win32" ? "junction" : "dir");
    expect(await f.engine.decide(createApprovalRequest("FileWrite", { path: "escape/private.txt", content: "two" }, "confirm", f.cwd), () => "allow")).toBe("deny");
  });
  test("Bash policy changes require fresh consent even for a saved tool grant", async () => {
    const f = fixture(); const old = { subprocess: { envForward: ["OLD"] }, sandboxBoundary: "off: host execution" };
    await f.engine.decide(bash(f.cwd, "echo one", old), () => "allow-tool-project");
    expect(await f.engine.decide(bash(f.cwd, "echo one", old), () => "deny")).toBe("allow");
    expect(await f.engine.decide(bash(f.cwd, "echo one", { subprocess: { envForward: ["NEW"] }, sandboxBoundary: "off: host execution" }), () => "deny")).toBe("deny");
    expect(await f.engine.decide(bash(f.cwd, "echo one", { subprocess: { sandbox: { mode: "docker" } } }), () => "deny")).toBe("deny");
  });
  test("an exact command approval does not transfer to a different execution plan", async () => {
    const f = fixture();
    const request = { shell: { executable: "pwsh.exe" }, arguments: { runInBackground: false }, fingerprint: "abc" };
    await f.engine.decide(bash(f.cwd, "echo one", request), () => "allow-tool-session");
    for (const changed of [{ shell: { executable: "powershell.exe" } }, { arguments: { runInBackground: true } }, { fingerprint: "def" }]) {
      expect(await f.engine.decide(bash(f.cwd, "echo one", { ...request, ...changed }), () => "deny")).toBe("deny");
    }
  });
  test("external tool grants are for one named tool, not every server tool", async () => {
    const f = fixture(); await f.engine.decide(createApprovalRequest("mcp_demo_lookup", { x: 1 }, "confirm", f.cwd), () => "allow-tool-session");
    expect(await f.engine.decide(createApprovalRequest("mcp_demo_lookup", { x: 2 }, "confirm", f.cwd), () => "deny")).toBe("allow");
    expect(await f.engine.decide(createApprovalRequest("mcp_demo_delete", { x: 2 }, "confirm", f.cwd), () => "deny")).toBe("deny");
  });
  test("failed persistence does not silently turn into a standing session grant", async () => {
    const f = fixture(); const engine = createPermissionEngine("manual", { cwd: f.cwd, grants: { load: () => [], persist: () => false } });
    await expect(engine.decide(bash(f.cwd, "echo one"), () => "allow-tool-project")).rejects.toThrow(/Could not save/);
    expect(engine.listGrants()).toEqual([]); expect(await engine.decide(bash(f.cwd, "echo one"), () => "deny")).toBe("deny");
  });
  test("explicit denials still take precedence over a broader tool approval", async () => {
    const f = fixture(); const denied = bash(f.cwd, "echo denied"); f.engine.rememberDenied(denied);
    await f.engine.decide(bash(f.cwd, "echo approved"), () => "allow-tool-session");
    expect(await f.engine.decide(denied, () => "allow")).toBe("deny");
    f.engine.setMode("manual"); expect(await f.engine.decide(bash(f.cwd, "echo approved"), () => "deny")).toBe("allow");
  });
});

describe("waiting calls reuse a new approval", () => {
  test("one session choice releases waiting calls without displaying each queued prompt", async () => {
    const f = fixture(); const queue = createApprovalQueue(() => {}); let prompted = 0;
    const prompt = (req: ApprovalRequest) => { prompted++; return queue.enqueue(req); };
    const first = f.engine.decide(bash(f.cwd, "echo one"), prompt), second = f.engine.decide(bash(f.cwd, "echo one"), prompt);
    await Bun.sleep(0); expect(queue.size()).toBe(1); queue.resolveHead("allow-tool-session");
    expect(await Promise.all([first, second])).toEqual(["allow", "allow"]); expect(prompted).toBe(1); expect(queue.size()).toBe(0);
  });
  test("cancelling a waiter cannot let a later request overtake an undecided approval", async () => {
    const f = fixture(); let release!: (d: ApprovalDecision) => void; const controller = new AbortController(); let thirdShown = false;
    const first = f.engine.decide(bash(f.cwd, "one"), () => new Promise(resolve => { release = resolve; }));
    const secondReq = { ...bash(f.cwd, "two"), signal: controller.signal };
    const second = f.engine.decide(secondReq, () => "allow"); const outcome = second.then(() => "unexpected approval", error => String(error));
    const third = f.engine.decide(bash(f.cwd, "three"), () => { thirdShown = true; return "allow"; });
    await Bun.sleep(0); controller.abort(new Error("cancelled")); expect(await outcome).toContain("cancelled"); expect(thirdShown).toBe(false);
    release("allow"); await first; expect(await third).toBe("allow"); expect(thirdShown).toBe(true);
  });
  test("cancellation inside a prompt never saves consent", async () => {
    const f = fixture(); const controller = new AbortController(); const req = { ...bash(f.cwd, "one"), signal: controller.signal };
    await expect(f.engine.decide(req, () => { controller.abort(new Error("cancelled")); return "allow-tool-project"; })).rejects.toThrow(/cancelled/);
    expect(readGrants(f.cwd, f.grantsPath)).toEqual([]); expect(f.engine.listGrants()).toEqual([]);
  });
});

describe("repository trust lifetimes and real execution gates", () => {
  test("Y trusts only one call; R trusts one snapshot; S explicitly includes future edits", async () => {
    const f = fixture(); const identity = await repositoryIdentity(f.cwd); let prompts = 0;
    const once = () => { prompts++; return "allow" as const; };
    await f.trust.authorize(identity, once); await f.trust.authorize(identity, once); expect(prompts).toBe(2);
    await f.trust.authorize(identity, () => "allow-session"); expect(await f.trust.authorize(identity, () => "deny")).toBe(true);
    writeFileSync(join(f.cwd, "App.cs"), "changed"); const changed = await repositoryIdentity(f.cwd);
    await f.trust.authorize(changed, () => "allow-tool-session"); writeFileSync(join(f.cwd, "App.cs"), "changed again");
    expect(await f.trust.authorize(await repositoryIdentity(f.cwd), () => "deny")).toBe(true);
    expect(await new RepositoryTrust(f.trustPath).authorize(await repositoryIdentity(f.cwd), () => "deny")).toBe(false);
  });
  test("saved project trust survives edits and restart, stays project-scoped and can be revoked", async () => {
    const f = fixture(); await f.trust.authorize(await repositoryIdentity(f.cwd), () => "allow-tool-project");
    writeFileSync(join(f.cwd, "App.cs"), "changed"); const fresh = new RepositoryTrust(f.trustPath);
    expect(await fresh.authorize(await repositoryIdentity(f.cwd), () => "deny")).toBe(true);
    expect(await fresh.authorize(await repositoryIdentity(f.outside), () => "deny")).toBe(false);
    fresh.revoke(f.cwd); expect(await new RepositoryTrust(f.trustPath).authorize(await repositoryIdentity(f.cwd), () => "deny")).toBe(false);
  });
  test("project trust survives an edit but even the identical Shell command needs approval again", async () => {
    const f = fixture(); const prompts: string[] = []; const security = { permission: f.engine, trust: f.trust, promptUser: (req: ApprovalRequest) => { prompts.push(req.tool); return "allow-tool-session" as const; } };
    const first = await executionApproval("echo first", f.cwd, security); expect(await first.valid()).toBe(true);
    writeFileSync(join(f.cwd, "App.cs"), "edited"); const second = await executionApproval("echo first", f.cwd, security); expect(await second.valid()).toBe(true);
    expect(prompts).toEqual(["RepositoryTrust", "Shell", "Shell"]);
    expect(await first.valid()).toBe(false); // broad consent never disables the dispatch race guard
  });
  test("saved trust and Bash approvals allow a fresh verification runner without prompting", async () => {
    const f = fixture(); const security = { permission: f.engine, trust: f.trust, promptUser: () => "allow-tool-project" as const };
    await executionApproval("exit 0", f.cwd, security);
    let asked = false; const result = await runVerify({ commands: ["exit 0"], source: "config" }, f.cwd, undefined, undefined, {
      permission: createPermissionEngine("manual", { cwd: f.cwd, grants: f.store }), trust: new RepositoryTrust(f.trustPath), promptUser: () => { asked = true; return "deny"; },
    });
    expect(result.ok).toBe(true); expect(asked).toBe(false);
  }, 30000);
  test("project trust alone never grants Bash and review-time mutations still stop execution", async () => {
    const f = fixture(); await f.trust.authorize(await repositoryIdentity(f.cwd), () => "allow-tool-session");
    await expect(executionApproval("echo first", f.cwd, { permission: f.engine, trust: f.trust, promptUser: () => "deny" })).rejects.toThrow(/command approval was denied/);
    const approved = await executionApproval("echo second", f.cwd, { permission: f.engine, trust: f.trust, promptUser: () => { writeFileSync(join(f.cwd, "App.cs"), "mutated during review"); return "allow-tool-session"; } });
    expect(await approved.valid()).toBe(false);
  });
  test("the real agent loop prompts separately for different mutating Bash calls", async () => {
    const f = fixture(); let turn = 0, calls = 0; const prompts: string[] = [];
    const provider = { id: "mock", name: "scripted", models: () => ["m"], async *stream() { if (turn++ < 2) yield { type: "tool_call" as const, call: { id: String(turn), name: "Bash", arguments: { command: `echo ${turn}` } } }; else yield { type: "text_delta" as const, delta: "Finished." }; yield { type: "end" as const, reason: "end_turn" as const }; } };
    const result = await runAgentLoop({ cwd: f.cwd, provider, model: "m", prompt: "test", maxTurns: 3, tools: [{ name: "Bash", description: "fixture", permission: "danger", schema: z.object({ command: z.string() }), async run() { calls++; writeFileSync(join(f.cwd, "App.cs"), `edit ${calls}`); return { ok: true, output: "ok" }; } }], permission: f.engine, promptUser: (req) => { prompts.push(req.tool); return "allow-tool-session"; }, onEvent: () => {} });
    expect(result.aborted).toBe(false); expect(calls).toBe(2); expect(prompts).toEqual(["RepositoryTrust", "Bash", "Bash"]); expect(readFileSync(join(f.cwd, "App.cs"), "utf8")).toBe("edit 2");
  });
});

describe("revocation across open sessions", () => {
  test("legacy blanket grants are discarded for both shell names", async () => {
    const f = fixture();
    for (const tool of ["Shell", "Bash"]) {
      const legacy = projectToolGrantKey({ root: canonicalPath(f.cwd), tool, boundary: "0".repeat(64) });
      writeFileSync(f.grantsPath, JSON.stringify({ byCwd: { [f.cwd]: [legacy] } }));
      expect(readGrants(f.cwd, f.grantsPath)).toEqual([]);
      expect(await f.engine.decide(createApprovalRequest(tool, { command: "echo one" }, "confirm", f.cwd), () => "deny")).toBe("deny");
    }
  });
  test("queued decisions reread saved grants and leave independent session choices intact", async () => {
    const f = fixture(), req = bash(f.cwd, "echo saved");
    await f.engine.decide(req, () => "allow-tool-project");
    const other = createPermissionEngine("manual", { cwd: f.cwd, grants: f.store });
    const local = bash(f.cwd, "echo local");
    await other.decide(local, () => "allow-session");
    expect(await other.decide(req, () => "deny")).toBe("allow");
    let release!: (decision: ApprovalDecision) => void;
    const waiting = other.decide(bash(f.cwd, "echo wait"), () => new Promise(resolve => { release = resolve; }));
    const queued = other.decide(req, () => "deny");
    await Bun.sleep(0);
    f.engine.revoke("Shell");
    release("allow"); await waiting;
    expect(await queued).toBe("deny");
    expect(other.listGrants().map(g => g.duration)).toEqual(["session"]);
    expect(await other.decide(local, () => "deny")).toBe("allow");
  });
  test("deletion and malformed stores never restore cached grants or silently overwrite invalid JSON", async () => {
    const f = fixture(), req = createApprovalRequest("FileRead", { path: "App.cs" }, "safe", f.cwd);
    await f.engine.decide(req, () => "allow-always");
    const old = readFileSync(f.grantsPath, "utf8");
    rmSync(f.grantsPath);
    expect(await f.engine.decide(req, () => "deny")).toBe("deny");
    writeFileSync(f.grantsPath, old);
    expect(await f.engine.decide(req, () => "deny")).toBe("allow");
    writeFileSync(f.grantsPath, "{");
    expect(await f.engine.decide(req, () => "deny")).toBe("deny");
    await expect(f.engine.decide(req, () => "allow-always")).rejects.toThrow("Could not save");
    expect(readFileSync(f.grantsPath, "utf8")).toBe("{");
  });
  for (const choice of ["allow-always", "allow-tool-project"] as const) test("saved trust rechecked before dispatch: " + choice, async () => {
    const f = fixture();
    const security = { permission: f.engine, trust: f.trust, promptUser: (req: ApprovalRequest) => req.tool === "RepositoryTrust" ? choice : "allow-tool-project" as const };
    const initial = await executionApproval("echo test", f.cwd, security);
    const reused = await executionApproval("echo test", f.cwd, { ...security, promptUser: () => "deny" });
    expect(await initial.valid()).toBe(true);
    new RepositoryTrust(f.trustPath).revoke(f.cwd);
    expect(await initial.valid()).toBe(false);
    expect(await reused.valid()).toBe(false);
    expect(f.trust.list(f.cwd)).toEqual([]);
    expect(await f.trust.authorize(await repositoryIdentity(f.cwd), () => "deny")).toBe(false);
  });
  test("saved file tool approvals are checked again after a wait and revocation", async () => {
    const f = fixture();
    const request = createApprovalRequest("FileWrite", { path: "notes.txt", content: "safe" }, "confirm", f.cwd);
    await f.engine.decide(request, () => "allow-tool-project");
    const second = createPermissionEngine("manual", { cwd: f.cwd, grants: f.store });
    let valid: (() => boolean) | undefined;
    expect(await second.decide(request, () => "deny", check => { valid = check; })).toBe("allow");
    expect(valid?.()).toBe(true);
    f.engine.revoke("FileWrite");
    expect(valid?.()).toBe(false);
    expect(second.listGrants()).toEqual([]);
    expect(await second.decide(request, () => "deny")).toBe("deny");
  });
  test("a pending trust prompt cannot restore a different project's revoked trust", async () => {
    const f = fixture(), other = new RepositoryTrust(f.trustPath);
    const first = await repositoryIdentity(f.cwd), next = await repositoryIdentity(f.outside);
    await f.trust.authorize(first, () => "allow-tool-project");
    expect(await other.authorize(next, () => {
      f.trust.revoke(f.cwd);
      return "allow-tool-project";
    })).toBe(true);
    expect(other.list(f.cwd)).toEqual([]);
    expect(other.list(f.outside)).toHaveLength(1);
  });
  test("another process can revoke a saved command between approval and dispatch", async () => {
    const f = fixture(), security = { permission: f.engine, trust: f.trust, promptUser: () => "allow-tool-project" as const };
    const first = await executionApproval("echo test", f.cwd, security);
    const reused = await executionApproval("echo test", f.cwd, { ...security, promptUser: () => "deny" });
    const child = Bun.spawn([process.execPath, "-e", 'import {revokeGrants} from "./src/config/permission-grants"; revokeGrants(process.env.TEST_ROOT, "Shell", process.env.TEST_GRANTS);'],
      { cwd: resolve(import.meta.dir, ".."), env: { ...process.env, TEST_ROOT: f.cwd, TEST_GRANTS: f.grantsPath } });
    const timer = setTimeout(() => child.kill(), 10000);
    try { expect(await child.exited).toBe(0); }
    finally { clearTimeout(timer); }
    expect(await first.valid()).toBe(false); expect(await reused.valid()).toBe(false);
    expect(f.engine.listGrants()).toEqual([]);
    await expect(executionApproval("echo test", f.cwd, { ...security, promptUser: () => "deny" })).rejects.toThrow("command approval was denied");
  }, 30000);
});
