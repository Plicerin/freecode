import { openSync, closeSync, writeFileSync, renameSync, mkdirSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";

/** Write a file atomically: write a temp sibling, then rename over the target
 *  (atomic on the same volume). A crash — or a second freecode instance writing
 *  concurrently — mid-write leaves the OLD file intact instead of a truncated/torn
 *  one. Critical for the config JSON that readers fail-soft to `{}` on a parse
 *  error: a torn write would otherwise silently wipe the user's whole config.
 *  (This prevents CORRUPTION; concurrent writers are still last-write-wins.) */
export function writeFileAtomic(path: string, data: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, data, "utf8");
    renameSync(tmp, path);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* nothing to clean up */ }
    throw err;
  }
}

/** Serialize short read-modify-write operations across CLI processes. Never hold
 * the lock while waiting for input. A busy writer must not restore stale grants. */
export function withApprovalLock<T>(path: string, update: () => T): T {
  mkdirSync(dirname(path), { recursive: true });
  const lock = path + ".lock";
  let fd: number;
  try { fd = openSync(lock, "wx", 0o600); }
  catch { throw new Error("Cannot lock approval store. Check permissions or retry after the other writer finishes: " + lock); }
  try { return update(); }
  finally { closeSync(fd); unlinkSync(lock); }
}
