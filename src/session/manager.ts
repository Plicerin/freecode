import { existsSync, mkdirSync, readdirSync, readFileSync, appendFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { canonicalProjectPath, legacyEncodeProjectPath, projectDir, sessionPath, PROJECTS_DIR } from "../utils/paths";
import { newId, nowIso } from "../utils/ids";
import { debug } from "../utils/debug";
import { redactSecrets } from "../utils/redact";
import type { ChatMessage } from "../providers/types";
import { writeFileAtomic } from "../utils/atomic";

// Scrub known secret formats from EVERYTHING we persist to disk. `redactSecrets`
// was only applied to tool OUTPUT before — so a FileWrite of a `.env`, a pasted key
// in a prompt, or a secret the model echoes landed in cleartext in the session log
// (`.jsonl`) and `.state.json`, both under ~/.freecode (commonly cloud-synced). This
// walks every string in the event/messages and redacts it. Only actual secret
// patterns change, so normal content — and /recover, /resume, /expand — are
// unaffected except for the rare turn that genuinely contained a secret.
function redactDeep<T>(v: T): T {
  if (typeof v === "string") return redactSecrets(v).text as unknown as T;
  if (Array.isArray(v)) return v.map((x) => redactDeep(x)) as unknown as T;
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = redactDeep(val);
    return out as unknown as T;
  }
  return v;
}

export type SessionEvent =
  | { kind: "approval"; ts: string; audit: import("../permissions/approval-audit").ApprovalAudit }
  | { kind: "request"; ts: string; version: string; request: NonNullable<import("../agent/loop").AgentEvent["request"]> }
  | { kind: "user"; text: string; ts: string }
  | { kind: "assistant"; text: string; ts: string; usage?: Record<string, number> }
  | { kind: "tool_call"; id: string; name: string; args: Record<string, unknown>; ts: string }
  | { kind: "tool_result"; id: string; output: string; ok: boolean; ts: string; durationMs: number; metadata?: Record<string, unknown> }
  | { kind: "thinking"; text: string; ts: string }
  | { kind: "title"; text: string; ts: string }
  | { kind: "system"; text: string; ts: string };

export interface Session {
  id: string;
  cwd: string;
  path: string;
}

// Richer listing for the resume picker: a human title (if set via /rename), a
// preview of the first prompt, message count, and last-modified time.
export interface SessionMeta extends Session {
  title?: string;
  preview: string;
  count: number;
  mtime: number;
}

function ensureDir(dir: string): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

export function newSession(cwd: string): Session {
  ensureDir(PROJECTS_DIR);
  ensureDir(projectDir(cwd));
  const id = newId();
  const path = sessionPath(cwd, id);
  if (!existsSync(path)) {
    appendFileSync(path, JSON.stringify({ kind: "system", text: `session start cwd=${cwd}`, ts: nowIso() }) + "\n");
  }
  debug.log("new session", { id, path });
  return { id, cwd, path };
}

export function appendEvent(session: Session, event: SessionEvent): void {
  ensureDir(dirname(session.path));
  appendFileSync(session.path, JSON.stringify(redactDeep(event)) + "\n");
}

function legacyDirs(cwd: string): string[] {
  const want = legacyEncodeProjectPath(cwd).toLowerCase();
  try {
    return readdirSync(PROJECTS_DIR, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.toLowerCase() === want)
      .map((e) => join(PROJECTS_DIR, e.name));
  } catch {
    return [];
  }
}

/** Old collision-prone directories are accepted only when the session's own
 * start event proves it belongs to this cwd. */
function legacySessionMatches(path: string, cwd: string): boolean {
  try {
    for (const line of readFileSync(path, "utf8").split("\n").slice(0, 5)) {
      if (!line.trim()) continue;
      const event = JSON.parse(line) as { kind?: string; text?: string };
      const match = event.kind === "system" ? event.text?.match(/^session start cwd=(.*)$/) : undefined;
      if (match?.[1]) return canonicalProjectPath(match[1]) === canonicalProjectPath(cwd);
    }
  } catch { /* unreadable/corrupt legacy session */ }
  return false;
}

