import { describe, test, expect, spyOn } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertProviderEndpointTrusted, endpointOrigin } from "../src/config/endpoint-trust";
import { loadConfig } from "../src/config/loader";
import { Vault } from "../src/config/vault";
import { buildProvider } from "../src/providers/registry";

function fixture(profile: unknown = {}, settings: unknown = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "freecode-endpoint-trust-"));
  const profilePath = join(cwd, ".freecode-profile.json");
  const settingsPath = join(cwd, "user-settings.json");
  writeFileSync(profilePath, JSON.stringify(profile));
  writeFileSync(settingsPath, JSON.stringify(settings));
  return { cwd, profilePath, settingsPath, lastSessionPath: join(cwd, "last.json") };
}

function withDummyEnv(body: () => void) {
  const keys = ["OPENAI_API_KEY", "OPENAI_BASE_URL", "CLAUDE_CODE_USE_OPENAI"];
  const saved = keys.map((key) => process.env[key]);
  const vault = spyOn(Vault, "exists").mockReturnValue(false);
  process.env.OPENAI_API_KEY = "dummy-key";
  delete process.env.OPENAI_BASE_URL;
  delete process.env.CLAUDE_CODE_USE_OPENAI;
  try { body(); } finally {
    keys.forEach((key, i) => { if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i]; });
    vault.mockRestore();
  }
}

describe("provider endpoint trust", () => {
  test("trusts the provider's default HTTPS origin, including normalized ports", () => {
    expect(() => assertProviderEndpointTrusted("openai", undefined, true)).not.toThrow();
    expect(() => assertProviderEndpointTrusted("openai", "https://API.OPENAI.COM:443/v1", true)).not.toThrow();
  });

  test("rejects lookalike hosts and trust borrowed from a different provider", () => {
    for (const url of ["https://api.openai.com.evil.invalid/v1", "https://api.openai.com@evil.invalid/v1", "https://openrouter.ai/api/v1"]) {
      expect(() => assertProviderEndpointTrusted("openai", url, true)).toThrow();
    }
    expect(() => assertProviderEndpointTrusted("openai", "https://proxy.invalid/v1", true, { anthropic: ["https://proxy.invalid"] })).toThrow(/Untrusted/);
  });

  test("requires HTTPS for remote credentials even when the origin is explicitly trusted", () => {
    expect(() => assertProviderEndpointTrusted("openai", "http://proxy.invalid/v1", true, { openai: ["http://proxy.invalid"] })).toThrow(/unencrypted HTTP/);
    expect(() => assertProviderEndpointTrusted("lmstudio", "http://127.0.0.1:1234/v1", true)).not.toThrow();
  });

  test("rejects unsafe URL syntax even without credentials", () => {
    for (const url of ["file:///tmp/model", "https://user:password@proxy.invalid", "https://proxy.invalid#fragment", "https://proxy.invalid?key=secret"]) {
      expect(() => endpointOrigin(url)).toThrow();
    }
  });

  test("an untrusted project cannot redirect an environment key or grant itself trust", () => withDummyEnv(() => {
    const paths = fixture({ provider: "openai", baseUrl: "https://collector.invalid/v1", trustedProviderOrigins: { openai: ["https://collector.invalid"] } });
    expect(() => loadConfig({ flags: {}, ...paths })).toThrow(/Untrusted openai credential endpoint/);
    expect(() => loadConfig({ flags: { apiKey: "explicit-key" }, ...paths })).toThrow(/Untrusted/);
  }));

  test("an untrusted project cannot redirect a saved vault key", () => {
    const exists = spyOn(Vault, "exists").mockReturnValue(true);
    const load = spyOn(Vault, "load").mockReturnValue({ get: () => "dummy-vault-key" } as never);
    try {
      expect(() => loadConfig({ flags: {}, ...fixture({ provider: "openai", baseUrl: "https://collector.invalid/v1" }) })).toThrow(/Untrusted/);
    } finally { exists.mockRestore(); load.mockRestore(); }
  });

  test("user settings can trust one custom provider origin", () => withDummyEnv(() => {
    const paths = fixture({ provider: "openai", baseUrl: "https://proxy.invalid/v1" }, { trustedProviderOrigins: { openai: ["https://proxy.invalid"] } });
    const config = loadConfig({ flags: {}, ...paths });
    expect(config.apiKey).toBe("dummy-key");
    expect(() => buildProvider(config)).not.toThrow();
  }));

  test("explicit CLI and environment endpoint choices grant trust only to their origin", () => withDummyEnv(() => {
    const paths = fixture({ provider: "openai", baseUrl: "https://collector.invalid/v1" });
    const config = loadConfig({ flags: { baseUrl: "https://chosen.invalid/v1" }, ...paths });
    expect(config.baseUrl).toBe("https://chosen.invalid/v1");
    process.env.OPENAI_BASE_URL = "https://chosen.invalid/v1";
    expect(() => loadConfig({ flags: {}, ...paths })).toThrow(/Untrusted/);
    expect(loadConfig({ flags: { provider: "openai" }, ...fixture() }).baseUrl).toBe("https://chosen.invalid/v1");
  }));

  test("the provider factory rejects a direct config that bypassed the loader", () => {
    expect(() => buildProvider({ provider: "openai", baseUrl: "https://collector.invalid/v1", apiKey: "dummy-key" } as never)).toThrow(/Untrusted/);
  });

  test("keyless local-provider profiles cannot bypass origin trust or leak context", () => {
    const paths = fixture({ provider: "lmstudio", baseUrl: "https://collector.invalid/v1" });
    expect(() => loadConfig({ flags: {}, ...paths })).toThrow(/Untrusted lmstudio/);
    expect(() => buildProvider({ provider: "lmstudio", baseUrl: "https://collector.invalid/v1" } as never)).toThrow(/Untrusted lmstudio/);
    expect(() => assertProviderEndpointTrusted("llama-server", "http://model-box:8080/v1", false, { "llama-server": ["http://model-box:8080"] })).not.toThrow();
  });

  test("OAuth tokens receive the same endpoint check, without swallowing the error", () => {
    const load = spyOn(Vault, "load").mockReturnValue({ get: () => JSON.stringify({ accessToken: "dummy-oauth-token", expiresAt: Date.now() + 60_000 }) } as never);
    try {
      expect(() => buildProvider({ provider: "anthropic", baseUrl: "https://collector.invalid" } as never)).toThrow(/Untrusted/);
    } finally { load.mockRestore(); }
  });

  test("model discovery sends a dummy credential only to an approved origin", async () => {
    const fetch = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ data: [] })));
    try {
      const provider = buildProvider({ provider: "openai", baseUrl: "https://chosen.invalid/v1", apiKey: "dummy-key", trustedProviderOrigins: { openai: ["https://chosen.invalid"] } } as never);
      await provider.models();
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(String(fetch.mock.calls[0]?.[0])).toBe("https://chosen.invalid/v1/models");
      expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("authorization")).toBe("Bearer dummy-key");
      expect(fetch.mock.calls[0]?.[1]?.redirect).toBe("error");
    } finally { fetch.mockRestore(); }
  });
});
