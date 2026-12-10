import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, closeSync, rmSync, unlinkSync, linkSync, symlinkSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { shellIdentity, shellGuidance, powerShellDiagnostic, prepareShellCommand, isDotnetGuiLaunch } from "../src/tools/shell-contract";
import { createShellTool } from "../src/tools/bash";
import { buildToolRegistry, toolListToSystemPrompt } from "../src/tools/registry";
import { resolveTool } from "../src/tools/resolve";
import { createShellLog, isProjectShellLog, shellLogDirectory } from "../src/tools/shell-logs";
import { FileReadTool } from "../src/tools/file-read";
import { createApprovalRequest, createPermissionEngine, type ApprovalRequest } from "../src/permissions/modes";
import { resolveAccessPolicy } from "../src/permissions/scope";
import { executionApproval, RepositoryTrust } from "../src/permissions/repository-trust";
import { runAgentLoop, type AgentEvent } from "../src/agent/loop";
import { runHooks } from "../src/agent/hooks";
import type { SubprocessPolicy } from "../src/utils/subprocess";

const directories: string[] = [], logs: string[] = [];
function fixture() { const path = mkdtempSync(join(tmpdir(), "freecode-shell-contract-")); directories.push(path); return path; }
function log(cwd: string, text = "OWNED_LOG_TEXT") { const item = createShellLog(cwd); writeFileSync(item.fd, text); closeSync(item.fd); logs.push(item.path); return item.path; }
afterEach(() => {
  for (const path of logs.splice(0)) { if (!path.includes("shell-logs")) throw new Error("Unexpected log cleanup target"); rmSync(path, { force: true }); }
  for (const path of directories.splice(0)) { if (dirname(resolve(path)) !== resolve(tmpdir()) || !basename(path).startsWith("freecode-shell-contract-")) throw new Error("Unexpected cleanup target"); rmSync(path, { recursive: true, force: true }); }
});
const docker = { sandbox: { mode: "docker" } } as unknown as SubprocessPolicy;

