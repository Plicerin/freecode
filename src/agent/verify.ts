import { spawnSubprocess, type SubprocessPolicy } from "../utils/subprocess";
import { executionApproval, type ExecutionSecurity } from "../permissions/repository-trust";
import { redactSecrets } from "../utils/redact";
import { existsSync, readFileSync, statSync, realpathSync } from "node:fs";
import { join, extname, relative, resolve, isAbsolute } from "node:path";
import os from "node:os";
import { spawnArgs } from "../tools/bash";
import { dirname } from "node:path";
import { parse } from "jsonc-parser";
import { createRequire } from "node:module";
import type { ExecutionBudget } from "./execution-budget";
import { combineSignals, createDeadline } from "../utils/abort";

export interface VerifyPlan {
  commands: string[];
  source: "config" | "detected" | "none";
  /** Explicit user-declared coverage patterns, relative to this plan's cwd. */
  coverage?: string[];
}

export interface VerificationRule { files: string[]; commands: string[]; cwd?: string }
export interface VerificationCheck extends VerifyPlan { cwd: string }
export interface VerificationCoverage { checks: VerificationCheck[]; covered: string[]; uncovered: string[] }

/** True when cwd IS the user's home directory. A package.json / Cargo.toml there
 *  is almost always a stray or global one, not the edited artifact's project, so
 *  auto-detecting a verify command from it runs an UNRELATED build and then
 *  mislabels its pass as verification — e.g. `~/package.json` (an old Astro
 *  project) makes `bun run build` "verify" an edit to `~/Documents/game.html`
 *  that the build never imports. Auto-detection is refused here; an explicit
 *  `verify` config still applies (the user opted in). */
export function isHomeDir(cwd: string): boolean {
  try {
    const norm = (p: string) => resolve(p).replace(/[\\/]+$/, "").toLowerCase();
    return norm(cwd) === norm(os.homedir());
  } catch {
    return false;
  }
}

function underRoot(root: string, file: string): boolean {
  const rel = relative(resolve(root), resolve(root, file));
  return rel !== "" && rel !== ".." && !rel.startsWith("..\\") && !rel.startsWith("../") && !isAbsolute(rel);
}

/** Every changed file must belong to a known check's inputs or an explicit
 * user-declared rule. Empty change sets have nothing to gate. */
export function verifyCoversChanges(changedPaths: string[], cwd: string, plan = resolveVerify(cwd)): boolean {
  return changedPaths.every((path) => planCoversFile(plan, cwd, resolve(cwd, path)));
}

function readJson(path: string): Record<string, any> {
  try { return parse(readFileSync(path, "utf8")) ?? {}; } catch { return {}; }
}

/** Bounded glob syntax for declarative coverage: *, **, ?, and directories.
 * Unsupported bracket/brace patterns fail closed instead of broadening scope. */
