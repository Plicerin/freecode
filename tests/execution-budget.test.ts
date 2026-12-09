import { describe, test, expect } from "bun:test";
import { z } from "zod";
import { ExecutionBudget, withExecutionBudget, BudgetExceededError } from "../src/agent/execution-budget";
import { runAgentLoop } from "../src/agent/loop";
import { createPermissionEngine } from "../src/permissions/modes";
import { createAgentTool } from "../src/tools/agent";
import { runWorkflow } from "../src/agent/workflow";
import { createApprovalQueue } from "../src/tui/approval-queue";
import { summarizeConversation } from "../src/agent/summarize";
import type { ChatRequest, Provider, StreamEvent } from "../src/providers/types";
import type { Tool } from "../src/tools/types";
import { loadConfig } from "../src/config/loader";
import { loadJsoncSettings } from "../src/config/settings-jsonc";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const request: ChatRequest = { model: "gpt-4o", messages: [{ role: "user", content: "hello" }], maxTokens: 100 };
const consume = async (provider: Provider) => { for await (const _ of provider.stream(request)) { /* consume */ } };
const base = { model: "m", prompt: "go", maxTurns: 5, permission: createPermissionEngine("bypass"), promptUser: () => "allow" as const, onEvent: () => {} };
function textProvider(onCall = () => {}): Provider {
  return { id: "mock", name: "mock", models: () => ["m"], async *stream() { onCall(); yield { type: "text_delta", delta: "done" }; yield { type: "end", reason: "end_turn" }; } };
}

