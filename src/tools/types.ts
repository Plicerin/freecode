import type { z } from "zod";
import type { ToolDefinition, ImagePart } from "../providers/types";
import type { AccessPolicy } from "../permissions/scope";
import type { ExecutionBudget } from "../agent/execution-budget";

export type { ToolDefinition } from "../providers/types";

import type { SubprocessPolicy } from "../utils/subprocess";

export interface ToolContext {
  subprocess?: SubprocessPolicy;
  /** Revalidate repository authorization immediately before async child dispatch. */
  beforeSubprocessStart?: () => Promise<void>;
  cwd: string;
  signal?: AbortSignal;
  onProgress?: (chunk: string) => void;
  accessPolicy?: AccessPolicy;
  budget?: ExecutionBudget;
}

export interface ToolResult {
  ok: boolean;
  output: string;
  error?: string;
  metadata?: Record<string, unknown>;
  /** Images produced by the tool (e.g. ViewImage); the agent loop feeds these
   * back into the conversation so the model can see them. */
  images?: ImagePart[];
}

export interface Tool<TArgs = unknown> {
  /** Actual execution identity for the built-in Shell; not a model-supplied label. */
  shell?: import("./shell-contract").ShellIdentity;
  name: string;
  description: string;
  schema: z.ZodType<TArgs>;
  permission: "safe" | "confirm" | "danger";
  /** Raw JSON Schema for params; set by MCP tools whose schema isn't Zod-derived. */
  parameters?: Record<string, unknown>;
  /** Trusted preparation supplies an immutable approval preview and one-shot runner. */
  prepareApproval?(args: TArgs, ctx: ToolContext): Promise<{ preview: unknown; run(): Promise<ToolResult> }>;
  run(args: TArgs, ctx: ToolContext): Promise<ToolResult>;
  /** Optional: when the model calls this tool with args that FAIL schema
   *  validation, return a pointed, instructive hint (appended to the generic
   *  "Invalid arguments" message) to nudge a fumbling model back on track —
   *  e.g. FileEdit telling it to supply path + oldText/newText or use FileWrite. */
  correctionHint?(rawArgs: unknown): string | undefined;
}

export function toProviderTool<T>(tool: Tool<T>): ToolDefinition<T> {
  return {
    name: tool.name,
    description: tool.description,
    schema: tool.schema,
    permission: tool.permission,
    parameters: tool.parameters,
  };
}
