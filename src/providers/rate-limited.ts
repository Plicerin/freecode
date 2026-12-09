// A Provider decorator that throttles chat requests through a shared RateLimiter
// (MRM). Only stream() — the billable, rate-limited path — is gated; models() and
// countTokens() pass straight through.
import type { Provider, ChatRequest, StreamEvent } from "./types";
import type { RateLimiter } from "../agent/rate-limit";
import { debug } from "../utils/debug";
import { abortable } from "../utils/abort";

export class RateLimitedProvider implements Provider {
  readonly name: string;
  readonly id: string;

  constructor(private readonly inner: Provider, private readonly limiter: RateLimiter) {
    this.name = inner.name;
    this.id = inner.id;
  }

  get systemPrefix() { return this.inner.systemPrefix; }

  models(): Promise<string[]> | string[] {
    return this.inner.models();
  }

  modelCapabilities(model: string, signal?: AbortSignal) {
    return this.inner.modelCapabilities?.(model, signal) ?? Promise.resolve({});
  }

  countTokens(req: ChatRequest): Promise<number> {
    return this.inner.countTokens ? this.inner.countTokens(req) : Promise.resolve(0);
  }

  async *stream(req: ChatRequest): AsyncIterable<StreamEvent> {
    await abortable(this.limiter.acquire(), req.signal);
    if (req.signal?.aborted) throw req.signal.reason ?? new Error("Aborted");
    debug.log("rate-limited stream", { provider: this.id });
    yield* this.inner.stream(req);
  }
}
