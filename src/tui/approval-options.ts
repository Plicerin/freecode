import { approvalPreviewText } from "./approval-preview";
import { isShellTool } from "../tools/shell-contract";
import { approvalGrantKey, type ApprovalRequest } from "../permissions/modes";
import { isPersistableGrant } from "../config/permission-grants";

/** Shared text for the real REPL and tests; scope and lifetime are explicit. */
export function approvalOptions(req: ApprovalRequest, canGrantTool = true): { lines: string[]; warning?: string } {
  if (req.tool === "ProcessStop") return { lines: ["[y] approve stopping only these process identities once", "[n] deny this call · Esc stop the task"], warning: "No session, project or bypass approval applies. Verify the executable, start time, force option and descendants before approving." };
  const trust = req.tool === "RepositoryTrust";
  const lines = [trust ? "[y] trust this snapshot once" : "[y] approve this call once", trust ? "[r] trust this snapshot for this session" : "[r] repeat this resource/exact command for this session"];
  if (trust || isPersistableGrant(approvalGrantKey(req))) lines.push(trust ? "[a] save trust for this snapshot" : "[a] always approve this resource (saved for this project)");
  if (canGrantTool || trust) {
    lines.push(trust ? "[s] trust this project, including future edits, for this session" : `[s] approve ${req.tool} in this project for this session`);
    lines.push(trust ? "[p] always trust this project, including future edits (saved)" : `[p] always approve ${req.tool} in this project (saved)`);
  }
  lines.push("[n] deny this call · Esc stop the task");
  const warning = trust ? "Project trust does not approve commands. Snapshot checks still protect each dispatch." : isShellTool(req.tool) ? "S/P approve arbitrary shell commands. Host commands can access files/network outside the project; Docker applies only when configured." : req.tool === "Agent" ? "This approves Agent dispatch; subagent tools keep their own approvals." : undefined;
  return { lines, warning };
}

/** Keep the primary destructive target visible independently of the paged JSON. */
export function processStopSummary(req: ApprovalRequest): string | undefined {
  if (req.tool !== "ProcessStop") return;
  try {
    const args = JSON.parse(req.argsSummary), target = args.targets?.[0];
    if (!target) return "Process identity unavailable — deny this request.";
    const summary = `${args.force ? "FORCE STOP" : "Close window"}: ${target.name} · PID ${target.pid} · descendants ${args.targets.length - 1}\n${target.executable}\nStarted: ${target.startedAt}`;
    return approvalPreviewText({ ...req, argsSummary: summary });
  } catch { return "Process identity unavailable — deny this request."; }
}
