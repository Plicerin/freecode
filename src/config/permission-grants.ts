// User-owned, per-project approval storage. Legacy tool-wide keys never grant access.
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import { writeFileAtomic } from "../utils/atomic";
import { join, dirname, isAbsolute } from "node:path";
import { APP_DIR } from "../utils/paths";
import { canonicalPath } from "../permissions/scope";
import type { GrantStore } from "../permissions/modes";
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
  if (parseProjectToolGrant(grant)) return true;
  const separator = grant.indexOf("::");
  return separator > 0 && isPersistableTool(grant.slice(0, separator)) && isAbsolute(grant.slice(separator + 2));
}
export function grantTool(grant: string): string { return parseProjectToolGrant(grant)?.tool ?? grant.split("::", 1)[0]!; }
interface GrantsFile { byCwd?: Record<string, unknown> }
const underTest = process.env.NODE_ENV === "test";
const defaultPath = () => join(APP_DIR, "permissions.json");
function readFileSafe(path: string): GrantsFile {
  try {
    if (!existsSync(path)) return {};
    const data: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) return {};
    const byCwd = (data as GrantsFile).byCwd;
    return byCwd && typeof byCwd === "object" && !Array.isArray(byCwd) ? { byCwd } : {};
  } catch { return {}; }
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
  const entries = projectEntries(readFileSafe(path ?? defaultPath()), cwd);
  return [...new Set(entries.flatMap(([, stored]) => Array.isArray(stored) ? stored.filter((key): key is string => typeof key === "string" && validForProject(key, cwd)) : []))];
}
export function persistGrant(cwd: string, grant: string, path?: string): boolean {
  if (!validForProject(grant, cwd) || (path === undefined && underTest)) return false;
  const target = path ?? defaultPath();
  try {
    mkdirSync(dirname(target), { recursive: true });
    const file = readFileSafe(target);
    const cur = new Set(readGrants(cwd, target)); cur.add(grant);
    const byCwd = { ...file.byCwd };
    for (const [alias] of projectEntries(file, cwd)) delete byCwd[alias];
    byCwd[canonicalPath(cwd)] = [...cur].sort();
    writeFileAtomic(target, JSON.stringify({ byCwd }, null, 2));
    return true;
  } catch (error) { debug.warn("could not persist permission grant", String(error)); return false; }
}
export function revokeGrants(cwd: string, tool?: string, path?: string): void {
  if (path === undefined && underTest) return;
  const target = path ?? defaultPath();
  if (!existsSync(target)) return;
  const file = readFileSafe(target);
  const byCwd = { ...file.byCwd };
  const remaining = readGrants(cwd, target).filter((key) => grantTool(key) !== tool);
  for (const [alias] of projectEntries(file, cwd)) delete byCwd[alias];
  if (tool && remaining.length) byCwd[canonicalPath(cwd)] = remaining;
  writeFileAtomic(target, JSON.stringify({ byCwd }, null, 2));
}
export function makeGrantStore(cwd: string, path?: string): GrantStore {
  return { load: () => readGrants(cwd, path), persist: (grant) => persistGrant(cwd, grant, path), revoke: (tool) => revokeGrants(cwd, tool, path) };
}
