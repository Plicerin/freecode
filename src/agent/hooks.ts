import { isShellTool } from "../tools/shell-contract";
import { spawnSubprocess, type SubprocessPolicy } from "../utils/subprocess";
import { spawnArgs } from "../tools/bash";
import { debug } from "../utils/debug";
import type { HooksConfig } from "../config/schema";
import { createDeadline } from "../utils/abort";

export type HookEvent = "PreToolUse" | "PostToolUse" | "Stop";

export interface HookOutcome {
  blocked: boolean;
  reason?: string;
}

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

const MAX_HOOK_OUTPUT = 64 * 1024;
const DEFAULT_HOOK_TIMEOUT_MS = 30_000;

async function runOne(command: string, payload: unknown, timeoutMs: number, cwd?: string, signal?: AbortSignal, policy?: SubprocessPolicy): Promise<RunResult> {
  const watch = createDeadline(signal, timeoutMs);
  const finish = (result: RunResult): RunResult => {
    watch.clear();
    return (watch.timedOut()
      ? { code: 1, stdout: result.stdout, stderr: `Hook timed out after ${timeoutMs}ms` }
      : result);
  };
  let child: Awaited<ReturnType<typeof spawnSubprocess>>;
  try {
    const inv = spawnArgs(command, undefined, policy);
    child = await spawnSubprocess(inv.file, inv.args, { shell: inv.useShell, signal: watch.signal, cwd, policy });
  } catch (e) {
    return finish({ code: 1, stdout: "", stderr: String(e) });
  }
  let settled = false;
  return new Promise((resolve) => {
    const settle = (result: RunResult): void => { if (settled) return; settled = true; resolve(finish(result)); };
    let stdout = "";
    let stderr = "";
    const append = (current: string, b: Buffer): string => (current + b.toString("utf8")).slice(0, MAX_HOOK_OUTPUT);
    child.stdout?.on("data", (b: Buffer) => { stdout = append(stdout, b); });
    child.stderr?.on("data", (b: Buffer) => { stderr = append(stderr, b); });
    child.on("error", (e) => settle({ code: 1, stdout, stderr: stderr + String(e) }));
    child.on("close", (code) => settle({ code: watch.signal.aborted ? 1 : code ?? 1, stdout, stderr }));
    child.stdin?.on("error", () => {}); // A cancellation can race the payload write.
    try {
      child.stdin?.write(JSON.stringify(payload));
      child.stdin?.end();
    } catch { /* ignore */ }
  });
}

/**
 * Run the hooks registered for an event, in order. For PreToolUse a non-zero
 * exit blocks the tool (the hook's stderr/stdout becomes the reason). Matchers
 * are regexes tested against the tool name.
 */
export async function runHooks(
  event: HookEvent,
  hooks: HooksConfig | undefined,
  payload: Record<string, unknown>,
  toolName?: string,
  signal?: AbortSignal,
  policy?: SubprocessPolicy,
): Promise<HookOutcome> {
  const entries = hooks?.[event] ?? [];
  for (const hook of entries) {
    if (hook.matcher && toolName !== undefined) {
      try {
        const matcher = new RegExp(hook.matcher);
        if (!matcher.test(toolName) && !(isShellTool(toolName) && matcher.test(toolName === "Shell" ? "Bash" : "Shell"))) continue;
      } catch {
        continue; // invalid matcher → treat as non-matching
      }
    }
    const cwd = typeof payload.cwd === "string" ? payload.cwd : undefined;
    const res = await runOne(hook.command, payload, Math.min(hook.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS, policy?.timeoutMs ?? 600_000), cwd, signal, policy);
    debug.log(`hook ${event}`, { command: hook.command, code: res.code });
    if (event === "PreToolUse" && res.code !== 0) {
      const reason = (res.stderr || res.stdout || `hook exited ${res.code}`).trim();
      return { blocked: true, reason };
    }
  }
  return { blocked: false };
}
