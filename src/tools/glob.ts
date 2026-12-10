import { z } from "zod";
import { getEnv } from "../utils/env";
import type { Tool } from "./types";
import { resolve } from "node:path";
import { abortable } from "../utils/abort";
import { fileScopeViolation, toolScopeViolation, SENSITIVE_GLOBS } from "../permissions/scope";

// Like Grep, a Glob over a huge tree can stall for a long time (it's the read-only
// investigation plan mode leans on). Bound how long the AGENT waits — the walk may
// finish in the background, but the turn isn't frozen on it.
export function globTimeoutMs(): number {
  const n = Number(getEnv("FREECODE_GLOB_TIMEOUT_MS"));
  return Number.isFinite(n) && n > 0 ? n : 30_000;
}

const ArgsSchema = z.object({
  pattern: z.string().min(1).describe("A GLOB over file PATHS, e.g. `**/*.ts`, `src/**`, `*.json` — NOT a regex. Matches filenames/paths; to search file CONTENTS use Grep instead."),
  cwd: z.string().describe("Directory to glob from (defaults to the working directory).").optional(),
  ignore: z.array(z.string()).describe("Extra glob patterns to exclude, on top of .gitignore.").optional(),
  dot: z.boolean().describe("Include dotfiles / dot-directories (hidden entries).").optional(),
  onlyFiles: z.boolean().describe("Return only files (exclude directories).").optional(),
  onlyDirs: z.boolean().describe("Return only directories (exclude files).").optional(),
  limit: z.number().int().positive().max(10_000).describe("Cap on the number of paths returned.").optional(),
});

export const GlobTool: Tool<z.infer<typeof ArgsSchema>> = {
  name: "Glob",
  description: "Find files by NAME/PATH using a glob (e.g. **/*.ts). Respects .gitignore. Use to discover files before reading or editing. To search file CONTENTS, use Grep, not this.",
  schema: ArgsSchema,
  permission: "safe",
  async run(args, ctx) {
    const cwd = resolve(ctx.cwd, args.cwd ?? ".");
    const policy = ctx.accessPolicy;
    const blocked = policy && toolScopeViolation("Glob", args, ctx.cwd, policy);
    if (blocked) return { ok: false, output: "", error: blocked };
    try {
      const { default: fg } = await import("fast-glob");
      ctx.signal?.throwIfAborted();
      const walk = fg(args.pattern, {
        cwd,
        dot: args.dot ?? false,
        onlyFiles: args.onlyFiles ?? true,
        onlyDirectories: args.onlyDirs ?? false,
        ignore: [...(args.ignore ?? ["**/node_modules/**", "**/.git/**", "**/dist/**", "**/.next/**", "**/.cache/**"]), ...(policy && !policy.allowSensitiveFiles ? SENSITIVE_GLOBS : [])],
        absolute: false,
        followSymbolicLinks: false,
      });
      // Don't let the turn hang on a huge enumeration: cap the wait.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const matches = await Promise.race([
        abortable(walk, ctx.signal),
        new Promise<null>((r) => { timer = setTimeout(() => r(null), globTimeoutMs()); }),
      ]).finally(() => { if (timer) clearTimeout(timer); });
      if (matches === null) {
        return {
          ok: true,
          output: `[glob stopped after ${Math.round(globTimeoutMs() / 1000)}s — too many paths to walk. Narrow the \`cwd\` or use a more specific pattern.]`,
          metadata: { timedOut: true },
        };
      }
      const scoped = policy ? matches.filter((path) => !fileScopeViolation(resolve(cwd, path), false, policy)) : matches;
      const limited = args.limit ? scoped.slice(0, args.limit) : scoped;
      return {
        ok: true,
        output: limited.join("\n") || "(no matches)",
        metadata: { count: limited.length, total: matches.length },
      };
    } catch (err) {
      return { ok: false, output: "", error: `Glob failed: ${String(err)}` };
    }
  },
};
