import { inputBoundsError } from "../src/utils/input-bounds";
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { WorkflowFileSchema } from "../src/agent/workflow";

test("malformed patch headers terminate in a memory/time bounded child", () => {
  const script = `const {parsePatch,applyPatch}=require('diff');for(const c of ['\\r','\\u2028','\\u2029']){const patch='--- before'+c+'bad\\n+++ after\\n@@ -1 +1 @@\\n-a\\n+b\\n';try{parsePatch(patch)}catch{}try{applyPatch('a\\n',patch)}catch{}}console.log('finished')`;
  const result = spawnSync("node", ["--max-old-space-size=64", "-e", script], { cwd: join(import.meta.dir, ".."), encoding: "utf8", timeout: 3000 });
  expect(result.error).toBeUndefined(); expect(result.status).toBe(0); expect(result.stdout).toContain("finished");
});

test("oversized repository workflow collections are rejected", () => {
  const result = WorkflowFileSchema.safeParse({ description: "oversized", stages: [{ tasks: Array.from({ length: 10000 }, () => ({ prompt: "x" })) }] });
  expect(result.success).toBe(false);
});


test("tool payload limits reject oversized strings, collections, cycles, and nesting", () => {
  expect(inputBoundsError({ content: "x".repeat(1024 * 1024 + 1) })).toContain("safety limits");
  expect(inputBoundsError({ items: new Array(10001).fill(0) })).toContain("safety limits");
  const cycle: Record<string, unknown> = {}; cycle.self = cycle;
  expect(inputBoundsError(cycle)).toContain("safety limits");
  let nested: unknown = {}; for (let i = 0; i < 70; i++) nested = { nested };
  expect(inputBoundsError(nested)).toContain("safety limits");
  expect(inputBoundsError({ path: "src/a.ts", content: "valid source", items: [1, true, null] })).toBeUndefined();
});
