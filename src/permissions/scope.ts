import { isProjectShellLog } from "../tools/shell-logs";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

export interface PermissionScopes {
  readRoots?: string[];
  writeRoots?: string[];
  webOrigins?: string[];
  allowSensitiveFiles?: boolean;
}

export interface AccessPolicy {
  readonly projectRoot?: string;
  readonly readRoots: readonly string[];
  readonly writeRoots: readonly string[];
  readonly webOrigins?: readonly string[];
  readonly allowSensitiveFiles: boolean;
}

export const SENSITIVE_GLOBS = ["**/.env", "**/.env.*", "**/*.pem", "**/*.key", "**/.npmrc", "**/.netrc", "**/.freecode-profile.json", "**/vault.json", "**/.ssh/**", "**/.aws/**", "**/.git/**", "**/id_rsa", "**/id_ed25519"];

export function canonicalPath(path: string): string {
  const absolute = resolve(path);
  let current = absolute;
  const tail: string[] = [];
  while (!existsSync(current)) {
    // Broken links must not look like ordinary new files.
    try { if (lstatSync(current).isSymbolicLink()) throw new Error("Unresolved symbolic link"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const parent = dirname(current);
    if (parent === current) throw new Error("Cannot resolve path scope");
    tail.unshift(basename(current));
    current = parent;
  }
  const result = join(realpathSync(current), ...tail);
  return process.platform === "win32" ? result.toLowerCase() : result;
}

function within(root: string, target: string): boolean {
  // Roots are canonicalized once when the policy is created. Resolving them
  // again here would let a retargeted root symlink silently expand authority.
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) && !isAbsolute(rel));
}

export function sensitivePath(path: string): boolean {
  const parts = resolve(path).replace(/\\/g, "/").toLowerCase().split("/");
  return parts.some((part, index) => part === ".env" || part.startsWith(".env.") || /\.(pem|key)$/.test(part)
    || (parts[index - 1] === ".freecode" && ["settings.json", "permissions.json", "repository-trust.json", "shell-logs"].includes(part))
    || [".ssh", ".aws", ".git", ".npmrc", ".netrc", ".freecode-profile.json", "vault.json", "id_rsa", "id_ed25519"].includes(part));
}

export function resolveAccessPolicy(cwd: string, scopes: PermissionScopes = {}): AccessPolicy {
  return Object.freeze({
    projectRoot: canonicalPath(cwd),
    readRoots: Object.freeze((scopes.readRoots ?? [cwd]).map((p) => canonicalPath(resolve(cwd, p)))),
    writeRoots: Object.freeze((scopes.writeRoots ?? [cwd]).map((p) => canonicalPath(resolve(cwd, p)))),
    webOrigins: scopes.webOrigins && Object.freeze(scopes.webOrigins.map((p) => new URL(p).origin)),
    allowSensitiveFiles: scopes.allowSensitiveFiles ?? false,
  });
}

export function fileScopeViolation(path: string, write: boolean, policy: AccessPolicy, allowShellLog = false): string | undefined {
  try {
    const target = canonicalPath(path);
    if (!write && allowShellLog && policy.readRoots.length && policy.projectRoot && isProjectShellLog(path, policy.projectRoot)) return undefined;
    if (!(write ? policy.writeRoots : policy.readRoots).some((root) => within(root, target))) {
      return `Path is outside the configured ${write ? "writeRoots" : "readRoots"}. Add an explicit root in user settings.permissions.`;
    }
    if (!policy.allowSensitiveFiles && (sensitivePath(path) || sensitivePath(target))) {
      return "Sensitive credential/configuration files are blocked. Change user settings.permissions.allowSensitiveFiles only for a trusted task.";
    }
  } catch {
    return "Cannot resolve the path safely within the configured roots.";
  }
  return undefined;
}

export function webScopeViolation(url: string, policy: Pick<AccessPolicy, "webOrigins">): string | undefined {
  try {
    const parsed = new URL(url);
    if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password) return "Web destinations must be HTTP(S) URLs without embedded credentials.";
    if (policy.webOrigins && !policy.webOrigins.includes(parsed.origin)) return "Web destination is outside user settings.permissions.webOrigins.";
  } catch { return "Invalid web destination."; }
  return undefined;
}

export function toolPath(tool: string, args: Record<string, unknown>, cwd: string): string | undefined {
  if (["FileRead", "FileWrite", "FileEdit", "ViewImage"].includes(tool)) {
    // The loop resolves FileEdit diff-header paths before constructing requests.
    const path = args.path;
    return typeof path === "string" ? resolve(cwd, path) : undefined;
  }
  if (tool === "Glob") return resolve(cwd, typeof args.cwd === "string" ? args.cwd : ".");
  if (tool === "Grep") return resolve(cwd, typeof args.path === "string" ? args.path : ".");
  return undefined;
}

export function toolScopeViolation(tool: string, args: Record<string, unknown>, cwd: string, policy: AccessPolicy): string | undefined {
  const path = toolPath(tool, args, cwd);
  if (path) {
    const error = fileScopeViolation(path, tool === "FileWrite" || tool === "FileEdit", policy, tool === "FileRead");
    if (error) return error;
    if (tool === "FileEdit") {
      const readError = fileScopeViolation(path, false, policy);
      if (readError) return readError;
    }
  }
  // Globs can escape a safe cwd through absolute patterns or ../ segments.
  const glob = tool === "Glob" ? args.pattern : tool === "Grep" ? args.glob : undefined;
  if (typeof glob === "string") {
    const pattern = glob.replace(/\\/g, "/");
    if (isAbsolute(pattern) || /^[a-z]:/i.test(pattern) || pattern.split("/").includes("..")) return "Glob patterns must stay relative to their scoped cwd.";
  }
  if (tool === "WebFetch" && typeof args.url === "string") return webScopeViolation(args.url, policy);
  return undefined;
}
