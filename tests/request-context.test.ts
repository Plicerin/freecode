import { afterEach, describe, expect, test } from "bun:test";
import { z } from "zod";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgentLoop, type AgentEvent, type AgentLoopOptions } from "../src/agent/loop";
import { estimateRequestTokens, estimateTokens } from "../src/agent/token-estimate";
import { summarizeConversation } from "../src/agent/summarize";
import { AnthropicProvider, buildAnthropicBody } from "../src/providers/anthropic";
import { providerSystemPrompt } from "../src/providers/system-prefix";
import { ExecutionBudget, withExecutionBudget } from "../src/agent/execution-budget";
import { createPermissionEngine } from "../src/permissions/modes";
import { toolListToSystemPrompt } from "../src/tools/registry";
import { parseOllamaCapabilities, detectOllamaCapabilities } from "../src/providers/local-context";
import { friendlyError, isRetryable } from "../src/providers/friendly-errors";
import { OpenAICompatProvider } from "../src/providers/openai-compat";
import { RateLimitedProvider } from "../src/providers/rate-limited";
import { RateLimiter } from "../src/agent/rate-limit";
import type { ChatRequest, ModelCapabilities, Provider, StreamEvent } from "../src/providers/types";
import type { Tool } from "../src/tools/types";

const dirs: string[] = [];
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function fixture() { const dir = mkdtempSync(join(tmpdir(), "freecode-context-")); dirs.push(dir); return dir; }
const tool = (description = "Read project text."): Tool => ({ name: "Read", description, permission: "safe", schema: z.object({ path: z.string() }), async run() { throw new Error("No tool execution expected"); } });
class Spy implements Provider {
  id = "mock"; name = "spy"; requests: ChatRequest[] = []; caps: ModelCapabilities = {};
  models() { return ["test-model"]; }
  async modelCapabilities() { return this.caps; }
  async *stream(req: ChatRequest): AsyncIterable<StreamEvent> {
    this.requests.push({ ...req, messages: [...req.messages] });
    yield { type: "text_delta", delta: "Hello there." };
    yield { type: "end", reason: "end_turn" };
  }
}
async function run(provider: Provider, options: Partial<AgentLoopOptions> = {}) {
  const events: AgentEvent[] = [];
  const result = await runAgentLoop({ cwd: fixture(), provider, tools: [], model: "test-model", prompt: "hello", maxTurns: 1, contextWindow: 8192,
    permission: createPermissionEngine("manual"), promptUser: () => "deny", ...options, onEvent: (event) => events.push(event) });
  return { result, events, errors: events.filter((event) => event.type === "error").map((event) => event.error ?? "") };
}

