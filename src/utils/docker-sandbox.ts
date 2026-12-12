import { execFile, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";
import { stageWorkspace, writeReviewPatch } from "./sandbox-copy";
import { SandboxSchema, type SandboxConfig } from "../config/schema";

type DockerConfig = Extract<SandboxConfig, { mode: "docker" }>;
export interface SandboxReview { patch?: string; error?: string }
export interface SandboxLaunch {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  stop(review?: boolean): Promise<SandboxReview>;
}
interface Invocation { signal?: AbortSignal; file: string; args: readonly string[]; shell?: boolean | string; cwd: string; projectRoot: string }
interface DockerPlan { binary: string; prefix: string[]; create: string[]; name: string; directory: string; env: NodeJS.ProcessEnv }
const active = new Map<string, DockerPlan>();
const beneath = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
};

/** Never resolve a control executable from the command's project directory. */
export function dockerExecutable(configured: string | undefined, root: string): string {
  root = realpathSync.native(root);
  const usable = (path: string): boolean => {
    try { const actual = realpathSync.native(path); return isAbsolute(path) && lstatSync(actual).isFile() && !beneath(root, resolve(path)) && !beneath(root, actual); } catch { return false; }
  };
  if (configured) {
    if (!usable(configured)) throw new Error("Sandbox dockerPath must be an absolute executable outside the project.");
    return realpathSync.native(configured);
  }
  const name = process.platform === "win32" ? "docker.exe" : "docker";
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(directory)) continue;
    const path = join(directory, name);
    if (usable(path)) return realpathSync.native(path);
  }
  throw new Error("Docker sandbox is required, but a trusted Docker executable was not found. No host command ran.");
}

/** Pin a local daemon, ignoring Docker contexts, proxy settings, and remote hosts. */
function endpoint(): string {
  if (process.platform === "win32") return "npipe:////./pipe/docker_engine";
  const candidates = process.platform === "darwin"
    ? [join(homedir(), ".docker", "run", "docker.sock"), "/var/run/docker.sock"]
    : [...(process.env.XDG_RUNTIME_DIR && isAbsolute(process.env.XDG_RUNTIME_DIR) ? [join(process.env.XDG_RUNTIME_DIR, "docker.sock")] : []), "/var/run/docker.sock"];
  return `unix://${candidates.find((path) => existsSync(path)) ?? candidates[candidates.length - 1]}`;
}

// Match fs.promises.realpath in the copy inventory. On Windows the non-native
// synchronous implementation can preserve DOS short aliases (e.g. RUNNER~1).
function workspace(root: string, cwd: string, bind: boolean): { root: string; hostCwd: string; cwd: string } {
  root = realpathSync.native(resolve(root)); cwd = realpathSync.native(resolve(cwd));
  if (!beneath(root, cwd)) throw new Error("Sandbox working directory must stay inside the project.");
  if (resolve(root, "..") === root || beneath(root, realpathSync.native(homedir())) || beneath(root, realpathSync.native(tmpdir()))) throw new Error("Sandbox workspace cannot be a filesystem root or include your home directory or system temporary directory.");
  if (/[\r\n,]/.test(root)) throw new Error("Sandbox workspace paths containing commas or newlines are unsupported.");
  // A bound host socket/FIFO could bypass network isolation. Never follow links.
  let entries = 0;
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (++entries > 250000) throw new Error("Sandbox workspace safety inventory exceeded 250,000 entries.");
      if (entry.isSocket() || entry.isFIFO() || entry.isBlockDevice() || entry.isCharacterDevice()) throw new Error("Sandbox workspace contains a host IPC socket, pipe, or device.");
      if (entry.isSymbolicLink() && !beneath(root, realpathSync.native(join(directory, entry.name)))) throw new Error("Sandbox symbolic link points outside the workspace.");
      if (entry.isDirectory()) walk(join(directory, entry.name));
    }
  };
  if (bind) walk(root);
  return { root, hostCwd: cwd, cwd: "/workspace" + (relative(root, cwd) ? "/" + relative(root, cwd).split(sep).join("/") : "") };
}

