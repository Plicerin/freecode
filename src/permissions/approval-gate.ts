import { abortable } from "../utils/abort";

/** Serialize decisions, so waiting calls recheck grants made by the prior call. */
export class ApprovalGate {
  private tail: Promise<void> = Promise.resolve();
  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    let release!: () => void;
    const done = new Promise<void>((resolve) => { release = resolve; });
    const previous = this.tail;
    this.tail = previous.then(() => done);
    try {
      await abortable(previous, signal);
      signal?.throwIfAborted();
      return await work();
    } finally { release(); }
  }
}
