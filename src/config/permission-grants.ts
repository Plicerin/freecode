// User-owned, per-project approval storage. Legacy tool-wide keys never grant access.
import { readFileSync } from "node:fs";
import { withApprovalLock, writeFileAtomic } from "../utils/atomic";
import { join, isAbsolute } from "node:path";
import { APP_DIR } from "../utils/paths";
import { canonicalPath } from "../permissions/scope";
import type { GrantStore } from "../permissions/modes";
import { isShellTool } from "../tools/shell-contract";
import { debug } from "../utils/debug";

const PERSISTABLE = new Set(["FileRead", "Glob", "Grep", "ViewImage"]);
const TOOL_PREFIX = "project-tool-v1:";
export interface ProjectToolGrant { root: string; tool: string; boundary: string }
export function projectToolGrantKey(grant: ProjectToolGrant): string {
  return TOOL_PREFIX + JSON.stringify([grant.root, grant.tool, grant.boundary]);
}
export function parseProjectToolGrant(key: string): ProjectToolGrant | undefined {
  if (typeof key !== "string" || !key.startsWith(TOOL_PREFIX)) return;
  try {
    const parts: unknown = JSON.parse(key.slice(TOOL_PREFIX.length));
    if (!Array.isArray(parts) || parts.length !== 3) return;
    const [root, tool, boundary] = parts;
    if (typeof root !== "string" || !isAbsolute(root) || typeof tool !== "string" || !/^[a-zA-Z0-9_.:-]{1,256}$/.test(tool) || typeof boundary !== "string" || !/^[a-f0-9]{64}$/.test(boundary)) return;
    return { root, tool, boundary };
  } catch { return; }
}
export function isPersistableTool(tool: string): boolean { return PERSISTABLE.has(tool); }
export function isPersistableGrant(grant: string): boolean {
  if (typeof grant !== "string") return false;
  // Old project-wide Shell/Bash approvals must never authorize an exact command.
  const project = parseProjectToolGrant(grant);
  if (project) return !isShellTool(project.tool) && project.tool !== "ProcessStop";
  if (/^(Shell|Bash)::command-v1:[a-f0-9]{64}$/.test(grant)) return true;
  const separator = grant.indexOf("::");
  return separator > 0 && isPersistableTool(grant.slice(0, separator)) && isAbsolute(grant.slice(separator + 2));
}
export function grantTool(grant: string): string { return parseProjectToolGrant(grant)?.tool ?? grant.split("::", 1)[0]!; }
interface GrantsFile { byCwd?: Record<string, unknown> }
const underTest = process.env.NODE_ENV === "test";
const defaultPath = () => join(APP_DIR, "permissions.json");
function readStore(path: string): GrantsFile {
  try {
    const data: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (data && typeof data === "object" && !Array.isArray(data)) {
      const byCwd = (data as GrantsFile).byCwd;
      if (byCwd && typeof byCwd === "object" && !Array.isArray(byCwd)) return { byCwd };
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
  }
  throw new Error("Permission store is unreadable or invalid. Refusing to overwrite it.");
}
function validForProject(key: string, cwd: string): boolean {
  if (!isPersistableGrant(key)) return false;
  const grant = parseProjectToolGrant(key);
  return !grant || grant.root === canonicalPath(cwd);
}
function projectEntries(file: GrantsFile, cwd: string): Array<[string, unknown]> {
  const root = canonicalPath(cwd);
  return Object.entries(file.byCwd ?? {}).filter(([path]) => { try { return canonicalPath(path) === root; } catch { return false; } });
}
export function readGrants(cwd: string, path?: string): string[] {
  if (path === undefined && underTest) return [];
  try { return storedGrants(readStore(path ?? defaultPath()), cwd); }
  catch { return []; } // Never fall back to an earlier successful read.
}
function storedGrants(file: GrantsFile, cwd: string): string[] {
  const entries = projectEntries(file, cwd);
  return [...new Set(entries.flatMap(([, stored]) => Array.isArray(stored) ? stored.filter((key): key is string => typeof key === "string" && validForProject(key, cwd)) : []))];
}
export function persistGrant(cwd: string, grant: string, path?: string): boolean {
  if (!validForProject(grant, cwd) || (path === undefined && underTest)) return false;
  const target = path ?? defaultPath();
  try {
    return withApprovalLock(target, () => {
      const file = readStore(target);
      const cur = new Set(storedGrants(file, cwd)); cur.add(grant);
      const byCwd = { ...file.byCwd };
      for (const [alias] of projectEntries(file, cwd)) delete byCwd[alias];
      byCwd[canonicalPath(cwd)] = [...cur].sort();
      writeFileAtomic(target, JSON.stringify({ byCwd }, null, 2));
      return true;
    });
  } catch (error) { debug.warn("could not persist permission grant", String(error)); return false; }
}
export function revokeGrants(cwd: string, tool?: string, path?: string): void {
  if (path === undefined && underTest) return;
  const target = path ?? defaultPath();
  withApprovalLock(target, () => {
    const file = readStore(target);
    if (!file.byCwd) return;
    const byCwd = { ...file.byCwd };
    const remaining = storedGrants(file, cwd).filter((key) => grantTool(key) !== tool && !(tool && isShellTool(tool) && isShellTool(grantTool(key))));
    for (const [alias] of projectEntries(file, cwd)) delete byCwd[alias];
    if (tool && remaining.length) byCwd[canonicalPath(cwd)] = remaining;
    writeFileAtomic(target, JSON.stringify({ byCwd }, null, 2));
  });
}
export function makeGrantStore(cwd: string, path?: string): GrantStore {
  return { load: () => readGrants(cwd, path), persist: (grant) => persistGrant(cwd, grant, path), revoke: (tool) => revokeGrants(cwd, tool, path) };
}