describe("one honest Shell contract", () => {
  test("registry advertises Shell with actual host identity and keeps legacy aliases", () => {
    const tools = buildToolRegistry(); const shell = tools.find(tool => tool.name === "Shell")!;
    expect(shell).toBeDefined(); expect(tools.some(tool => tool.name === "Bash")).toBe(false);
    expect(shell.shell).toEqual(shellIdentity()); expect(shell.description).toContain(shellIdentity().display);
    for (const name of ["Bash", "powershell", "terminal", "run_command"]) expect(resolveTool(tools, name)?.name).toBe("Shell");
    expect(resolveTool([{ ...shell, name: "Bash" }], "Shell")?.name).toBe("Bash");
  });
  test("mandatory host syntax examples survive zero optional-context budget", () => {
    const prompt = toolListToSystemPrompt(buildToolRegistry(), { cwd: fixture(), maxTokens: 0 });
    expect(prompt).toContain(shellIdentity().executable);
    const timeoutWarning = /foreground timeouts request process-tree termination/i;
    expect(prompt).toMatch(timeoutWarning);
    // Exercise both native shells and Docker on every host. Sentence casing is
    // presentation; the complete termination warning must survive budgeting.
    for (const guidance of [
      shellGuidance({ ...shellIdentity(), kind: "powershell", platform: "Windows", executable: "pwsh.exe", display: "PowerShell" }),
      shellGuidance({ ...shellIdentity(), kind: "posix", platform: "Linux", executable: "/bin/sh", display: "POSIX /bin/sh" }),
      shellGuidance(shellIdentity(docker)),
    ]) expect(guidance).toMatch(timeoutWarning);
    if (process.platform === "win32") { expect(prompt).toContain('with & "C:/path/app.exe"'); expect(prompt).toContain("not /C:/path"); expect(prompt).toContain("Do not nest powershell"); }
    else expect(prompt).toContain("POSIX /bin/sh");
  });
  test("Docker guidance describes Linux /bin/sh even when the host is Windows", () => {
    const tools = buildToolRegistry({ bash: { subprocess: docker } });
    const prompt = toolListToSystemPrompt(tools, { cwd: fixture(), maxTokens: 0, subprocess: docker });
    expect(prompt).toContain("execution Linux"); expect(prompt).toContain("POSIX /bin/sh"); expect(prompt).toContain("under /workspace");
    expect(prompt).not.toContain("Shell executes PowerShell directly");
    expect(prepareShellCommand("find /workspace -type f", docker).effectiveCommand).toBe("find /workspace -type f");
  });
  test.each([
    ['ls -la /c:/Users/test/project', 'drive path'],
    ['tail -50 /C:/Users/test/log.txt', 'drive path'],
    ['find C:\\project -iname "*.cs" -type f', 'Unix find'],
    ['"C:\\project\\DesktopCopilot.exe"', 'quoted executable'],
    ['powershell -nop -Command "$process = Get-Process; $process | Select-Object Id"', 'already runs PowerShell'],
    ['where dotnet', 'Get-Command'],
  ])("diagnoses the observed PowerShell misuse: %s", (command, hint) => {
    expect(powerShellDiagnostic(command)?.toLowerCase()).toContain(hint.toLowerCase());
  });
  test.each(['Get-Content C:/project/file.txt', 'Get-Content C:\\project\\file.txt', '& "C:/project/app.exe"', "Get-Process | Where-Object { $_.Path -like '*app.exe*' }", "Write-Output '/C:/a literal example'", "powershell -Command 'Get-Date'"])("does not reject valid native syntax: %s", command => {
    expect(powerShellDiagnostic(command)).toBeUndefined();
  });
  test("diagnostics inspect actual pipeline commands, not quoted examples or script data", () => {
    expect(powerShellDiagnostic(`Write-Output 'example; powershell -Command "$x"'`)).toBeUndefined();
    expect(powerShellDiagnostic('Write-Output "example; find /tmp -type f"')).toBeUndefined();
    expect(powerShellDiagnostic('Write-Output ready; find C:/project -type f')).toContain("Unix find");
  });
  test("legacy Bash hook matchers continue to veto canonical Shell calls", async () => {
    expect((await runHooks("PreToolUse", { PreToolUse: [{ matcher: "^Bash$", command: "exit 7" }] }, {}, "Shell")).blocked).toBe(true);
  });
  test("native execution records executable, original/effective command and cwd", async () => {
    const cwd = fixture(); const result = await createShellTool().run({ command: "echo NATIVE_SHELL_OK" }, { cwd });
    expect(result.ok).toBe(true); expect(result.output).toContain("NATIVE_SHELL_OK"); expect(result.output).toContain("[Shell:");
    expect(result.metadata?.execution).toEqual({ ...prepareShellCommand("echo NATIVE_SHELL_OK"), cwd });
  });
  test("translated execution is completely visible in the approval plan", async () => {
    const cwd = fixture(), prompts: ApprovalRequest[] = []; const command = process.platform === "win32" ? "head -n 1 sample.txt" : "printf sample";
    const approval = await executionApproval(command, cwd, { trust: new RepositoryTrust(join(cwd, "trust.json")), permission: createPermissionEngine("manual", { cwd }), promptUser: req => { prompts.push(req); return "allow"; } });
    expect(await approval.valid()).toBe(true);
    writeFileSync(join(cwd, "changed.txt"), "changed after approval"); expect(await approval.valid()).toBe(false);
    const request = prompts.find(req => req.tool === "Shell")!; const args = JSON.parse(request.argsSummary);
    expect(args.execution).toEqual(prepareShellCommand(command)); expect(args.shell.executable).toBe(shellIdentity().executable);
    if (process.platform === "win32") expect(args.execution.effectiveCommand).toContain("Get-Content");
  });
});

