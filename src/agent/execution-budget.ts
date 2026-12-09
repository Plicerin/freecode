import type { ChatRequest, Provider, StreamEvent, TokenUsage } from "../providers/types";
import { priceFor, estimateCost } from "./pricing";
import { estimateRequestTokens } from "./token-estimate";
import { providerSystemPrompt } from "../providers/system-prefix";
import { abortable, combineSignals } from "../utils/abort";

export interface ExecutionBudgetLimits {
  maxCostUsd?: number;
  maxDurationMs?: number;
  maxToolCalls?: number;
  maxProviderRequests?: number;
}

export class BudgetExceededError extends Error {
  readonly code = "execution_budget_exceeded";
}

/** One mutable account per task, shared by every descendant. Reservations are
 * synchronous so parallel requests cannot each spend the same remaining budget. */
export class ExecutionBudget {
  private readonly controller = new AbortController();
  private readonly started = Date.now();
  private timer?: ReturnType<typeof setTimeout>;
  private spent = 0;
  private reserved = 0;
  private tools = 0;
  private requests = 0;
  readonly limits: Readonly<ExecutionBudgetLimits>;

  constructor(limits: ExecutionBudgetLimits = {}) {
    for (const [name, value] of Object.entries(limits)) {
      if (value !== undefined && (!Number.isFinite(value) || value < 0 || name !== "maxCostUsd" && !Number.isInteger(value))) throw new Error(`Invalid execution budget ${name}`);
    }
    this.limits = Object.freeze({ ...limits });
    if (limits.maxDurationMs) {
      const armDeadline = (): void => {
        const remaining = limits.maxDurationMs! - (Date.now() - this.started);
        if (remaining <= 0) this.stop("wall-clock duration");
        else this.timer = setTimeout(armDeadline, Math.min(remaining, 2147483647));
      };
      armDeadline();
      // Keep the task deadline alive even when a silent provider leaves no
      // referenced I/O handles. Owners dispose it when the task finishes.
    }
  }

  get signal(): AbortSignal { return this.controller.signal; }
  get summary() { return { costUsd: this.spent, reservedUsd: this.reserved, toolCalls: this.tools, providerRequests: this.requests, elapsedMs: Date.now() - this.started }; }
  stop(limit: string): void {
    if (!this.signal.aborted) this.controller.abort(new BudgetExceededError(`Execution budget exhausted: ${limit}.`));
  }
  check(): void {
    if (this.limits.maxDurationMs && Date.now() - this.started >= this.limits.maxDurationMs) this.stop("wall-clock duration");
    if (this.signal.aborted) throw this.signal.reason;
  }
  takeTool(): void {
    this.check();
    if (this.limits.maxToolCalls && this.tools >= this.limits.maxToolCalls) { this.stop("tool calls"); this.check(); }
    this.tools++;
  }
  reserveRequest(request: ChatRequest, provider: string): { request: ChatRequest; observe(outputCharacters: number, usage?: TokenUsage): void; settle(usage: TokenUsage | undefined, outputCharacters: number): void } {
    this.check();
    if (this.limits.maxProviderRequests && this.requests >= this.limits.maxProviderRequests) { this.stop("provider requests"); this.check(); }
    const price = priceFor(request.model, provider);
    const inputTokens = estimateRequestTokens(request).total;
    const inputCost = inputTokens * price.input / 1e6;
    const requestedMaxTokens = request.maxTokens ?? 16384;
    let maxTokens = requestedMaxTokens;
    if (this.limits.maxCostUsd) {
      const remaining = this.limits.maxCostUsd - this.spent - this.reserved;
      if (remaining <= inputCost) { this.stop("estimated USD cost"); this.check(); }
      if (price.output > 0) maxTokens = Math.min(maxTokens, Math.floor((remaining - inputCost) * 1e6 / price.output));
      if (maxTokens < 1) { this.stop("estimated USD cost"); this.check(); }
    }
    const reservation = inputCost + maxTokens * price.output / 1e6;
    this.requests++;
    this.reserved += reservation;
    let settled = false;
    return {
      request: { ...request, maxTokens, ...(maxTokens < requestedMaxTokens && maxTokens < 16000 ? { enableExtendedThinking: false } : {}) },
      observe: (outputCharacters, usage) => {
        if (!this.limits.maxCostUsd) return;
        const estimated = inputCost + Math.ceil(outputCharacters / 3) * price.output / 1e6;
        const current = Math.max(estimated, usage ? estimateCost(usage, price) : 0);
        if (this.spent + this.reserved - reservation + current > this.limits.maxCostUsd) { this.stop("estimated USD cost"); this.check(); }
      },
      settle: (usage, outputCharacters) => {
        if (settled) return;
        settled = true;
        this.reserved = Math.max(0, this.reserved - reservation);
        const hasInput = !!usage && usage.input + usage.cacheRead + usage.cacheWrite > 0;
        // Canceled streams may report input usage but never final output usage.
        // Retain an output estimate rather than treating that output as free.
        const accounted = { input: hasInput ? usage!.input : inputTokens, output: usage?.output || Math.ceil(outputCharacters / 3), cacheRead: usage?.cacheRead ?? 0, cacheWrite: usage?.cacheWrite ?? 0, thinking: usage?.thinking ?? 0 };
        this.spent += estimateCost(accounted, price);
        if (this.limits.maxCostUsd && this.spent > this.limits.maxCostUsd) this.stop("estimated USD cost");
      },
    };
  }
  dispose(): void { if (this.timer) clearTimeout(this.timer); }
}

