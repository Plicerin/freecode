import { processCommandViolation } from "../tools/process-command";
import { approvalAudit, auditedPrompt } from "./approval-audit";
import { prepareShellCommand } from "../tools/shell-contract";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, relative, resolve, isAbsolute } from "node:path";
import { snapshotChanges } from "../agent/change-tracker";
import { APP_DIR } from "../utils/paths";
import { writeFileAtomic } from "../utils/atomic";
import { ApprovalGate } from "./approval-gate";
import { canonicalPath } from "./scope";
import { abortable } from "../utils/abort";
import { createApprovalRequest, type ApprovalCallback, type PermissionEngine } from "./modes";
import type { SubprocessPolicy } from "../utils/subprocess";

export interface ExecutionSecurity {
  permission: PermissionEngine;
  promptUser: ApprovalCallback;
  repositoryRoot?: string;
  trust?: RepositoryTrust;
  subprocess?: SubprocessPolicy;
  toolName?: string;
  shellPath?: string;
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

interface TrustFile { version: 2; snapshots: Record<string, string>; projects: string[] }
export class RepositoryTrust {
  private readonly session = new Set<string>();
  private readonly projects = new Set<string>();
  private readonly denied = new Set<string>();
  private readonly gate = new ApprovalGate();
  private readonly path?: string;
  constructor(path?: string) { this.path = path ?? (process.env.NODE_ENV === "test" ? undefined : join(APP_DIR, "repository-trust.json")); }
  private read(): TrustFile {
    const empty: TrustFile = { version: 2, snapshots: {}, projects: [] };
    if (!this.path || !existsSync(this.path)) return empty;
    try {
      const value = JSON.parse(readFileSync(this.path, "utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
      const snapshots = value.version === 2 ? value.snapshots : value;
      const projects = value.version === 2 ? value.projects : [];
      if (!snapshots || typeof snapshots !== "object" || Array.isArray(snapshots) || !Array.isArray(projects) || projects.some((path: unknown) => typeof path !== "string" || !isAbsolute(path))) throw new Error();
      for (const [root, fingerprint] of Object.entries(snapshots)) {
        if (!isAbsolute(root) || typeof fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(fingerprint)) throw new Error();
        empty.snapshots[canonicalPath(root)] = fingerprint;
      }
      empty.projects = projects.map((root: string) => canonicalPath(root));
      return empty;
    } catch { throw new Error("Repository trust store is invalid; refusing to assume trust."); }
  }
  list(root: string): string[] {
    root = canonicalPath(root);
    const saved = this.read(), result: string[] = [];
    if (saved.projects.includes(root)) result.push("RepositoryTrust: project contents, including future edits [saved project]");
    else if (this.projects.has(root)) result.push("RepositoryTrust: project contents, including future edits [session]");
    const fingerprint = saved.snapshots[root];
    if (fingerprint) result.push(`RepositoryTrust: snapshot ${fingerprint.slice(0, 12)} [saved project]`);
    for (const key of this.session) if (key.startsWith(root + "\n") && !key.endsWith(saved.snapshots[root] ?? "no saved snapshot")) result.push(`RepositoryTrust: snapshot ${key.split("\n")[1]!.slice(0, 12)} [session]`);
    return result;
  }
  revoke(root: string): void {
    root = canonicalPath(root);
    const saved = this.read();
    delete saved.snapshots[root]; saved.projects = saved.projects.filter((path) => path !== root);
    if (this.path && existsSync(this.path)) writeFileAtomic(this.path, JSON.stringify(saved, null, 2));
    this.projects.delete(root);
    for (const entries of [this.session, this.denied]) for (const key of entries) if (key.startsWith(root + "\n")) entries.delete(key);
  }
  async authorize(identity: RepositoryIdentity, prompt: ApprovalCallback, signal?: AbortSignal): Promise<boolean> {
    return this.gate.run(async () => {
      const root = canonicalPath(identity.root), key = `${root}\n${identity.fingerprint}`;
      if (this.denied.has(key)) return false;
      const saved = this.read();
      if (this.projects.has(root) || saved.projects.includes(root) || this.session.has(key) || saved.snapshots[root] === identity.fingerprint) return true;
      const decision = await abortable(Promise.resolve(prompt(createApprovalRequest("RepositoryTrust", { repository: identity.root, fingerprint: identity.fingerprint, packageScripts: identity.scripts, scope: "Trust repository contents for execution. R/A remember this snapshot; S/P also trust future edits in this project. Individual commands still need approval; this is not a sandbox." }, "confirm", identity.root, signal))), signal);
      signal?.throwIfAborted();
      if (decision === "deny") { this.denied.add(key); return false; }
      if (decision === "allow-tool-session") this.projects.add(root);
      else if (decision === "allow-tool-project") {
        if (!this.path) throw new Error("Repository trust cannot be saved without a user trust store; choose session trust.");
        saved.projects = [...new Set([...saved.projects, root])];
        writeFileAtomic(this.path, JSON.stringify(saved, null, 2));
        this.projects.add(root);
      } else if (decision === "allow-always") {
        if (this.path) { saved.snapshots[root] = identity.fingerprint; writeFileAtomic(this.path, JSON.stringify(saved, null, 2)); }
        this.session.add(key);
      } else if (decision === "allow-session") this.session.add(key);
      // Y is genuinely once. It never creates standing trust.
      return true;
    }, signal);
  }
}

export const defaultRepositoryTrust = new RepositoryTrust();

export async function executionApproval(command: string, cwd: string, security: ExecutionSecurity, signal?: AbortSignal, argumentsSnapshot?: unknown): Promise<{ valid(): Promise<boolean> }> {
  signal?.throwIfAborted();
  const violation = processCommandViolation(command);
  if (violation) {
    const finish = approvalAudit(createApprovalRequest(security.toolName ?? "Shell", { command }, "danger", cwd, signal), security.permission.audit, security.permission.mode);
    finish("deny", "process-policy", violation);
    throw new Error(violation);
  }
  const execution = prepareShellCommand(command, security.subprocess, security.shellPath);
  if (security.permission.mode === "bypass") {
    const decision = await security.permission.decide(createApprovalRequest(security.toolName ?? "Shell", { command, execution }, "confirm", cwd, signal), security.promptUser);
    if (decision === "deny") throw new Error("Execution command approval was denied; command did not run.");
    return { valid: async () => !signal?.aborted };
  }
  const root = realpathSync(security.repositoryRoot ?? cwd);
  const actual = realpathSync(cwd), rel = relative(root, actual);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith("../") || rel.startsWith("..\\") || resolve(root, rel) !== actual) throw new Error("Execution directory is outside the trusted repository.");
  const identity = await repositoryIdentity(root, signal, actual);
  if (!await (security.trust ?? defaultRepositoryTrust).authorize(identity, auditedPrompt(security.promptUser, security.permission.audit), signal)) throw new Error("Repository trust was denied; command did not run.");
  const request = createApprovalRequest(security.toolName ?? "Shell", { command, execution, shell: execution.shell, cwd: actual, repository: identity.root, fingerprint: identity.fingerprint, packageScripts: identity.scripts, subprocess: security.subprocess ?? {}, sandboxBoundary: security.subprocess?.sandbox?.mode === "docker" ? { hostWorkspace: identity.root, containerWorkspace: "/workspace", shell: "/bin/sh (Linux)", policy: security.subprocess.sandbox, backgroundShell: "unavailable" } : "off: host execution", arguments: argumentsSnapshot }, "confirm", actual, signal);
  const decision = await abortable(security.permission.decide(request, security.promptUser), signal);
  if (decision === "deny") { security.permission.rememberDenied(request); throw new Error("Execution command approval was denied; command did not run."); }
  return { valid: async () => {
    signal?.throwIfAborted();
    if (realpathSync(cwd) !== actual) return false;
    const current = await repositoryIdentity(identity.root, signal, actual);
    return current.root === identity.root && current.fingerprint === identity.fingerprint;
  } };
}