/** Refuse engines that would silently ignore requested kernel restrictions. */
export function requireDockerCapabilities(value: unknown): void {
  const info = value as Record<string, unknown> | null;
  if (!info || info.OSType !== "linux" || !["MemoryLimit", "SwapLimit", "CpuCfsQuota", "PidsLimit"].every((key) => info[key] === true) || !Array.isArray(info.SecurityOptions) || !info.SecurityOptions.some((item) => typeof item === "string" && item.startsWith("name=seccomp"))) {
    throw new Error("Docker sandbox requires a Linux engine with memory/swap, CPU, PID limits, and seccomp enabled.");
  }
}

/** Pure argument construction: no shell interpolation, custom mounts, or flags. */
export function dockerCreateArguments(config: DockerConfig, root: string, cwd: string, name: string, envFile: string, file: string, args: readonly string[]): string[] {
  const uid = process.getuid?.() || 65534, gid = process.getgid?.() || 65534;
  const memory = `${config.memoryMb}m`;
  return ["create", "--name", name, "--label", "org.freecode.sandbox=true", "--pull=never", "--platform=linux", "--init", "--interactive", "--log-driver=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--network", config.network, "--memory", memory, "--memory-swap", memory, "--cpus", String(config.cpus), "--pids-limit", String(config.pidsLimit), "--ulimit", "nofile=1024:1024", "--user", `${uid}:${gid}`, "--tmpfs", `/tmp:rw,nosuid,nodev,size=${config.tmpMb}m,mode=1777`, "--mount", `type=bind,source=${root},target=/workspace,bind-recursive=disabled${config.workspace === "read-only" ? ",readonly" : ""}`, "--workdir", cwd, "--env-file", envFile, "--entrypoint", file, config.image, ...args];
}

function control(plan: DockerPlan, args: string[], signal?: AbortSignal, timeout = 10000): Promise<{ status: number; stdout: string; error?: Error | null }> {
  return new Promise((done) => {
    execFile(plan.binary, [...plan.prefix, ...args], { cwd: plan.directory, env: plan.env, shell: false, windowsHide: true, encoding: "utf8", timeout, maxBuffer: 1024 * 1024, signal }, (error, stdout) => done({ status: error ? 1 : 0, stdout, error }));
  });
}

async function discard(plan: DockerPlan, review?: () => Promise<string | undefined>): Promise<SandboxReview> {
  const result: SandboxReview = {};
  try {
    const removed = await control(plan, ["rm", "--force", "--volumes", plan.name], undefined, 3000);
    if (removed.status !== 0) result.error = "Could not confirm Docker cleanup. Check the sandbox containers.";
    else if (review) result.patch = await review();
  } catch (error) {
    result.error = "Cannot export sandbox changes. No changes were applied. " + String(error);
  } finally {
    active.delete(plan.name);
    try { rmSync(plan.directory, { recursive: true, force: true }); }
    catch { result.error = "Could not remove the private sandbox directory. Check " + plan.directory; }
  }
  return result;
}

// Best-effort cleanup on ordinary process exit. An OS crash/daemon outage still
// needs `docker ps --filter label=org.freecode.sandbox=true` and manual removal.
process.once("exit", () => {
  const end = Date.now() + 3000;
  for (const plan of active.values()) {
    if (Date.now() >= end) break;
    spawnSync(plan.binary, [...plan.prefix, "rm", "--force", "--volumes", plan.name], { cwd: plan.directory, env: plan.env, shell: false, windowsHide: true, stdio: "ignore", timeout: Math.max(1, end - Date.now()) });
    rmSync(plan.directory, { recursive: true, force: true });
  }
});

