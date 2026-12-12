import { z } from "zod";

export const ProviderIdSchema = z.enum([
  "anthropic",
  "openai",
  "gemini",
  "github-models",
  "openrouter",
  "bedrock",
  "vertex",
  "ollama",
  "lmstudio",
  "llama-server",
  "nim",
  "deepseek",
  "mock",
]);
export type ProviderId = z.infer<typeof ProviderIdSchema>;

export const PermissionModeSchema = z.enum(["manual", "auto", "bypass"]);
export type PermissionMode = z.infer<typeof PermissionModeSchema>;

export const ThemeNameSchema = z.enum(["dark", "light"]);
export type ThemeName = z.infer<typeof ThemeNameSchema>;

export const WebSearchProviderSchema = z.enum([
  "duckduckgo",
  "tavily",
  "exa",
  "firecrawl",
]);
export type WebSearchProvider = z.infer<typeof WebSearchProviderSchema>;

export const ProfileSchema = z.object({
  provider: ProviderIdSchema.optional(),
  baseUrl: z.string().url().optional(),
  apiKey: z.string().optional(),
  model: z.string().min(1).optional(),
});
export type Profile = z.infer<typeof ProfileSchema>;

/** A stdio MCP server: a command to spawn that speaks MCP over stdin/stdout. */
export const McpServerSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  /** Skip this server without deleting its config. */
  disabled: z.boolean().optional(),
});
export type McpServerConfig = z.infer<typeof McpServerSchema>;

/** Cross-session memory backend (Honcho). All optional in settings; the loader
 *  fills defaults and reads the base URL from settings or FREECODE_HONCHO_URL. */
export const MemorySettingsSchema = z.object({
  enabled: z.boolean().optional(),
  provider: z.literal("honcho").optional(),
  baseUrl: z.string().url().optional(),
  workspace: z.string().min(1).optional(),
  peer: z.string().min(1).optional(),
  apiKey: z.string().optional(),
});
export type MemorySettings = z.infer<typeof MemorySettingsSchema>;

/** A lifecycle hook: a shell command, optionally filtered by tool name. */
export const HookSchema = z.object({
  matcher: z.string().optional(), // regex tested against the tool name (default: all)
  command: z.string().min(1),
  timeoutMs: z.number().int().positive().max(600_000).optional(),
});
export type HookConfig = z.infer<typeof HookSchema>;
export const HooksSchema = z.record(z.string(), z.array(HookSchema)); // keyed by event name
export type HooksConfig = z.infer<typeof HooksSchema>;

export const PermissionScopesSchema = z.object({
  readRoots: z.array(z.string().min(1)).optional(),
  writeRoots: z.array(z.string().min(1)).optional(),
  webOrigins: z.array(z.string().url()).optional(),
  allowSensitiveFiles: z.boolean().optional(),
});

/** Docker is opt-in; unknown security options must never silently disappear. */
export const SandboxSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("off") }).strict(),
  z.object({
    mode: z.literal("docker"),
    image: z.string().regex(/^(?:[a-zA-Z0-9][a-zA-Z0-9._/:\-]*@)?sha256:[a-f0-9]{64}$/, "Use a cached immutable image ID or repository digest"),
    network: z.enum(["none", "bridge"]).default("none"),
    workspaceSource: z.enum(["copy", "bind"]).default("copy"),
    workspace: z.enum(["read-write", "read-only"]).default("read-write"),
    memoryMb: z.number().int().min(64).max(32768).default(1024),
    cpus: z.number().min(0.1).max(32).default(2),
    pidsLimit: z.number().int().min(16).max(1024).default(128),
    tmpMb: z.number().int().min(16).max(1024).default(128),
    dockerPath: z.string().min(1).optional(),
  }).strict(),
]);
export type SandboxConfig = z.infer<typeof SandboxSchema>;

export const SubprocessSchema = z.object({
  sandbox: SandboxSchema.optional(),
  inheritEnv: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).max(100).optional(),
  timeoutMs: z.number().int().positive().max(600_000).optional(),
}).strict();

