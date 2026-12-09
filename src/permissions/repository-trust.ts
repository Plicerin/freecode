import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, relative, resolve, isAbsolute } from "node:path";
import { snapshotChanges } from "../agent/change-tracker";
import { APP_DIR } from "../utils/paths";
import { writeFileAtomic } from "../utils/atomic";
import { abortable } from "../utils/abort";
import { createApprovalRequest, type ApprovalCallback, type PermissionEngine } from "./modes";
import type { SubprocessPolicy } from "../utils/subprocess";

export interface ExecutionSecurity {
  permission: PermissionEngine;
  promptUser: ApprovalCallback;
  repositoryRoot?: string;
  trust?: RepositoryTrust;
  subprocess?: SubprocessPolicy;
}
export interface RepositoryIdentity { root: string; fingerprint: string; scripts: Record<string, unknown> }

/** Content identity, never a project-provided declaration of trust. */
export async function repositoryIdentity(directory: string, signal?: AbortSignal, executionDirectory: string = directory): Promise<RepositoryIdentity> {
  const root = realpathSync(resolve(directory));
  const snapshot = await snapshotChanges(root, signal);
  if (!snapshot.complete) throw new Error("Repository trust cannot be established: content inventory is incomplete.");
  const files = new Map(snapshot.files);
  let bytes = 0, count = 0;
  const add = (path: string): void => {
    if (!existsSync(path)) return;
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error("Repository trust cannot include symbolic-link control files.");
    if (stat.isDirectory()) { for (const entry of readdirSync(path)) add(join(path, entry)); return; }
    if (!stat.isFile() || ++count > 1000 || (bytes += stat.size) > 8 * 1024 * 1024) throw new Error("Repository trust control-file inventory exceeded its limit.");
    files.set(path, createHash("sha256").update(readFileSync(path)).digest("hex"));
  };
  for (const name of [".freecode", ".npmrc", ".yarnrc", ".yarnrc.yml", ".pnpmfile.cjs"]) add(join(root, name));
  const controls = ["package.json", "package-lock.json", "bun.lock", "pnpm-lock.yaml", "yarn.lock", "Cargo.toml", "Cargo.lock", "build.rs", "go.mod", "go.sum", "Makefile", "pyproject.toml"];
  let directoryPath = realpathSync(executionDirectory);
  for (;;) {
    for (const name of controls) add(join(directoryPath, name));
    if (directoryPath === root) break;
    const parent = resolve(directoryPath, "..");
    if (parent === directoryPath || relative(root, parent).startsWith("..") || isAbsolute(relative(root, parent))) throw new Error("Execution directory is outside the repository.");
    directoryPath = parent;
  }
  signal?.throwIfAborted();
  const scripts: Record<string, unknown> = {};
  for (const path of files.keys()) if (path.endsWith("package.json")) {
    try { if (lstatSync(path).size > 512 * 1024) throw new Error("Manifest too large for a complete execution preview."); const value = JSON.parse(readFileSync(path, "utf8")); if (value.scripts) scripts[relative(root, path)] = value.scripts; } catch { throw new Error("Repository manifest is invalid or too large for a complete execution preview."); }
  }
  const fingerprint = createHash("sha256").update(JSON.stringify([...files].map(([path, hash]) => [relative(root, path), hash]).sort(([a], [b]) => a!.localeCompare(b!)))).digest("hex");
  return { root, fingerprint, scripts };
}

export class RepositoryTrust {
  private readonly session = new Set<string>();
  private readonly denied = new Set<string>();
  private readonly path?: string;
  constructor(path?: string) { this.path = path ?? (process.env.NODE_ENV === "test" ? undefined : join(APP_DIR, "repository-trust.json")); }
  async authorize(identity: RepositoryIdentity, prompt: ApprovalCallback, signal?: AbortSignal): Promise<boolean> {
    const key = `${identity.root}\n${identity.fingerprint}`;
    if (this.session.has(key)) return true;
    if (this.denied.has(key)) return false;
    let saved: Record<string, string> = {};
    if (this.path && existsSync(this.path)) {
      try { const data: unknown = JSON.parse(readFileSync(this.path, "utf8")); if (data && typeof data === "object" && !Array.isArray(data)) saved = data as Record<string, string>; }
      catch { throw new Error("Repository trust store is invalid; refusing to assume trust."); }
    }
    if (saved[identity.root] === identity.fingerprint) { this.session.add(key); return true; }
    const decision = await abortable(Promise.resolve(prompt(createApprovalRequest("RepositoryTrust", { repository: identity.root, fingerprint: identity.fingerprint, packageScripts: identity.scripts, scope: "Trust these monitored repository contents for execution. This does not approve individual commands or sandbox them." }, "confirm", identity.root, signal))), signal);
    if (decision === "deny") { this.denied.add(key); return false; }
    this.session.add(key);
    if (decision === "allow-always" && this.path) { saved[identity.root] = identity.fingerprint; writeFileAtomic(this.path, JSON.stringify(saved, null, 2)); }
    return true;
  }
}

export const defaultRepositoryTrust = new RepositoryTrust();

export async function executionApproval(command: string, cwd: string, security: ExecutionSecurity, signal?: AbortSignal, argumentsSnapshot?: unknown): Promise<{ valid(): Promise<boolean> }> {
  signal?.throwIfAborted();
  if (security.permission.mode === "bypass") return { valid: async () => !signal?.aborted };
  const root = realpathSync(security.repositoryRoot ?? cwd);
  const actual = realpathSync(cwd), rel = relative(root, actual);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith("../") || rel.startsWith("..\\") || resolve(root, rel) !== actual) throw new Error("Execution directory is outside the trusted repository.");
  const identity = await repositoryIdentity(root, signal, actual);
  if (!await (security.trust ?? defaultRepositoryTrust).authorize(identity, security.promptUser, signal)) throw new Error("Repository trust was denied; command did not run.");
  const request = createApprovalRequest("Bash", { command, cwd: actual, repository: identity.root, fingerprint: identity.fingerprint, packageScripts: identity.scripts, subprocess: security.subprocess ?? {}, sandboxBoundary: security.subprocess?.sandbox?.mode === "docker" ? { hostWorkspace: identity.root, containerWorkspace: "/workspace", shell: "/bin/sh (Linux)", policy: security.subprocess.sandbox, backgroundBash: "unavailable" } : "off: host execution", arguments: argumentsSnapshot }, "confirm", actual, signal);
  const decision = await abortable(security.permission.decide(request, security.promptUser), signal);
  if (decision === "deny") { security.permission.rememberDenied(request); throw new Error("Execution command approval was denied; command did not run."); }
  return { valid: async () => {
    signal?.throwIfAborted();
    if (realpathSync(cwd) !== actual) return false;
    const current = await repositoryIdentity(identity.root, signal, actual);
    return current.root === identity.root && current.fingerprint === identity.fingerprint;
  } };
}