export async function prepareDockerSandbox(configValue: SandboxConfig, invocation: Invocation, childEnv: NodeJS.ProcessEnv, controlEnv: NodeJS.ProcessEnv): Promise<SandboxLaunch> {
  invocation.signal?.throwIfAborted();
  const config = SandboxSchema.parse(configValue);
  if (config.mode !== "docker") throw new Error("Docker sandbox configuration is required.");
  const locations = workspace(invocation.projectRoot, invocation.cwd, config.workspaceSource === "bind");
  const binary = dockerExecutable(config.dockerPath, locations.root);
  const directory = mkdtempSync(join(tmpdir(), "freecode-sandbox-"));
  const plan: DockerPlan = { binary, prefix: ["--host", endpoint(), "--config", directory], create: [], name: `freecode-${randomUUID()}`, directory, env: Object.fromEntries(Object.entries(controlEnv).filter(([key]) => !/^(DOCKER_|HTTP_PROXY$|HTTPS_PROXY$|ALL_PROXY$|NO_PROXY$)/i.test(key))) };
  try {
    writeFileSync(join(directory, "config.json"), "{}", { mode: 0o600 });
    const values = { ...childEnv, HOME: "/tmp", TMPDIR: "/tmp" };
    const lines: string[] = [];
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) continue;
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || /[\r\n\0]/.test(value)) throw new Error("Sandbox environment names/values cannot contain invalid names, NUL, or newlines.");
      lines.push(`${key}=${value}`);
    }
    const envFile = join(directory, "child.env"); writeFileSync(envFile, lines.join("\n") + "\n", { mode: 0o600 });
    const engine = await control(plan, ["info", "--format", "{{json .}}"], invocation.signal);
    if (engine.error || engine.status !== 0) throw new Error("Docker sandbox requires a running local Linux engine. No host command ran.");
    requireDockerCapabilities(JSON.parse(String(engine.stdout)));
    const inspect = await control(plan, ["image", "inspect", config.image], invocation.signal);
    if (inspect.error || inspect.status !== 0) throw new Error("Docker sandbox requires a running local Linux engine and the pinned image already cached. No host command ran.");
    const images = JSON.parse(String(inspect.stdout)) as Array<{ Os?: string; Config?: { Volumes?: Record<string, unknown> } }>;
    if (images.length !== 1 || images[0]?.Os !== "linux" || Object.keys(images[0]?.Config?.Volumes ?? {}).length) throw new Error("Sandbox image must be Linux and must not declare additional writable volumes.");
    let file = invocation.file, args = [...invocation.args];
    if (invocation.shell) { if (invocation.shell !== true) throw new Error("Custom host shells are unsupported in Docker sandbox mode."); args = ["-c", file]; file = "/bin/sh"; }
    const mapped = (value: string): string => {
      if (!isAbsolute(value)) return value;
      // MCP arguments can use either the project spelling supplied by the
      // caller or its expanded native path. Map only project-relative suffixes.
      const root = [locations.root, resolve(invocation.projectRoot)].find((base) => beneath(base, resolve(value)));
      return root ? "/workspace/" + relative(root, resolve(value)).split(sep).join("/") : value;
    };
    const copy = config.workspaceSource === "copy"
      ? await stageWorkspace(locations.root, directory, locations.hostCwd, invocation.signal)
      : undefined;
    const mount = copy?.directory ?? locations.root;
    if (/[\r\n,"]/.test(mount)) throw new Error("Unsupported Docker workspace mount path.");
    plan.create = dockerCreateArguments(config, mount, locations.cwd, plan.name, envFile, mapped(file), args.map(mapped));
    invocation.signal?.throwIfAborted();
    active.set(plan.name, plan);
    const result = await control(plan, plan.create, invocation.signal);
    if (result.error || result.status !== 0 || !/^[a-f0-9]{64}\s*$/.test(String(result.stdout))) {
      // A timed-out create may have succeeded at the daemon; remove by our UUID.
      throw new Error("Docker sandbox creation failed; no host command ran. Check engine support, image, workspace permissions, and resource limits.");
    }
    invocation.signal?.throwIfAborted();
    const review = copy && config.workspace === "read-write" ? () => writeReviewPatch(copy, invocation.signal) : undefined;
    let stopping: Promise<SandboxReview> | undefined;
    return { file: binary, args: [...plan.prefix, "start", "--attach", "--interactive", plan.name], env: plan.env, stop: (exportChanges) => stopping ??= discard(plan, exportChanges ? review : undefined) };
  } catch (error) { if (active.has(plan.name)) await discard(plan); else rmSync(directory, { recursive: true, force: true }); invocation.signal?.throwIfAborted(); throw error; }
}
