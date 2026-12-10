import { approvalAudit, type ApprovalObserver } from "./approval-audit";
import { isShellTool } from "../tools/shell-contract";
import type { PermissionMode } from "../config/schema";
import { createHash } from "node:crypto";
import { grantTool, parseProjectToolGrant, projectToolGrantKey, isPersistableGrant } from "../config/permission-grants";
import { relative, isAbsolute } from "node:path";
import { abortable } from "../utils/abort";
import { ApprovalGate } from "./approval-gate";
import { canonicalPath, resolveAccessPolicy, toolPath, toolScopeViolation, type AccessPolicy, type PermissionScopes } from "./scope";

export type ApprovalDecision = "allow" | "deny" | "allow-always" | "allow-session" | "allow-tool-session" | "allow-tool-project";

export interface ApprovalRequest {
  readonly tool: string;
  /** Complete serialized arguments; never a truncated authorization identity. */
  readonly argsSummary: string;
  readonly reason?: string;
  readonly cwd?: string;
  readonly signal?: AbortSignal;
}

export type ApprovalCallback = (req: ApprovalRequest) => Promise<ApprovalDecision> | ApprovalDecision;

export interface PermissionEngine {
  readonly mode: PermissionMode;
  readonly projectRoot: string;
  readonly audit?: ApprovalObserver;
  canGrantTool(req: ApprovalRequest): boolean;
  listGrants(): Array<{ tool: string; scope: string; duration: "session" | "project" }>;
  revoke(tool?: string): void;
  /** Change the mode WITHOUT losing remembered grants/denials — so switching
   *  provider/model (which re-resolves config) never forgets your approvals. */
  setMode(mode: PermissionMode): void;
  decide(req: ApprovalRequest, prompt: ApprovalCallback): Promise<ApprovalDecision>;
  rememberDenied(req: ApprovalRequest): void;
  isDenied(req: ApprovalRequest): boolean;
  checkScope(req: ApprovalRequest): string | undefined;
  readonly accessPolicy: AccessPolicy | undefined;
  setScopes(scopes?: PermissionScopes): void;
}

/** Optional persistence for "allow always" grants so they survive a relaunch —
 *  in-memory grants reset every launch, which reads as "permissions don't stick".
 *  load() returns scoped resource keys and explicit versioned project-tool grants.
 *  Bare/legacy tool-wide strings never authorize anything. */
export interface GrantStore {
  load(): string[];
  persist(grant: string): unknown;
  revoke?(tool?: string): void;
}

const SAFE_TOOLS = new Set(["FileRead", "Glob", "Grep", "ViewImage", "Skill"]);

function argumentsOf(req: ApprovalRequest): Record<string, unknown> {
  try {
    const args: unknown = JSON.parse(req.argsSummary);
    return args && typeof args === "object" && !Array.isArray(args) ? args as Record<string, unknown> : {};
  } catch { return {}; }
}

/** The same complete argument snapshot is used for scope checks and approval. */
export function createApprovalRequest(tool: string, args: unknown, reason: string, cwd: string, signal?: AbortSignal): ApprovalRequest {
  return Object.freeze({ tool, argsSummary: JSON.stringify(args, null, 2), reason, cwd, signal });
}

export function approvalGrantKey(req: ApprovalRequest): string {
  const cwd = req.cwd ?? process.cwd();
  const args = argumentsOf(req);
  const path = toolPath(req.tool, args, cwd);
  try {
    if (path) return `${req.tool}::${canonicalPath(path)}`;
    if (req.tool === "WebFetch" && typeof args.url === "string") return `${req.tool}::${new URL(args.url).origin}`;
  } catch { /* Invalid/unresolvable resources are rejected by checkScope. */ }
  // Shell, search queries, and external tools grant only the exact arguments.
  return `${req.tool}::${createHash("sha256").update(`${cwd}\n${req.argsSummary}`).digest("hex")}`;
}

/** Map an approval keypress to a decision. Convention (matches other CLIs):
 *  y = once, r = resource/session, s = tool/session, p = tool/project.
 *  a retains the legacy scoped-resource behavior; n/d/esc deny.
 *  Returns null for any other key so the handler ignores it. */
export function approvalDecisionForKey(input: string | undefined, escape: boolean): ApprovalDecision | null {
  const k = input?.trim().toLowerCase();
  if (k === "y") return "allow";
  if (k === "a") return "allow-always"; // compatible with older callers
  if (k === "r") return "allow-session";
  if (k === "s") return "allow-tool-session";
  if (k === "p") return "allow-tool-project";
  if (k === "n" || k === "d" || escape) return "deny";
  return null;
}

function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\");
}