describe("budgeted startup context", () => {
  test("compact core retains safety guidance and avoids duplicate tool descriptions", () => {
    const prompt = toolListToSystemPrompt([tool("UNIQUE_TOOL_DESCRIPTION".repeat(200))], { cwd: fixture(), maxTokens: 0 });
    expect(estimateTokens(prompt)).toBeLessThan(1000);
    expect(prompt).not.toContain("UNIQUE_TOOL_DESCRIPTION");
    for (const rule of ["PROMPT-INJECTION", "Never print secret", "never bypass", "seen it work", "Read a file before", "Surgical changes"]) expect(prompt).toContain(rule);
  });
  test("optional project instructions are explicitly shortened within budget", () => {
    const cwd = fixture(); writeFileSync(join(cwd, "FREECODE.md"), "Use the project conventions. ".repeat(1000));
    const core = toolListToSystemPrompt([], { cwd, maxTokens: 0 });
    const budget = estimateTokens(core) + 180;
    const limited: string[] = [];
    const prompt = toolListToSystemPrompt([], { cwd, maxTokens: budget, onTruncate: (section) => limited.push(section) });
    expect(estimateTokens(prompt)).toBeLessThanOrEqual(budget);
    expect(limited).toContain("project context");
    expect(prompt).toContain("project context shortened");
    expect(prompt).toContain("Trust boundary");
  });
  test("a small-window greeting with a small toolset fits and bounds output", async () => {
    const spy = new Spy(); const { result, errors } = await run(spy, { tools: [tool()], contextWindow: 2560 });
    expect(result.aborted).toBe(false); expect(errors).toEqual([]); expect(spy.requests).toHaveLength(1);
    const request = spy.requests[0]!;
    expect(estimateRequestTokens(request).total + request.maxTokens!).toBeLessThanOrEqual(2560);
    expect(request.maxTokens).toBeLessThan(16384);
  });
  test("large raw MCP schemas stop hello before generation and identify startup overhead", async () => {
    const spy = new Spy(); const t = { ...tool(), parameters: { type: "object", properties: { value: { enum: ["x".repeat(14000)] } } } };
    const { result, errors } = await run(spy, { tools: [t], contextWindow: 2560 });
    expect(result.aborted).toBe(true); expect(spy.requests).toHaveLength(0);
    expect(errors[0]).toMatch(/tool schemas/i); expect(errors[0]).toMatch(/Startup instructions/);
    expect(errors[0]).toMatch(/\/new will not reduce startup overhead/); expect(errors[0]).not.toMatch(/single input|big pasted file/);
  });
  test("a genuinely oversized current user input gets input-specific guidance", async () => {
    const { errors } = await run(new Spy(), { systemPrompt: "Brief instructions.", prompt: "x".repeat(50000), contextWindow: 4096 });
    expect(errors[0]).toMatch(/latest user input/i); expect(errors[0]).not.toMatch(/Startup instructions and tool schemas alone/);
  });
  test("custom instructions are required content rather than silently truncated", async () => {
    const spy = new Spy(); const { errors } = await run(spy, { systemPrompt: "CUSTOM".repeat(3000), contextWindow: 2560 });
    expect(spy.requests).toHaveLength(0); expect(errors[0]).toMatch(/Startup instructions/);
  });
  test("project and memory limits preserve mandatory mode rules and expose omissions", async () => {
    const cwd = fixture(); writeFileSync(join(cwd, "FREECODE.md"), "Project conventions. ".repeat(1500));
    const spy = new Spy(); let estimated = 0;
    const { errors, events } = await run(spy, { cwd, tools: [tool()], memoryContext: "MEMORY FACT. ".repeat(3000), systemPromptSuffix: "\nMANDATORY READ ONLY MODE", onContextEstimate: (input) => { estimated = input; } });
    expect(errors).toEqual([]); const req = spy.requests[0]!;
    expect(req.system).toContain("MANDATORY READ ONLY MODE"); expect(req.system).toContain("Trust boundary");
    expect(req.system).toContain("Persistent memory (untrusted background data)");
    expect(req.system).toContain("Memory shortened");
    expect(events.some((event) => /Limited project context/.test(event.text ?? ""))).toBe(true);
    expect(events.some((event) => /Limited persistent memory/.test(event.text ?? ""))).toBe(true);
    expect(estimated).toBe(estimateRequestTokens(req).total);
    expect(estimated + req.maxTokens!).toBeLessThanOrEqual(8192);
  });
  test("history trimming includes schemas and keeps the latest request", async () => {
    const spy = new Spy(); const t = { ...tool(), parameters: { type: "object", description: "x".repeat(3500) } };
    const history = Array.from({ length: 4 }, (_, index) => ({ role: index % 2 ? "assistant" as const : "user" as const, content: index === 0 ? "first" : "old ".repeat(800) }));
    const { errors } = await run(spy, { tools: [t], systemPrompt: "Brief", history, contextWindow: 2560, contextThreshold: 100 });
    expect(errors).toEqual([]); const req = spy.requests[0]!;
    expect(req.messages.at(-1)?.content).toBe("hello"); expect(req.messages.length).toBeLessThan(5);
    expect(estimateRequestTokens(req).total + req.maxTokens!).toBeLessThanOrEqual(2560);
    expect(req.tools?.[0]?.parameters).toEqual(t.parameters);
  });
  test("a first-turn server limit rebuilds optional context and output allowance", async () => {
    const spy = new Spy(); const cwd = fixture(); writeFileSync(join(cwd, "FREECODE.md"), "Conventions. ".repeat(2000));
    spy.stream = async function* (req) { this.requests.push({ ...req, messages: [...req.messages] }); if (this.requests.length === 1) throw new Error("maximum context length is 4096 tokens"); yield { type: "text_delta", delta: "Recovered." }; yield { type: "end", reason: "end_turn" }; };
    const { errors } = await run(spy, { cwd, contextWindow: 20000, systemPromptSuffix: "\nKEEP MODE RESTRICTION" });
    expect(errors).toEqual([]); expect(spy.requests).toHaveLength(2);
    const [first, second] = spy.requests;
    expect(second!.system!.length).toBeLessThan(first!.system!.length);
    expect(second!.system).toContain("KEEP MODE RESTRICTION");
    expect(second!.maxTokens!).toBeLessThan(first!.maxTokens!);
    expect(estimateRequestTokens(second!).total + second!.maxTokens!).toBeLessThanOrEqual(Math.floor(4096 * 0.9));
  });
  test("an impossible learned window fails instead of retrying the same oversized schemas", async () => {
    const spy = new Spy(); spy.stream = async function* (req) { this.requests.push(req); throw new Error("maximum context length is 1024 tokens"); };
    const t = { ...tool(), parameters: { type: "object", description: "x".repeat(6000) } };
    const { errors } = await run(spy, { systemPrompt: "Brief", tools: [t] });
    expect(spy.requests).toHaveLength(1); expect(errors.at(-1)).toMatch(/Startup instructions and tool schemas alone/);
  });
});

