// Credential trust comes from user configuration, never from a project profile.
const DEFAULT_ENDPOINTS: Record<string, string> = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com",
  gemini: "https://generativelanguage.googleapis.com",
  "github-models": "https://models.inference.ai.azure.com",
  openrouter: "https://openrouter.ai",
  nim: "https://integrate.api.nvidia.com",
  deepseek: "https://api.deepseek.com",
  lmstudio: "http://127.0.0.1:1234",
  ollama: "http://127.0.0.1:11434",
  "llama-server": "http://127.0.0.1:8080",
};

export class EndpointTrustError extends Error {}

export function endpointOrigin(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new EndpointTrustError("Invalid provider endpoint URL."); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.hash || url.search) {
    throw new EndpointTrustError("Provider endpoints must be HTTP(S) URLs without embedded credentials, query strings, or fragments.");
  }
  return url.origin;
}

export function assertProviderEndpointTrusted(
  provider: string, baseUrl: string | undefined, hasCredentials: boolean,
  trustedOrigins: Record<string, string[]> = {},
): void {
  if (provider === "mock" || provider === "bedrock" || provider === "vertex") return;
  const target = baseUrl ?? DEFAULT_ENDPOINTS[provider];
  if (!target) throw new EndpointTrustError(`No endpoint configured for ${provider}.`);
  const origin = endpointOrigin(target);
  const url = new URL(origin);
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (hasCredentials && url.protocol !== "https:" && !loopback) {
    throw new EndpointTrustError(`Refusing to send ${provider} credentials over unencrypted HTTP. Use HTTPS for non-loopback endpoints.`);
  }
  const approved = [DEFAULT_ENDPOINTS[provider], ...(trustedOrigins[provider] ?? [])]
    .filter((item): item is string => !!item).map(endpointOrigin);
  if (!approved.includes(origin)) {
    throw new EndpointTrustError(`Untrusted ${provider}${hasCredentials ? " credential" : ""} endpoint: ${origin}. Approve this origin in user settings.trustedProviderOrigins.${provider}, or choose it explicitly with --base-url. Project profiles cannot grant endpoint trust.`);
  }
}
