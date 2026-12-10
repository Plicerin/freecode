import { randomUUID } from "node:crypto";
import type { ApprovalCallback, ApprovalDecision, ApprovalRequest } from "./modes";

export interface ApprovalAudit {
  id: string;
  ts: string;
  phase: "requested" | "resolved";
  tool: string;
  argsSummary: string;
  cwd?: string;
  mode?: string;
  decision?: ApprovalDecision;
  source?: string;
  error?: string;
}
export type ApprovalObserver = (event: ApprovalAudit) => void;

export function approvalAudit(req: ApprovalRequest, observer?: ApprovalObserver, mode?: string) {
  const base = { id: randomUUID(), tool: req.tool, argsSummary: req.argsSummary, cwd: req.cwd, mode };
  observer?.({ ...base, ts: new Date().toISOString(), phase: "requested" });
  return (decision: ApprovalDecision, source: string, error?: string): ApprovalDecision => {
    observer?.({ ...base, ts: new Date().toISOString(), phase: "resolved", decision, source, error });
    return decision;
  };
}

/** Used by repository trust, whose snapshot/project decisions have separate storage. */
export function auditedPrompt(prompt: ApprovalCallback, observer?: ApprovalObserver): ApprovalCallback {
  return async (req) => {
    const finish = approvalAudit(req, observer);
    try { return finish(await prompt(req), "prompt"); }
    catch (error) { finish("deny", "error", String((error as Error).message ?? error)); throw error; }
  };
}