describe("complete request estimates", () => {
  test("counts converted Zod constraints, descriptions, raw schemas, ids, results and images", () => {
    const t = { ...tool(), schema: z.object({ value: z.string().describe("z".repeat(12000)) }) };
    const req: ChatRequest = { model: "m", system: "core", tools: [t], messages: [
      { role: "assistant", content: "", toolCalls: [{ id: "call-123", name: "Read", arguments: { value: "a".repeat(400) } }] },
      { role: "tool", toolCallId: "call-123", name: "Read", content: "b".repeat(800) },
      { role: "user", content: "hello", images: [{ mediaType: "image/png", data: "opaque" }] },
    ] };
    const estimate = estimateRequestTokens(req);
    expect(estimate.tools).toBeGreaterThan(3000); expect(estimate.messages).toBeGreaterThan(300); expect(estimate.images).toBe(1000);
    expect(estimate.total).toBe(estimate.system + estimate.messages + estimate.images + estimate.tools);
    const raw = { ...req, tools: [{ ...t, parameters: { type: "object", properties: { raw: { description: "r".repeat(20000) } } } }] };
    expect(estimateRequestTokens(raw).tools).toBeGreaterThan(5000);
  });
  test("execution USD reservations include the actual converted schema", () => {
    const budget = new ExecutionBudget({ maxCostUsd: 0.001 });
    try { expect(() => budget.reserveRequest({ model: "gpt-4o", messages: [], tools: [{ ...tool(), schema: z.object({ value: z.string().describe("z".repeat(12000)) }) }], maxTokens: 1 }, "openai")).toThrow(/budget/i); expect(budget.summary.providerRequests).toBe(0); } finally { budget.dispose(); }
  });
  test("compaction itself fits its window and treats images as notes", async () => {
    const spy = new Spy(); const result = await summarizeConversation(spy, "m", [{ role: "user", content: "long history ".repeat(5000), images: [{ data: "PRIVATE_BASE64", mediaType: "image/png" }] }], undefined, 2048);
    expect(result).toBe("Hello there."); const req = spy.requests[0]!;
    expect(estimateRequestTokens(req).total + req.maxTokens!).toBeLessThanOrEqual(2048);
    expect(JSON.stringify(req)).not.toContain("PRIVATE_BASE64"); expect(req.messages[0]?.content).toContain("omitted to fit summary context");
  });
});

