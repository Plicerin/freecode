import { afterEach, describe, expect, test } from "bun:test";
import { z } from "zod";
import { ContextTracker } from "../src/agent/context";
import { summarizeConversation } from "../src/agent/summarize";
import { runAgentLoop } from "../src/agent/loop";
import { estimateRequestTokens } from "../src/agent/token-estimate";
import { ExecutionBudget, withExecutionBudget } from "../src/agent/execution-budget";
import { createPermissionEngine } from "../src/permissions/modes";
import { AnthropicProvider } from "../src/providers/anthropic";
import { OpenAICompatProvider } from "../src/providers/openai-compat";
import { GeminiProvider } from "../src/providers/gemini";
import type { ChatMessage, ChatRequest, Provider, StreamEvent, TokenUsage } from "../src/providers/types";
const zero: TokenUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0 };
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
function response(events: unknown[]) { return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } }); }
function provider(events: StreamEvent[], prefix?: string) {
  const requests: ChatRequest[] = [];
  const value: Provider = { id: "mock", name: "spy", systemPrefix: prefix, models: () => ["m"], async *stream(req) { requests.push(req); for (const event of events) yield event; } };
  return { value, requests };
}
const text = { type: "text_delta", delta: "Summary of key facts." } as const;

describe("per-request streaming usage", () => {
  test("split cached input/output updates preserve the entire active context", () => {
    const tracker = new ContextTracker({ windowSize: 2000 }); tracker.beginRequest();
    tracker.recordDelta({ ...zero, input: 100, cacheRead: 900, cacheWrite: 200 }); tracker.recordDelta({ ...zero, output: 20 });
    expect(tracker.contextTokens()).toBe(1220); expect(tracker.contextFill()).toBeCloseTo(0.61); expect(tracker.totalUsed()).toBe(1220);
  });
  test("new requests reset the gauge while cumulative costs are retained", () => {
    const tracker = new ContextTracker({ windowSize: 2000, threshold: 0.5, pricing: { input: 10, output: 20, cacheRead: 1, cacheWrite: 12 } });
    tracker.beginRequest(); tracker.recordDelta({ ...zero, input: 100, cacheRead: 900, cacheWrite: 200 }); tracker.recordDelta({ ...zero, output: 20 });
    expect(tracker.shouldCompact()).toBe(true); const firstCost = tracker.costUsd();
    tracker.beginRequest(); tracker.recordDelta({ ...zero, input: 30, output: 5 });
    expect(tracker.contextTokens()).toBe(35); expect(tracker.totalUsed()).toBe(1255); expect(tracker.costUsd()).toBeGreaterThan(firstCost); expect(tracker.shouldCompact()).toBe(false);
  });
  test("snapshot recording remains supported and thinking is not double-counted", () => {
    const tracker = new ContextTracker(); tracker.record({ ...zero, input: 100, cacheRead: 200, output: 50, thinking: 40 });
    expect(tracker.contextTokens()).toBe(350); tracker.record({ ...zero, input: 10, output: 2 }); expect(tracker.contextTokens()).toBe(12); expect(tracker.totalUsed()).toBe(362);
  });
  test("cached-only usage is visible before an output update", () => {
    const tracker = new ContextTracker(); tracker.beginRequest(); tracker.recordDelta({ ...zero, cacheRead: 900 }); expect(tracker.contextTokens()).toBe(900);
    tracker.recordDelta({ ...zero, output: 20 }); expect(tracker.contextTokens()).toBe(920);
  });
  test("real Anthropic split stream drives request-boundary and delta accounting", async () => {
    globalThis.fetch = (async () => response([
      { type: "message_start", message: { usage: { input_tokens: 100, cache_read_input_tokens: 900, cache_creation_input_tokens: 200 } } },
      { type: "content_block_delta", delta: { type: "text_delta", text: "Hello." } },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 20 } }, { type: "message_stop" },
    ])) as unknown as typeof fetch;
    const tracker = new ContextTracker(); let starts = 0;
    await runAgentLoop({ provider: new AnthropicProvider({ apiKey: "test-key" }), model: "claude-sonnet-4-5", tools: [], prompt: "hello", maxTurns: 1, contextWindow: 4096,
      permission: createPermissionEngine("manual"), promptUser: () => "deny", onEvent: (event) => { if (event.type === "request_start") { starts++; tracker.beginRequest(); } if (event.type === "usage" && event.usage) tracker.recordDelta(event.usage); } });
    expect(starts).toBe(1); expect(tracker.contextTokens()).toBe(1220);
  });
  test("agent request boundaries separate consecutive tool turns", async () => {
    let calls = 0; let starts = 0; const tracker = new ContextTracker();
    const value: Provider = { id: "mock", name: "spy", models: () => ["m"], async *stream() {
      if (calls++ === 0) { yield { type: "usage", usage: { ...zero, input: 100, cacheRead: 900, cacheWrite: 200 } }; yield { type: "usage", usage: { ...zero, output: 20 } }; yield { type: "tool_call", call: { id: "one", name: "Noop", arguments: {} } }; yield { type: "end", reason: "tool_use" }; }
      else { yield { type: "usage", usage: { ...zero, input: 30, output: 5 } }; yield { type: "text_delta", delta: "Done." }; yield { type: "end", reason: "end_turn" }; }
    } };
    await runAgentLoop({ provider: value, model: "m", tools: [{ name: "Noop", description: "No operation", permission: "safe", schema: z.object({}), async run() { return { ok: true, output: "ok" }; } }], prompt: "test", maxTurns: 2,
      permission: createPermissionEngine("bypass"), promptUser: () => "deny", onEvent: (event) => { if (event.type === "request_start") { starts++; tracker.beginRequest(); } if (event.type === "usage" && event.usage) tracker.recordDelta(event.usage); } });
    expect(starts).toBe(2); expect(tracker.contextTokens()).toBe(35); expect(tracker.totalUsed()).toBe(1255);
  });
});

