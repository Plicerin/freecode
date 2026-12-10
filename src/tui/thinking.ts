import type { Key } from "ink";
import { ICON_MODE } from "./icons";

export function thinkingLabel(expanded = false): string {
  const arrow = ICON_MODE === "ascii" ? (expanded ? "v" : ">") : (expanded ? "▼" : "▶");
  return `${arrow} Thinking · Ctrl+O ${expanded ? "collapse" : "expand"}`;
}

/** The same collapsed text is used for rendering and viewport accounting. */
export function thinkingDisplayText(message: { role: string; text: string }): string {
  return message.role === "reasoning" ? thinkingLabel() : message.text;
}

export function selectThinking<T extends { id: string; role: string; text: string }>(messages: readonly T[], n: number): T | undefined {
  if (!Number.isSafeInteger(n) || n < 1) return undefined;
  let count = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === "reasoning" && m.text.trim() && ++count === n) return m;
  }
  return undefined;
}

/** Terminal controls are escaped; graphemes stay intact and wide glyphs use two cells. */
export function thinkingPage(text: string, width: number, height: number, offset = 0): { text: string; offset: number; total: number; end: number } {
  const columns = Math.max(12, Math.floor(width));
  const rows = Math.max(1, Math.floor(height));
  const safe = text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ")
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g,
      (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const lines: string[] = [];
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  for (const line of safe.split("\n")) {
    let current = "";
    let cells = 0;
    for (const { segment } of segmenter.segment(line)) {
      const size = /[\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe6f\uff01-\uff60\uffe0-\uffe6]/u.test(segment) ? 2 : /^\p{Mark}+$/u.test(segment) ? 0 : 1;
      if (current && cells + size > columns) { lines.push(current); current = ""; cells = 0; }
      current += segment;
      cells += size;
    }
    lines.push(current);
  }
  const first = Math.max(0, Math.min(Math.floor(offset), Math.max(0, lines.length - rows)));
  return { text: lines.slice(first, first + rows).join("\n"), offset: first, total: lines.length, end: Math.min(lines.length, first + rows) };
}

/** Called only after approval/picker input handlers. Ctrl+T keeps its tasks binding. */
export function thinkingInput(input: string, key: Pick<Key, "ctrl" | "escape" | "upArrow" | "downArrow" | "pageUp" | "pageDown">, open: boolean): "toggle" | "close" | "up" | "down" | "pageUp" | "pageDown" | undefined {
  if (key.ctrl && input === "o") return "toggle";
  if (!open) return undefined;
  if (key.escape) return "close";
  if (key.upArrow) return "up";
  if (key.downArrow) return "down";
  if (key.pageUp) return "pageUp";
  if (key.pageDown) return "pageDown";
  return undefined;
}
