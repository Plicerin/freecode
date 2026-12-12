import { z } from "zod";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, win32 } from "node:path";
import { subprocessEnv } from "../utils/subprocess";
import type { Tool, ToolContext, ToolResult } from "./types";

export interface ProcessIdentity {
  pid: number;
  parentPid: number;
  name: string;
  executable: string;
  startTicks: string;
  startedAt: string;
}
export interface ProcessBackend {
  inspect(pid: number, descendants: boolean, ctx: ToolContext): Promise<ProcessIdentity[]>;
  stop(targets: readonly ProcessIdentity[], force: boolean, ctx: ToolContext): Promise<ToolResult>;
}
const schema = z.object({ pid: z.number().int().min(5).max(2147483647), descendants: z.boolean().default(false), force: z.boolean().default(false) }).strict();
const execFileAsync = promisify(execFile);
const POWERSHELL_TIMEOUT_MS = 15000;

// Avoid machine-wide module discovery on cold Windows runners. Both scripts
// use JSON, and only inspection needs the built-in CIM module.
const preamble = String.raw`
$ErrorActionPreference = 'Stop'
$PSModuleAutoLoadingPreference = 'None'
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1"
`;

export function processInventoryQuery(pid: number, descendants: boolean): string {
  const id = schema.shape.pid.parse(pid);
  const query = "SELECT ProcessId, ParentProcessId FROM Win32_Process";
  return descendants ? query : query + " WHERE ProcessId = " + id;
}

// A fixed script queries identities. It never executes model-provided PowerShell.
const inspectionScript = (pid: number, descendants: boolean): string => `
${preamble}
Import-Module "$PSHOME\\Modules\\CimCmdlets\\CimCmdlets.psd1"
$rootId = ${pid}
$inventory = @(Get-CimInstance -Query '${processInventoryQuery(pid, descendants)}')
$ids = [System.Collections.Generic.List[int]]::new(); $ids.Add($rootId)
${descendants ? `for ($i = 0; $i -lt $ids.Count; $i++) {
  foreach ($item in $inventory) { if ([int]$item.ParentProcessId -eq $ids[$i] -and -not $ids.Contains([int]$item.ProcessId)) { $ids.Add([int]$item.ProcessId) } }
  if ($ids.Count -gt 256) { throw 'Process tree exceeds the 256-process inspection limit.' }
}` : ""}
$result = @(foreach ($idValue in $ids) {
  $p = [System.Diagnostics.Process]::GetProcessById($idValue)
  try {
    $null = $p.Handle
    $path = $p.MainModule.FileName
    $started = $p.StartTime.ToUniversalTime()
    $parent = @($inventory | Where-Object { [int]$_.ProcessId -eq $idValue })
    if (-not $path -or $parent.Count -ne 1) { throw 'Cannot establish executable and parent identity.' }
    @{ pid=$idValue; parentPid=[int]$parent[0].ParentProcessId; name=$p.ProcessName; executable=$path; startTicks=$started.Ticks.ToString(); startedAt=$started.ToString('o') }
  } finally { $p.Dispose() }
})
ConvertTo-Json -InputObject $result -Depth 4 -Compress
`;

async function powershell(operation: "inspection" | "stop", script: string, ctx: ToolContext): Promise<string> {
  if (process.platform !== "win32") throw new Error("ProcessStop currently requires Windows. Stop processes manually on other platforms; host Shell termination remains blocked.");
  const executable = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  try {
    const { stdout } = await execFileAsync(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], {
      encoding: "utf8", windowsHide: true, timeout: POWERSHELL_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024,
      signal: ctx.signal, env: subprocessEnv(undefined, ctx.subprocess),
    });
    return stdout.trim().replace(/^\uFEFF/, "");
  } catch (error) {
    ctx.signal?.throwIfAborted();
    // Node's raw error includes the entire encoded script and target data.
    const timedOut = (error as { killed?: boolean }).killed;
    const status = timedOut ? "timed out after " + POWERSHELL_TIMEOUT_MS + "ms" : "failed";
    const effect = operation === "inspection" ? "No stop was issued." : "Process exit is unconfirmed.";
    throw new Error("Windows process " + operation + " " + status + ". " + effect);
  }
}

