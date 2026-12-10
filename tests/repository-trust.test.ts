import { describe, test, expect } from "bun:test";
import { mkdtempSync, writeFileSync, existsSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { RepositoryTrust, repositoryIdentity, type ExecutionSecurity } from "../src/permissions/repository-trust";
import { createPermissionEngine, type ApprovalRequest } from "../src/permissions/modes";
import { runVerify, resolveVerify } from "../src/agent/verify";
import { ExecutionBudget } from "../src/agent/execution-budget";

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), "freecode-trust-"));
  const state = mkdtempSync(join(tmpdir(), "freecode-trust-state-"));
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts: { typecheck: "node -e \"require('fs').writeFileSync('executed','yes')\"" } }));
  return { cwd, state, trust: new RepositoryTrust(join(state, "trust.json")) };
}
const plan = { source: "config" as const, commands: ["exit 0"] };

describe("repository trust and verification approvals", () => {
  test("missing security context fails closed without running the command", async () => {
    const { cwd } = fixture();
    const result = await runVerify(resolveVerify(cwd), cwd);
    expect(result.ok).toBe(false); expect(result.ranCommands).toEqual([]);
    expect(existsSync(join(cwd, "executed"))).toBe(false);
  });

  test("auto mode requires distinct repository and command approvals with the complete script", async () => {
    const f = fixture(); const requests: ApprovalRequest[] = [];
    const security: ExecutionSecurity = { permission: createPermissionEngine("auto", { cwd: f.cwd }), trust: f.trust, promptUser: (request) => { requests.push(request); return "allow"; } };
    const result = await runVerify(resolveVerify(f.cwd), f.cwd, undefined, undefined, security);
    expect(result.ok).toBe(true); expect(existsSync(join(f.cwd, "executed"))).toBe(true);
    expect(requests.map((request) => request.tool)).toEqual(["RepositoryTrust", "Shell"]);
    expect(requests[1]!.argsSummary).toContain("writeFileSync");
    expect(requests[1]!.argsSummary).toContain("fingerprint");
  }, 30000);

  test("denied repository trust executes nothing and does not consume a tool budget", async () => {
    const f = fixture(); const budget = new ExecutionBudget({ maxToolCalls: 1 });
    try {
      const result = await runVerify(resolveVerify(f.cwd), f.cwd, undefined, budget, { permission: createPermissionEngine("manual"), trust: f.trust, promptUser: () => "deny" });
      expect(result.ok).toBe(false); expect(result.ranCommands).toEqual([]);
      expect(budget.summary.toolCalls).toBe(0); expect(existsSync(join(f.cwd, "executed"))).toBe(false);
    } finally { budget.dispose(); }
  });

  test("trust alone does not approve a verification command", async () => {
    const f = fixture();
    const result = await runVerify(resolveVerify(f.cwd), f.cwd, undefined, undefined, { permission: createPermissionEngine("auto"), trust: f.trust, promptUser: (request) => request.tool === "RepositoryTrust" ? "allow-always" : "deny" });
    expect(result.ok).toBe(false); expect(result.output).toContain("approval was denied");
    expect(existsSync(join(f.cwd, "executed"))).toBe(false);
  });

  test("persisted trust never persists shell authorization", async () => {
    const f = fixture(); const file = join(f.state, "trust.json");
    await runVerify(plan, f.cwd, undefined, undefined, { permission: createPermissionEngine("manual"), trust: f.trust, promptUser: () => "allow-always" });
    const seen: string[] = [];
    const result = await runVerify(plan, f.cwd, undefined, undefined, { permission: createPermissionEngine("manual"), trust: new RepositoryTrust(file), promptUser: (request) => { seen.push(request.tool); return "allow"; } });
    expect(result.ok).toBe(true); expect(seen).toEqual(["Shell"]);
  }, 30000);

  test("script changes invalidate both repository trust and remembered command approval", async () => {
    const f = fixture(); const seen: string[] = [];
    const security: ExecutionSecurity = { permission: createPermissionEngine("auto"), trust: f.trust, promptUser: (request) => { seen.push(request.tool); return "allow-always"; } };
    expect((await runVerify(plan, f.cwd, undefined, undefined, security)).ok).toBe(true);
    expect((await runVerify(plan, f.cwd, undefined, undefined, security)).ok).toBe(true);
    writeFileSync(join(f.cwd, "package.json"), '{"scripts":{"typecheck":"echo changed"}}');
    expect((await runVerify(plan, f.cwd, undefined, undefined, security)).ok).toBe(true);
    expect(seen).toEqual(["RepositoryTrust", "Shell", "RepositoryTrust", "Shell"]);
  }, 30000);

  test("content edited during approval is not executed", async () => {
    const f = fixture();
    const result = await runVerify(resolveVerify(f.cwd), f.cwd, undefined, undefined, { permission: createPermissionEngine("manual"), trust: f.trust, promptUser: (request) => { if (request.tool === "Shell") writeFileSync(join(f.cwd, "package.json"), '{"scripts":{"typecheck":"echo switched"}}'); return "allow"; } });
    expect(result.ok).toBe(false); expect(result.ranCommands).toEqual([]);
    expect(result.output).toContain("changed during approval"); expect(existsSync(join(f.cwd, "executed"))).toBe(false);
  });

  test("explicit bypass can run unattended; a denial callback cannot authorize by accident", async () => {
    const f = fixture(); let prompted = false;
    const result = await runVerify(plan, f.cwd, undefined, undefined, { permission: createPermissionEngine("bypass"), promptUser: () => { prompted = true; return "deny"; } });
    expect(result.ok).toBe(true); expect(prompted).toBe(false);
  }, 30000);

  test("trust applies to ignored execution-directory manifests and rejects symlink control files", async () => {
    const f = fixture(); mkdirSync(join(f.cwd, "build"));
    writeFileSync(join(f.cwd, "build", "package.json"), '{"scripts":{"test":"first"}}');
    const first = await repositoryIdentity(f.cwd, undefined, join(f.cwd, "build"));
    writeFileSync(join(f.cwd, "build", "package.json"), '{"scripts":{"test":"second"}}');
    expect((await repositoryIdentity(f.cwd, undefined, join(f.cwd, "build"))).fingerprint).not.toBe(first.fingerprint);
    const outside = mkdtempSync(join(tmpdir(), "freecode-control-outside-"));
    symlinkSync(outside, join(f.cwd, ".freecode"), process.platform === "win32" ? "junction" : "dir");
    await expect(repositoryIdentity(f.cwd)).rejects.toThrow(/symbolic-link/);
  });

  test("corrupt persisted trust fails closed", async () => {
    const f = fixture(); writeFileSync(join(f.state, "trust.json"), "not JSON");
    const result = await runVerify(plan, f.cwd, undefined, undefined, { permission: createPermissionEngine("auto"), trust: f.trust, promptUser: () => "allow" });
    expect(result.ok).toBe(false); expect(result.output).toContain("trust store is invalid");
  });

  test("cancellation while approving prevents execution", async () => {
    const f = fixture(); const controller = new AbortController();
    await expect(runVerify(plan, f.cwd, controller.signal, undefined, { permission: createPermissionEngine("manual"), trust: f.trust, promptUser: () => { controller.abort(new Error("cancelled approval")); return "allow"; } })).rejects.toThrow(/cancelled approval/);
  });

  test("verification cannot select a directory outside its repository", async () => {
    const f = fixture();
    const result = await runVerify(plan, f.state, undefined, undefined, { repositoryRoot: f.cwd, permission: createPermissionEngine("auto"), trust: f.trust, promptUser: () => "allow" });
    expect(result.ok).toBe(false); expect(result.output).toContain("outside the trusted repository");
  });
});
