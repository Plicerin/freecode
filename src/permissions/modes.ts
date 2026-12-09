import type { PermissionMode } from "../config/schema";
import { createHash } from "node:crypto";
import { isPersistableGrant } from "../config/permission-grants";
import { canonicalPath, resolveAccessPolicy, toolPath, toolScopeViolation, type AccessPolicy, type PermissionScopes } from "./scope";

export type ApprovalDecision = "allow" | "deny" | "allow-always";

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
 *  load() returns scoped grant keys for this project folder. Only read-only
 *  tool::canonical-path grants persist; shell/web/external grants stay in memory. */
export interface GrantStore {
  load(): string[];
  persist(tool: string): void;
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
 *  y = yes (allow once), a = always (allow this tool from now on), n/d/esc = deny.
 *  Returns null for any other key so the handler ignores it. */
export function approvalDecisionForKey(input: string | undefined, escape: boolean): ApprovalDecision | null {
  const k = input?.trim().toLowerCase();
  if (k === "y") return "allow";
  if (k === "a") return "allow-always";
  if (k === "n" || k === "d" || escape) return "deny";
  return null;
}

export function createPermissionEngine(mode: PermissionMode, opts?: { grants?: GrantStore; cwd?: string; scopes?: PermissionScopes }): PermissionEngine {
  const denied = new Set<string>();
  const allowedTools = new Set<string>(); // "allow always" grants — live for the whole session
  const grants = opts?.grants;
  // Restore grants persisted in a prior session for this scope (per-project), so
  // "allow always" survives a relaunch instead of resetting every launch.
  if (grants) for (const t of grants.load()) if (isPersistableGrant(t)) allowedTools.add(t);

  const key = (r: ApprovalRequest) => `${r.cwd ?? opts?.cwd ?? process.cwd()}::${r.tool}::${r.argsSummary}`;
  let currentMode = mode;
  const cwd = opts?.cwd ?? process.cwd();
  let policy = resolveAccessPolicy(cwd, opts?.scopes);
  const checkScope = (req: ApprovalRequest): string | undefined => currentMode === "bypass"
    ? undefined : toolScopeViolation(req.tool, argumentsOf(req), req.cwd ?? cwd, policy);

  return {
    get mode() {
      return currentMode;
    },
    setMode(m) {
      currentMode = m;
    },
    get accessPolicy() { return currentMode === "bypass" ? undefined : policy; },
    setScopes(scopes) { policy = resolveAccessPolicy(cwd, scopes); },
    checkScope,
    async decide(req, cb) {
      if (currentMode === "bypass") return "allow";
      if (checkScope(req)) return "deny";
      if (denied.has(key(req))) return "deny";
      const scopedRequest = req.cwd ? req : { ...req, cwd };
      const grantKey = approvalGrantKey(scopedRequest);
      if (allowedTools.has(grantKey)) return "allow";
      if (currentMode === "auto" && req.reason === "safe" && SAFE_TOOLS.has(req.tool)) return "allow";
      // manual mode, or auto mode with a non-safe tool: ask the user.
      const decision = await cb(req);
      if (decision === "allow-always") {
        allowedTools.add(grantKey);
        if (isPersistableGrant(grantKey)) grants?.persist(grantKey);
        return "allow";
      }
      return decision;
    },
    rememberDenied(req) {
      denied.add(key(req));
    },
    isDenied(req) {
      return denied.has(key(req));
    },
  };
}
