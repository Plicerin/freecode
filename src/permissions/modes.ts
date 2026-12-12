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
  /** Register a final dispatch check whenever the decision relies on reusable consent. */
  decide(req: ApprovalRequest, prompt: ApprovalCallback, guard?: (valid: () => boolean) => void): Promise<ApprovalDecision>;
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
  // Exact argument identity for dispatch checks. Saved shell approvals also bind the project root.
  return `${req.tool}::${createHash("sha256").update(`${cwd}\n${req.argsSummary}`).digest("hex")}`;
}

/** Map an approval keypress to a decision. Convention (matches other CLIs):
 *  y = once, r = resource/session, s = session, p = saved project.
 *  Shell and Bash always narrow S/P to the exact reviewed command.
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
  const session = new Set<string>();
  const grants = opts?.grants;
  const cwd = opts?.cwd ?? process.cwd();
  const projectRoot = canonicalPath(cwd);
  const gate = new ApprovalGate();
  // Never copy saved grants into the session set. Read inside the approval gate,
  // including after waiting in the queue, and again at the point of dispatch.
  function savedGrants(): Set<string> {
    const saved = new Set<string>();
    try {
      for (const key of grants?.load() ?? []) {
        const project = parseProjectToolGrant(key);
        if (isPersistableGrant(key) && (!project || project.root === projectRoot)) saved.add(key);
      }
    } catch { saved.clear(); }
    return saved;
  }
  const key = (req: ApprovalRequest) => `${req.cwd ?? cwd}::${req.tool}::${req.argsSummary}`;
  let currentMode = mode;
  let policy = resolveAccessPolicy(cwd, opts?.scopes);
  const checkScope = (req: ApprovalRequest): string | undefined => currentMode === "bypass"
    ? undefined : toolScopeViolation(req.tool, argumentsOf(req), req.cwd ?? cwd, policy);
  const toolKey = (req: ApprovalRequest): string | undefined => {
    if (req.tool === "ProcessStop" || isShellTool(req.tool)) return;
    try {
      if (!within(projectRoot, canonicalPath(req.cwd ?? cwd))) return;
      if (!/^[a-zA-Z0-9_.:-]{1,256}$/.test(req.tool)) return;
      const args = argumentsOf(req);
      const path = toolPath(req.tool, args, req.cwd ?? cwd);
      if (path && !within(projectRoot, canonicalPath(path))) return;
      // Preserve the versioned identity of non-shell tools.
      const boundary = createHash("sha256").update("[]").digest("hex");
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
    listGrants() {
      const saved = savedGrants();
      return [...new Set([...session, ...saved])].map((key) => ({
        tool: grantTool(key),
        scope: parseProjectToolGrant(key) ? "all calls in " + projectRoot
          : isShellTool(grantTool(key)) ? "exact command and snapshot #" + key.slice(-12) : key.slice(key.indexOf("::") + 2),
        duration: saved.has(key) ? "project" as const : "session" as const,
      }));
    },
    revoke(tool) {
      grants?.revoke?.(tool);
      for (const key of session) if (!tool || grantTool(key) === tool || (isShellTool(tool) && isShellTool(grantTool(key)))) session.delete(key);
      if (!tool) denied.clear();
      else for (const identity of denied) if (identity.includes(`::${tool}::`)) denied.delete(identity);
    },
    async decide(req, cb, guard) {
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
        const scopedRequest = { ...req, cwd: req.cwd ?? cwd };
        const shell = isShellTool(req.tool);
        // The complete execution preview includes original and effective command,
        // shell, working directory, policy, arguments, and repository fingerprint.
        const resource = shell
          ? req.tool + "::command-v1:" + createHash("sha256").update(JSON.stringify([projectRoot, canonicalPath(scopedRequest.cwd), req.argsSummary])).digest("hex")
          : approvalGrantKey(scopedRequest);
        const tool = toolKey(scopedRequest);
        const saved = savedGrants();
        const track = (grant: string, persistent: boolean) => {
          guard?.(() => !denied.has(key(req)) && (persistent ? savedGrants().has(grant) : session.has(grant)));
        };
        for (const grant of [resource, tool]) {
          if (grant && (session.has(grant) || saved.has(grant))) {
            track(grant, !session.has(grant));
            return finish("allow", grant === resource ? "resource-grant" : "tool-grant");
          }
        }
        if (currentMode === "auto" && req.reason === "safe" && SAFE_TOOLS.has(req.tool)) return finish("allow", "safe-tool");
        const decision = await abortable(Promise.resolve(cb(req)), req.signal);
        req.signal?.throwIfAborted();
        const toolChoice = decision === "allow-tool-session" || decision === "allow-tool-project";
        if (toolChoice || decision === "allow-always" || decision === "allow-session") {
          const grant = toolChoice && !shell ? tool : resource;
          if (!grant || shell && toolChoice && !within(projectRoot, canonicalPath(scopedRequest.cwd))) {
            throw new Error("Reusable approval is limited to this project; approve the external resource separately.");
          }
          const persistent = decision === "allow-tool-project" ||
            (!shell && decision === "allow-always" && isPersistableGrant(grant) && !!grants);
          if (persistent) {
            if (!grants || grants.persist(grant) === false) throw new Error("Could not save this approval. Choose a session approval or check the user permission store.");
          } else session.add(grant);
          track(grant, persistent);
          finish(decision, shell && toolChoice ? "prompt-exact-command" : "prompt");
          return "allow";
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
