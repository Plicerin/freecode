import { beforeAll, afterAll, describe, test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, readdirSync, existsSync, rmSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dir, "..");
const cache = join(root, "node_modules", ".cache");
mkdirSync(cache, { recursive: true });
const scratch = mkdtempSync(join(cache, "freecode-startup-")), dist = join(scratch, "dist");
const cli = join(dist, "cli.js");
const cleanEnv = () => {
  const env = { ...process.env, NODE_ENV: "production", CI: "false", CONTINUOUS_INTEGRATION: "false", FREECODE_ICONS: "ascii", NO_COLOR: "1" };
  for (const name of Object.keys(env)) if (name.startsWith("CLAUDE_CODE_") || name.endsWith("_API_KEY") || name.startsWith("FREECODE_") || name === "HONCHO_URL") delete (env as NodeJS.ProcessEnv)[name];
  return { ...env, FREECODE_ICONS: "ascii", FREECODE_NO_UPDATE_CHECK: "1" };
};
async function command(args: string[], env: NodeJS.ProcessEnv = cleanEnv()) {
  const child = Bun.spawn(["node", ...args], { cwd: scratch, env, stdout: "pipe", stderr: "pipe" });
  const timeout = setTimeout(() => child.kill(), 15000);
  try { const [status, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]); return { status, out, err }; }
  finally { clearTimeout(timeout); }
}
beforeAll(async () => {
  const result = await command([join(root, "build.mjs")], { ...cleanEnv(), FREECODE_BUILD_OUTDIR: dist });
  expect(result.status).toBe(0); expect(existsSync(cli)).toBe(true);
}, 30000);
afterAll(async () => {
  const target = resolve(scratch);
  if (dirname(target) !== resolve(cache) || !target.split(/[\\/]/).at(-1)?.startsWith("freecode-startup-")) throw new Error("Unsafe generated startup fixture cleanup.");
  // Windows can briefly retain the generated bundle after the child exits.
  for (let attempt = 0; ; attempt++) {
    try { rmSync(target, { recursive: true, force: true }); return; }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (process.platform !== "win32" || !["EBUSY", "EPERM", "ENOTEMPTY"].includes(code) || attempt >= 40) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
});

function setup() {
  const directory = mkdtempSync(join(scratch, "case-")), home = join(directory, "home"), project = join(directory, "project");
  mkdirSync(join(home, ".freecode"), { recursive: true }); mkdirSync(project);
  const gate = join(directory, "gate"), started = join(directory, "started"), initialized = join(directory, "initialized"), script = join(directory, "server.mjs");
  writeFileSync(script, `import {existsSync,writeFileSync} from 'node:fs';
    const gate=${JSON.stringify(gate)}, initialized=${JSON.stringify(initialized)};
    writeFileSync(${JSON.stringify(started)},String(process.pid));
    let buffer='', pending;
    const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');
    const timer=setInterval(()=>{if(pending&&existsSync(gate)){writeFileSync(initialized,'yes');send({id:pending.id,result:{protocolVersion:'2024-11-05',capabilities:{tools:{}}}});pending=null;}},10);
    process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>{buffer+=chunk;let i;while((i=buffer.indexOf('\\n'))>=0){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);if(!line)continue;const msg=JSON.parse(line);if(msg.method==='initialize')pending=msg;else if(msg.method==='tools/list')send({id:msg.id,result:{tools:[{name:'echo',inputSchema:{type:'object',properties:{}}}]}});}});
    process.stdin.on('end',()=>{clearInterval(timer);process.exit(0)});
    setTimeout(()=>process.exit(0),20000).unref();`);
  writeFileSync(join(home, ".freecode", "settings.json"), JSON.stringify({ memory: { enabled: false }, mcpServers: { slow: { command: "node", args: [script] } } }));
  const preload = join(directory, "stdin.mjs");
  writeFileSync(preload, "Object.defineProperty(process.stdin,'isTTY',{value:true}); process.stdin.setRawMode=()=>process.stdin; Object.defineProperty(process.stdout,'isTTY',{value:true}); process.stdout.columns=100;process.stdout.rows=35;");
  return { directory, home, project, gate, started, initialized, preload };
}
function launch(f: ReturnType<typeof setup>, extra: string[] = []) {
  const child = Bun.spawn(["node", "--import", pathToFileURL(f.preload).href, cli, "--provider", "mock", "--model", "mock-1", ...extra], {
    cwd: f.project, env: { ...cleanEnv(), HOME: f.home, USERPROFILE: f.home }, stdin: "pipe", stdout: "pipe", stderr: "pipe",
  });
  const state = { text: "", err: "" };
  async function drain(stream: ReadableStream<Uint8Array>, key: "text" | "err") {
    const reader = stream.getReader(), decoder = new TextDecoder();
    for (;;) { const r = await reader.read(); if (r.done) break; state[key] += decoder.decode(r.value, { stream: true }); }
  }
  const drained = Promise.all([drain(child.stdout, "text"), drain(child.stderr, "err")]);
  return { child, state, async until(predicate: () => boolean) {
    const deadline = Date.now() + 10000;
    while (!predicate()) { if (Date.now() > deadline || child.exitCode !== null) throw new Error(`Startup fixture did not reach expected state. ${state.err}\n${state.text.slice(-3000)}`); await new Promise(r => setTimeout(r, 10)); }
  }, async close() { if (child.exitCode === null) { child.stdin.write("\x03"); await child.stdin.flush(); }
    const timer = setTimeout(() => child.kill(), 5000); try { await child.exited; await drained; } finally { clearTimeout(timer); }
  } };
}
function events(home: string): Array<Record<string, any>> {
  const projects = join(home, ".freecode", "projects"); if (!existsSync(projects)) return [];
  return readdirSync(projects).flatMap(dir => readdirSync(join(projects, dir)).filter(name => name.endsWith(".jsonl")).flatMap(name => readFileSync(join(projects, dir, name), "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line))));
}

describe("packaged startup behavior", () => {
  test("help and version do not load terminal, schema, or unused tool dependencies", async () => {
    const loader = join(scratch, "no-heavy-loader.mjs");
    writeFileSync(loader, "export async function resolve(specifier,context,next){if(['react','ink','zod','turndown','fast-glob','diff'].includes(specifier))throw new Error('EAGER_DEPENDENCY:'+specifier);return next(specifier,context)}");
    for (const flag of ["--version", "--help"]) { const result = await command(["--experimental-loader", pathToFileURL(loader).href, cli, flag]); expect(result.status).toBe(0); expect(result.err).not.toContain("EAGER_DEPENDENCY"); expect(result.out.length).toBeGreaterThan(5); }
    expect(readdirSync(join(dist, "chunks")).length).toBeGreaterThan(1);
  });
  test("the UI appears while MCP is blocked, and --prompt waits for its complete tool list", async () => {
    const f = setup(), app = launch(f, ["--prompt", "hello", "--verify-mode", "off"]);
    try {
      await app.until(() => app.state.text.includes("Ready") && existsSync(f.started));
      expect(existsSync(f.initialized)).toBe(false); expect(events(f.home).some(e => e.kind === "request")).toBe(false);
      writeFileSync(f.gate, "connect");
      await app.until(() => events(f.home).some(e => e.kind === "assistant" && e.text));
      const request = events(f.home).find(e => e.kind === "request"); expect(request?.request.tools).toContain("slow__echo");
      expect(app.state.text).toContain("MCP:");
    } finally { await app.close(); }
  }, 30000);
  test("built-in tools remain usable during MCP startup; newly connected tools join later turns", async () => {
    const f = setup(), app = launch(f, ["--verify-mode", "off"]);
    try {
      await app.until(() => app.state.text.includes("Ready") && existsSync(f.started));
      app.child.stdin.write("hello"); await app.child.stdin.flush(); await app.until(() => app.state.text.includes("hello"));
      app.child.stdin.write("\r"); await app.child.stdin.flush(); await app.until(() => events(f.home).some(e => e.kind === "assistant" && e.text));
      expect(events(f.home).find(e => e.kind === "request")?.request.tools).not.toContain("slow__echo");
      expect(existsSync(f.initialized)).toBe(false);
      writeFileSync(f.gate, "connect"); await app.until(() => app.state.text.includes("1/1 server(s) connected"));
      app.child.stdin.write("hello again"); await app.child.stdin.flush(); await app.until(() => app.state.text.includes("hello again"));
      app.child.stdin.write("\r"); await app.child.stdin.flush(); await app.until(() => events(f.home).filter(e => e.kind === "request").length >= 2);
      expect(events(f.home).filter(e => e.kind === "request").at(-1)?.request.tools).toContain("slow__echo");
    } finally { await app.close(); }
  }, 30000);
  test("typing settles the splash without later animation repaints", async () => {
    const f = setup(), app = launch(f);
    try {
      await app.until(() => app.state.text.includes("Ready"));
      app.child.stdin.write("EARLY_INPUT_MARKER"); await app.child.stdin.flush();
      await app.until(() => app.state.text.includes("EARLY_INPUT_MARKER"));
      const headers = (app.state.text.match(/Provider/g) ?? []).length;
      await new Promise(r => setTimeout(r, 850));
      expect((app.state.text.match(/Provider/g) ?? []).length).toBe(headers);
      expect(events(f.home).some(e => e.kind === "request")).toBe(false);
    } finally { await app.close(); }
  }, 30000);
  test("exiting during a connection cancels the server instead of waiting for its timeout", async () => {
    const f = setup(), app = launch(f);
    await app.until(() => app.state.text.includes("Ready") && existsSync(f.started));
    const serverPid = Number(readFileSync(f.started, "utf8"));
    try { await app.close(); expect(app.child.exitCode).toBe(0); expect(existsSync(f.initialized)).toBe(false);
      let alive = true; try { process.kill(serverPid, 0); } catch { alive = false; } expect(alive).toBe(false);
    } finally { await app.close(); }
  }, 30000);
});