export const SettingsSchema = z.object({
  subprocess: SubprocessSchema.optional(),
  model: z.string().min(1).optional(),
  permissionMode: PermissionModeSchema.optional(),
  webSearchProvider: WebSearchProviderSchema.optional(),
  theme: ThemeNameSchema.optional(),
  maxTurns: z.number().int().nonnegative().optional(), // 0 = uncapped
  contextThreshold: z.number().min(0.1).max(1).optional(),
  /** MRM: throttle to at most N provider requests per minute (0/unset = off). */
  maxRequestsPerMinute: z.number().int().nonnegative().optional(),
  enablePromptCache: z.boolean().optional(),
  enableExtendedThinking: z.boolean().optional(),
  extraEnv: z.record(z.string(), z.string()).optional(),
  mcpServers: z.record(z.string(), McpServerSchema).optional(),
  hooks: HooksSchema.optional(),
  permissions: PermissionScopesSchema.optional(),
  trustedProviderOrigins: z.record(z.string(), z.array(z.string().url())).optional(),
  verify: z.union([z.string(), z.array(z.string())]).optional(),
  verifyMode: z.enum(["off", "on", "strict"]).optional(),
  verificationRules: z.array(z.object({ files: z.array(z.string().min(1)).min(1), commands: z.array(z.string().min(1)).min(1), cwd: z.string().optional() })).optional(),
  acceptanceChecks: z.array(z.string().min(1)).optional(),
  executionBudget: z.object({
    maxCostUsd: z.number().finite().nonnegative().optional(),
    maxDurationMs: z.number().int().nonnegative().optional(),
    maxToolCalls: z.number().int().nonnegative().optional(),
    maxProviderRequests: z.number().int().nonnegative().optional(),
  }).optional(),
  memory: MemorySettingsSchema.optional(),
});
export type Settings = z.infer<typeof SettingsSchema>;

export const ResolvedConfigSchema = z.object({
  subprocess: SubprocessSchema.optional(),
  provider: ProviderIdSchema,
  baseUrl: z.string().url().optional(),
  apiKey: z.string().optional(),
  model: z.string().min(1),
  permissionMode: PermissionModeSchema.default("manual"),
  webSearchProvider: WebSearchProviderSchema.default("duckduckgo"),
  theme: ThemeNameSchema.default("dark"),
  maxTurns: z.number().int().nonnegative().default(0), // 0 = uncapped (loop runs until the model finishes or the failure circuit-breaker trips)
  contextThreshold: z.number().min(0.1).max(1).default(0.8),
  maxRequestsPerMinute: z.number().int().nonnegative().default(0), // 0 = unthrottled
  enablePromptCache: z.boolean().default(true),
  enableExtendedThinking: z.boolean().default(false),
  mcpServers: z.record(z.string(), McpServerSchema).optional(),
  hooks: HooksSchema.optional(),
  permissions: PermissionScopesSchema.optional(),
  trustedProviderOrigins: z.record(z.string(), z.array(z.string().url())).optional(),
  verify: z.union([z.string(), z.array(z.string())]).optional(),
  verifyMode: z.enum(["off", "on", "strict"]).default("on"),
  verificationRules: SettingsSchema.shape.verificationRules,
  acceptanceChecks: SettingsSchema.shape.acceptanceChecks,
  executionBudget: SettingsSchema.shape.executionBudget,
  memory: z.object({
    enabled: z.boolean(),
    provider: z.literal("honcho"),
    baseUrl: z.string().url().optional(),
    workspace: z.string(),
    peer: z.string(),
    apiKey: z.string().optional(),
  }).optional(),
  source: z.object({
    provider: z.enum(["cli", "profile", "env", "settings", "default"]),
    model: z.enum(["cli", "profile", "env", "settings", "default"]),
    baseUrl: z.enum(["cli", "profile", "env", "settings", "default"]),
    apiKey: z.enum(["cli", "profile", "env", "settings", "default"]),
  }),
});
export type ResolvedConfig = z.infer<typeof ResolvedConfigSchema>;
