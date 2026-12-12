import type { ChildProcess } from "node:child_process";
import { createDeadline } from "../utils/abort";
import { closeSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { sandboxResult, spawnSubprocess, terminateSubprocess, type SubprocessPolicy } from "../utils/subprocess";
import { shellIdentity, prepareShellCommand, isDotnetGuiLaunch } from "./shell-contract";
import { createShellLog } from "./shell-logs";
export { normalizeForPowerShell, defaultWindowsShell } from "./shell-contract";
import type { Tool } from "./types";

const ArgsSchema = z.object({
  command: z.string().min(1),
  cwd: z.string().optional(),
  timeoutMs: z.number().int().positive().max(600_000).optional(),
  env: z.record(z.string(), z.string()).optional(),
  // Start a long-lived process (dev server, watcher, tunnel) DETACHED: returns
  // immediately with the pid + a log path instead of blocking until it exits.
  runInBackground: z.boolean().optional(),
});

const DEFAULT_ALLOW = [/.*/];
const DEFAULT_DENY: RegExp[] = [
  /\brm\s+-rf\s+\/(?:\s|$)/,
  /\bsudo\b/,
  /\bmkfs\b/,
  /\bdd\s+if=/,
  /\bcurl\b.*\|\s*(?:ba)?sh\b/,
  /\bwget\b.*\|\s*(?:ba)?sh\b/,
  /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
  /\bchmod\s+-R\s+777\s+\/(?:\s|$)/,
  // PowerShell catastrophic recursive delete of a drive root (defense-in-depth;
  // the permission prompt is the primary guard, so normal ./dir deletes are fine).
  /\bRemove-Item\b[^|\n]*-Recurse\b[^|\n]*-Force\b[^|\n]*\b[A-Za-z]:\\?(?:\s|$)/i,
];

export interface BashToolOptions {
  subprocess?: SubprocessPolicy;
  allow?: RegExp[];
  deny?: RegExp[];
  maxOutputBytes?: number;
  /** Override the Windows shell (default powershell.exe). */
  shellPath?: string;
}

const IS_WINDOWS = process.platform === "win32";

// Commands run non-interactively, so a wizard that waits on stdin would hang
// forever without this backstop. The model can override per-call up to the cap.
const DEFAULT_TIMEOUT_MS = 120_000;

// How long a backgrounded process must stay alive before we call it "started".
// It must comfortably exceed shell cold-start. Windows security scanning and
// PowerShell profiles can delay an immediate failure by several seconds.
const STARTUP_GRACE_MS = IS_WINDOWS ? 1000 : 700;
const SHELL_READY_TIMEOUT_MS = IS_WINDOWS ? 15_000 : 5_000;

/** The shell the Bash tool executes in, for the system prompt and UX. */
export function bashShellName(policy?: SubprocessPolicy): string { return shellIdentity(policy).display; }

/** Does a command look like a long-running server/watcher (one that never exits)?
 *  Used to give the RIGHT advice when a foreground run times out — a bigger
 *  timeout won't help; runInBackground:true is the fix. */
export function looksLikeLongRunningServer(command: string): boolean {
  return /\b(vite|next(\s+dev)?|nuxt|astro\s+dev|ng\s+serve|webpack(-dev)?-server|live-server|http\.server|uvicorn|gunicorn|flask\s+run|rails\s+s(erver)?|php\s+-S|(npm|pnpm|yarn|bun)\s+(run\s+)?(dev|start|serve|watch))\b/i.test(command);
}


/**
 * Build the spawn invocation for a command. On Windows we run PowerShell
 * explicitly (shell:true would use cmd.exe, which rejects PowerShell syntax) —
 * preferring pwsh 7 and translating common bash-isms; on Unix we let the default
 * shell interpret the command string.
 */
export function spawnArgs(command: string, shellPath?: string, policy?: SubprocessPolicy): { file: string; args: string[]; useShell: boolean } {
  const plan = prepareShellCommand(command, policy, shellPath);
  return { file: plan.shell.executable, args: plan.shell.kind === "powershell" ? ["-NoProfile", "-NonInteractive", "-Command", plan.effectiveCommand] : ["-c", plan.effectiveCommand], useShell: false };
}

interface RunCtx {
  subprocess?: SubprocessPolicy;
  cwd: string;
  signal?: AbortSignal;
}

/** Read the tail of a background log (the captured stdout/stderr), trimmed. */
function readLogTail(path: string, maxChars = 1500, omit?: string): string {
  try {
    const t = readFileSync(path, "utf8").replace(omit ?? /$^/, "").trim();
    return t.length > maxChars ? "…" + t.slice(-maxChars) : t;
  } catch {
    return "";
  }
}

/**
 * Launch a long-lived command in the background and return at once. stdout+stderr
 * are captured to a log file the model can read back; the child is unref'd and
 * NOT tied to ctx.signal, so it outlives the turn (the whole point — a dev server
 * must keep running) and runs for the rest of the session.
 *
 * NOT `detached: true`: on Windows a detached child does not inherit our file
 * descriptors, so the log captures nothing (and a crash looks like a clean exit).
 * We wait briefly to catch an immediate failure — and surface the captured output
 * (e.g. a Python traceback, "address already in use") right in the error, since a
 * shell wrapper often exits 0 even when the real command crashed.
 */
async function runDetached(
  args: z.infer<typeof ArgsSchema>,
  ctx: RunCtx,
  shellPath?: string,
): Promise<{ ok: boolean; output: string; error?: string; metadata?: Record<string, unknown> }> {
  let logPath: string, fd: number;
  try { const log = createShellLog(ctx.cwd); logPath = log.path; fd = log.fd; }
  catch (err) { return { ok: false, output: "", error: `Could not open background log: ${String(err)}` }; }
  // Emit a private readiness marker after the shell has initialized, then start
  // the requested command. The grace period begins at this marker, not at spawn,
  // so a slow PowerShell cold-start cannot make an immediate crash look healthy.
  const readyMarker = `__FREECODE_READY_${process.pid}_${Math.random().toString(36).slice(2)}__`;
  const wrapped = IS_WINDOWS
    ? `Write-Output '${readyMarker}'; ${args.command}`
    : `printf '%s\\n' '${readyMarker}'; ${args.command}`;
  const inv = spawnArgs(wrapped, shellPath, ctx.subprocess);
  let child: ChildProcess;
  try {
    child = await spawnSubprocess(inv.file, inv.args, {
      shell: inv.useShell,
      cwd: args.cwd ?? ctx.cwd,
      env: args.env,
      policy: ctx.subprocess,
      stdio: ["ignore", fd, fd], // no stdin; stdout+stderr → log file
    });
  } finally {
    // spawn duplicates/inherits the descriptor; the parent must release its copy.
    try { closeSync(fd); } catch { /* already closed */ }
  }
  const pid = child.pid;
  const stopHint = `ProcessStop with pid:${pid} (fresh one-time approval required; Windows host only)`;

  return new Promise((resolve) => {
    let settled = false;
    let poll: ReturnType<typeof setInterval> | undefined;
    let grace: ReturnType<typeof setTimeout> | undefined;
    let readyDeadline: ReturnType<typeof setTimeout> | undefined;
    const finish = (r: { ok: boolean; output: string; error?: string; metadata?: Record<string, unknown> }): void => {
      if (settled) return;
      settled = true;
      if (poll) clearInterval(poll);
      if (grace) clearTimeout(grace);
      if (readyDeadline) clearTimeout(readyDeadline);
      resolve(r);
    };
    child.on("error", (err) => finish({ ok: false, output: "", error: `Failed to start background process: ${err.message}` }));
    const onEarlyExit = (code: number | null): void => {
      // The child's final writes may not be flushed to the log the instant it
      // exits, so poll briefly for output before giving up (otherwise a real
      // crash can be reported as "no output" — both a UX miss and a test flake).
      let tries = 0;
      const attempt = (): void => {
        const tail = readLogTail(logPath, 1500, readyMarker);
        if (!tail && tries < 4) { tries++; setTimeout(attempt, 90); return; }
        const why = tail ? `\n--- captured output ---\n${tail}` : " (no output was captured)";
        finish({
          ok: false,
          output: "",
          error: `The background command exited right away (exit code ${code}) instead of staying up.${why}`,
          metadata: { pid, logPath, background: true, readiness: "unknown" },
        });
      };
      setTimeout(attempt, 60);
    };
    child.on("exit", onEarlyExit);
    const markRunning = (): void => {
      child.unref();
      const tail = readLogTail(logPath, 600, readyMarker);
      finish({
        ok: true,
        output:
          `Started in background (pid ${pid}); still running at the startup check. This does not establish GUI readiness or task success.\n` +
          `Output → ${logPath}` +
          (tail ? `\n--- so far ---\n${tail}` : "  (nothing logged yet — read it with FileRead to check progress)") +
          `\nStop it with: ${stopHint}`,
        metadata: { pid, logPath, background: true, readiness: "unknown" },
      });
    };
    poll = setInterval(() => {
      try {
        if (readFileSync(logPath, "utf8").includes(readyMarker)) {
          clearInterval(poll);
          poll = undefined;
          grace = setTimeout(markRunning, STARTUP_GRACE_MS);
        }
      } catch { /* log may not be visible yet */ }
    }, 50);
    readyDeadline = setTimeout(() => {
      void terminateSubprocess(child);
      finish({
        ok: false,
        output: "",
        error: `The background shell did not become ready within ${SHELL_READY_TIMEOUT_MS}ms.`,
        metadata: { pid, logPath, background: true, readiness: "unknown" },
      });
    }, SHELL_READY_TIMEOUT_MS);
  });
}

export function createShellTool(opts: BashToolOptions = {}): Tool<z.infer<typeof ArgsSchema>> {
  const allow = opts.allow ?? DEFAULT_ALLOW;
  const deny = opts.deny ?? DEFAULT_DENY;
  const maxOutput = opts.maxOutputBytes ?? 200_000;

  const backgroundHelp = opts.subprocess?.sandbox?.mode === "docker"
    ? "Background execution is unavailable in sandbox mode. Use foreground commands with bounded timeouts."
    : "For a persistent dev server/watcher use runInBackground:true; it returns a pid and log path.";
  return {
    name: "Shell",
    shell: shellIdentity(opts.subprocess, opts.shellPath),
    description: `Execute a shell command in ${shellIdentity(opts.subprocess, opts.shellPath).display} (${shellIdentity(opts.subprocess, opts.shellPath).executable}). Use for git, npm, scripts, system inspection. Runs NON-INTERACTIVELY (no stdin) with a ${DEFAULT_TIMEOUT_MS / 1000}s default timeout — for scaffolders/installers pass non-interactive flags (e.g. --yes), and set timeoutMs for long jobs. ${backgroundHelp} Output is truncated if large.`,
    schema: ArgsSchema,
    permission: "confirm",
    async run(args, ctx) {
      args = { ...args, cwd: resolve(ctx.cwd, args.cwd ?? ".") };
      let plan;
      try { plan = prepareShellCommand(args.command, ctx.subprocess ?? opts.subprocess, opts.shellPath); }
      catch (error) { return { ok: false, output: "", error: String((error as Error).message ?? error) }; }
      if (!args.runInBackground && isDotnetGuiLaunch(args.command, resolve(args.cwd ?? ctx.cwd))) return { ok: false, output: "", error: "This dotnet run targets a persistent GUI application. Use runInBackground:true; a foreground timeout would request termination of its process tree and could close the app." };
      const execution = { ...plan, cwd: resolve(args.cwd ?? ctx.cwd) };
      const report = (result: import("./types").ToolResult): import("./types").ToolResult => ({ ...result, output: `[Shell: ${plan.shell.display}; ${plan.shell.platform}; ${plan.shell.boundary}]\n` + (plan.translated ? `Translated command: ${plan.effectiveCommand.slice(0, 4000)}${plan.effectiveCommand.length > 4000 ? " [full command in session metadata]" : ""}\n` : "") + result.output, metadata: { ...result.metadata, execution } });
      const selected = ctx.subprocess ?? opts.subprocess;
      ctx = { ...ctx, subprocess: selected && { ...selected, projectRoot: selected.projectRoot ?? ctx.cwd } };
      if (ctx.signal?.aborted) return { ok: false, output: "", error: "Interrupted before command start." };
      for (const re of deny) {
        if (re.test(args.command)) {
          return {
            ok: false,
            output: "",
            error: `Command denied by safety policy (matched: ${re})`,
          };
        }
      }
      const allowMatch = allow.some((re) => re.test(args.command));
      if (!allowMatch) {
        return { ok: false, output: "", error: "Command not in allowlist" };
      }
      if (args.runInBackground) {
        if (ctx.subprocess?.sandbox && ctx.subprocess.sandbox.mode !== "off") return { ok: false, output: "", error: "Background Shell is unavailable in sandbox mode. Use a foreground command with a bounded timeout." };
        try { return report(await runDetached(args, ctx, opts.shellPath)); }
        catch (error) { return report({ ok: false, output: "", error: `Failed to start background command: ${String(error)}` }); }
      }
      const timeoutMs = Math.min(args.timeoutMs ?? ctx.subprocess?.timeoutMs ?? DEFAULT_TIMEOUT_MS, ctx.subprocess?.timeoutMs ?? 600_000);
      const watch = createDeadline(ctx.signal, timeoutMs);
      let child: ChildProcess;
      try {
        const inv = spawnArgs(args.command, opts.shellPath, ctx.subprocess);
        child = await spawnSubprocess(inv.file, inv.args, { shell: inv.useShell, cwd: args.cwd ?? ctx.cwd, env: args.env, policy: ctx.subprocess, reviewChanges: true, beforeStart: ctx.beforeSubprocessStart, signal: watch.signal, stdio: ["ignore", "pipe", "pipe"] });
      } catch (error) { watch.clear(); return { ok: false, output: "", error: watch.timedOut() ? `Command timed out after ${timeoutMs}ms during sandbox startup.` : String((error as Error).message ?? error) }; }
      return new Promise((resolve) => {
        let stdout = "", stderr = "", stdoutBytes = 0, stderrBytes = 0;
        let settled = false;
        let forceTimer: ReturnType<typeof setTimeout> | undefined;
        const abortedMessage = () => watch.timedOut()
          ? `Command timed out after ${timeoutMs}ms. Process-tree termination was requested and may have closed the application.` + (looksLikeLongRunningServer(args.command) ? " Use runInBackground:true for a server when sandbox mode is off." : "")
          : "Interrupted. Process-tree termination was requested and may have closed the application.";
        const settle = (result: { ok: boolean; output: string; error?: string; metadata?: Record<string, unknown> }) => {
          if (settled) return; settled = true;
          watch.clear(); clearTimeout(forceTimer); watch.signal.removeEventListener("abort", onAbort); resolve(report(result));
        };
        const onAbort = () => {
          void terminateSubprocess(child);
          forceTimer ??= setTimeout(() => settle({ ok: false, output: stdout, error: abortedMessage() + (stderr ? `\n${stderr}` : "") }), 6500);
        };
        watch.signal.addEventListener("abort", onAbort, { once: true });
        if (watch.signal.aborted) onAbort();
        child.stdout?.on("data", (buf: Buffer) => { stdoutBytes += buf.length; if (stdoutBytes <= maxOutput) stdout += buf.toString("utf8"); });
        child.stderr?.on("data", (buf: Buffer) => { stderrBytes += buf.length; if (stderrBytes <= maxOutput) stderr += buf.toString("utf8"); });
        child.on("error", (error) => settle({ ok: false, output: stdout, error: error.message + (stderr ? `\n${stderr}` : "") }));
        child.on("close", async (code) => {
          const review = await sandboxResult(child);
          if (watch.signal.aborted) return settle({ ok: false, output: stdout, error: abortedMessage() + (stderr ? `\n${stderr}` : "") });
          if (review.error) return settle({ ok: false, output: stdout, error: review.error });
          const notice = review.patch ? "[Isolated workspace] Host unchanged. Review the patch before applying it manually: " + review.patch + "\n" : "";
          settle({ ok: code === 0, output: notice + stdout + (stderr ? `\n[stderr]\n${stderr}` : ""), error: code === 0 ? undefined : `exit code ${code}`, metadata: { ...(review.patch ? { reviewPatch: review.patch } : {}), exitCode: code, stdoutBytes, stderrBytes, truncated: stdoutBytes > maxOutput || stderrBytes > maxOutput } });
        });
      });
    },
  };
}

/** Backwards-compatible constructor; the advertised tool name is Shell. */
export const createBashTool = createShellTool;