export function matchesCoverage(path: string, pattern: string): boolean {
  path = path.replace(/\\/g, "/").replace(/^\.\//, "");
  pattern = pattern.replace(/\\/g, "/").replace(/^\.\//, "");
  if (/[\[\]{}]/.test(pattern) || pattern.split("/").includes("..") || isAbsolute(pattern)) return false;
  if (!/[?*]/.test(pattern) && !extname(pattern)) pattern = pattern.replace(/\/$/, "") + "/**";
  let expression = "";
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!;
    if (char === "*" && pattern[i + 1] === "*") {
      i++;
      if (pattern[i + 1] === "/") { expression += "(?:.*/)?"; i++; }
      else expression += ".*";
    } else if (char === "*") expression += "[^/]*";
    else if (char === "?") expression += "[^/]";
    else expression += char.replace(/[.+^$()|\\]/g, "\\$&");
  }
  return new RegExp(`^${expression}$`).test(path);
}

interface TsInputs { includes: Array<[string, string]>; excludes: Array<[string, string]>; files?: string[]; configs: string[]; allowJs: boolean; references: string[]; valid: boolean }
function tsInputs(config: string, seen = new Set<string>()): TsInputs {
  config = resolve(config);
  if (seen.has(config) || seen.size > 20 || !existsSync(config)) return { includes: [], excludes: [], configs: [], allowJs: false, references: [], valid: false };
  seen.add(config);
  const base = dirname(config);
  const json = readJson(config);
  let parent: TsInputs = { includes: [[base, "**/*"]], excludes: [[base, "node_modules/**"], [base, "dist/**"]], configs: [], allowJs: false, references: [], valid: true };
  if (json.extends) {
    if (typeof json.extends !== "string") return { ...parent, valid: false };
    try {
      let target = json.extends.startsWith(".") || isAbsolute(json.extends) ? resolve(base, json.extends) : createRequire(join(base, "package.json")).resolve(json.extends);
      if (!existsSync(target) && existsSync(target + ".json")) target += ".json";
      parent = tsInputs(target, seen);
    } catch { return { ...parent, valid: false }; }
  }
  const configList = [...parent.configs, config];
  const output = json.compilerOptions?.outDir;
  return {
    includes: Array.isArray(json.include) ? json.include.filter((x: unknown) => typeof x === "string").map((x: string) => [base, x] as [string, string]) : parent.includes,
    excludes: Array.isArray(json.exclude) ? json.exclude.filter((x: unknown) => typeof x === "string").map((x: string) => [base, x] as [string, string]) : [...parent.excludes, ...(typeof output === "string" ? [[base, output + "/**"] as [string, string]] : [])],
    files: Array.isArray(json.files) ? json.files.map((x: string) => resolve(base, x)) : parent.files,
    configs: configList,
    allowJs: json.compilerOptions?.allowJs ?? parent.allowJs,
    references: Array.isArray(json.references) ? json.references.filter((r: any) => typeof r.path === "string").map((r: any) => resolve(base, extname(r.path) ? r.path : join(r.path, "tsconfig.json"))) : [],
    valid: parent.valid,
  };
}

function expandedCommands(plan: VerifyPlan, cwd: string): string[] {
  const scripts = readJson(join(cwd, "package.json")).scripts ?? {};
  return plan.commands.map((command) => {
    const script = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?([\w:-]+)/.exec(command)?.[1];
    return script && typeof scripts[script] === "string" ? scripts[script] as string : command;
  });
}

export function planCoversFile(plan: VerifyPlan, cwd: string, path: string): boolean {
  if (!underRoot(cwd, path) || !plan.commands.length) return false;
  const rel = relative(cwd, path).replace(/\\/g, "/");
  if (plan.coverage?.some((pattern) => matchesCoverage(rel, pattern))) return true;
  const commands = expandedCommands(plan, cwd);
  for (const command of commands) {
    if (/^(?:(?:npx|bunx)\s+|(?:bun|pnpm|yarn)\s+exec\s+)?tsc\b/.test(command)) {
      // A direct source-file invocation ignores tsconfig; custom invocations
      // need explicit coverage. Build mode alone checks referenced projects.
      const invocation = /\btsc\b(.*)$/.exec(command)![1]!;
      if (/[;&|<>`]/.test(invocation)) continue;
      const project = /(?:--project|-p|--build|-b)\s+["']?([^\s"']+)/.exec(invocation)?.[1];
      const remaining = invocation.replace(/(?:--project|-p|--build|-b)\s+["']?[^\s"']+["']?/, "");
      if (/(?:^|\s)[^-\s][^\s]*\.[cm]?tsx?\b/.test(remaining)) continue;
      let config = resolve(cwd, project && !project.startsWith("-") ? project : "tsconfig.json");
      try { if (statSync(config).isDirectory()) config = join(config, "tsconfig.json"); } catch { /* missing config fails closed */ }
      const inputs = tsInputs(config);
      const accepts = (spec: TsInputs): boolean => {
        if (!spec.valid) return false;
        if (spec.configs.includes(path)) return true;
        if (!/\.[cm]?tsx?$/.test(path) && !(spec.allowJs && /\.[cm]?jsx?$/.test(path))) return false;
        if (spec.files?.includes(path)) return true;
        if (spec.files && !readJson(spec.configs[spec.configs.length - 1]!).include) return false;
        return spec.includes.some(([base, glob]) => matchesCoverage(relative(base, path), glob)) && !spec.excludes.some(([base, glob]) => matchesCoverage(relative(base, path), glob));
      };
      if (accepts(inputs) || /(?:^|\s)(?:--build|-b)(?:\s|$)/.test(invocation) && inputs.references.some((reference) => accepts(tsInputs(reference)))) return true;
    }
    if (/^cargo\s+(?:check|test|build|clippy)(?:\s+--(?:all-targets|all-features|workspace|locked))*\s*$/.test(command) && (matchesCoverage(rel, "src/**") || /^cargo\s+test\b/.test(command) && matchesCoverage(rel, "tests/**") || ["Cargo.toml", "Cargo.lock", "build.rs"].includes(rel))) return true;
    if (/^go\s+(?:test|build|vet)\s+\.\/\.\.\.\s*$/.test(command) && (/\.go$/.test(rel) && !rel.startsWith("vendor/") || ["go.mod", "go.sum"].includes(rel))) return true;
    if (/^(?:(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?test|vitest(?:\s+run)?|jest|pytest(?:\s+-q)?)\s*$/.test(command) && /(^|\/)(test[^/]*\.py|[^/]+\.(test|spec)\.[cm]?[jt]sx?)$/.test(rel)) return true;
  }
  return false;
}

function packageRoot(file: string, cwd: string): string {
  let directory = dirname(file);
  while (underRoot(cwd, directory) || directory === resolve(cwd)) {
    if (["package.json", "Cargo.toml", "go.mod", "pyproject.toml", "Makefile"].some((name) => existsSync(join(directory, name)))) return directory;
    if (directory === resolve(cwd)) break;
    directory = dirname(directory);
  }
  return resolve(cwd);
}

export function ruleWorkingDirectory(rule: VerificationRule, cwd: string): string | undefined {
  const directory = resolve(cwd, rule.cwd ?? ".");
  if (directory !== resolve(cwd) && !underRoot(cwd, directory)) return undefined;
  try {
    const root = realpathSync(cwd), actual = realpathSync(directory);
    return actual === root || underRoot(root, actual) ? directory : undefined;
  } catch { return undefined; }
}

export function resolveChangedVerification(paths: string[], cwd: string, rootPlan: VerifyPlan, mode: "on" | "strict" = "strict", rules: VerificationRule[] = []): VerificationCoverage {
  cwd = resolve(cwd);
  const checks = new Map<string, VerificationCheck>();
  const covered: string[] = [], uncovered: string[] = [];
  for (const entry of [...new Set(paths.map((path) => resolve(cwd, path)))]) {
    if (!underRoot(cwd, entry)) { uncovered.push(entry); continue; }
    const rel = relative(cwd, entry).replace(/\\/g, "/");
    let matched = false;
    for (const rule of rules) {
      const checkCwd = ruleWorkingDirectory(rule, cwd);
      if (!checkCwd || !rule.commands.length || !rule.files.some((pattern) => matchesCoverage(rel, pattern))) continue;
      const check: VerificationCheck = { cwd: checkCwd, commands: rule.commands, source: "config", coverage: rule.files };
      checks.set(JSON.stringify([check.cwd, check.commands]), check); matched = true;
    }
    if (!matched) {
      const root = packageRoot(entry, cwd);
      const plan = root === cwd ? rootPlan : mode === "on" ? resolveQuickVerify(root) : resolveVerify(root);
      if (planCoversFile(plan, root, entry)) { const check = { ...plan, cwd: root }; checks.set(JSON.stringify([root, plan.commands]), check); matched = true; }
    }
    (matched ? covered : uncovered).push(entry);
  }
  return { checks: [...checks.values()], covered, uncovered };
}

export interface VerifyResult {
  ok: boolean;
  ranCommands: string[];
  failedCommand?: string;
  output: string;
}

function detectPackageManager(cwd: string): string {
  if (existsSync(join(cwd, "bun.lock")) || existsSync(join(cwd, "bun.lockb"))) return "bun";
  if (existsSync(join(cwd, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(cwd, "yarn.lock"))) return "yarn";
  return "npm";
}

/**
 * Resolve the project's verification commands: an explicit `verify` config
 * wins; otherwise auto-detect from the project; otherwise none (honest skip).
 */
export function resolveVerify(cwd: string, configVerify?: string | string[]): VerifyPlan {
  if (configVerify) {
    const commands = (Array.isArray(configVerify) ? configVerify : [configVerify]).filter((c) => c.trim());
    if (commands.length) return { commands, source: "config" };
  }

  // Never auto-source a check from the home directory — a project marker there
  // is a stray/global one, and running its build would falsely "verify" an
  // unrelated edit. (Config above already returned; the user's explicit opt-in wins.)
  if (isHomeDir(cwd)) return { commands: [], source: "none" };

  // package.json — prefer the verification-y scripts that exist.
  const pkgPath = join(cwd, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const scripts = (JSON.parse(readFileSync(pkgPath, "utf8")).scripts ?? {}) as Record<string, string>;
      const pm = detectPackageManager(cwd);
      const picked = ["typecheck", "test"].filter((s) => scripts[s]);
      if (picked.length === 0 && scripts.build) picked.push("build");
      if (picked.length) return { commands: picked.map((s) => `${pm} run ${s}`), source: "detected" };
    } catch { /* fall through */ }
  }

  if (existsSync(join(cwd, "Cargo.toml"))) return { commands: ["cargo test"], source: "detected" };
  if (existsSync(join(cwd, "go.mod"))) return { commands: ["go test ./..."], source: "detected" };
  if (existsSync(join(cwd, "pyproject.toml")) || existsSync(join(cwd, "pytest.ini"))) return { commands: ["pytest -q"], source: "detected" };
  if (existsSync(join(cwd, "Makefile"))) {
    try {
      if (/^test:/m.test(readFileSync(join(cwd, "Makefile"), "utf8"))) return { commands: ["make test"], source: "detected" };
    } catch { /* ignore */ }
  }

  return { commands: [], source: "none" };
}

/**
 * Resolve a FAST check for the auto-gate — compile-level only (typecheck /
 * build / lint), never the full test suite, so it stays snappy. An explicit
 * verifyQuick config wins; otherwise auto-detect; otherwise none.
 */
export function resolveQuickVerify(cwd: string, configQuick?: string | string[]): VerifyPlan {
  if (configQuick) {
    const commands = (Array.isArray(configQuick) ? configQuick : [configQuick]).filter((c) => c.trim());
    if (commands.length) return { commands, source: "config" };
  }
  if (isHomeDir(cwd)) return { commands: [], source: "none" };  // stray ~/package.json is not this artifact's project
  const pkgPath = join(cwd, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const scripts = (JSON.parse(readFileSync(pkgPath, "utf8")).scripts ?? {}) as Record<string, string>;
      const pm = detectPackageManager(cwd);
      const script = ["typecheck", "build", "lint"].find((s) => scripts[s]);
      if (script) return { commands: [`${pm} run ${script}`], source: "detected" };
    } catch { /* fall through */ }
  }
  if (existsSync(join(cwd, "Cargo.toml"))) return { commands: ["cargo check"], source: "detected" };
  if (existsSync(join(cwd, "go.mod"))) return { commands: ["go build ./..."], source: "detected" };
  return { commands: [], source: "none" };
}

async function runOne(command: string, cwd: string, signal?: AbortSignal, policy?: SubprocessPolicy, beforeStart?: () => Promise<void>): Promise<{ code: number; output: string }> {
  const deadline = createDeadline(signal, policy?.timeoutMs ?? 120000);
  const finish = (result: { code: number; output: string }) => { deadline.clear(); return ({ ...result, code: deadline.signal.aborted ? 1 : result.code, output: redactSecrets(result.output + (deadline.timedOut() ? "\nVerification timed out." : "")).text }); };
  let child: Awaited<ReturnType<typeof spawnSubprocess>>;
  try {
    const inv = spawnArgs(command, undefined, policy);
    child = await spawnSubprocess(inv.file, inv.args, { shell: inv.useShell, cwd, signal: deadline.signal, policy, beforeStart, stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    return finish({ code: 1, output: String(e) });
  }
  return new Promise((resolve) => {
    let output = "";
    const cap = 200_000;
    const onData = (b: Buffer) => { if (output.length < cap) output += b.toString("utf8"); };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.on("error", (e) => resolve(finish({ code: 1, output: output + String(e) })));
    child.on("close", (code) => resolve(finish({ code: code ?? 1, output })));
  });
}

/** Run the plan's commands in order, stopping at the first failure. */
export async function runVerify(plan: VerifyPlan, cwd: string, signal?: AbortSignal, budget?: ExecutionBudget, security?: ExecutionSecurity): Promise<VerifyResult> {
  const combined = combineSignals(signal, budget?.signal);
  try { return await runVerifyInner(plan, cwd, combined.signal, budget, security); }
  finally { combined.clear(); }
}

async function runVerifyInner(plan: VerifyPlan, cwd: string, signal?: AbortSignal, budget?: ExecutionBudget, security?: ExecutionSecurity): Promise<VerifyResult> {
  const ran: string[] = [];
  for (const command of plan.commands) {
    if (!security) return { ok: false, ranCommands: ran, failedCommand: command, output: "Verification requires repository trust and command approval context; nothing ran." };
    let approval: Awaited<ReturnType<typeof executionApproval>>;
    try {
      approval = await executionApproval(command, cwd, security, signal);
      if (!await approval.valid()) return { ok: false, ranCommands: ran, failedCommand: command, output: "Repository contents or execution directory changed during approval, or approval was revoked; request approval again." };
    } catch (error) {
      if (signal?.aborted) throw error;
      return { ok: false, ranCommands: ran, failedCommand: command, output: String((error as Error).message ?? error) };
    }
    budget?.takeTool();
    if (signal?.aborted) return { ok: false, ranCommands: ran, failedCommand: command, output: "Verification cancelled" };
    ran.push(command);
    const { code, output } = await runOne(command, cwd, signal, security.subprocess && { ...security.subprocess, projectRoot: security.repositoryRoot ?? cwd }, async () => { if (!await approval.valid()) throw new Error("Repository contents changed during subprocess startup or approval was revoked; request approval again."); });
    if (code !== 0) {
      return { ok: false, ranCommands: ran, failedCommand: command, output };
    }
  }
  return { ok: true, ranCommands: ran, output: "" };
}
