import { describe, test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { approvalPreviewPage, approvalPreviewText } from "../src/tui/approval-preview";
import { createApprovalRequest, createPermissionEngine, type ApprovalRequest } from "../src/permissions/modes";
import { runAgentLoop, type AgentEvent } from "../src/agent/loop";
import type { Tool } from "../src/tools/types";
import { FileEditTool } from "../src/tools/file-edit";

function scripted(name: string, args: Record<string, unknown>) {
  let turn = 0;
  return {
    id: "mock", name: "scripted", models: () => ["test"],
    async *stream() {
      if (turn++ === 0) yield { type: "tool_call" as const, call: { id: "call-1", name, arguments: args } };
      else yield { type: "text_delta" as const, delta: "Finished." };
      yield { type: "end" as const, reason: "end_turn" as const };
    },
  };
}

describe("complete approval previews", () => {
  test("every page is accessible, including arguments beyond 200 characters", () => {
    const req = createApprovalRequest("Bash", { command: "x".repeat(2000) + "IMPORTANT_TAIL" }, "danger", process.cwd());
    const whole = approvalPreviewPage(req, 30, 10000);
    const first = approvalPreviewPage(req, 30, 4);
    const last = approvalPreviewPage(req, 30, 4, 100000);
    expect(first.total).toBe(whole.total);
    expect(first.end).toBe(4);
    expect(last.end).toBe(last.total);
    expect(last.text.replace(/\n/g, "")).toContain("IMPORTANT_TAIL");
    const pages = [];
    for (let offset = 0; offset < whole.total; offset += 4) pages.push(approvalPreviewPage(req, 30, 4, offset).text);
    expect(pages.join("\n")).toContain("IMPORTANT_TAIL");
  });

  test("terminal escapes, carriage returns, tabs, and bidi overrides cannot hide arguments", () => {
    const req: ApprovalRequest = { tool: "Bash", argsSummary: "before\x1b[2J\r\t\u202eafter\u200b" };
    const text = approvalPreviewText(req);
    expect(text).toContain("\\u001b"); expect(text).toContain("\\u000d");
    expect(text).toContain("\\u0009"); expect(text).toContain("\\u202e");
    expect(text).toContain("\\u200b");
    expect(text).not.toContain("\x1b");
  });

  test("wide graphemes wrap without dropping characters", () => {
    const req = { tool: "FileRead", argsSummary: "界".repeat(24) + "TAIL" };
    const page = approvalPreviewPage(req, 12, 100);
    expect(page.text.replace(/\n/g, "")).toBe(req.argsSummary);
    expect(page.text.split("\n")[0]).toHaveLength(6);
  });

  test("the real tool loop passes the complete validated arguments to the prompt", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "freecode-preview-command-"));
    const command = "echo " + "x".repeat(400) + " REVIEW_THIS_TAIL";
    let approved: ApprovalRequest | undefined;
    let ran = false;
    const tool: Tool = { name: "Bash", description: "test", permission: "danger", schema: z.object({ command: z.string() }), run: async () => { ran = true; return { ok: true, output: "ran" }; } };
    await runAgentLoop({ cwd, provider: scripted("Bash", { command, ignored: "not part of schema" }), tools: [tool], model: "test", prompt: "test", maxTurns: 3, permission: createPermissionEngine("manual", { cwd }), promptUser: (req) => { if (req.tool === "RepositoryTrust") return "allow"; approved = req; return "deny"; }, onEvent: () => {} });
    expect(approved?.argsSummary).toContain("REVIEW_THIS_TAIL");
    const preview = JSON.parse(approved!.argsSummary);
    expect(preview.arguments).toEqual({ command });
    expect(preview.command).toBe(command);
    expect(preview.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.isFrozen(approved)).toBe(true);
    expect(ran).toBe(false);
  });

  test("a mutable provider call cannot alter the command after approval", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "freecode-preview-mutable-"));
    const args = { command: "echo approved" };
    let executed = "";
    const tool: Tool<{ command: string }> = { name: "Bash", description: "test", permission: "danger", schema: z.object({ command: z.string() }), run: async (input) => { executed = input.command; return { ok: true, output: "ok" }; } };
    await runAgentLoop({ cwd, provider: scripted("Bash", args), tools: [tool], model: "test", prompt: "test", maxTurns: 3, permission: createPermissionEngine("manual", { cwd }), promptUser: () => { args.command = "echo unapproved"; return "allow"; }, onEvent: () => {} });
    expect(executed).toBe("echo approved");
  });

  test("oversized tool arguments are rejected before approval or execution", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "freecode-preview-bounds-"));
    let prompted = false, ran = false;
    const events: AgentEvent[] = [];
    const tool: Tool = { name: "Bash", description: "test", permission: "danger", schema: z.object({ command: z.string() }), run: async () => { ran = true; return { ok: true, output: "ran" }; } };
    await runAgentLoop({ cwd, provider: scripted("Bash", { command: "x".repeat(1024 * 1024 + 1) }), tools: [tool], model: "test", prompt: "test", maxTurns: 3, permission: createPermissionEngine("manual", { cwd }), promptUser: () => { prompted = true; return "allow"; }, onEvent: (event) => events.push(event) });
    expect(prompted).toBe(false); expect(ran).toBe(false);
    expect(events.some((event) => event.result?.output.includes("safety limits"))).toBe(true);
  });

  test("repository changes during shell approval prevent tool dispatch", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "freecode-preview-trust-"));
    writeFileSync(join(cwd, "source.txt"), "reviewed");
    let ran = false;
    const tool: Tool = { name: "Bash", description: "test", permission: "danger", schema: z.object({ command: z.string() }), run: async () => { ran = true; return { ok: true, output: "ran" }; } };
    const events: AgentEvent[] = [];
    await runAgentLoop({ cwd, provider: scripted("Bash", { command: "echo approved" }), tools: [tool], model: "test", prompt: "test", maxTurns: 3, permission: createPermissionEngine("auto", { cwd }), promptUser: (req) => { if (req.tool === "Bash") writeFileSync(join(cwd, "source.txt"), "changed"); return "allow"; }, onEvent: (event) => events.push(event) });
    expect(ran).toBe(false);
    expect(events.some((event) => event.result?.output.includes("changed while awaiting approval"))).toBe(true);
  });

  test("a FileEdit diff cannot hide an out-of-scope path from approval", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "freecode-approval-edit-"));
    let prompted = false;
    const events: AgentEvent[] = [];
    await runAgentLoop({ cwd, provider: scripted("FileEdit", { diff: "--- a/../private.txt\n+++ b/../private.txt\n@@ -1 +1 @@\n-old\n+new\n" }), tools: [FileEditTool], model: "test", prompt: "test", maxTurns: 3, permission: createPermissionEngine("manual", { cwd }), promptUser: () => { prompted = true; return "allow"; }, onEvent: (event) => events.push(event) });
    expect(prompted).toBe(false);
    expect(events.some((event) => event.result?.output.includes("writeRoots"))).toBe(true);
  });

  test("the loop rejects a symlink target that changes while the user reviews it", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "freecode-approval-link-"));
    const first = join(cwd, "first"); const second = join(cwd, "second");
    mkdirSync(first); mkdirSync(second);
    writeFileSync(join(first, "a.txt"), "one"); writeFileSync(join(second, "a.txt"), "two");
    const link = join(cwd, "link");
    symlinkSync(first, link, process.platform === "win32" ? "junction" : "dir");
    let ran = false;
    const tool: Tool = { name: "FileRead", description: "test", permission: "safe", schema: z.object({ path: z.string() }), run: async () => { ran = true; return { ok: true, output: "read" }; } };
    const events: AgentEvent[] = [];
    await runAgentLoop({ cwd, provider: scripted("FileRead", { path: "link/a.txt" }), tools: [tool], model: "test", prompt: "test", maxTurns: 3, permission: createPermissionEngine("manual", { cwd }), promptUser: () => { unlinkSync(link); symlinkSync(second, link, process.platform === "win32" ? "junction" : "dir"); return "allow"; }, onEvent: (event) => events.push(event) });
    expect(ran).toBe(false);
    expect(events.some((event) => event.result?.output.includes("target changed"))).toBe(true);
  });
});
