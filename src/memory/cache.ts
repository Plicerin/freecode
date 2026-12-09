// Last-known-good recall, isolated by backend, workspace, peer, project and
// credential identity. Legacy keys cannot be safely attributed and are ignored.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import { writeFileAtomic } from "../utils/atomic";
import { join, dirname } from "node:path";
import { APP_DIR } from "../utils/paths";
import { debug } from "../utils/debug";

export interface MemoryCacheIdentity {
  baseUrl: string;
  workspace: string;
  peer: string;
  projectKey?: string;
  apiKey?: string;
}

export function memoryCacheScope(identity: MemoryCacheIdentity): string {
  let endpoint = identity.baseUrl.replace(/\/+$/, "");
  try { endpoint = new URL(endpoint).href.replace(/\/+$/, ""); } catch { /* Invalid endpoints get a distinct opaque key. */ }
  const parts = [endpoint, identity.workspace, identity.peer, identity.projectKey || null, identity.apiKey || null];
  return `v2:${createHash("sha256").update(JSON.stringify(parts)).digest("hex")}`;
}

export interface MemoryCache {
  read(scope: string): string | null;
  write(scope: string, block: string): void;
}

interface CacheFile {
  version?: number;
  byIdentity?: Record<string, { block: string; ts: string }>;
}
const validScope = (scope: string): boolean => /^v2:[a-f0-9]{64}$/.test(scope);
const underTest = process.env.NODE_ENV === "test";
const defaultPath = () => join(APP_DIR, "memory-cache.json");

function readFileSafe(path: string): CacheFile {
  try {
    if (!existsSync(path)) return {};
    const value = JSON.parse(readFileSync(path, "utf8")) as CacheFile;
    return value?.version === 2 ? value : {};
  } catch { return {}; }
}

export function readMemoryCache(scope: string, path?: string): string | null {
  if (!validScope(scope) || (path === undefined && underTest)) return null;
  const block = readFileSafe(path ?? defaultPath()).byIdentity?.[scope]?.block;
  return typeof block === "string" && block.trim() ? block : null;
}

export function writeMemoryCache(scope: string, block: string, path?: string): void {
  if (!validScope(scope) || !block.trim() || (path === undefined && underTest)) return;
  const target = path ?? defaultPath();
  try {
    mkdirSync(dirname(target), { recursive: true });
    const old = readFileSafe(target).byIdentity ?? {};
    const byIdentity = Object.fromEntries(Object.entries(old).filter(([key]) => validScope(key)));
    byIdentity[scope] = { block, ts: new Date().toISOString() };
    // Rebuild the envelope: never carry old byWorkspace/byScope data forward.
    writeFileAtomic(target, JSON.stringify({ version: 2, byIdentity }, null, 2));
  } catch (error) { debug.warn("memory cache write failed", String(error)); }
}
