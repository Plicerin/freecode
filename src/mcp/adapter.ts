import { z } from "zod";
import { SandboxSchema } from "../config/schema";
import type { Tool, ToolContext, ToolResult } from "../tools/types";
import type { McpClient, McpToolDef } from "./client";

// MCP servers validate their own arguments, so we accept any object and pass
// it through. The real schema is advertised to the model via `parameters`.
const PASSTHROUGH = z.record(z.string(), z.unknown());

/** Tool/function names must be [a-zA-Z0-9_-], max 64 chars (OpenAI's limit). */
export function sanitizeName(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]/g, "_");
}

/** The prefix every tool from a given MCP server carries (`<server>__`) — lets
 *  the manager find and remove a server's tools when it's unloaded live. */
export function mcpToolPrefix(serverName: string): string {
  return `${sanitizeName(serverName)}__`;
}

function normalizeSchema(schema: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!schema || typeof schema !== "object") return { type: "object", properties: {} };
  // Ensure a top-level `type` (providers reject params without one); a real
  // type in the server schema overrides the default.
  return { type: "object", ...schema };
}

/** Wrap a discovered MCP tool as a freecode Tool. */
export function mcpToolToTool(client: McpClient, def: McpToolDef): Tool<Record<string, unknown>> {
  const name = `${sanitizeName(client.name)}__${sanitizeName(def.name)}`.slice(0, 64);
  const parameters = normalizeSchema(def.inputSchema);

  return {
    name,
    description: def.description ?? `${def.name} (MCP tool from ${client.name})`,
    schema: PASSTHROUGH,
    parameters,
    permission: "confirm", // external tools are never auto-safe
    async run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
      try {
        const expected = JSON.stringify(SandboxSchema.parse(ctx.subprocess?.sandbox ?? { mode: "off" }));
        if (expected !== client.sandboxBoundary) {
          await client.close();
          return { ok: false, output: "", error: "MCP sandbox policy changed. Restart freecode to reconnect the server under the current policy." };
        }
        const { text, isError } = await client.callTool(def.name, args ?? {});
        return {
          ok: !isError,
          output: text,
          error: isError ? "MCP tool reported an error" : undefined,
          metadata: { mcpServer: client.name, mcpTool: def.name },
        };
      } catch (err) {
        return { ok: false, output: "", error: err instanceof Error ? err.message : String(err) };
      }
    },
  };
}
