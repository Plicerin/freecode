import { describe, test, expect, spyOn } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApprovalRequest, createPermissionEngine, approvalGrantKey } from "../src/permissions/modes";
import { resolveAccessPolicy, fileScopeViolation, toolScopeViolation } from "../src/permissions/scope";
import { FileReadTool } from "../src/tools/file-read";
import { FileWriteTool } from "../src/tools/file-write";
import { FileEditTool } from "../src/tools/file-edit";
import { GlobTool } from "../src/tools/glob";
import { createGrepTool } from "../src/tools/grep";
import { createWebFetchTool } from "../src/tools/web-fetch";
import { createWebSearchTool } from "../src/tools/web-search";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "freecode-scope-"));
  const cwd = join(root, "project");
  const outside = join(root, "outside");
  mkdirSync(cwd); mkdirSync(outside);
  writeFileSync(join(cwd, "safe.txt"), "VISIBLE\n");
  writeFileSync(join(outside, "private.txt"), "PRIVATE\n");
  const policy = resolveAccessPolicy(cwd);
  return { root, cwd, outside, policy, context: { cwd, accessPolicy: policy } };
}

describe("scoped permission decisions", () => {
  test("auto mode honors confirm/danger metadata and unknown tools fail closed", async () => {
    const { cwd } = fixture();
    const engine = createPermissionEngine("auto", { cwd });
    for (const [tool, args, reason] of [["WebFetch", { url: "https://example.com" }, "confirm"], ["WebSearch", { query: "x" }, "confirm"], ["FileRead", { path: "safe.txt" }, "danger"], ["new_external_tool", {}, "safe"]] as const) {
      let prompted = false;
      expect(await engine.decide(createApprovalRequest(tool, args, reason, cwd), () => { prompted = true; return "deny"; })).toBe("deny");
      expect(prompted).toBe(true);
    }
    expect(await engine.decide(createApprovalRequest("FileRead", { path: "safe.txt" }, "safe", cwd), () => "deny")).toBe("allow");
  });

  test("path traversal is denied before prompting or applying a grant", async () => {
    const { cwd } = fixture();
    const engine = createPermissionEngine("auto", { cwd });
    let prompted = false;
    const req = createApprovalRequest("FileRead", { path: "../outside/private.txt" }, "safe", cwd);
    expect(await engine.decide(req, () => { prompted = true; return "allow-always"; })).toBe("deny");
    expect(prompted).toBe(false);
    expect(engine.checkScope(req)).toMatch(/readRoots/);
  });

  test("additional read roots do not grant write access", async () => {
    const { cwd, outside } = fixture();
    const engine = createPermissionEngine("auto", { cwd, scopes: { readRoots: [cwd, outside] } });
    expect(await engine.decide(createApprovalRequest("FileRead", { path: join(outside, "private.txt") }, "safe", cwd), () => "deny")).toBe("allow");
    expect(await engine.decide(createApprovalRequest("FileWrite", { path: join(outside, "new.txt"), content: "x" }, "confirm", cwd), () => "allow")).toBe("deny");
  });

  test("FileEdit requires read access as well as write access", async () => {
    const { cwd, outside } = fixture();
    const engine = createPermissionEngine("manual", { cwd, scopes: { writeRoots: [cwd, outside] } });
    const request = createApprovalRequest("FileEdit", { path: join(outside, "private.txt"), oldText: "PRIVATE", newText: "changed" }, "confirm", cwd);
    expect(await engine.decide(request, () => "allow")).toBe("deny");
    expect(engine.checkScope(request)).toMatch(/readRoots/);
    expect((await FileEditTool.run({ path: join(outside, "private.txt"), oldText: "PRIVATE", newText: "changed" }, { cwd, accessPolicy: engine.accessPolicy })).ok).toBe(false);
  });

  test("symlinks and junctions cannot escape the configured roots, including new descendants", () => {
    const { cwd, outside, policy } = fixture();
    const link = join(cwd, "linked");
    symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
    expect(fileScopeViolation(join(link, "private.txt"), false, policy)).toMatch(/readRoots/);
    expect(fileScopeViolation(join(link, "nested", "new.txt"), true, policy)).toMatch(/writeRoots/);
  });

  test("retargeting a configured root alias cannot expand its trusted scope", () => {
    const { root, cwd, outside } = fixture();
    const alias = join(root, "project-alias");
    symlinkSync(cwd, alias, process.platform === "win32" ? "junction" : "dir");
    const policy = resolveAccessPolicy(alias);
    unlinkSync(alias);
    symlinkSync(outside, alias, process.platform === "win32" ? "junction" : "dir");
    expect(fileScopeViolation(join(alias, "private.txt"), false, policy)).toMatch(/readRoots/);
  });

  test("credential files and configuration writes remain blocked inside allowed roots", async () => {
    const { cwd } = fixture();
    const engine = createPermissionEngine("manual", { cwd });
    for (const path of [".env", ".ENV.local", "private.pem", ".ssh/id_rsa", ".git/config", ".freecode/settings.json"]) {
      const req = createApprovalRequest("FileWrite", { path, content: "dummy" }, "confirm", cwd);
      expect(await engine.decide(req, () => "allow-always")).toBe("deny");
      expect(engine.checkScope(req)).toMatch(/Sensitive/);
    }
  });

  test("an exact command grant cannot authorize another command or cwd", async () => {
    const { cwd, outside } = fixture();
    const engine = createPermissionEngine("manual", { cwd });
    const first = createApprovalRequest("Bash", { command: "echo safe" }, "danger", cwd);
    expect(await engine.decide(first, () => "allow-always")).toBe("allow");
    expect(await engine.decide(first, () => "deny")).toBe("allow");
    expect(await engine.decide(createApprovalRequest("Bash", { command: "echo different" }, "danger", cwd), () => "deny")).toBe("deny");
    expect(await engine.decide(createApprovalRequest("Bash", { command: "echo safe" }, "danger", outside), () => "deny")).toBe("deny");
  });

  test("web grants apply to one origin and cannot override a narrowed destination policy", async () => {
    const { cwd } = fixture();
    const engine = createPermissionEngine("manual", { cwd });
    expect(await engine.decide(createApprovalRequest("WebFetch", { url: "https://docs.example/a" }, "confirm", cwd), () => "allow-always")).toBe("allow");
    expect(await engine.decide(createApprovalRequest("WebFetch", { url: "https://docs.example/b" }, "confirm", cwd), () => "deny")).toBe("allow");
    expect(await engine.decide(createApprovalRequest("WebFetch", { url: "https://other.example/a" }, "confirm", cwd), () => "deny")).toBe("deny");
    engine.setScopes({ webOrigins: [] });
    expect(await engine.decide(createApprovalRequest("WebFetch", { url: "https://docs.example/b" }, "confirm", cwd), () => "allow")).toBe("deny");
  });

  test("grants persist only for the exact scoped read resource; legacy broad grants are ignored", async () => {
    const { cwd } = fixture();
    const req = createApprovalRequest("FileRead", { path: "safe.txt" }, "safe", cwd);
    const persisted: string[] = [];
    const store = { load: () => persisted, persist: (key: string) => persisted.push(key) };
    const engine = createPermissionEngine("manual", { cwd, grants: store });
    expect(await engine.decide(req, () => "allow-always")).toBe("allow");
    expect(persisted).toEqual([approvalGrantKey(req)]);
    expect(await createPermissionEngine("manual", { cwd, grants: store }).decide(req, () => "deny")).toBe("allow");
    const legacy = createPermissionEngine("manual", { cwd, grants: { load: () => ["FileRead", "WebFetch", "FileWrite"], persist: () => {} } });
    expect(await legacy.decide(req, () => "deny")).toBe("deny");
  });

  test("denial identity includes the complete tail beyond 200 shared characters", async () => {
    const { cwd } = fixture();
    const engine = createPermissionEngine("manual", { cwd });
    const a = createApprovalRequest("Bash", { command: "x".repeat(300) + "A" }, "danger", cwd);
    const b = createApprovalRequest("Bash", { command: "x".repeat(300) + "B" }, "danger", cwd);
    engine.rememberDenied(a);
    expect(await engine.decide(a, () => "allow")).toBe("deny");
    expect(await engine.decide(b, () => "allow")).toBe("allow");
  });

  test("bypass is an explicit escape from approval and file scopes", async () => {
    const { cwd, outside } = fixture();
    const engine = createPermissionEngine("bypass", { cwd });
    expect(await engine.decide(createApprovalRequest("FileRead", { path: join(outside, "private.txt") }, "safe", cwd), () => "deny")).toBe("allow");
    expect(engine.accessPolicy).toBeUndefined();
  });
});