const windowsBackend: ProcessBackend = {
  async inspect(pid, descendants, ctx) {
    return JSON.parse(await powershell("inspection", inspectionScript(pid, descendants), ctx));
  },
  async stop(targets, force, ctx) {
    const encoded = Buffer.from(JSON.stringify(targets), "utf8").toString("base64");
    // Open and retain handles BEFORE checking identities. Kill() uses the held
    // process handle, preventing a recycled numeric PID from becoming the target.
    const script = `
${preamble}
$expected = @([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}')) | ConvertFrom-Json)
$held = [System.Collections.Generic.List[System.Diagnostics.Process]]::new()
$stopped = [System.Collections.Generic.List[int]]::new()
try {
  foreach ($target in $expected) {
    $p = [System.Diagnostics.Process]::GetProcessById([int]$target.pid)
    $held.Add($p); $null = $p.Handle
    if ($p.StartTime.ToUniversalTime().Ticks.ToString() -ne $target.startTicks -or
        -not [String]::Equals($p.MainModule.FileName, $target.executable, [StringComparison]::OrdinalIgnoreCase)) {
      throw 'Process identity changed after approval; nothing was stopped.'
    }
    ${force ? "" : "if ($p.MainWindowHandle -eq [IntPtr]::Zero) { throw 'This process has no main window. A force-stop needs a separate approval with force:true.' }"}
  }
  for ($i = $held.Count - 1; $i -ge 0; $i--) {
    $p = $held[$i]
    ${force ? "$p.Kill(); $stopped.Add($p.Id)" : "if (-not $p.CloseMainWindow()) { throw 'The application did not accept a close request.' }; $stopped.Add($p.Id)"}
  }
  @{ ok=$true; pids=@($stopped); status='${force ? "termination requested" : "window close requested"}' } | ConvertTo-Json -Compress
} catch {
  @{ ok=$false; pids=@($stopped); error=$_.Exception.Message } | ConvertTo-Json -Compress
} finally { foreach ($p in $held) { $p.Dispose() } }
`;
    const result = JSON.parse(await powershell("stop", script, ctx));
    return { ok: result.ok === true, output: JSON.stringify(result), error: result.error,
      metadata: { processes: targets, affectedPids: result.pids, exitConfirmed: false } };
  },
};

export function validateProcessIdentities(targets: readonly ProcessIdentity[], pid: number, descendants: boolean): void {
  if (!targets.length || targets.length > 256 || targets[0]?.pid !== pid || !descendants && targets.length !== 1) throw new Error("Invalid process inventory; nothing was stopped.");
  const seen = new Set<number>();
  for (const target of targets) {
    if (!Number.isSafeInteger(target.pid) || target.pid < 5 || target.pid > 2147483647 || !Number.isSafeInteger(target.parentPid) || target.parentPid < 0 || target.pid === process.pid || target.pid === process.ppid || seen.has(target.pid) ||
        !win32.isAbsolute(target.executable) || !/^\d{10,}$/.test(target.startTicks) || !target.name || !Number.isFinite(Date.parse(target.startedAt)) ||
        seen.size > 0 && !seen.has(target.parentPid)) throw new Error("Cannot safely verify this process identity/tree; nothing was stopped.");
    seen.add(target.pid);
  }
}

export function createProcessStopTool(backend: ProcessBackend = windowsBackend): Tool<z.infer<typeof schema>> {
  return {
    name: "ProcessStop", permission: "danger", schema,
    description: "Close or force-stop an exact Windows process PID only when the user explicitly requests it. Defaults: request a graceful window close, no descendants. Each call inspects executable/start time and requires fresh approval; Shell grants and bypass do not authorize it. force:true and descendants:true must be visible in the approval. Not available inside Docker or on non-Windows hosts.",
    async prepareApproval(args, ctx) {
      if (ctx.subprocess?.sandbox && ctx.subprocess.sandbox.mode !== "off") throw new Error("ProcessStop cannot target host processes from a sandboxed run.");
      const targets = structuredClone(await backend.inspect(args.pid, args.descendants, ctx));
      validateProcessIdentities(targets, args.pid, args.descendants);
      const preview = { ...args, targets, scope: "One-time process-stop approval only. No reusable grant. Only these verified process identities are targeted; newly created descendants are not included.", effect: args.force ? "Force termination; unsaved work may be lost." : "Request a graceful main-window close; this does not confirm exit." };
      let consumed = false;
      return { preview, run: async () => {
        if (consumed) return { ok: false, output: "", error: "Process-stop approval was already consumed." };
        consumed = true;
        ctx.signal?.throwIfAborted();
        try {
          const current = await backend.inspect(args.pid, args.descendants, ctx);
          if (JSON.stringify(current) !== JSON.stringify(targets)) return { ok: false, output: "", error: "Process identity or descendants changed after approval; nothing was stopped. Request a new approval." };
          return await backend.stop(targets, args.force, ctx);
        } catch (error) { return { ok: false, output: "", error: String((error as Error).message ?? error) }; }
      } };
    },
    async run() { return { ok: false, output: "", error: "ProcessStop requires a prepared identity snapshot and one-time approval through the agent dispatcher." }; },
  };
}