describe("provider cache bucket normalization", () => {
  test("OpenAI standard cached-token details are a subset of the prompt", async () => {
    globalThis.fetch = (async () => response([{ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 80 } } }])) as unknown as typeof fetch;
    const p = new OpenAICompatProvider("test", "test", { providerName: "test", baseUrl: "http://test/v1", defaultModel: "m", authHeader: "none" });
    const events: StreamEvent[] = []; for await (const event of p.stream({ model: "m", messages: [] })) events.push(event);
    const usage = events.find((event) => event.type === "usage"); expect(usage?.type === "usage" && usage.usage).toEqual({ ...zero, input: 20, cacheRead: 80, output: 20 });
  });
  test("legacy cached_tokens remains supported without double-counting", async () => {
    globalThis.fetch = (async () => response([{ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, cached_tokens: 80 } }])) as unknown as typeof fetch;
    const p = new OpenAICompatProvider("test", "test", { providerName: "test", baseUrl: "http://test/v1", defaultModel: "m", authHeader: "none" });
    const tracker = new ContextTracker(); tracker.beginRequest(); for await (const event of p.stream({ model: "m", messages: [] })) if (event.type === "usage") tracker.recordDelta(event.usage);
    expect(tracker.contextTokens()).toBe(120);
  });
  test("Gemini cached prompt tokens are separated from uncached input", async () => {
    globalThis.fetch = (async () => response([{ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "Hello" }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, cachedContentTokenCount: 80 } }])) as unknown as typeof fetch;
    const p = new GeminiProvider({ apiKey: "test-key" }); const tracker = new ContextTracker(); tracker.beginRequest();
    for await (const event of p.stream({ model: "m", messages: [] })) if (event.type === "usage") tracker.recordDelta(event.usage);
    expect(tracker.contextTokens()).toBe(120); expect(tracker.totalUsed()).toBe(120);
  });
});

