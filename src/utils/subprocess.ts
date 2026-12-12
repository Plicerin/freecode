import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { join } from "node:path";
import type { SandboxConfig } from "../config/schema";
import { prepareDockerSandbox, type SandboxLaunch, type SandboxReview } from "./docker-sandbox";

export interface SubprocessPolicy { inheritEnv?: string[]; timeoutMs?: number; sandbox?: SandboxConfig; /** Host-selected runtime root, never loaded from settings. */ projectRoot?: string }
const BASE_ENV = new Set(["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "PROGRAMFILES", "PROGRAMW6432", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "COLORTERM", "NO_COLOR", "FORCE_COLOR", "TZ", "USER", "USERNAME", "LOGNAME", "OS", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE"]);

/** Parent credentials and interpreter startup controls are not inherited.
 * User-selected names and explicit per-command values are deliberate opt-ins. */
export function subprocessEnv(overrides: NodeJS.ProcessEnv = {}, policy: SubprocessPolicy = {}, parent: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const allowed = new Set([...BASE_ENV, ...(policy.inheritEnv ?? []).map((name) => name.toUpperCase())]);
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(parent)) if (allowed.has(name.toUpperCase()) && value !== undefined) env[name] = value;
  for (const [name, value] of Object.entries(overrides)) {
    if (process.platform === "win32") for (const old of Object.keys(env)) if (old.toUpperCase() === name.toUpperCase()) delete env[old];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

const stopping = new WeakMap<ChildProcess, Promise<void>>();
const grouped = new WeakSet<ChildProcess>();
const sandboxes = new WeakMap<ChildProcess, SandboxLaunch>();

/** Wait for the same idempotent cleanup started by the close listener. */
export async function sandboxResult(child: ChildProcess): Promise<SandboxReview> {
  return await sandboxes.get(child)?.stop() ?? {};
}

/** Kill the owned process group on Unix, or the complete process tree on Windows.
 * Escaped/new-session descendants still require an OS sandbox to contain. */
export function terminateSubprocess(child: ChildProcess): Promise<void> {
  const previous = stopping.get(child);
  if (previous) return previous;
  const result = (async () => {
    await sandboxes.get(child)?.stop();
    await new Promise<void>((resolve) => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
      const finish = () => { clearTimeout(timer); child.removeListener("close", finish); resolve(); };
      const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} child.stdout?.destroy(); child.stderr?.destroy(); child.stdin?.destroy(); finish(); }, 3000);
      child.once("close", finish);
      if (process.platform === "win32") {
        const file = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
        try {
          const killer = spawn(file, ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, env: subprocessEnv() });
          const fallback = () => { try { child.kill("SIGKILL"); } catch {} };
          killer.once("error", fallback);
          killer.once("exit", fallback);
        } catch { try { child.kill("SIGKILL"); } catch {} }
      } else {
        try { if (grouped.has(child)) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); }
        catch { try { child.kill("SIGKILL"); } catch {} }
      }
    });
  })();
  stopping.set(child, result);
  return result;
}

export async function spawnSubprocess(file: string, args: readonly string[], options: SpawnOptions & { policy?: SubprocessPolicy; reviewChanges?: boolean; beforeStart?: () => Promise<void> } = {}): Promise<ChildProcess> {
  const { signal, policy, reviewChanges, beforeStart, ...rest } = options;
  signal?.throwIfAborted();
  let sandbox: SandboxLaunch | undefined;
  let env = subprocessEnv(options.env, policy);
  let invocation = { file, args: [...args], shell: rest.shell };
  if (policy?.sandbox && policy.sandbox.mode !== "off") {
    const forwarded = new Set(["LANG", "LC_ALL", "LC_CTYPE", "TERM", "COLORTERM", "NO_COLOR", "FORCE_COLOR", "TZ", ...(policy.inheritEnv ?? []), ...Object.keys(options.env ?? {})].map((name) => name.toUpperCase()));
    const childEnv = Object.fromEntries(Object.entries(env).filter(([name]) => forwarded.has(name.toUpperCase())));
    sandbox = await prepareDockerSandbox(policy.sandbox, { signal, file, args, shell: rest.shell, cwd: String(rest.cwd ?? process.cwd()), projectRoot: policy.projectRoot ?? String(rest.cwd ?? process.cwd()) }, childEnv, subprocessEnv());
    invocation = { file: sandbox.file, args: sandbox.args, shell: false }; env = sandbox.env;
    if (signal?.aborted) { await sandbox.stop(); signal.throwIfAborted(); }
  }
  try { await beforeStart?.(); signal?.throwIfAborted(); }
  catch (error) { await sandbox?.stop(); throw error; }
  let child: ChildProcess;
  try { child = spawn(invocation.file, invocation.args, { ...rest, shell: invocation.shell, env, windowsHide: true, detached: process.platform !== "win32" }); }
  catch (error) { void sandbox?.stop(); throw error; }
  // Attach before yielding: a missing executable can emit error on nextTick,
  // before an async caller can install its own listener.
  const ready = new Promise<void>((done, fail) => { child.once("spawn", () => done()); child.once("error", fail); });
  child.on("error", () => {});
  if (sandbox) { const owned = sandbox; sandboxes.set(child, owned); child.once("close", (code) => { void owned.stop(reviewChanges && code === 0 && !signal?.aborted); }); }
  if (process.platform !== "win32") grouped.add(child);
  const abort = () => { void terminateSubprocess(child); };
  if (signal) {
    signal.addEventListener("abort", abort, { once: true });
    child.once("close", () => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
  }
  try { await ready; } catch (error) { await sandbox?.stop(); throw error; }
  return child;
}