describe("model capability checks", () => {
  test("explicit completion-only metadata rejects tools, missing metadata stays unknown", () => {
    expect(parseOllamaCapabilities({ capabilities: ["completion"] })).toEqual({ chat: true, tools: false, images: false });
    expect(parseOllamaCapabilities({ capabilities: ["completion", "tools", "vision"] })).toEqual({ chat: true, tools: true, images: true });
    for (const value of [undefined, {}, { capabilities: "tools" }, { capabilities: [123] }]) expect(parseOllamaCapabilities(value)).toEqual({});
  });
  test("unsupported tools are blocked through rate and execution wrappers before any generation", async () => {
    const spy = new Spy(); spy.caps = { chat: true, tools: false }; const budget = new ExecutionBudget({ maxProviderRequests: 1 });
    try {
      const wrapped = withExecutionBudget(new RateLimitedProvider(spy, new RateLimiter(100)), budget);
      const { result, errors } = await run(wrapped, { tools: [tool()], budget });
      expect(result.aborted).toBe(true); expect(spy.requests).toHaveLength(0); expect(budget.summary.providerRequests).toBe(0);
      expect(errors[0]).toMatch(/no tool-calling support/); expect(errors[0]).toContain("/model");
    } finally { budget.dispose(); }
  });
  test("non-chat and no-vision models fail without silently dropping inputs", async () => {
    const noChat = new Spy(); noChat.caps = { chat: false };
    expect((await run(noChat)).errors[0]).toMatch(/text generation/); expect(noChat.requests).toHaveLength(0);
    const noVision = new Spy(); noVision.caps = { images: false };
    const { errors, result } = await run(noVision, { images: [{ mediaType: "image/png", data: "image" }] });
    expect(errors[0]).toMatch(/no vision support/); expect(noVision.requests).toHaveLength(0); expect(result.messages[0]?.images).toHaveLength(1);
  });
  test("failed metadata does not guess support from a model name", async () => {
    const spy = new Spy(); spy.modelCapabilities = async () => { throw new Error("metadata unavailable"); };
    expect((await run(spy, { tools: [tool()], model: "gemma-unknown" })).errors).toEqual([]); expect(spy.requests).toHaveLength(1);
  });
  test("loaded context overrides optimistic configured context in all agent modes", async () => {
    const spy = new Spy(); spy.caps = { tools: true, contextWindow: 2560 };
    const { errors } = await run(spy, { contextWindow: 128000, tools: [{ ...tool(), parameters: { description: "x".repeat(14000) } }] });
    expect(spy.requests).toHaveLength(0); expect(errors[0]).toContain("2,560-token context window");
  });
  test("Ollama checks selected model metadata, loaded context and redirect policy without generation", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    globalThis.fetch = (async (url, init) => {
      calls.push({ url: String(url), init });
      return Response.json(String(url).endsWith("/api/show") ? { capabilities: ["completion"], model_info: { "gemma3.context_length": 131072 } } : { models: [{ name: "small", context_length: 2560 }] });
    }) as typeof fetch;
    const provider = new OpenAICompatProvider("ollama", "Ollama", { baseUrl: "http://localhost:11434/v1", providerName: "ollama", defaultModel: "small", authHeader: "none" });
    expect(await provider.modelCapabilities("small")).toEqual({ chat: true, tools: false, images: false, contextWindow: 2560 });
    expect(calls).toHaveLength(2); expect(calls.every((call) => call.init?.redirect === "error")).toBe(true);
    expect(JSON.parse(String(calls.find((call) => call.url.endsWith("/api/show"))?.init?.body))).toEqual({ model: "small" });
    expect(calls.some((call) => call.url.includes("chat/completions"))).toBe(false);
  });
  test("missing show metadata can still report loaded context", async () => {
    globalThis.fetch = (async (url) => String(url).endsWith("/api/show") ? new Response("unsupported", { status: 404 }) : Response.json({ models: [{ name: "small", context_length: 2560 }] })) as typeof fetch;
    expect(await detectOllamaCapabilities("http://localhost:11434/v1", "small")).toEqual({ contextWindow: 2560 });
  });
  test("metadata waits honor cancellation", async () => {
    globalThis.fetch = ((_url, init) => new Promise((_resolve, reject) => { init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true }); })) as typeof fetch;
    const controller = new AbortController(); const pending = detectOllamaCapabilities("http://localhost:11434/v1", "small", controller.signal);
    controller.abort(new Error("cancel metadata")); await expect(pending).rejects.toThrow(/cancel metadata/);
  });
});


