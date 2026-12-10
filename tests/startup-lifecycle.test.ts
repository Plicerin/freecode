import { describe, test, expect } from "bun:test";
import { McpManager, mcpSummary } from "../src/mcp/manager";
import type { McpClient } from "../src/mcp/client";
import { animateStartupSplash, STARTUP_SPLASH_MS } from "../src/tui/startup-splash";

function gate<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  void promise.catch(() => {});
  return { promise, resolve, reject };
}
function fake(name = "slow") {
  const started = gate<void>(); let closes = 0, starts = 0;
  const client = { name, sandboxBoundary: "off", async start() { starts++; await started.promise; },
    async listTools() { return [{ name: "echo", inputSchema: { type: "object", properties: {} } }]; },
    async close() { closes++; started.reject(new Error("closed")); },
  } as unknown as McpClient;
  return { client, started, starts: () => starts, closes: () => closes };
}

describe("background MCP lifecycle", () => {
  test("connecting is visible immediately and is not reported as failure", async () => {
    const f = fake(), manager = new McpManager(undefined, process.cwd(), () => f.client);
    const changes: string[] = []; const unsubscribe = manager.subscribe(() => changes.push(manager.summary() ?? "empty"));
    const pending = manager.startAll({ slow: { command: "fixture" } });
    expect(manager.status[0]?.connecting).toBe(true); expect(manager.tools).toHaveLength(0);
    expect(manager.summary()).toContain("connecting: slow"); expect(manager.summary()).not.toContain("failed");
    f.started.resolve(); await pending;
    expect(manager.status[0]?.ok).toBe(true); expect(manager.status[0]?.connecting).toBeUndefined();
    expect(manager.tools.map(t => t.name)).toEqual(["slow__echo"]); expect(changes.at(-1)).toContain("1/1");
    unsubscribe(); const count = changes.length; await manager.stopAll(); expect(changes.length).toBe(count);
  });
  test("shutdown from an initial status notification cannot start a process afterward", async () => {
    const f = fake(), manager = new McpManager(undefined, process.cwd(), () => f.client);
    let shutdown: Promise<void> | undefined;
    manager.subscribe(() => { if (manager.status.some(s => s.connecting)) shutdown = manager.stopAll(); });
    await manager.startAll({ slow: { command: "fixture" } }); await shutdown;
    expect(f.starts()).toBe(0); expect(manager.tools).toEqual([]);
  });
  test("duplicate connection requests share one server startup", async () => {
    const f = fake(), manager = new McpManager(undefined, process.cwd(), () => f.client);
    const first = manager.startServer("slow", { command: "fixture" });
    const second = manager.startServer("slow", { command: "fixture" });
    expect(first).toBe(second); expect(f.starts()).toBe(1);
    f.started.resolve(); await Promise.all([first, second]); expect(manager.tools).toHaveLength(1); await manager.stopAll();
  });
  test("exit during initialization closes the pending client and cannot publish tools later", async () => {
    const f = fake(), manager = new McpManager(undefined, process.cwd(), () => f.client);
    const pending = manager.startAll({ slow: { command: "fixture" } });
    await manager.stopAll(); await pending;
    expect(f.closes()).toBeGreaterThan(0); expect(manager.tools).toEqual([]); expect(manager.status).toEqual([]);
    f.started.resolve(); await Promise.resolve(); expect(manager.tools).toEqual([]);
    expect((await manager.startServer("late", { command: "fixture" })).error).toContain("stopped");
  });
  test("removing a connecting server prevents late re-registration", async () => {
    const f = fake(), manager = new McpManager(undefined, process.cwd(), () => f.client);
    const pending = manager.startServer("slow", { command: "fixture" });
    expect(await manager.stopServer("slow")).toBe(true); await pending;
    expect(manager.status).toEqual([]); expect(manager.tools).toEqual([]); await manager.stopAll();
  });
  test("one failed server does not prevent another connection from finishing", async () => {
    const slow = fake("slow"), broken = fake("broken");
    const manager = new McpManager(undefined, process.cwd(), opts => opts.name === "slow" ? slow.client : broken.client);
    const pending = manager.startAll({ slow: { command: "fixture" }, broken: { command: "fixture" }, disabled: { command: "fixture", disabled: true } });
    broken.started.reject(new Error("fixture failure")); slow.started.resolve(); await pending;
    expect(manager.status).toHaveLength(2); expect(manager.summary()).toContain("failed: broken"); expect(manager.summary()).toContain("1/2");
    expect(manager.tools.map(t => t.name)).toEqual(["slow__echo"]); await manager.stopAll();
  });
  test("slow tools/list is also cancellable before tools become visible", async () => {
    const list = gate<[]>(); const f = fake(); f.started.resolve();
    f.client.listTools = () => list.promise;
    f.client.close = async () => { list.reject(new Error("closed while listing")); };
    const manager = new McpManager(undefined, process.cwd(), () => f.client);
    const pending = manager.startAll({ slow: { command: "fixture" } });
    await Promise.resolve(); await manager.stopAll(); await pending; expect(manager.tools).toEqual([]);
  });
  test("summary distinguishes pending, failed and ready states", () => {
    const text = mcpSummary([{ name: "a", ok: true, toolCount: 2 }, { name: "b", ok: false, connecting: true, toolCount: 0 }, { name: "c", ok: false, toolCount: 0, error: "offline" }]);
    expect(text).toContain("1/3"); expect(text).toContain("2 tool(s)"); expect(text).toContain("connecting: b"); expect(text).toContain("failed: c (offline)");
    expect(mcpSummary([])).toBeNull();
  });
});

describe("startup splash lifecycle", () => {
  test("reduced motion settles synchronously without scheduling animation", () => {
    let frames = 0, settled = 0; const cancel = animateStartupSplash(true, () => frames++, () => settled++);
    expect(settled).toBe(1); expect(frames).toBe(0); cancel();
  });
  test("the shortened animation settles and stops producing frames", async () => {
    let frames = 0, settled = 0; expect(STARTUP_SPLASH_MS).toBeLessThan(1000);
    const cancel = animateStartupSplash(false, () => frames++, () => settled++);
    try { await new Promise(r => setTimeout(r, STARTUP_SPLASH_MS + 30)); expect(settled).toBe(1);
      const count = frames; await new Promise(r => setTimeout(r, 200)); expect(frames).toBe(count);
    } finally { cancel(); }
  });
  test("cancelling on early interaction prevents later frame/settle callbacks", async () => {
    let frames = 0, settled = 0; const cancel = animateStartupSplash(false, () => frames++, () => settled++);
    cancel(); await new Promise(r => setTimeout(r, STARTUP_SPLASH_MS + 30)); expect(frames).toBe(0); expect(settled).toBe(0);
  });
});