export function listSessions(cwd: string): Session[] {
  const primary = projectDir(cwd);
  const dirs = [primary, ...legacyDirs(cwd).filter((d) => d !== primary)];
  const sessions: Array<Session & { mtime: number }> = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter((name) => name.endsWith(".jsonl"))) {
      const path = join(dir, f);
      if (dir !== primary && !legacySessionMatches(path, cwd)) continue;
      sessions.push({ id: f.replace(/\.jsonl$/, ""), cwd, path, mtime: statSync(path).mtimeMs });
    }
  }
  return sessions
    .sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0))
    .map(({ mtime: _m, ...rest }) => rest as Session);
}

export function readSession(session: Session): SessionEvent[] {
  if (!existsSync(session.path)) return [];
  const raw = readFileSync(session.path, "utf8");
  const events: SessionEvent[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch (err) {
      debug.warn(`corrupt line in ${session.path}`, String(err));
    }
  }
  return events;
}

export function resumeSession(cwd: string, id: string): Session | undefined {
  return listSessions(cwd).find((session) => session.id === id);
}

/** Give the session a human-readable name (latest title event wins). */
export function setSessionTitle(session: Session, title: string): void {
  appendEvent(session, { kind: "title", text: title, ts: nowIso() });
}

/** The current title of a session from its events, if any. */
export function titleOf(events: SessionEvent[]): string | undefined {
  let t: string | undefined;
  for (const e of events) if (e.kind === "title") t = e.text; // last one wins
  return t;
}

/** Every tool_result's FULL output from a session log, oldest→newest. The
 *  durable source for /expand: context compaction/trimming evicts tool output
 *  from the live model context, but the session log keeps all of it. */
export function toolOutputs(events: SessionEvent[]): string[] {
  return events
    .filter((e): e is Extract<SessionEvent, { kind: "tool_result" }> => e.kind === "tool_result" && e.output.length > 0)
    .map((e) => e.output);
}

// The provider-format conversation (the model's actual working context, incl.
// tool_use/tool_result pairs and any compaction summary) is persisted alongside
// the event log so /resume restores the REAL context — not the text-only,
// tool-stripped rebuild. Overwritten each turn (latest-wins), sized to whatever
// the live session held (bounded by compaction), so it never grows unbounded.
function statePath(session: Session): string {
  return session.path.replace(/\.jsonl$/, ".state.json");
}

/** Persist the live provider-format conversation so a resume continues with the
 *  full context (tool calls + results), not just user/assistant text. Never throws. */
export function writeConversationState(session: Session, messages: ChatMessage[]): void {
  try {
    const p = statePath(session);
    ensureDir(dirname(p));
    writeFileAtomic(p, JSON.stringify({ v: 1, messages: redactDeep(messages) }));
  } catch (err) {
    debug.warn(`could not persist conversation state for ${session.id}`, String(err));
  }
}

/** The persisted provider-format conversation, if any. undefined for sessions
 *  saved before this existed (the caller falls back to historyFromEvents). */
export function readConversationState(session: Session): ChatMessage[] | undefined {
  const p = statePath(session);
  if (!existsSync(p)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(p, "utf8")) as { v?: number; messages?: ChatMessage[] };
    return Array.isArray(parsed.messages) ? parsed.messages : undefined;
  } catch (err) {
    debug.warn(`corrupt conversation state for ${session.id}`, String(err));
    return undefined;
  }
}

/** Sessions with display metadata, newest first — for the resume picker. */
export function listSessionMetas(cwd: string): SessionMeta[] {
  return listSessions(cwd)
    .map(({ id, path }) => {
      const mtime = statSync(path).mtimeMs;
      const events = readSession({ id, cwd, path });
      const firstUser = events.find((e) => e.kind === "user") as { text?: string } | undefined;
      const preview = (firstUser?.text ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
      const count = events.filter((e) => e.kind === "user" || e.kind === "assistant").length;
      return { id, cwd, path, title: titleOf(events), preview, count, mtime };
    })
    // Every launch creates a fresh session (a lone `system` start event). Those
    // have no conversation to resume, yet sort newest-first — so the empty
    // just-created session would top the picker and be the default pick, and
    // resuming it gives the model ZERO context ("no idea what it's resuming").
    // Show only sessions that actually hold a turn.
    .filter((m) => m.count > 0)
    .sort((a, b) => b.mtime - a.mtime);
}