describe("shared execution budgets", () => {
  test("one request counter survives successive goal-like cycles", async () => {
    const budget = new ExecutionBudget({ maxProviderRequests: 1 });
    let calls = 0;
    const provider = textProvider(() => calls++);
    try {
      expect((await runAgentLoop({ ...base, provider, tools: [], budget })).aborted).toBe(false);
      expect((await runAgentLoop({ ...base, provider, tools: [], budget })).aborted).toBe(true);
      expect(calls).toBe(1);
      expect(budget.summary.providerRequests).toBe(1);
    } finally { budget.dispose(); }
  });

  test("a subagent cannot obtain a fresh tool budget", async () => {
    const budget = new ExecutionBudget({ maxToolCalls: 1 });
    let executed = false;
    const tool: Tool = { name: "Echo", description: "", permission: "safe", schema: z.object({}), async run() { executed = true; return { ok: true, output: "ok" }; } };
    let parent = 0;
    const provider: Provider = { id: "mock", name: "mock", models: () => ["m"], async *stream(req) {
      if (req.system?.includes("SUB-AGENT")) yield { type: "tool_call", call: { id: "child", name: "Echo", arguments: {} } };
      else if (parent++ === 0) yield { type: "tool_call", call: { id: "parent", name: "Agent", arguments: { description: "child", prompt: "do work" } } };
      else yield { type: "text_delta", delta: "done" };
      yield { type: "end", reason: "end_turn" };
    } };
    const agent = createAgentTool(() => ({ provider, model: "m", tools: [tool], permission: base.permission, promptUser: base.promptUser }));
    try {
      const result = await runAgentLoop({ ...base, provider, tools: [agent], budget });
      expect(executed).toBe(false);
      expect(result.aborted).toBe(true);
      expect(budget.summary.toolCalls).toBe(1);
    } finally { budget.dispose(); }
  });

  test("parallel workflow tasks share an atomic request ceiling", async () => {
    const budget = new ExecutionBudget({ maxProviderRequests: 1 });
    let calls = 0;
    const wf = { name: "test", path: "test.json", description: "", source: "project" as const, stages: [{ tasks: [{ prompt: "a" }, { prompt: "b" }] }] };
    try {
      await runWorkflow(wf, { provider: textProvider(() => calls++), model: "m", tools: [], permission: base.permission, promptUser: base.promptUser, input: "x", cwd: process.cwd(), budget, concurrency: 2 }).catch(() => {});
      expect(calls).toBeLessThanOrEqual(1);
      expect(budget.summary.providerRequests).toBe(1);
      expect(budget.signal.aborted).toBe(true);
    } finally { budget.dispose(); }
  });

  test("USD reservations cap concurrent output allowance before requests begin", () => {
    const budget = new ExecutionBudget({ maxCostUsd: 0.001 });
    try {
      const first = budget.reserveRequest({ ...request, maxTokens: 10000 }, "openai");
      expect(first.request.maxTokens).toBeLessThan(10000);
      expect(budget.summary.reservedUsd).toBeLessThanOrEqual(0.001);
      expect(() => budget.reserveRequest(request, "openai")).toThrow(BudgetExceededError);
      first.settle(undefined, 0);
      expect(budget.summary.reservedUsd).toBe(0);
    } finally { budget.dispose(); }
  });

  test("an unaffordable request never reaches a provider", async () => {
    const budget = new ExecutionBudget({ maxCostUsd: 0.000000001 });
    let calls = 0;
    const provider = { ...textProvider(() => calls++), id: "openai" };
    try {
      await expect(consume(withExecutionBudget(provider, budget))).rejects.toThrow(/budget/);
      expect(calls).toBe(0);
    } finally { budget.dispose(); }
  });

  test("missing usage still incurs an estimated remote cost and wrappers do not double charge", async () => {
    const budget = new ExecutionBudget();
    const provider = withExecutionBudget({ ...textProvider(), id: "openai" }, budget);
    try {
      await consume(withExecutionBudget(provider, budget));
      expect(budget.summary.providerRequests).toBe(1);
      expect(budget.summary.costUsd).toBeGreaterThan(0);
    } finally { budget.dispose(); }
  });

  test("llama-server remains free in USD accounting", async () => {
    const budget = new ExecutionBudget({ maxCostUsd: 0.000000001 });
    try {
      await consume(withExecutionBudget({ ...textProvider(), id: "llama-server" }, budget));
      expect(budget.summary.costUsd).toBe(0);
    } finally { budget.dispose(); }
  });

  test("a deadline interrupts a silent provider", async () => {
    const provider: Provider = { ...textProvider(), async *stream(): AsyncIterable<StreamEvent> { await new Promise(() => {}); } };
    const started = Date.now();
    const result = await runAgentLoop({ ...base, provider, tools: [], executionBudget: { maxDurationMs: 30 } });
    expect(result.aborted).toBe(true);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  test("a deadline stops waiting for a tool that ignores cancellation", async () => {
    const tool: Tool = { name: "Silent", description: "", permission: "safe", schema: z.object({}), async run() { return await new Promise(() => {}); } };
    const provider: Provider = { ...textProvider(), async *stream() { yield { type: "tool_call", call: { id: "silent", name: "Silent", arguments: {} } }; } };
    const started = Date.now();
    const result = await runAgentLoop({ ...base, provider, tools: [tool], executionBudget: { maxDurationMs: 30 } });
    expect(result.aborted).toBe(true);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(result.messages.filter((message) => message.role === "tool")).toHaveLength(1);
  });

  test("a deadline removes a pending approval and executes no tool", async () => {
    const queue = createApprovalQueue(() => {});
    let executed = false;
    const tool: Tool = { name: "Echo", description: "", permission: "confirm", schema: z.object({}), async run() { executed = true; return { ok: true, output: "ok" }; } };
    const provider: Provider = { ...textProvider(), async *stream() { yield { type: "tool_call", call: { id: "x", name: "Echo", arguments: {} } }; yield { type: "end", reason: "end_turn" }; } };
    const result = await runAgentLoop({ ...base, provider, tools: [tool], permission: createPermissionEngine("manual"), promptUser: (req) => queue.enqueue(req), executionBudget: { maxDurationMs: 30 } });
    expect(result.aborted).toBe(true);
    expect(executed).toBe(false);
    expect(queue.size()).toBe(0);
  });

  test("retry backoff honors the task deadline", async () => {
    let calls = 0;
    const provider: Provider = { ...textProvider(), async *stream() { calls++; throw new Error("429 rate limit"); } };
    const started = Date.now();
    const result = await runAgentLoop({ ...base, provider, tools: [], executionBudget: { maxDurationMs: 30 } });
    expect(result.aborted).toBe(true);
    expect(calls).toBe(1);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  test("compaction shares the same request account", async () => {
    const budget = new ExecutionBudget({ maxProviderRequests: 1 });
    const provider = withExecutionBudget(textProvider(), budget);
    try {
      expect(await summarizeConversation(provider, "m", [{ role: "user", content: "context" }])).toBe("done");
      await expect(consume(provider)).rejects.toThrow(/provider requests/);
    } finally { budget.dispose(); }
  });

  test("zero disables individual limits and invalid numeric limits are rejected", () => {
    const budget = new ExecutionBudget({ maxToolCalls: 0 });
    for (let i = 0; i < 100; i++) budget.takeTool();
    expect(budget.summary.toolCalls).toBe(100);
    const small = budget.reserveRequest({ ...request, enableExtendedThinking: true }, "openai");
    expect(small.request.enableExtendedThinking).toBe(true);
    small.settle(undefined, 0);
    budget.dispose();
    expect(() => new ExecutionBudget({ maxCostUsd: Number.NaN })).toThrow();
    expect(() => new ExecutionBudget({ maxDurationMs: -1 })).toThrow();
  });

  test("settings load all limits and CLI overrides preserve the other ceilings", () => {
    const dir = mkdtempSync(join(tmpdir(), "freecode-budget-settings-"));
    const settingsPath = join(dir, "settings.json");
    writeFileSync(settingsPath, JSON.stringify({ executionBudget: { maxCostUsd: 1, maxDurationMs: 1000, maxToolCalls: 20, maxProviderRequests: 10 }, verificationRules: [{ files: ["web/**"], commands: ["node smoke.js"] }], acceptanceChecks: ["node acceptance.js"] }));
    const config = loadConfig({ settingsPath, profilePath: join(dir, "absent.json"), flags: { provider: "mock", executionBudget: { maxToolCalls: 3 } } });
    expect(config.executionBudget).toEqual({ maxCostUsd: 1, maxDurationMs: 1000, maxToolCalls: 3, maxProviderRequests: 10 });
    expect(config.verificationRules).toHaveLength(1);
    expect(config.acceptanceChecks).toEqual(["node acceptance.js"]);
    expect(() => loadConfig({ settingsPath, flags: { provider: "mock", executionBudget: { maxToolCalls: NaN } } })).toThrow();
  });

  test("invalid limits and malformed safeguard JSONC fail closed", () => {
    const path = join(mkdtempSync(join(tmpdir(), "freecode-budget-invalid-")), "settings.json");
    for (const text of ['{"executionBudget":{"maxToolCalls":-1}}', '{"executionBudget": {"maxToolCalls": 3}', '{"verificationRules":[{"files":[],"commands":[]}]}']) {
      writeFileSync(path, text);
      expect(() => loadJsoncSettings(path)).toThrow(/Refusing/);
    }
  });

  test("live output overruns abort the shared cost account", async () => {
    const budget = new ExecutionBudget({ maxCostUsd: 0.001 });
    const provider: Provider = { ...textProvider(), id: "openai", async *stream() { yield { type: "text_delta", delta: "x".repeat(10000) }; } };
    try {
      await expect(consume(withExecutionBudget(provider, budget))).rejects.toThrow(/estimated USD/);
      expect(budget.signal.aborted).toBe(true);
      expect(budget.summary.reservedUsd).toBe(0);
    } finally { budget.dispose(); }
  });

  test("already canceled requests never start a provider", async () => {
    const budget = new ExecutionBudget();
    let calls = 0;
    const controller = new AbortController(); controller.abort(new Error("cancelled"));
    try {
      const provider = withExecutionBudget(textProvider(() => calls++), budget);
      await expect((async () => { for await (const _ of provider.stream({ ...request, signal: controller.signal })) {} })()).rejects.toThrow(/cancelled/);
      expect(calls).toBe(0);
      expect(budget.summary.providerRequests).toBe(0);
    } finally { budget.dispose(); }
  });

  test("input-only usage retains an estimate for streamed output", () => {
    const budget = new ExecutionBudget();
    try {
      const reservation = budget.reserveRequest(request, "openai");
      reservation.settle({ input: 1, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0 }, 300);
      expect(budget.summary.costUsd).toBeGreaterThan(0.001);
    } finally { budget.dispose(); }
  });
});