class BudgetedProvider implements Provider {
  readonly name: string;
  readonly id: string;
  constructor(private readonly inner: Provider, readonly budget: ExecutionBudget) { this.name = inner.name; this.id = inner.id; }
  get systemPrefix() { return this.inner.systemPrefix; }
  models() { return this.inner.models(); }
  modelCatalog() { return this.inner.modelCatalog ? this.inner.modelCatalog() : Promise.resolve([]); }
  modelCapabilities(model: string, signal?: AbortSignal) { return this.inner.modelCapabilities?.(model, signal) ?? Promise.resolve({}); }
  countTokens(request: ChatRequest) { return this.inner.countTokens ? this.inner.countTokens(request) : Promise.resolve(0); }
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    const combined = combineSignals(request.signal, this.budget.signal);
    let reservation: ReturnType<ExecutionBudget["reserveRequest"]> | undefined;
    let usage: TokenUsage | undefined;
    let output = 0;
    let iterator: AsyncIterator<StreamEvent> | undefined;
    try {
      combined.signal.throwIfAborted();
      reservation = this.budget.reserveRequest({ ...request, system: providerSystemPrompt(this, request.system), signal: combined.signal }, this.id);
      iterator = this.inner.stream(reservation.request)[Symbol.asyncIterator]();
      for (;;) {
        this.budget.check();
        combined.signal.throwIfAborted();
        const next = await abortable(iterator.next(), combined.signal);
        if (next.done) break;
        const event = next.value;
        if (event.type === "usage") {
          usage ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0 };
          for (const key of ["input", "output", "cacheRead", "cacheWrite", "thinking"] as const) usage[key] += Math.max(0, event.usage[key] || 0);
        }
        if (event.type === "text_delta" || event.type === "thinking_delta") output += event.delta.length;
        if (event.type === "tool_call") output += JSON.stringify(event.call).length;
        reservation.observe(output, usage);
        yield event;
      }
    } finally {
      reservation?.settle(usage, output);
      combined.clear();
      try { if (iterator?.return) void Promise.resolve(iterator.return()).catch(() => {}); } catch { /* cleanup cannot mask cancellation */ }
    }
  }
}

export function withExecutionBudget(provider: Provider, budget: ExecutionBudget): Provider {
  return provider instanceof BudgetedProvider && provider.budget === budget ? provider : new BudgetedProvider(provider, budget);
}