describe("complete, correctly sized compaction", () => {
  test("provider identity is included before sizing through the budget wrapper", async () => {
    const p = provider([text, { type: "end", reason: "end_turn" }], new AnthropicProvider({ oauthToken: "test-token" }).systemPrefix);
    const budget = new ExecutionBudget();
    try {
      await summarizeConversation(withExecutionBudget(p.value, budget), "m", [{ role: "user", content: "facts ".repeat(10000) }], undefined, 2048);
      const req = p.requests[0]!; expect(estimateRequestTokens(req).total + req.maxTokens!).toBeLessThanOrEqual(2048);
      expect(req.system?.split(p.value.systemPrefix!)).toHaveLength(2);
    } finally { budget.dispose(); }
  });
  test("an oversized required prefix prevents dispatch rather than exceeding the window", async () => {
    const p = provider([text, { type: "end", reason: "end_turn" }], "identity".repeat(1000));
    await expect(summarizeConversation(p.value, "m", [{ role: "user", content: "facts" }], undefined, 2048)).rejects.toThrow(/too small/); expect(p.requests).toHaveLength(0);
  });
  test.each(["end_turn", "stop"] as const)("accepts a complete %s summary", async (reason) => {
    const p = provider([text, { type: "end", reason }]); expect(await summarizeConversation(p.value, "m", [{ role: "user", content: "facts" }])).toBe(text.delta);
  });
  test.each(["max_tokens", "error", "tool_use"] as const)("rejects %s and leaves original history intact", async (reason) => {
    const p = provider([text, { type: "end", reason }]); const tracker = new ContextTracker(); let compacted = false; tracker.on("compacted", () => { compacted = true; });
    const messages: ChatMessage[] = Array.from({ length: 6 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `fact ${i}` })); const original = JSON.stringify(messages);
    await expect(tracker.compact(messages, (items) => summarizeConversation(p.value, "m", items))).rejects.toThrow(/Incomplete conversation summary/);
    expect(JSON.stringify(messages)).toBe(original); expect(compacted).toBe(false);
  });
  test("a disconnected stream with partial text is not a valid summary", async () => {
    const p = provider([text]); await expect(summarizeConversation(p.value, "m", [{ role: "user", content: "facts" }])).rejects.toThrow(/without a completion signal/);
  });
  test("tool calls, explicit errors and empty completions are rejected", async () => {
    const cases: StreamEvent[][] = [[{ type: "tool_call", call: { id: "x", name: "X", arguments: {} } }], [text, { type: "error", error: new Error("backend failure") }], [{ type: "end", reason: "end_turn" }]];
    for (const events of cases) await expect(summarizeConversation(provider(events).value, "m", [{ role: "user", content: "facts" }])).rejects.toThrow();
  });
  test("cancellation after partial text rejects the summary", async () => {
    const controller = new AbortController(); const p: Provider = { id: "mock", name: "abort", models: () => [], async *stream() { yield text; controller.abort(new Error("stop summary")); yield { type: "end", reason: "end_turn" }; } };
    await expect(summarizeConversation(p, "m", [{ role: "user", content: "facts" }], controller.signal)).rejects.toThrow(/stop summary/);
  });
  test("an empty custom summary callback cannot replace history", async () => {
    const messages: ChatMessage[] = Array.from({ length: 6 }, (_, i) => ({ role: "user", content: `fact ${i}` })); const original = JSON.stringify(messages);
    await expect(new ContextTracker().compact(messages, async () => "")).rejects.toThrow(/Empty conversation summary/); expect(JSON.stringify(messages)).toBe(original);
  });
});

