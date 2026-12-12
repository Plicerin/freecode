import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import ignore from "ignore";
import { createTwoFilesPatch } from "diff";
import { sensitivePath } from "../permissions/scope";

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_FILES = 10000;
const MAX_RULE_BYTES = 256 * 1024;
const excluded = /^(?:\.git|\.hg|\.svn|\.freecode|\.docker|\.kube|\.config|\.azure|\.gnupg|\.gcloud|\.git-credentials|\.pypirc|\.yarnrc(?:\.yml)?|node_modules|dist|coverage|\.cache|\.next|\.venv|\.terraform|id_(?:dsa|ecdsa)|(?:.*[._-])?(?:credentials?|secrets?|tokens?|passwords?|private[._-]?key|env)(?:[._-].*)?|.*\.(?:p12|pfx|jks|keystore|kdbx|tfstate|ppk))$/i;
type Rules = Map<string, ReturnType<typeof ignore>>;
type Files = Map<string, Buffer>;
interface Copy { directory: string; baseline: Files; rules: Rules }

// Never read a link, socket, pipe, device or a file shared through a hard link.
// Check the opened descriptor too, before reading any bytes.
async function regular(path: string, remaining: number): Promise<{ data: Buffer; executable: boolean }> {
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || relative(path, await realpath(path))) throw new Error("Unsafe sandbox file.");
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== info.dev || stat.ino !== info.ino || stat.size !== info.size) throw new Error("Sandbox file changed during inspection.");
    if (stat.size > remaining) throw new Error("Sandbox copy exceeds its byte limit.");
    const data = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, null);
      if (!bytesRead) throw new Error("Sandbox file changed during copy.");
      offset += bytesRead;
    }
    return { data, executable: !!(stat.mode & 0o111) };
  } finally { await handle.close(); }
}

async function inventory(root: string, rules: Rules, destination?: string, signal?: AbortSignal): Promise<Files> {
  const files: Files = new Map();
  const device = (await lstat(root)).dev;
  let entries = 0, remaining = MAX_BYTES, ruleBytes = MAX_RULE_BYTES;
  async function addRules(base: string, path: string) {
    const { data } = await regular(path, ruleBytes);
    ruleBytes -= data.length;
    const matcher = rules.get(base) ?? ignore();
    rules.set(base, matcher.add(new TextDecoder("utf-8", { fatal: true }).decode(data)));
  }
  // Only use local exclude files through ordinary directories. Never follow a
  // worktree's .git pointer or run a project-supplied Git helper on the host.
  if (destination) {
    const git = join(root, ".git"), info = join(git, "info");
    try {
      if ((await lstat(git)).isDirectory() && (await lstat(info)).isDirectory()) await addRules("", join(info, "exclude"));
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  async function visit(base: string, parents: string[]) {
    signal?.throwIfAborted();
    const dir = join(root, base);
    if (parents.length > 64 || relative(dir, await realpath(dir))) throw new Error("Unsafe or deeply nested sandbox directory.");
    const items = await readdir(dir, { withFileTypes: true });
    if ((entries += items.length) > 250000) throw new Error("Sandbox copy entry limit exceeded.");
    if (destination && items.some((e) => e.name === ".gitignore")) await addRules(base, join(dir, ".gitignore"));
    const levels = [...parents, base];
    for (const item of items) {
      signal?.throwIfAborted();
      const name = item.name;
      const key = base + name;
      if (excluded.test(name) || sensitivePath(join(root, key)) || /[\\:\x00-\x1f\x7f\ufffd]|[. ]$/.test(name)) continue;
      const suffix = item.isDirectory() ? "/" : "";
      let ignored = false;
      for (const level of levels) {
        const match = rules.get(level)?.test(key.slice(level.length) + suffix);
        if (match?.ignored) ignored = true;
        if (match?.unignored) ignored = false;
      }
      if (ignored) continue;
      const path = join(root, key);
      const stat = await lstat(path);
      if (stat.isSymbolicLink() || stat.dev !== device || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))) {
        if (!destination) throw new Error("Unsupported link or special file in sandbox output.");
        continue;
      }
      if (stat.isDirectory()) {
        if (destination) await mkdir(join(destination, key), { mode: 0o700 });
        await visit(key + "/", levels);
      } else {
        if (files.size >= MAX_FILES) throw new Error("Sandbox copy exceeds 10,000 files.");
        const { data, executable } = await regular(path, remaining);
        remaining -= data.length;
        files.set(key, data);
        if (destination) await writeFile(join(destination, key), data, { mode: executable ? 0o700 : 0o600, flag: "wx" });
      }
    }
  }
  await visit("", []);
  return files;
}

/** parent is freecode's fresh private directory, outside the project. */
export async function stageWorkspace(root: string, parent: string, cwd: string, signal?: AbortSignal): Promise<Copy> {
  signal?.throwIfAborted();
  const directory = join(await realpath(parent), "workspace");
  await mkdir(directory, { mode: 0o700 });
  const rules: Rules = new Map();
  const baseline = await inventory(root, rules, directory, signal);
  const subdir = relative(root, cwd);
  if (subdir.split(sep).includes("..") || !(await lstat(join(directory, subdir)).catch(() => null))?.isDirectory()) {
    throw new Error("Sandbox working directory is excluded from the isolated copy.");
  }
  return { directory, baseline, rules };
}

/** Called only once the container has been removed. Never apply output on
 * behalf of a subprocess. Use the original ignore rules, even if it edited them. */
export async function writeReviewPatch(copy: Copy, signal?: AbortSignal): Promise<string | undefined> {
  signal?.throwIfAborted();
  const after = await inventory(copy.directory, copy.rules, undefined, signal);
  const patches: string[] = [];
  let budget = 2 * 1024 * 1024;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (const name of new Set([...copy.baseline.keys(), ...after.keys()])) {
    signal?.throwIfAborted();
    const before = copy.baseline.get(name), now = after.get(name);
    if (now && before?.equals(now)) continue;
    if (!/^[a-zA-Z0-9_./@ +()-]+$/.test(name) || before?.includes(0) || now?.includes(0)
      || (before?.length ?? 0) + (now?.length ?? 0) > 1024 * 1024 || patches.length >= 100) {
      throw new Error("Unsupported or oversized sandbox change.");
    }
    const left = "a/" + name, right = "b/" + name;
    const header = "diff --git " + left + " " + right + "\n" + (!before ? "new file mode 100644\n" : !now ? "deleted file mode 100644\n" : "");
    const patch = createTwoFilesPatch(before ? left : "/dev/null", now ? right : "/dev/null",
      decoder.decode(before), decoder.decode(now), "", "", { timeout: 200, maxEditLength: 5000 });
    if (!patch || (budget -= Buffer.byteLength(header + patch)) < 0) throw new Error("Sandbox patch limit exceeded.");
    const start = patch.indexOf("--- ");
    if (start < 0) throw new Error("Invalid sandbox patch.");
    patches.push(header + patch.slice(start));
  }
  if (!patches.length) return;
  signal?.throwIfAborted();
  const path = join(await mkdtemp(join(tmpdir(), "freecode-review-")), "changes.patch");
  await writeFile(path, patches.join(""), { flag: "wx", mode: 0o600 });
  return path;
}
