import { writeFileSync, mkdirSync, existsSync, renameSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, resolve, isAbsolute } from "node:path";
import { z } from "zod";
import type { Tool } from "./types";
import { structuredWriteError } from "./structured-validate";
import { suggestPath } from "./suggest-path";
import { fileScopeViolation } from "../permissions/scope";

const ArgsSchema = z.object({
  path: z.string().min(1).describe("Path of the file to write (created if missing, OVERWRITTEN in full if it exists). Prefer FileEdit for changing part of an existing file."),
  content: z.string().describe("The COMPLETE new file contents. This replaces the whole file — include everything, not just the changed lines."),
  createDirs: z.boolean().describe("Create any missing parent directories for `path`.").optional(),
});

export const FileWriteTool: Tool<z.infer<typeof ArgsSchema>> = {
  name: "FileWrite",
  description: "Write content to a file. Creates parent directories on request. Atomic via temp + rename.",
  schema: ArgsSchema,
  permission: "confirm",
  async run(args, ctx) {
    const abs = isAbsolute(args.path) ? args.path : resolve(ctx.cwd, args.path);
    const blocked = ctx.accessPolicy && fileScopeViolation(abs, true, ctx.accessPolicy);
    if (blocked) return { ok: false, output: "", error: blocked };
    if (args.createDirs ?? true) {
      mkdirSync(dirname(abs), { recursive: true });
    } else {
      if (!existsSync(dirname(abs))) {
        const hint = suggestPath(dirname(abs));
        return { ok: false, output: "", error: `Parent directory does not exist: ${dirname(abs)}${hint ? ` — did you mean "${hint}"?` : ""}` };
      }
    }
    const jsonError = structuredWriteError(args.path, args.content);
    if (jsonError) {
      return { ok: false, output: "", error: jsonError };
    }
    const existed = existsSync(abs);
    const tmp = `${abs}.${randomUUID()}.freecode-tmp`;
    try {
      writeFileSync(tmp, args.content, { encoding: "utf8", flag: "wx", mode: 0o600 });
      renameSync(tmp, abs);
    } catch (err) {
      try { unlinkSync(tmp); } catch { /* no temporary file to clean */ }
      return { ok: false, output: "", error: `Write failed: ${String(err)}` };
    }
    return {
      ok: true,
      output: `Wrote ${args.content.length} bytes to ${args.path}${existed ? " (overwrote existing)" : " (new file)"}`,
      metadata: { path: abs, bytes: args.content.length, existed },
    };
  },
};