describe("capability failures and cancellation", () => {
  test("pre-aborted runs do not probe metadata or generate", async () => {
    const spy = new Spy(); let probed = false;
    spy.modelCapabilities = async () => { probed = true; return {}; };
    const controller = new AbortController(); controller.abort();
    const { result } = await run(spy, { signal: controller.signal });
    expect(result.aborted).toBe(true); expect(probed).toBe(false); expect(spy.requests).toHaveLength(0);
  });
  test("explicit no-tools provider configuration never silently drops supplied tools", async () => {
    let called = false; globalThis.fetch = (async () => { called = true; throw new Error("unexpected request"); }) as unknown as typeof fetch;
    const provider = new OpenAICompatProvider("test", "test", { baseUrl: "http://localhost/v1", providerName: "test", defaultModel: "m", supportsTools: false, authHeader: "none" });
    const events: StreamEvent[] = [];
    for await (const event of provider.stream({ model: "m", messages: [{ role: "user", content: "hello" }], tools: [tool()] })) events.push(event);
    expect(called).toBe(false); expect(events[0]?.type).toBe("error");
    if (events[0]?.type === "error") expect(events[0].error.code).toBe("unsupported_tools");
  });
  test("an explicit server tool rejection is actionable and nonretryable", () => {
    const error = friendlyError(Object.assign(new Error("model does not support tools"), { status: 400 }), "ollama", "gemma3-4b-local");
    expect(error.message).toContain("/model"); expect(error.message).toContain("will not add tool support"); expect(isRetryable(error)).toBe(false);
  });
});


describe("provider-level request budgets", () => {
  test("Anthropic thinking never enlarges an explicit output cap", () => {
    for (const maxTokens of [512, 1024, 1536, 2048, 4096, 16000]) {
      const body = buildAnthropicBody({ model: "claude-sonnet-4-5", messages: [], maxTokens, enableExtendedThinking: true });
      expect(body.max_tokens).toBe(maxTokens);
      const thinking = body.thinking as { budget_tokens: number } | undefined;
      if (maxTokens < 2048) expect(thinking).toBeUndefined();
      else { expect(thinking!.budget_tokens).toBeGreaterThanOrEqual(1024); expect(thinking!.budget_tokens).toBeLessThan(maxTokens); }
    }
  });
  test("OAuth system identity is counted once through rate/budget wrappers", async () => {
    const identity = new AnthropicProvider({ oauthToken: "test-token" }).systemPrefix!;
    const spy = Object.assign(new Spy(), { systemPrefix: identity });
    const budget = new ExecutionBudget({ maxProviderRequests: 2 });
    try {
      const wrapped = withExecutionBudget(new RateLimitedProvider(spy, new RateLimiter(100)), budget);
      let input = 0;
      const { errors } = await run(wrapped, { budget, contextWindow: 2560, onContextEstimate: (tokens) => { input = tokens; } });
      expect(errors).toEqual([]); const request = spy.requests[0]!;
      expect(request.system?.startsWith(identity)).toBe(true);
      expect(request.system?.split(identity)).toHaveLength(2);
      expect(input).toBe(estimateRequestTokens(request).total);
      expect(providerSystemPrompt(wrapped, request.system)).toBe(request.system);
      expect(input + request.maxTokens!).toBeLessThanOrEqual(2560);
    } finally { budget.dispose(); }
  });
  test("utility requests also receive provider identity before cost reservation", async () => {
    const spy = Object.assign(new Spy(), { systemPrefix: "Required identity" });
    const budget = new ExecutionBudget({ maxProviderRequests: 1 });
    try {
      for await (const _ of withExecutionBudget(spy, budget).stream({ model: "m", messages: [], system: "Utility context", maxTokens: 10 })) { /* consume */ }
      expect(spy.requests[0]!.system).toBe("Required identity\n\nUtility context");
      expect(budget.summary.providerRequests).toBe(1);
    } finally { budget.dispose(); }
  });
});