describe("persistent process outcomes", () => {
  test("a WPF dotnet run is detected and refused in the foreground without launching it", async () => {
    const cwd = fixture(); writeFileSync(join(cwd, "Fixture.csproj"), '<Project><PropertyGroup><OutputType>WinExe</OutputType><UseWPF>true</UseWPF></PropertyGroup></Project>');
    expect(isDotnetGuiLaunch("dotnet run", cwd)).toBe(true);
    const result = await createShellTool().run({ command: "dotnet run" }, { cwd });
    expect(result.ok).toBe(false); expect(result.error).toContain("runInBackground:true"); expect(result.error).toContain("could close the app");
    expect(result.metadata?.pid).toBeUndefined();
    expect(isDotnetGuiLaunch("dotnet build", cwd)).toBe(false);
  });
  test("console dotnet projects are not assumed to be persistent GUIs", () => {
    const cwd = fixture(); writeFileSync(join(cwd, "Fixture.csproj"), '<Project><PropertyGroup><OutputType>Exe</OutputType></PropertyGroup></Project>');
    expect(isDotnetGuiLaunch("dotnet run", cwd)).toBe(false);
  });
  test("a foreground timeout explicitly reports process-tree termination", async () => {
    const cwd = fixture(); const command = process.platform === "win32" ? "Start-Sleep -Seconds 20" : "sleep 20";
    const result = await createShellTool().run({ command, timeoutMs: 150 }, { cwd });
    expect(result.ok).toBe(false); expect(result.error).toContain("Process-tree termination was requested"); expect(result.error).toContain("may have closed");
  });
  test("background output has a scoped readable log and never establishes GUI readiness", async () => {
    const cwd = fixture(); writeFileSync(join(cwd, "alive.mjs"), 'console.log("BACKGROUND_OWNED_LOG"); setTimeout(() => {}, 20000);');
    const result = await createShellTool().run({ command: "node ./alive.mjs", runInBackground: true }, { cwd });
    const pid = result.metadata?.pid as number;
    const path = result.metadata?.logPath as string;
    if (path) logs.push(path);
    try {
      expect(result.ok).toBe(true); expect(result.metadata?.readiness).toBe("unknown"); expect(result.output).toContain("does not establish GUI readiness");
      let output = "";
      for (let n = 0; n < 50; n++) { output = (await FileReadTool.run({ path }, { cwd, accessPolicy: resolveAccessPolicy(cwd) })).output; if (output.includes("BACKGROUND_OWNED_LOG")) break; await Bun.sleep(50); }
      expect(output).toContain("BACKGROUND_OWNED_LOG");
    } finally {
      if (pid && process.platform === "win32") spawnSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
      else if (pid) { try { process.kill(-pid, "SIGTERM"); } catch { try { process.kill(pid, "SIGTERM"); } catch {} } }
    }
  }, 30000);
});

describe("owned shell logs do not widen ordinary file access", () => {
  test("FileRead can read only this project's log through the normal permission engine", async () => {
    const cwd = fixture(), other = fixture(), path = log(cwd), policy = resolveAccessPolicy(cwd);
    const engine = createPermissionEngine("auto", { cwd });
    expect(await engine.decide(createApprovalRequest("FileRead", { path }, "safe", cwd), () => "deny")).toBe("allow");
    expect((await FileReadTool.run({ path }, { cwd, accessPolicy: policy })).output).toContain("OWNED_LOG_TEXT");
    expect((await FileReadTool.run({ path }, { cwd: other, accessPolicy: resolveAccessPolicy(other) })).ok).toBe(false);
    expect(engine.checkScope(createApprovalRequest("FileWrite", { path, content: "overwrite" }, "confirm", cwd))).toBeDefined();
    expect(engine.checkScope(createApprovalRequest("Grep", { path, pattern: "OWNED" }, "safe", cwd))).toBeDefined();
  });
  test("explicitly empty read roots still deny the artifact exception", async () => {
    const cwd = fixture(), path = log(cwd);
    expect((await FileReadTool.run({ path }, { cwd, accessPolicy: resolveAccessPolicy(cwd, { readRoots: [] }) })).ok).toBe(false);
  });
  test("a hard-linked log cannot expose another file", async () => {
    const cwd = fixture(), secret = join(fixture(), "secret.txt"), path = log(cwd); writeFileSync(secret, "PRIVATE_FILE");
    unlinkSync(path); linkSync(secret, path);
    expect(isProjectShellLog(path, cwd)).toBe(false); expect((await FileReadTool.run({ path }, { cwd, accessPolicy: resolveAccessPolicy(cwd) })).ok).toBe(false);
  });
  test("a retargeted project artifact directory cannot escape ownership", async () => {
    const cwd = fixture(), outside = fixture(), path = log(cwd), directory = shellLogDirectory(cwd), saved = directory + "-saved";
    writeFileSync(join(outside, basename(path)), "PRIVATE_FILE"); renameSync(directory, saved);
    try {
      symlinkSync(outside, directory, process.platform === "win32" ? "junction" : "dir");
      expect(isProjectShellLog(path, cwd)).toBe(false); expect((await FileReadTool.run({ path }, { cwd, accessPolicy: resolveAccessPolicy(cwd) })).ok).toBe(false);
    } finally { unlinkSync(directory); renameSync(saved, directory); }
  });
});