export function createPermissionEngine(mode: PermissionMode, opts?: { grants?: GrantStore; cwd?: string; scopes?: PermissionScopes; audit?: ApprovalObserver }): PermissionEngine {
  const denied = new Set<string>();
  const allowed = new Set<string>();
  const saved = new Set<string>();
  const grants = opts?.grants;
  const cwd = opts?.cwd ?? process.cwd();
  const projectRoot = canonicalPath(cwd);
  const gate = new ApprovalGate();
  if (grants) for (const key of grants.load()) {
    const project = parseProjectToolGrant(key);
    if (isPersistableGrant(key) && (!project || project.root === projectRoot)) { allowed.add(key); saved.add(key); }
  }
  const key = (req: ApprovalRequest) => `${req.cwd ?? cwd}::${req.tool}::${req.argsSummary}`;
  let currentMode = mode;
  let policy = resolveAccessPolicy(cwd, opts?.scopes);
  const checkScope = (req: ApprovalRequest): string | undefined => currentMode === "bypass"
    ? undefined : toolScopeViolation(req.tool, argumentsOf(req), req.cwd ?? cwd, policy);
  const toolKey = (req: ApprovalRequest): string | undefined => {
    if (req.tool === "ProcessStop") return;
    try {
      if (!within(projectRoot, canonicalPath(req.cwd ?? cwd))) return;
      if (!/^[a-zA-Z0-9_.:-]{1,256}$/.test(req.tool)) return;
      const args = argumentsOf(req);
      const path = toolPath(req.tool, args, req.cwd ?? cwd);
      if (path && !within(projectRoot, canonicalPath(path))) return;
      // Changing subprocess policy, including switching Docker off, requires new consent.
      const subprocess = args.subprocess && typeof args.subprocess === "object" && !Array.isArray(args.subprocess) ? { ...args.subprocess as Record<string, unknown> } : {};
      // The agent injects its root, while manual verification receives user policy.
      // The canonical project key already binds roots inside this project. Keep an
      // unexpected outside root in the boundary so it cannot reuse prior consent.
      if (typeof subprocess.projectRoot === "string" && within(projectRoot, canonicalPath(subprocess.projectRoot))) delete subprocess.projectRoot;
      const boundary = createHash("sha256").update(JSON.stringify(isShellTool(req.tool) ? [subprocess, args.sandboxBoundary ?? "off: host execution", args.shell ?? null] : [])).digest("hex");
      return projectToolGrantKey({ root: projectRoot, tool: req.tool, boundary });
    } catch { return; }
  };
  return {
    projectRoot,
    audit: opts?.audit,
    get mode() { return currentMode; },
    setMode(value) { currentMode = value; },
    get accessPolicy() { return currentMode === "bypass" ? undefined : policy; },
    setScopes(scopes) { policy = resolveAccessPolicy(cwd, scopes); },
    checkScope,
    canGrantTool(req) { return !!toolKey(req); },
    listGrants() { return [...allowed].map((key) => ({ tool: grantTool(key), scope: parseProjectToolGrant(key) ? `all calls in ${projectRoot}` : key.slice(key.indexOf("::") + 2), duration: saved.has(key) ? "project" : "session" })); },
    revoke(tool) {
      grants?.revoke?.(tool); // Leave current grants intact if saving revocation fails.
      for (const key of allowed) if (!tool || grantTool(key) === tool) { allowed.delete(key); saved.delete(key); }
      if (!tool) denied.clear();
      else for (const identity of denied) if (identity.includes(`::${tool}::`)) denied.delete(identity);
    },
    async decide(req, cb) {
      const finish = approvalAudit(req, opts?.audit, currentMode);
      try { return await gate.run(async () => {
        if (req.tool === "ProcessStop") {
          if (checkScope(req) || denied.has(key(req))) return finish("deny", "scope-or-denial");
          const decision = await abortable(Promise.resolve(cb(req)), req.signal);
          req.signal?.throwIfAborted();
          return finish(decision === "allow" ? "allow" : "deny", decision === "allow" || decision === "deny" ? "prompt-once" : "invalid-reusable-decision");
        }
        if (currentMode === "bypass") return finish("allow", "bypass");
        if (checkScope(req) || denied.has(key(req))) return finish("deny", "scope-or-denial");
        const scopedRequest = req.cwd ? req : { ...req, cwd };
        const resource = approvalGrantKey(scopedRequest);
        const tool = toolKey(scopedRequest);
        if (allowed.has(resource) || tool && allowed.has(tool)) return finish("allow", allowed.has(resource) ? "resource-grant" : "tool-grant");
        if (currentMode === "auto" && req.reason === "safe" && SAFE_TOOLS.has(req.tool)) return finish("allow", "safe-tool");
        const decision = await abortable(Promise.resolve(cb(req)), req.signal);
        req.signal?.throwIfAborted();
        if (decision === "allow-tool-session" || decision === "allow-tool-project") {
          if (!tool) throw new Error("Tool-wide approval is limited to this project; approve the external resource separately.");
          if (decision === "allow-tool-project") {
            if (!grants || grants.persist(tool) === false) throw new Error("Could not save this tool approval. Choose a session approval or check the user permission store.");
            saved.add(tool);
          }
          allowed.add(tool); finish(decision, "prompt"); return "allow";
        }
        if (decision === "allow-always" || decision === "allow-session") {
          if (decision === "allow-always" && isPersistableGrant(resource) && grants) {
            if (grants.persist(resource) === false) throw new Error("Could not save this resource approval. Choose a session approval or check the user permission store.");
            saved.add(resource);
          }
          allowed.add(resource); finish(decision, "prompt"); return "allow";
        }
        return finish(decision, "prompt");
      }, req.signal); } catch (error) {
        finish("deny", req.signal?.aborted ? "aborted" : "error", String((error as Error).message ?? error));
        throw error;
      }
    },
    rememberDenied(req) { denied.add(key(req)); },
    isDenied(req) { return denied.has(key(req)); },
  };
}
