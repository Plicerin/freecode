import { createHash, randomUUID } from "node:crypto";
import { constants, existsSync, lstatSync, realpathSync, mkdirSync, openSync, closeSync, fstatSync, readSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { APP_DIR, canonicalProjectPath } from "../utils/paths";

const ownerRoot = process.env.NODE_ENV === "test" ? join(tmpdir(), `freecode-shell-log-tests-${process.pid}`) : APP_DIR;
const base = join(ownerRoot, "shell-logs");
export function shellLogDirectory(cwd: string): string {
  return join(base, createHash("sha256").update(canonicalProjectPath(realpathSync(cwd))).digest("hex"));
}
function noLinks(directory: string): boolean {
  return [ownerRoot, base, directory].every(path => !existsSync(path) || !lstatSync(path).isSymbolicLink());
}
export function createShellLog(cwd: string): { path: string; fd: number } {
  const directory = shellLogDirectory(cwd);
  if (!noLinks(directory)) throw new Error("Shell log directories cannot be symbolic links.");
  mkdirSync(directory, { recursive: true });
  if (!noLinks(directory)) throw new Error("Shell log directory changed during creation.");
  const path = join(directory, `${Date.now()}-${createHash("sha256").update(randomUUID()).digest("hex").slice(0, 24)}.log`);
  return { path, fd: openSync(path, "wx", 0o600) };
}
export function isProjectShellLog(path: string, cwd: string): boolean {
  try {
    const absolute = resolve(path), directory = shellLogDirectory(cwd);
    if (dirname(absolute).toLowerCase() !== directory.toLowerCase() || !/^[0-9]+-[a-f0-9]{24}\.log$/.test(basename(absolute)) || !noLinks(directory)) return false;
    const stat = lstatSync(absolute);
    return stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && realpathSync(absolute) === join(realpathSync(directory), basename(absolute));
  } catch { return false; }
}
/** Read the exact, project-owned regular file through one validated descriptor. */
export function readProjectShellLog(path: string, cwd: string, maxBytes: number): { buf: Buffer; size: number } {
  if (!isProjectShellLog(path, cwd)) throw new Error("Shell log ownership could not be established.");
  const expected = lstatSync(path);
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const actual = fstatSync(fd);
    if (!actual.isFile() || actual.nlink !== 1 || actual.dev !== expected.dev || actual.ino !== expected.ino || !isProjectShellLog(path, cwd)) throw new Error("Shell log changed during read.");
    const buf = Buffer.alloc(Math.min(actual.size, maxBytes));
    const read = readSync(fd, buf, 0, buf.length, 0);
    return { buf: buf.subarray(0, read), size: actual.size };
  } finally { closeSync(fd); }
}
