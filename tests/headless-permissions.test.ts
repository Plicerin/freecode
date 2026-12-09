import { describe, test, expect, spyOn } from "bun:test";
import { mkdtempSync, existsSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as loader from "../src/config/loader";
import * as sessions from "../src/session/manager";
import { ResolvedConfigSchema } from "../src/config/schema";
import { MockProvider } from "../src/providers/mock";
import { runHeadless } from "../src/agent/headless";
import { extractAttachments } from "../src/agent/attachments";
import { resolveAccessPolicy } from "../src/permissions/scope";

async function headless(mode: "auto" | "manual" | "bypass", tool: string, args: Record<string, unknown>) {
  const cwd = mkdtempSync(join(tmpdir(), "freecode-headless-permission-"));
  writeFileSync(join(cwd, "safe.txt"), "SAFE_FIXTURE");
  const config = spyOn(loader, "loadConfig").mockReturnValue(ResolvedConfigSchema.parse({ provider: "mock", model: "test", permissionMode: mode, verifyMode: "off", maxTurns: 3, source: { provider: "cli", model: "cli", baseUrl: "default", apiKey: "default" } }));
  const session = spyOn(sessions, "newSession").mockReturnValue({ id: "test", cwd, path: join(cwd, "session.jsonl") });
  let turns = 0;
  const stream = spyOn(MockProvider.prototype, "stream").mockImplementation(async function* () {
    if (turns++ === 0) yield { type: "tool_call", call: { id: "test-call", name: tool, arguments: args } };
    else yield { type: "text_delta", delta: "Finished." };
    yield { type: "end", reason: "end_turn" };
  });
  const output: string[] = [];
  try {
    const result = await runHeadless({ cwd, prompt: "test", flags: {}, sink: (text) => output.push(text) });
    return { cwd, result, output: output.join(""), state: readFileSync(join(cwd, "session.state.json"), "utf8") };
  } finally { config.mockRestore(); session.mockRestore(); stream.mockRestore(); }
}

describe("headless scoped permissions", () => {
  test("auto mode cannot manufacture confirmation for a file write", async () => {
    const { cwd, result, output } = await headless("auto", "FileWrite", { path: "unapproved.txt", content: "should not write" });
    expect(existsSync(join(cwd, "unapproved.txt"))).toBe(false);
    expect(result.ok).toBe(false);
    expect(output).toContain("no interactive approval");
  });

  test("auto mode can read a scoped file using the supplied cwd", async () => {
    const { result, state } = await headless("auto", "FileRead", { path: "safe.txt" });
    expect(result.ok).toBe(true);
    expect(state).toContain("SAFE_FIXTURE");
  });

  test("explicit bypass still enables trusted unattended writes", async () => {
    const { cwd, result } = await headless("bypass", "FileWrite", { path: "approved.txt", content: "trusted" });
    expect(result.ok).toBe(true);
    expect(readFileSync(join(cwd, "approved.txt"), "utf8")).toBe("trusted");
  });

  test("attachment expansion cannot bypass file roots or sensitive-file rules", () => {
    const cwd = mkdtempSync(join(tmpdir(), "freecode-scoped-attachment-"));
    writeFileSync(join(cwd, ".env"), "dummy-secret");
    const outside = join(tmpdir(), `outside-attachment-${Date.now()}.txt`);
    writeFileSync(outside, "outside-fixture");
    const result = extractAttachments(`@.env @"${outside}"`, cwd, resolveAccessPolicy(cwd));
    expect(result.files).toHaveLength(0);
    expect(result.notes.filter((note) => note.startsWith("attachment blocked:"))).toHaveLength(2);
  });
});