describe("scope enforcement at tool execution", () => {
  test("search-provider APIs obey the web-origin policy before sending a query", async () => {
    const { cwd } = fixture();
    const fetch = spyOn(globalThis, "fetch").mockResolvedValue(new Response("<html></html>"));
    try {
      const tool = createWebSearchTool();
      const blocked = await tool.run({ query: "dummy query" }, { cwd, accessPolicy: resolveAccessPolicy(cwd, { webOrigins: [] }) });
      expect(blocked.ok).toBe(false);
      expect(blocked.error).toMatch(/webOrigins/);
      expect(fetch).not.toHaveBeenCalled();
      const allowed = await tool.run({ query: "dummy query" }, { cwd, accessPolicy: resolveAccessPolicy(cwd, { webOrigins: ["https://html.duckduckgo.com"] }) });
      expect(allowed.ok).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0]?.[1]?.redirect).toBe("error");
    } finally { fetch.mockRestore(); }
  });
  test("read/write/edit tools reject paths outside the project", async () => {
    const { outside, context } = fixture();
    const path = join(outside, "private.txt");
    expect((await FileReadTool.run({ path }, context)).ok).toBe(false);
    expect((await FileWriteTool.run({ path, content: "changed" }, context)).ok).toBe(false);
    expect((await FileEditTool.run({ path, oldText: "PRIVATE", newText: "changed" }, context)).ok).toBe(false);
  });

  test("searches exclude credential files and cannot widen scope using cwd/patterns", async () => {
    const { cwd, outside, context } = fixture();
    writeFileSync(join(cwd, ".env"), "SECRET_SEARCH_MARKER=1");
    for (const grep of [createGrepTool(), createGrepTool({ ripgrepPath: "definitely-not-a-ripgrep" })]) {
      expect((await grep.run({ pattern: "SECRET_SEARCH_MARKER" }, context)).output).not.toContain("SECRET_SEARCH_MARKER");
      expect((await grep.run({ pattern: "PRIVATE", path: outside }, context)).ok).toBe(false);
    }
    expect((await GlobTool.run({ pattern: "../outside/*" }, context)).ok).toBe(false);
    expect((await GlobTool.run({ pattern: "*", cwd: outside }, context)).ok).toBe(false);
    expect(toolScopeViolation("Grep", { glob: "../outside/*" }, cwd, context.accessPolicy)).toMatch(/relative/);
  });

  test("a symlink retargeted after approval fails the execution-time check", async () => {
    const { cwd, outside, context } = fixture();
    const safe = join(cwd, "inside"); mkdirSync(safe); writeFileSync(join(safe, "private.txt"), "safe");
    const link = join(cwd, "link");
    symlinkSync(safe, link, process.platform === "win32" ? "junction" : "dir");
    expect(fileScopeViolation(join(link, "private.txt"), false, context.accessPolicy)).toBeUndefined();
    unlinkSync(link);
    symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
    expect((await FileReadTool.run({ path: join(link, "private.txt") }, context)).ok).toBe(false);
  });

  test("a redirect cannot escape an approved web origin", async () => {
    const { cwd } = fixture();
    const requested: string[] = [];
    const tool = createWebFetchTool({
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      request: async (target) => {
        requested.push(String(target.url));
        return new Response("", { status: 302, headers: { location: "https://blocked.example/secret" } });
      },
    });
    const result = await tool.run({ url: "https://allowed.example/start" }, { cwd, accessPolicy: resolveAccessPolicy(cwd, { webOrigins: ["https://allowed.example"] }) });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/webOrigins/);
    expect(requested).toHaveLength(1);
  });
});
