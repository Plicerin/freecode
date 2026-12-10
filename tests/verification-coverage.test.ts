import { describe, test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, unlinkSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";
import { snapshotChanges, changedFiles } from "../src/agent/change-tracker";
import { resolveChangedVerification, verifyCoversChanges, runVerify } from "../src/agent/verify";
import { runAgentLoop, type AgentEvent } from "../src/agent/loop";
import { createPermissionEngine } from "../src/permissions/modes";
import { createBashTool } from "../src/tools/bash";
import { ExecutionBudget } from "../src/agent/execution-budget";
import type { Provider } from "../src/providers/types";
import type { Tool } from "../src/tools/types";

function project() {
  const cwd = mkdtempSync(join(tmpdir(), "freecode-coverage-"));
  mkdirSync(join(cwd, "src"));
  writeFileSync(join(cwd, "src", "a.ts"), "export const a = 1;");
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts: { typecheck: "tsc --noEmit" } }));
  writeFileSync(join(cwd, "tsconfig.json"), JSON.stringify({ include: ["src/**/*.ts"], exclude: ["src/generated/**"] }));
  return cwd;
}

function scripted(commands: string[]): Provider {
  let turn = 0;
  return { id: "mock", name: "mock", models: () => ["m"], async *stream() {
    const command = commands[turn++];
    if (command) yield { type: "tool_call", call: { id: String(turn), name: "Bash", arguments: { command } } };
    else yield { type: "text_delta", delta: "done" };
    yield { type: "end", reason: "end_turn" };
  } };
}

async function run(cwd: string, tool: Tool, commands: string[], extra: Partial<Parameters<typeof runAgentLoop>[0]> = {}) {
  const events: AgentEvent[] = [];
  const result = await runAgentLoop({ cwd, provider: scripted(commands), model: "m", tools: [tool], maxTurns: 6, prompt: "edit", permission: createPermissionEngine("bypass"), promptUser: () => "allow", verifyMode: "on", verifyPlan: { commands: ["exit 0"], source: "config", coverage: ["src/**"] }, ...extra, onEvent: (event) => events.push(event) });
  return { result, events, ledger: [...events].reverse().find((event) => event.type === "ledger")?.ledger };
}

describe("verification file membership", () => {
  test("every changed file must be covered; an included TS file cannot mask an asset", () => {
    const cwd = project();
    expect(verifyCoversChanges(["src/a.ts"], cwd)).toBe(true);
    expect(verifyCoversChanges(["src/a.ts", "game.html"], cwd)).toBe(false);
    expect(verifyCoversChanges(["src/generated/a.ts"], cwd)).toBe(false);
    expect(verifyCoversChanges(["outside.ts"], cwd)).toBe(false);
    expect(verifyCoversChanges(["src/a.js"], cwd)).toBe(false);
  });

  test("nearest packages select separate checks, instead of an unrelated root check", () => {
    const cwd = project();
    const packages = ["one", "two"].map((name) => {
      const root = join(cwd, "packages", name); mkdirSync(join(root, "src"), { recursive: true });
      writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { typecheck: "tsc --noEmit" } }));
      writeFileSync(join(root, "tsconfig.json"), JSON.stringify({ include: ["src/**"] }));
      return root;
    });
    const coverage = resolveChangedVerification(packages.map((root) => join(root, "src", "x.ts")), cwd, { commands: ["exit 0"], source: "config" });
    expect(coverage.uncovered).toHaveLength(0);
    expect(coverage.checks.map((check) => check.cwd).sort()).toEqual(packages.sort());
  });

  test("an explicit coverage rule can verify assets and run from the affected package", () => {
    const cwd = project();
    const root = join(cwd, "web"); mkdirSync(root);
    const coverage = resolveChangedVerification(["web/game.html", "notes.md"], cwd, { commands: [], source: "none" }, "strict", [{ files: ["web/**"], commands: ["node smoke.cjs"], cwd: "web" }]);
    expect(coverage.covered).toEqual([join(root, "game.html")]);
    expect(coverage.uncovered).toEqual([join(cwd, "notes.md")]);
    expect(coverage.checks[0]?.cwd).toBe(root);
  });

  test("rules cannot select a working directory outside the project", () => {
    const cwd = project();
    const coverage = resolveChangedVerification(["game.html"], cwd, { commands: [], source: "none" }, "strict", [{ files: ["**/*"], commands: ["exit 0"], cwd: ".." }]);
    expect(coverage.checks).toHaveLength(0);
    expect(coverage.uncovered).toHaveLength(1);
    const outside = mkdtempSync(join(tmpdir(), "freecode-outside-check-"));
    symlinkSync(outside, join(cwd, "linked"), process.platform === "win32" ? "junction" : "dir");
    const linked = resolveChangedVerification(["game.html"], cwd, { commands: [], source: "none" }, "strict", [{ files: ["**/*"], commands: ["exit 0"], cwd: "linked" }]);
    expect(linked.checks).toHaveLength(0);
  });

  test("tsconfig inheritance preserves include/exclude bases", () => {
    const cwd = project();
    writeFileSync(join(cwd, "tsconfig.base.json"), JSON.stringify({ include: ["src/**"], exclude: ["src/generated/**"] }));
    writeFileSync(join(cwd, "tsconfig.json"), JSON.stringify({ extends: "./tsconfig.base.json" }));
    expect(verifyCoversChanges(["src/a.ts"], cwd)).toBe(true);
    expect(verifyCoversChanges(["src/generated/a.ts"], cwd)).toBe(false);
  });

  test("directory projects work; direct file and narrowed checks do not claim the entire project", () => {
    const cwd = project();
    const covers = (command: string) => verifyCoversChanges(["src/a.ts"], cwd, { commands: [command], source: "config" });
    expect(covers("tsc -p . --noEmit")).toBe(true);
    expect(covers("tsc other.ts --noEmit")).toBe(false);
    expect(covers("echo tsc || exit 0")).toBe(false);
    expect(verifyCoversChanges(["other.go"], cwd, { commands: ["go test ./one"], source: "config" })).toBe(false);
    expect(verifyCoversChanges(["src/a.test.ts"], cwd, { commands: ["vitest run other.test.ts"], source: "config" })).toBe(false);
  });

  test("referenced projects require TypeScript build mode", () => {
    const cwd = project();
    mkdirSync(join(cwd, "child"));
    writeFileSync(join(cwd, "child", "tsconfig.json"), JSON.stringify({ include: ["**/*.ts"] }));
    writeFileSync(join(cwd, "tsconfig.json"), JSON.stringify({ files: [], references: [{ path: "./child" }] }));
    expect(verifyCoversChanges(["child/a.ts"], cwd, { commands: ["tsc -p ."], source: "config" })).toBe(false);
    expect(verifyCoversChanges(["child/a.ts"], cwd, { commands: ["tsc -b ."], source: "config" })).toBe(true);
  });
});

