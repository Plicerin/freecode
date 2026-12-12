import { afterEach, expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { stageWorkspace, writeReviewPatch } from "../src/utils/sandbox-copy";

const temp = realpathSync.native(tmpdir());
const owned: string[] = [];
function fixture() {
  const path = mkdtempSync(join(temp, "freecode-copy-test-"));
  owned.push(path);
  return path;
}
function put(root: string, path: string, value = "fixture") {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), value);
}
afterEach(() => {
  for (const path of owned.splice(0)) {
    if (realpathSync.native(dirname(path)) !== temp || !/^freecode-(copy-test|review)-/.test(basename(path))) throw new Error("Unexpected cleanup path");
    rmSync(path, { recursive: true, force: true });
  }
});

test("copy filters sensitive files, Git metadata, nested ignore rules, dependencies and local excludes", async () => {
  const root = fixture();
  put(root, ".gitignore", "*.local\nignored/\n!credentials.json\n");
  put(root, ".git/info/exclude", "local-only.txt\n");
  put(root, "src/.gitignore", "private/\n!keep.local\n");
  const hidden = [".git/config", "src/.git/HEAD", ".freecode/settings.json", "src/.env.dev", ".ENV", "secret.txt",
    "nested/private.key", "credentials.json", "src/.npmrc", ".aws/config", ".ssh/id_rsa", "node_modules/pkg/main.js",
    "a.local", "ignored/source", "src/private/data", "local-only.txt"];
  for (const name of hidden) put(root, name);
  put(root, "src/keep.local"); put(root, "src/entry.ts");
  const copy = await stageWorkspace(root, fixture(), join(root, "src"));
  for (const name of hidden) expect(existsSync(join(copy.directory, name))).toBe(false);
  expect(readFileSync(join(copy.directory, "src/entry.ts"), "utf8")).toBe("fixture");
  expect(copy.baseline.has("src/keep.local")).toBe(true);
  await expect(stageWorkspace(root, fixture(), join(root, "ignored"))).rejects.toThrow(/excluded/);
});

test("links cannot import external files or redirect patch collection", async () => {
  const root = fixture(), outside = fixture();
  put(outside, "private.txt");
  linkSync(join(outside, "private.txt"), join(root, "alias"));
  const kind = process.platform === "win32" ? "junction" : "dir";
  symlinkSync(outside, join(root, "linked"), kind);
  const copy = await stageWorkspace(root, fixture(), root);
  expect(copy.baseline.size).toBe(0);
  symlinkSync(outside, join(copy.directory, "output"), kind);
  await expect(writeReviewPatch(copy)).rejects.toThrow(/link/);
});

test("reviewed changes round-trip through git apply without automatic host writes", async () => {
  const root = fixture();
  put(root, "src/a.txt", "before\n"); put(root, "removed", "old\n");
  const copy = await stageWorkspace(root, fixture(), root);
  expect(await writeReviewPatch(copy)).toBeUndefined();
  put(copy.directory, "src/a.txt", "after\n");
  put(copy.directory, "src/new file.txt", "added");
  put(copy.directory, ".env", "private");
  unlinkSync(join(copy.directory, "removed"));
  const patch = (await writeReviewPatch(copy))!;
  owned.push(dirname(patch));
  expect(readFileSync(patch, "utf8")).not.toContain("private");
  expect(readFileSync(join(root, "src/a.txt"), "utf8")).toBe("before\n");
  expect(existsSync(join(root, "removed"))).toBe(true);
  expect(existsSync(join(root, "src/new file.txt"))).toBe(false);
  async function apply(check: boolean) {
    const child = Bun.spawn(["git", "-c", "core.autocrlf=false", "apply", ...(check ? ["--check"] : []), patch], { cwd: root, stderr: "pipe" });
    return { code: await child.exited, error: await new Response(child.stderr).text() };
  }
  put(root, "src/a.txt", "concurrent edit\n");
  expect((await apply(true)).code).not.toBe(0);
  put(root, "src/a.txt", "before\n");
  expect(await apply(true)).toEqual({ code: 0, error: "" });
  expect(await apply(false)).toEqual({ code: 0, error: "" });
  expect(readFileSync(join(root, "src/a.txt"), "utf8")).toBe("after\n");
  expect(readFileSync(join(root, "src/new file.txt"), "utf8")).toBe("added");
  expect(existsSync(join(root, "removed"))).toBe(false);
});

test("original exclusions survive changes to ignore files and binary output fails closed", async () => {
  const root = fixture(); put(root, ".gitignore", "*.ignored\n");
  const copy = await stageWorkspace(root, fixture(), root);
  put(copy.directory, ".gitignore", ""); put(copy.directory, "hidden.ignored", "private");
  const patch = (await writeReviewPatch(copy))!;
  owned.push(dirname(patch));
  expect(readFileSync(patch, "utf8")).not.toContain("private");
  put(copy.directory, "unsafe.dat", "\0binary");
  await expect(writeReviewPatch(copy)).rejects.toThrow(/Unsupported/);
  expect(existsSync(join(root, "unsafe.dat"))).toBe(false);
});

test("aborted or oversized copies never fall back to the host project", async () => {
  const root = fixture(); put(root, ".gitignore", "x".repeat(262145));
  await expect(stageWorkspace(root, fixture(), root)).rejects.toThrow(/byte limit/);
  await expect(stageWorkspace(root, fixture(), root, AbortSignal.abort())).rejects.toThrow();
});
