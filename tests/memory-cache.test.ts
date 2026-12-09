import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { memoryCacheScope, readMemoryCache, writeMemoryCache, type MemoryCacheIdentity } from "../src/memory/cache";
import { createMemoryStore, type MemoryConfig } from "../src/memory/store";

const dirs: string[] = [];
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const dir of dirs.splice(0)) {
    if (dirname(resolve(dir)) !== resolve(tmpdir()) || !basename(dir).startsWith("freecode-memory-isolation-")) throw new Error("Unexpected cleanup target");
    rmSync(dir, { recursive: true, force: true });
  }
});
const identity: MemoryCacheIdentity = { baseUrl: "http://memory.test:8100", workspace: "freecode", peer: "user", projectKey: "remote:github.com/o/project" };
const scope = (overrides: Partial<MemoryCacheIdentity> = {}) => memoryCacheScope({ ...identity, ...overrides });
function file() { const dir = mkdtempSync(join(tmpdir(), "freecode-memory-isolation-")); dirs.push(dir); return join(dir, "memory-cache.json"); }
function cache(path: string) { return { read: (key: string) => readMemoryCache(key, path), write: (key: string, block: string) => writeMemoryCache(key, block, path) }; }
function store(path: string, overrides: Partial<MemoryConfig> = {}) { return createMemoryStore({ ...identity, enabled: true, sessionId: "session-1", ...overrides }, cache(path)); }
function remote(fact?: string) { globalThis.fetch = (async () => fact === undefined ? new Response("offline", { status: 503 }) : Response.json({ representation: fact })) as unknown as typeof fetch; }

describe("versioned memory cache", () => {
  test("round-trips a good recall for an exact identity", () => {
    const p = file(); expect(readMemoryCache(scope(), p)).toBeNull(); writeMemoryCache(scope(), "remember this", p); expect(readMemoryCache(scope(), p)).toBe("remember this");
  });
  test("isolates workspaces and projects", () => {
    const p = file(); writeMemoryCache(scope(), "A", p); writeMemoryCache(scope({ workspace: "other" }), "B", p);
    expect(readMemoryCache(scope(), p)).toBe("A"); expect(readMemoryCache(scope({ workspace: "other" }), p)).toBe("B");
    expect(readMemoryCache(scope({ projectKey: "remote:github.com/o/other" }), p)).toBeNull();
    expect(readMemoryCache(scope({ projectKey: undefined }), p)).toBeNull();
  });
  test("an empty recall never overwrites a good block", () => {
    const p = file(); writeMemoryCache(scope(), "good", p); writeMemoryCache(scope(), "   ", p); expect(readMemoryCache(scope(), p)).toBe("good");
  });
  test("unknown identities have no cached block", () => {
    const p = file(); writeMemoryCache(scope(), "A", p); expect(readMemoryCache(scope({ peer: "other" }), p)).toBeNull();
  });
  test("legacy workspace/project keys are ignored even when their text matches", () => {
    const p = file(); writeFileSync(p, JSON.stringify({ byWorkspace: { freecode: { block: "OLD WORKSPACE" } }, byScope: { "freecode::remote:github.com/o/project": { block: "OLD PROJECT" }, [scope()]: { block: "UNVERSIONED" } } }));
    expect(readMemoryCache(scope(), p)).toBeNull(); expect(readMemoryCache("freecode::remote:github.com/o/project", p)).toBeNull();
  });
  test("a new successful write drops legacy data and preserves other v2 identities", () => {
    const p = file(); writeFileSync(p, JSON.stringify({ version: 2, byWorkspace: { old: "UNSAFE" }, byScope: { old: "UNSAFE" }, byIdentity: { [scope({ peer: "other" })]: { block: "SAFE OTHER", ts: "now" }, old: { block: "UNSAFE" } } }));
    writeMemoryCache(scope(), "NEW", p); const raw = readFileSync(p, "utf8");
    expect(raw).not.toContain("byWorkspace"); expect(raw).not.toContain("byScope"); expect(raw).not.toContain("UNSAFE");
    expect(readMemoryCache(scope({ peer: "other" }), p)).toBe("SAFE OTHER"); expect(readMemoryCache(scope(), p)).toBe("NEW");
  });
  test("backend host, protocol and base path are separate identities", () => {
    const original = scope();
    for (const baseUrl of ["http://other.test:8100", "https://memory.test:8100", "http://memory.test:8100/proxy", "http://memory.test:8200"]) expect(scope({ baseUrl })).not.toBe(original);
  });
  test("normalizes equivalent endpoints without conflating case-sensitive paths", () => {
    expect(scope({ baseUrl: "https://MEMORY.test:443/proxy///" })).toBe(scope({ baseUrl: "https://memory.test/proxy" }));
    expect(scope({ baseUrl: "https://memory.test/Proxy" })).not.toBe(scope({ baseUrl: "https://memory.test/proxy" }));
  });
  test("peer and credential rotations invalidate fallback without putting secrets in keys", () => {
    const p = file(); const key = scope({ apiKey: "diagnostic-credential-one" }); writeMemoryCache(key, "A", p);
    expect(readMemoryCache(scope({ apiKey: "diagnostic-credential-two" }), p)).toBeNull(); expect(readMemoryCache(scope({ peer: "other", apiKey: "diagnostic-credential-one" }), p)).toBeNull();
    const raw = readFileSync(p, "utf8"); expect(raw).not.toContain("diagnostic-credential"); expect(raw).not.toContain("memory.test"); expect(key).toMatch(/^v2:[a-f0-9]{64}$/);
  });
  test("structured fields avoid delimiter collisions", () => {
    expect(scope({ workspace: "a::b", peer: "c" })).not.toBe(scope({ workspace: "a", peer: "b::c" }));
  });
  test("malformed envelopes and non-string blocks fail closed", () => {
    const p = file(); writeFileSync(p, "bad JSON"); expect(readMemoryCache(scope(), p)).toBeNull();
    writeFileSync(p, JSON.stringify({ version: 2, byIdentity: { [scope()]: { block: 123 } } })); expect(readMemoryCache(scope(), p)).toBeNull();
  });
});

describe("MemoryStore cache integration", () => {
  test("a fresh session of the same identity can fall back to disk", async () => {
    const p = file(); remote("ORIGINAL FACT"); await store(p).recall(); remote();
    const restarted = store(p, { sessionId: "session-2" }); expect(await restarted.recall()).toContain("ORIGINAL FACT"); expect((await restarted.status()).cached).toBe(true);
  });
  test("switching endpoint cannot reuse previous backend memory", async () => {
    const p = file(); remote("ORIGINAL FACT"); await store(p).recall(); remote(); expect(await store(p, { baseUrl: "http://other.test:8100" }).recall()).toBe("");
  });
  test("switching peer cannot reuse another peer's cached block", async () => {
    const p = file(); remote("ORIGINAL FACT"); await store(p).recall(); remote(); expect(await store(p, { peer: "other" }).recall()).toBe("");
  });
  test("switching credential, workspace or project cannot reuse cached data", async () => {
    const p = file(); remote("ORIGINAL FACT"); await store(p).recall(); remote();
    for (const overrides of [{ apiKey: "new-credential" }, { workspace: "other" }, { projectKey: "other-project" }]) expect(await store(p, overrides).recall()).toBe("");
  });
});