test("the real loop exposes planned shell/runtime identity and effective execution metadata", async () => {
  const cwd = fixture(); let turn = 0; const events: AgentEvent[] = [];
  const provider = { id: "mock", name: "fixture", models: () => ["fixture-model"], async *stream() { if (turn++ === 0) yield { type: "tool_call" as const, call: { id: "shell-once", name: "Bash", arguments: { command: "echo LOOP_SHELL_OK" } } }; else yield { type: "text_delta" as const, delta: "Finished." }; yield { type: "end" as const, reason: "end_turn" as const }; } };
  const result = await runAgentLoop({ cwd, tools: [createShellTool()], provider, model: "fixture-model", prompt: "test", maxTurns: 2, permission: createPermissionEngine("manual", { cwd }), promptUser: () => "allow-tool-session", onEvent: event => events.push(event) });
  expect(result.aborted).toBe(false); const runtime = events.find(event => event.type === "request_start")!.request!;
  expect(runtime.model).toBe("fixture-model"); expect(runtime.provider).toBe("mock"); expect(runtime.tools).toEqual(["Shell"]); expect(runtime.shell).toEqual(shellIdentity()); expect(runtime.systemHash).toMatch(/^[a-f0-9]{64}$/);
  const executed = events.find(event => event.type === "tool_result")!.result!;
  expect(executed.output).toContain("LOOP_SHELL_OK"); expect(executed.metadata?.execution).toEqual({ ...prepareShellCommand("echo LOOP_SHELL_OK"), cwd });
});

test.skipIf(process.platform !== "win32")("real Shell dispatch rejects the recorded invalid commands before approval or execution", async () => {
  const cwd = fixture();
  for (const command of ['"C:/diagnostic-only/not-launched.exe"', 'find C:/diagnostic-only -type f', 'tail -50 /C:/diagnostic-only/log.txt']) {
    let turn = 0, prompts = 0, ran = 0; const events: AgentEvent[] = []; const native = createShellTool();
    const tool = { ...native, async run(args: Parameters<typeof native.run>[0], ctx: Parameters<typeof native.run>[1]) { ran++; return native.run(args, ctx); } };
    const provider = { id: "mock", name: "fixture", models: () => ["m"], async *stream() { if (turn++ === 0) yield { type: "tool_call" as const, call: { id: "invalid", name: "Bash", arguments: { command } } }; else yield { type: "text_delta" as const, delta: "Stopped." }; yield { type: "end" as const, reason: "end_turn" as const }; } };
    await runAgentLoop({ cwd, provider, model: "m", tools: [tool], prompt: "diagnostic", maxTurns: 2, permission: createPermissionEngine("manual", { cwd }), promptUser: () => { prompts++; return "deny"; }, onEvent: event => events.push(event) });
    expect(prompts).toBe(0); expect(ran).toBe(0);
    const failure = events.find(event => event.type === "tool_result")!.result!;
    expect(failure.ok).toBe(false); expect(failure.output).toMatch(/quoted executable|Unix find|drive path/);
  }
});
