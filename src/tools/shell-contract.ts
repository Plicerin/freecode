import { processCommandViolation } from "./process-command";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { SubprocessPolicy } from "../utils/subprocess";
import { translateUnixCommand } from "./win-cmd-translate";

export const isShellTool = (name: string): boolean => name === "Shell" || name === "Bash";
export interface ShellIdentity { kind: "powershell" | "posix"; platform: string; executable: string; boundary: "host" | "docker"; display: string }
let windowsShell: string | undefined;
export function defaultWindowsShell(): string {
  if (windowsShell) return windowsShell;
  for (const root of [process.env.ProgramW6432, process.env.ProgramFiles]) {
    if (!root) continue;
    const candidate = join(root, "PowerShell", "7", "pwsh.exe");
    if (existsSync(candidate)) return windowsShell = candidate;
  }
  return windowsShell = "powershell.exe";
}
export function shellIdentity(policy?: SubprocessPolicy, shellPath?: string): ShellIdentity {
  if (policy?.sandbox?.mode === "docker") return { kind: "posix", platform: "Linux", executable: "/bin/sh", boundary: "docker", display: "POSIX /bin/sh in Docker" };
  const platform = process.platform === "win32" ? "Windows" : process.platform === "darwin" ? "macOS" : "Linux";
  const executable = process.platform === "win32" ? shellPath ?? defaultWindowsShell() : "/bin/sh";
  if (process.platform === "win32" && !/^(?:pwsh|powershell)(?:\.exe)?$/i.test(basename(executable))) throw new Error("The Windows Shell requires a PowerShell executable; arbitrary shell overrides are not supported.");
  return { kind: process.platform === "win32" ? "powershell" : "posix", platform, executable, boundary: "host", display: process.platform === "win32" ? (/pwsh/i.test(basename(executable)) ? "PowerShell 7" : "Windows PowerShell") : "POSIX /bin/sh" };
}
export function normalizeForPowerShell(command: string): string {
  return translateUnixCommand(command).replace(/&>\s*\/dev\/null/g, () => "*>$null")
    .replace(/(\d*)>\s*\/dev\/null/g, (_m, fd) => `${fd}>$null`).replace(/\/dev\/null/g, () => "$null");
}
/** Only inspect top-level commands, not examples inside strings or script blocks. */
function commandSegments(command: string): string[] {
  const result: string[] = []; let start = 0, quote = "", depth = 0;
  for (let n = 0; n < command.length; n++) {
    const ch = command[n]!;
    if (ch === "`" && quote !== "'") { n++; continue; }
    if (quote) {
      if (ch === quote) { if (command[n + 1] === quote) n++; else quote = ""; }
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (/[({\[]/.test(ch)) depth++;
    else if (/[)}\]]/.test(ch)) depth = Math.max(0, depth - 1);
    else if (!depth && (ch === ";" || ch === "|" || ch === "&" && command[n + 1] === "&")) {
      result.push(command.slice(start, n));
      if (command[n + 1] === ch) n++;
      start = n + 1;
    }
  }
  result.push(command.slice(start)); return result;
}
export function powerShellDiagnostic(command: string): string | undefined {
  if (/^\s*["'](?:[A-Za-z]:[\\/]|\.\.?[\\/])[^\r\n]*\.(?:exe|cmd|bat|ps1)["']\s*;?\s*$/i.test(command)) return 'A quoted executable path is a PowerShell string, not a launch. Use & "C:/path/app.exe" or Start-Process; for a persistent GUI use runInBackground:true.';
  for (const segment of commandSegments(command)) {
  if (/^\s*(?:Get-Content|Get-ChildItem|Test-Path|Resolve-Path|ls|dir|cat|head|tail|find|&)\s[^\r\n]*[\s"']\/[A-Za-z]:[\\/]/i.test(segment)) return 'Invalid Windows drive path: use C:/path or C:\\path, without a leading / before the drive. JSON doubles backslashes only for encoding. Shell runs PowerShell, not a Unix shell.';
  if (/^\s*find\s[^\r\n|;]*\s-(?:type|iname|name|size)\b/i.test(segment)) return 'Unix find flags are not Windows FIND syntax. Use Glob for file names or Get-ChildItem -LiteralPath <path> -Recurse -File in PowerShell.';
  if (/^\s*(?:powershell|pwsh)(?:\.exe)?\b[^\r\n]*?-(?:Command|c)\s+"[^\r\n]*\$/i.test(segment)) return 'Shell already runs PowerShell. A double-quoted nested -Command expands $variables in the outer shell and can corrupt the script. Run the PowerShell body directly; do not use backslash-quote escaping.';
  if (/^\s*where\s+[\w.-]+\s*$/i.test(segment)) return 'PowerShell where is Where-Object, not the executable locator. Use Get-Command <name> or where.exe <name>.';
  }
  return undefined;
}
export interface ShellPlan { shell: ShellIdentity; originalCommand: string; effectiveCommand: string; translated: boolean }
export function prepareShellCommand(command: string, policy?: SubprocessPolicy, shellPath?: string): ShellPlan {
  const processViolation = processCommandViolation(command);
  if (processViolation) throw new Error(processViolation);
  const shell = shellIdentity(policy, shellPath);
  if (shell.kind === "powershell") {
    const problem = powerShellDiagnostic(command);
    if (problem) throw new Error(problem);
  }
  const effectiveCommand = shell.kind === "powershell" ? normalizeForPowerShell(command) : command;
  return { shell, originalCommand: command, effectiveCommand, translated: command !== effectiveCommand };
}
export function shellGuidance(shell: ShellIdentity): string {
  return shell.kind === "powershell"
    ? 'Shell executes PowerShell directly. Use C:/path (not /C:/path); JSON encodes a backslash as \\\\. Launch a quoted executable with & "C:/path/app.exe". Do not nest powershell -Command or use \\" to escape PowerShell quotes. Prefer Get-ChildItem, Get-Content and Get-Process or dedicated Glob/Grep. GUI apps/dotnet run use runInBackground:true; foreground timeouts request process-tree termination. Legacy Unix translations, when applicable, are shown in the execution plan.'
    : 'Shell executes POSIX /bin/sh, not PowerShell or necessarily Bash. Use POSIX syntax. In Docker use project-relative paths under /workspace, never host drive paths; background execution is unavailable. On the host, persistent apps use runInBackground:true. Foreground timeouts request process-tree termination.';
}
/** Detect a known persistent .NET GUI launch without starting it. No arbitrary executable inspection. */
export function isDotnetGuiLaunch(command: string, cwd: string): boolean {
  if (!/^\s*dotnet(?:\.exe)?\s+run(?:\s|$)/i.test(command)) return false;
  const project = /--project\s+(?:"([^"]+)"|'([^']+)'|(\S+))/i.exec(command);
  try {
    const target = project ? resolve(cwd, project[1] ?? project[2] ?? project[3]!) : cwd;
    const candidates = /\.csproj$/i.test(target) ? [target] : readdirSync(target).filter(name => name.endsWith(".csproj")).map(name => join(target, name));
    return candidates.some(path => { if (statSync(path).size > 512_000) return false; const text = readFileSync(path, "utf8"); return /<(?:OutputType)>\s*WinExe\s*<|<(?:UseWPF|UseWindowsForms)>\s*true\s*</i.test(text); });
  } catch { return false; }
}