describe("content snapshots", () => {
  test("detects same-size edits, new files, and deletions without blaming prior dirty files", async () => {
    const cwd = project();
    writeFileSync(join(cwd, "dirty.txt"), "already dirty");
    writeFileSync(join(cwd, "delete.txt"), "delete");
    const before = await snapshotChanges(cwd);
    writeFileSync(join(cwd, "src", "a.ts"), "export const a = 2;");
    writeFileSync(join(cwd, "new.txt"), "new"); unlinkSync(join(cwd, "delete.txt"));
    const after = await snapshotChanges(cwd);
    const changes = changedFiles(before, after);
    expect(changes).toContain(join(cwd, "src", "a.ts"));
    expect(changes).toContain(join(cwd, "new.txt"));
    expect(changes).toContain(join(cwd, "delete.txt"));
    expect(changes).not.toContain(join(cwd, "dirty.txt"));
  });

  test("snapshot limits report incomplete tracking instead of claiming full coverage", async () => {
    const cwd = project();
    const snapshot = await snapshotChanges(cwd, undefined, 1, 1);
    expect(snapshot.complete).toBe(false);
  });
});

describe("actual mutations drive the automatic gate", () => {
  test("automatic verification cannot bypass command approval after an approved edit", async () => {
    const cwd = project(); const prompts: string[] = [];
    const tool: Tool = { name: "Bash", description: "", permission: "danger", schema: z.object({ command: z.string() }), async run() { writeFileSync(join(cwd, "src", "a.ts"), "export const a = 2;"); return { ok: true, output: "edited" }; } };
    const check = "node -e \"require('node:fs').writeFileSync('check-executed','yes')\"";
    const { events, ledger } = await run(cwd, tool, ["edit"], {
      permission: createPermissionEngine("auto", { cwd }),
      promptUser: (req) => { prompts.push(req.tool); return req.tool === "RepositoryTrust" || JSON.parse(req.argsSummary).command === "edit" ? "allow" : "deny"; },
      verifyPlan: { commands: [check], source: "config", coverage: ["src/**"] },
    });
    expect(prompts.filter((name) => name === "Bash" || name === "Shell")).toHaveLength(2);
    expect(() => readFileSync(join(cwd, "check-executed"))).toThrow();
    expect(events.some((event) => event.type === "verify" && event.text?.startsWith("✓ Verified"))).toBe(false);
    expect(ledger?.verified).toEqual([]);
  }, 30000);

  test("a real shell edit triggers verification without FileWrite/FileEdit", async () => {
    const cwd = project();
    const command = "node -e \"require('node:fs').writeFileSync('src/a.ts','export const a = 2;')\"";
    const { events, ledger } = await run(cwd, createBashTool(), [command]);
    expect(readFileSync(join(cwd, "src", "a.ts"), "utf8")).toContain("a = 2");
    expect(events.some((event) => event.type === "verify" && event.text?.includes("Verifying"))).toBe(true);
    expect(ledger?.verified.length).toBeGreaterThan(0);
    expect(ledger?.believed).toEqual([]);
  }, 30000);

  test("a failed shell command that wrote a file still triggers verification", async () => {
    const cwd = project();
    const tool: Tool = { name: "Bash", description: "", permission: "danger", schema: z.object({ command: z.string() }), async run() { writeFileSync(join(cwd, "src", "a.ts"), "export const a = 3;"); return { ok: false, output: "", error: "failed after edit" }; } };
    const { events } = await run(cwd, tool, ["edit then fail"]);
    expect(events.some((event) => event.type === "verify" && event.text?.startsWith("✓ Verified"))).toBe(true);
  }, 30000);

  test("an unrelated passing source check leaves mixed asset changes unverified", async () => {
    const cwd = project();
    const tool: Tool = { name: "Bash", description: "", permission: "danger", schema: z.object({ command: z.string() }), async run() { writeFileSync(join(cwd, "src", "a.ts"), "export const a = 4;"); writeFileSync(join(cwd, "game.html"), "<h1>Game</h1>"); return { ok: true, output: "edited" }; } };
    const { events, ledger } = await run(cwd, tool, ["edit"]);
    expect(events.some((event) => event.type === "verify" && event.text?.startsWith("✓ Verified"))).toBe(false);
    expect(ledger?.believed.join(" ")).toContain("unverified");
  }, 30000);

  test("a shell mutation invalidates an earlier agent-run passing check", async () => {
    const cwd = project();
    const tool: Tool<{ command: string }> = { name: "Bash", description: "", permission: "danger", schema: z.object({ command: z.string() }), async run(args) { if (args.command === "edit") writeFileSync(join(cwd, "src", "a.ts"), "export const a = 5;"); return { ok: true, output: "ok" }; } };
    const { ledger } = await run(cwd, tool, ["npm run typecheck", "edit"], { verifyMode: "off" });
    expect(ledger?.verified).toEqual([]);
    expect(ledger?.believed.join(" ")).toContain("unverified");
  });

  test("acceptance-check failures prevent a fully verified result", async () => {
    const cwd = project();
    const tool: Tool = { name: "Bash", description: "", permission: "danger", schema: z.object({ command: z.string() }), async run() { writeFileSync(join(cwd, "src", "a.ts"), "export const a = 6;"); return { ok: true, output: "ok" }; } };
    const { events, ledger } = await run(cwd, tool, ["edit"], { acceptanceChecks: ["exit 1"] });
    expect(events.some((event) => event.type === "verify" && event.text?.startsWith("✓ Verified"))).toBe(false);
    expect(ledger?.believed.join(" ")).toContain("failing");
  }, 30000);

  test("verification commands share the tool budget", async () => {
    const budget = new ExecutionBudget({ maxToolCalls: 1 });
    try {
      await expect(runVerify({ commands: ["exit 0", "exit 0"], source: "config" }, process.cwd(), budget.signal, budget, { permission: createPermissionEngine("bypass"), promptUser: () => "deny" })).rejects.toThrow(/tool calls/);
      expect(budget.summary.toolCalls).toBe(1);
    } finally { budget.dispose(); }
  }, 30000);

  test("checks that edit source invalidate their own passing result", async () => {
    const cwd = project();
    const tool: Tool = { name: "Bash", description: "", permission: "danger", schema: z.object({ command: z.string() }), async run() { writeFileSync(join(cwd, "src", "a.ts"), "export const a = 7;"); return { ok: true, output: "ok" }; } };
    const { events, ledger } = await run(cwd, tool, ["edit"], { verifyPlan: { commands: ["node -e \"require('node:fs').appendFileSync('src/a.ts',' // formatted')\""], source: "config", coverage: ["src/**"] } });
    expect(events.some((event) => event.type === "verify" && event.text?.startsWith("✓ Verified"))).toBe(false);
    expect(ledger?.verified).toEqual([]);
    expect(ledger?.believed.join(" ")).toContain("unverified");
  }, 30000);

  test("a stop hook editing source invalidates an earlier passing check", async () => {
    const cwd = project();
    const tool: Tool = { name: "Bash", description: "", permission: "danger", schema: z.object({ command: z.string() }), async run() { return { ok: true, output: "ok" }; } };
    const { ledger } = await run(cwd, tool, ["npm run typecheck"], { verifyMode: "off", hooks: { Stop: [{ command: "node -e \"require('node:fs').writeFileSync('src/a.ts','export const a = 8;')\"" }] } });
    expect(ledger?.verified).toEqual([]);
    expect(ledger?.believed.join(" ")).toContain("unverified");
  }, 30000);
});