describe("compaction checks real provider completion signals", () => {
  function adapter(kind: string): Provider {
    if (kind === "anthropic") return new AnthropicProvider({ apiKey: "test-key" });
    if (kind === "gemini") return new GeminiProvider({ apiKey: "test-key" });
    return new OpenAICompatProvider("test", "test", { providerName: "test", baseUrl: "http://test/v1", defaultModel: "m", authHeader: "none" });
  }
  const partial: Record<string, unknown[]> = {
    anthropic: [{ type: "content_block_delta", delta: { type: "text_delta", text: "Partial fact" } }],
    openai: [{ choices: [{ delta: { content: "Partial fact" } }] }],
    gemini: [{ candidates: [{ content: { parts: [{ text: "Partial fact" }] } }] }],
  };
  test.each(["anthropic", "openai", "gemini"])("%s rejects a clean EOF with partial text but no finish reason", async (kind) => {
    globalThis.fetch = (async () => response(partial[kind]!)) as unknown as typeof fetch;
    await expect(summarizeConversation(adapter(kind), "m", [{ role: "user", content: "facts" }])).rejects.toThrow(/valid finish reason/);
  });
  test.each(["anthropic", "openai", "gemini"])("%s accepts an explicit successful completion", async (kind) => {
    const finish: Record<string, unknown> = { anthropic: { type: "message_delta", delta: { stop_reason: "end_turn" } }, openai: { choices: [{ delta: {}, finish_reason: "stop" }] }, gemini: { candidates: [{ finishReason: "STOP" }] } };
    globalThis.fetch = (async () => response([...partial[kind]!, finish[kind]])) as unknown as typeof fetch;
    expect(await summarizeConversation(adapter(kind), "m", [{ role: "user", content: "facts" }])).toBe("Partial fact");
  });
  test.each(["anthropic", "openai", "gemini"])("%s rejects an explicit error even with a finish reason", async (kind) => {
    const events: Record<string, unknown[]> = {
      anthropic: [{ type: "message_delta", delta: { stop_reason: "end_turn" } }, { type: "error", error: { message: "backend failure" } }],
      openai: [{ choices: [{ finish_reason: "stop" }] }, { error: { message: "backend failure" } }],
      gemini: [{ candidates: [{ finishReason: "STOP" }] }, { error: { message: "backend failure" } }],
    };
    globalThis.fetch = (async () => response([...partial[kind]!, ...events[kind]!])) as unknown as typeof fetch;
    await expect(summarizeConversation(adapter(kind), "m", [{ role: "user", content: "facts" }])).rejects.toThrow();
  });
  test("Anthropic tool-use finish cannot be mistaken for a successful summary", async () => {
    globalThis.fetch = (async () => response([...partial.anthropic!, { type: "message_delta", delta: { stop_reason: "tool_use" } }, { type: "message_stop" }])) as unknown as typeof fetch;
    await expect(summarizeConversation(adapter("anthropic"), "m", [{ role: "user", content: "facts" }])).rejects.toThrow(/Incomplete conversation summary/);
  });
  test("OpenAI DONE without a finish reason is insufficient", async () => {
    globalThis.fetch = (async () => new Response('data: {"choices":[{"delta":{"content":"Partial fact"}}]}\n\ndata: [DONE]\n\n')) as unknown as typeof fetch;
    await expect(summarizeConversation(adapter("openai"), "m", [{ role: "user", content: "facts" }])).rejects.toThrow(/valid finish reason/);
  });
  test.each(["openai", "gemini"])("%s rejects a filtered partial summary", async (kind) => {
    const finish = kind === "openai" ? { choices: [{ finish_reason: "content_filter" }] } : { candidates: [{ finishReason: "SAFETY" }] };
    globalThis.fetch = (async () => response([...partial[kind]!, finish])) as unknown as typeof fetch;
    await expect(summarizeConversation(adapter(kind), "m", [{ role: "user", content: "facts" }])).rejects.toThrow(/valid finish reason/);
  });
});

test("a pre-stream retry emits a new request boundary", async () => {
  let calls = 0; let starts = 0; const tracker = new ContextTracker();
  const value: Provider = { id: "mock", name: "retry", models: () => ["m"], async *stream() {
    if (calls++ === 0) throw Object.assign(new Error("rate limited"), { status: 429, retryable: true, retryAfterMs: 1 });
    yield { type: "usage", usage: { ...zero, input: 10, cacheRead: 20 } };
    yield { type: "usage", usage: { ...zero, output: 5 } };
    yield { type: "text_delta", delta: "Done." }; yield { type: "end", reason: "end_turn" };
  } };
  await runAgentLoop({ provider: value, model: "m", tools: [], prompt: "hello", maxTurns: 1,
    permission: createPermissionEngine("manual"), promptUser: () => "deny", onEvent: (event) => { if (event.type === "request_start") { starts++; tracker.beginRequest(); } if (event.type === "usage" && event.usage) tracker.recordDelta(event.usage); } });
  expect(starts).toBe(2); expect(calls).toBe(2); expect(tracker.contextTokens()).toBe(35); expect(tracker.totalUsed()).toBe(35);
});
