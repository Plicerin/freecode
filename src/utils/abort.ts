/** Combine an optional caller cancellation signal with a local deadline.
 * Call `clear` when the operation settles to release the timer/listener. */
export function createDeadline(
  parent: AbortSignal | undefined,
  ms: number,
): { signal: AbortSignal; clear(): void; timedOut(): boolean } {
  const controller = new AbortController();
  let expired = false;
  const onAbort = (): void => controller.abort(parent?.reason);
  if (parent?.aborted) onAbort();
  else parent?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => {
    expired = true;
    controller.abort(new Error(`Timed out after ${ms}ms`));
  }, ms);
  (timer as { unref?: () => void }).unref?.();
  return {
    signal: controller.signal,
    clear() {
      clearTimeout(timer);
      parent?.removeEventListener("abort", onAbort);
    },
    timedOut: () => expired,
  };
}

export function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) { void promise.catch(() => {}); return Promise.reject(signal.reason ?? new Error("Aborted")); }
  return new Promise<T>((resolve, reject) => {
    const abort = () => { cleanup(); reject(signal.reason ?? new Error("Aborted")); };
    const cleanup = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort, { once: true });
    promise.then((value) => { cleanup(); resolve(value); }, (error) => { cleanup(); reject(error); });
  });
}

export function combineSignals(...parents: Array<AbortSignal | undefined>): { signal: AbortSignal; clear(): void } {
  const controller = new AbortController();
  const listeners: Array<() => void> = [];
  for (const parent of parents) {
    if (!parent) continue;
    const abort = () => { if (!controller.signal.aborted) controller.abort(parent.reason); };
    if (parent.aborted) abort();
    else { parent.addEventListener("abort", abort, { once: true }); listeners.push(() => parent.removeEventListener("abort", abort)); }
  }
  return { signal: controller.signal, clear: () => listeners.forEach((remove) => remove()) };
}
