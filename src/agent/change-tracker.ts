import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { lstatSync, readdirSync, openSync, readSync, closeSync } from "node:fs";
import { join, resolve, relative, isAbsolute } from "node:path";
import { subprocessEnv } from "../utils/subprocess";
import { sensitivePath } from "../permissions/scope";

const exec = promisify(execFile);
const OMIT = new Set([".git", "node_modules", "dist", "build", "coverage", ".next", ".cache", ".freecode"]);
export interface ChangeSnapshot { files: Map<string, string>; complete: boolean }

/** Hash content, not mtimes, so pre-existing dirty files and same-size writes
 * are handled correctly. Git inventory excludes ignored/generated artifacts. */
export async function snapshotChanges(cwd: string, signal?: AbortSignal, maxFiles = 10000, maxBytes = 64 * 1024 * 1024): Promise<ChangeSnapshot> {
  const root = resolve(cwd);
  const result: ChangeSnapshot = { files: new Map(), complete: true };
  let paths: string[] = [];
  try {
    const listed = await exec("git", ["-c", "core.fsmonitor=false", "ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "."], { cwd: root, signal, env: subprocessEnv(), maxBuffer: 8 * 1024 * 1024, timeout: 5000, windowsHide: true });
    paths = [...new Set(listed.stdout.split("\0").filter(Boolean))];
  } catch {
    const walk = (directory: string): void => {
      if (paths.length > maxFiles || signal?.aborted) { result.complete = false; return; }
      try {
        for (const item of readdirSync(directory, { withFileTypes: true })) {
          if (OMIT.has(item.name)) continue;
          const path = join(directory, item.name);
          if (sensitivePath(path)) continue;
          if (item.isDirectory()) walk(path);
          else if (item.isFile()) paths.push(relative(root, path));
          if (paths.length > maxFiles) { result.complete = false; return; }
        }
      } catch { result.complete = false; }
    };
    walk(root);
  }
  let bytes = 0;
  for (const path of paths) {
    if (result.files.size >= maxFiles || signal?.aborted) { result.complete = false; break; }
    const absolute = resolve(root, path);
    const rel = relative(root, absolute);
    if (isAbsolute(rel) || rel === ".." || rel.startsWith("..\\") || rel.startsWith("../") || path.replace(/\\/g, "/").split("/").some((part) => OMIT.has(part)) || sensitivePath(absolute)) continue;
    let fd: number | undefined;
    try {
      const stat = lstatSync(absolute);
      if (!stat.isFile()) continue; // never follow symlinks
      if (bytes + stat.size > maxBytes) { result.complete = false; continue; }
      bytes += stat.size;
      const hash = createHash("sha256");
      fd = openSync(absolute, "r");
      const buffer = Buffer.alloc(65536);
      let count: number;
      while ((count = readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, count));
      result.files.set(absolute, hash.digest("hex"));
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.complete = false; }
    finally { if (fd !== undefined) closeSync(fd); }
  }
  return result;
}

export function changedFiles(before: ChangeSnapshot, after: ChangeSnapshot): string[] {
  return [...new Set([...before.files.keys(), ...after.files.keys()])].filter((path) => before.files.get(path) !== after.files.get(path));
}
