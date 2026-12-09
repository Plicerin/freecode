import type { Provider } from "./types";

/** Provider-required identity text participates in context/cost estimates too.
 * Idempotent because budgeting and the wire adapter both prepare the system. */
export function providerSystemPrompt(provider: Pick<Provider, "systemPrefix">, system?: string): string | undefined {
  const prefix = provider.systemPrefix;
  if (!prefix || system?.startsWith(prefix)) return system;
  return `${prefix}\n\n${system ?? ""}`.trimEnd();
}
