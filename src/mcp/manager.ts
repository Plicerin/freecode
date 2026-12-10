import type { SubprocessPolicy } from "../utils/subprocess";
import { McpClient, type McpClientOptions } from "./client";
import { mcpToolToTool, mcpToolPrefix } from "./adapter";
import type { Tool } from "../tools/types";
import type { McpServerConfig } from "../config/schema";
import { debug } from "../utils/debug";

export interface McpServerStatus {
  name: string;
  ok: boolean;
  toolCount: number;
  connecting?: boolean;
  error?: string;
}

export function mcpSummary(status: readonly McpServerStatus[]): string | null {
  if (!status.length) return null;
  const ok = status.filter(s => s.ok), pending = status.filter(s => s.connecting), failed = status.filter(s => !s.ok && !s.connecting);
  let text = `MCP: ${ok.length}/${status.length} server(s) connected, ${ok.reduce((n, s) => n + s.toolCount, 0)} tool(s) available`;
  if (pending.length) text += ` — connecting: ${pending.map(s => s.name).join(", ")} (built-in tools ready)`;
  if (failed.length) text += ` — failed: ${failed.map(s => `${s.name} (${s.error ?? "failed"})`).join("; ")}`;
  return text;
}

/** Connection changes are published after complete tool lists, never half-lists. */
export class McpManager {
  constructor(private readonly subprocess?: SubprocessPolicy, private readonly projectRoot: string = process.cwd(),
    private readonly makeClient: (opts: McpClientOptions) => McpClient = opts => new McpClient(opts)) {}
  private clients = new Map<string, McpClient>();
  private starting = new Map<string, Promise<McpServerStatus>>();
  private stopped = false;
  private readonly listeners = new Set<() => void>();
  private readonly _tools: Tool[] = [];
  private readonly _status: McpServerStatus[] = [];

  get tools(): Tool[] { return this._tools; }
  get status(): McpServerStatus[] { return this._status; }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private publish(): void {
    for (const listener of this.listeners) {
      try { listener(); } catch (error) { debug.warn("MCP status listener failed", String(error)); }
    }
  }
  private setStatus(status: McpServerStatus): void {
    const index = this._status.findIndex(s => s.name === status.name);
    if (index < 0) this._status.push(status); else this._status[index] = status;
    this.publish();
  }

  async startAll(servers: Record<string, McpServerConfig> | undefined): Promise<void> {
    await Promise.all(Object.entries(servers ?? {}).filter(([, cfg]) => !cfg.disabled).map(([name, cfg]) => this.startServer(name, cfg)));
  }

  startServer(name: string, cfg: McpServerConfig): Promise<McpServerStatus> {
    if (this.stopped) return Promise.resolve({ name, ok: false, toolCount: 0, error: "MCP manager is stopped." });
    const pending = this.starting.get(name);
    if (pending) return pending;
    const existing = this._status.find(s => s.name === name);
    if (existing?.ok) return Promise.resolve(existing);
    const client = this.makeClient({ name, command: cfg.command, args: cfg.args, env: cfg.env, cwd: this.projectRoot, subprocess: this.subprocess && { ...this.subprocess, projectRoot: this.projectRoot } });
    // Register before the first await, so stopAll also owns clients in startup.
    this.clients.set(name, client);
    this.setStatus({ name, ok: false, connecting: true, toolCount: 0 });
    if (this.stopped || this.clients.get(name) !== client) return Promise.resolve({ name, ok: false, toolCount: 0, error: "MCP startup cancelled." });
    const attempt = (async (): Promise<McpServerStatus> => {
      try {
        await client.start();
        const defs = await client.listTools();
        if (this.stopped || this.clients.get(name) !== client) {
          await client.close();
          return { name, ok: false, toolCount: 0, error: "MCP startup cancelled." };
        }
        const tools = defs.map(d => mcpToolToTool(client, d));
        this._tools.push(...tools);
        const status = { name, ok: true, toolCount: tools.length };
        this.setStatus(status);
        debug.log(`[mcp] '${name}' connected with ${tools.length} tools`);
        return status;
      } catch (error) {
        const status = { name, ok: false, toolCount: 0, error: error instanceof Error ? error.message : String(error) };
        if (!this.stopped && this.clients.get(name) === client) this.setStatus(status);
        await client.close().catch(() => {});
        if (this.clients.get(name) === client) this.clients.delete(name);
        return status;
      }
    })();
    this.starting.set(name, attempt);
    void attempt.finally(() => { if (this.starting.get(name) === attempt) this.starting.delete(name); });
    return attempt;
  }

  async stopServer(name: string): Promise<boolean> {
    const client = this.clients.get(name), pending = this.starting.get(name);
    const index = this._status.findIndex(s => s.name === name);
    const removed = !!client || index >= 0;
    this.clients.delete(name); this.starting.delete(name);
    const prefix = mcpToolPrefix(name);
    for (let i = this._tools.length - 1; i >= 0; i--) if (this._tools[i]!.name.startsWith(prefix)) this._tools.splice(i, 1);
    if (index >= 0) this._status.splice(index, 1);
    this.publish();
    await client?.close().catch(() => {});
    await pending;
    return removed;
  }

  summary(): string | null { return mcpSummary(this._status); }

  async stopAll(): Promise<void> {
    this.stopped = true;
    const clients = [...this.clients.values()], pending = [...this.starting.values()];
    this.clients.clear(); this.starting.clear();
    this._tools.length = 0; this._status.length = 0;
    this.publish();
    await Promise.all(clients.map(client => client.close().catch(() => {})));
    await Promise.all(pending);
  }
}
