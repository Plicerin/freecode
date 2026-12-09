import React from "react";
import { Box, Text } from "ink";
import chalk from "chalk";
import type { makeTheme } from "./theme";

type Theme = ReturnType<typeof makeTheme>;

// The freecode owl — verification-first identity made flesh: big watchful
// eyes that check before they blink "done". Drawn in block shading so the
// silhouette reads at any color depth. In this source drawing, the solid `█`
// marks the pupils. Color terminals preserve both source rows per line using
// half-blocks; the original shaded view remains available without color.
export const OWL: string[] = [
  "░░▓▓░░░░░░▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓░░░░░░░░▓▓░░",
  "░░▓▓▓▓▓▓▓▓▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▓▓▓▓▓▓▓▓▓▓░░",
  "░░▓▓▓▓▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▓▓▓▓░░",
  "░░░░▓▓▒▒▓▓▓▓▓▓▓▓▒▒▒▒▒▒▒▒▒▒▓▓▓▓▓▓▓▓▒▒▓▓░░░░",
  "░░░░▓▓▓▓        ▓▓▒▒▒▒▒▒▓▓        ▓▓▓▓░░░░",
  "░░░░▓▓    ████    ▓▓▒▒▓▓    ████    ▓▓░░░░",
  "░░░░▓▓  ████  ██  ▓▓▒▒▓▓  ████  ██  ▓▓░░░░",
  "░░░░▓▓  ████████  ▓▓▒▒▓▓  ████████  ▓▓░░░░",
  "░░░░▓▓    ████    ▓▓▓▓▓▓    ████    ▓▓░░░░",
  "░░░░░░▓▓        ▓▓      ▓▓        ▓▓░░░░░░",
  "░░░░▓▓▒▒▓▓▓▓▓▓▓▓▒▒▓▓  ▓▓▒▒▓▓▓▓▓▓▓▓▒▒▓▓░░░░",
  "░░░░▓▓▒▒▒▒▒▒▒▒▒▒▒▒▒▒▓▓▒▒▒▒▓▓▒▒▒▒▒▒▒▒▓▓░░░░",
  "░░░░▓▓▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▓▓▒▒▒▒▒▒▒▒▒▒▓▓░░",
  "░░░░▓▓▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▓▓▒▒▒▒▒▒▒▒▒▒▓▓░░",
  "░░░░▓▓▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▓▓▒▒▒▒▒▒▒▒▒▒▒▒▓▓",
  "░░░░▓▓▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▓▓▒▒▒▒▒▒▒▒▒▒▓▓",
  "░░░░░░▓▓▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▓▓▒▒▒▒▒▒▒▒▒▒▓▓",
  "░░░░░░▓▓▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▓▓▒▒▒▒▒▒▒▒▓▓",
  "░░░░░░░░▓▓▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▓▓▒▒▒▒▒▒▓▓",
  "░░░░░░░░░░▓▓▓▓▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▓▓▓▓▒▒▓▓",
  "░░░░░░░░░░░░░░▓▓▓▓▓▓▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▓▓░░",
  "░░░░░░░░░░░░▓▓░░░░░░▓▓▓▓▓▓▓▓▓▓▓▓▓▓▒▒▒▒▓▓░░",
  "░░░░░░░░░░░░▓▓▓▓▓▓▓▓░░░░░░▓▓░░░░▓▓▒▒▒▒▓▓░░",
  "░░░░▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▓▓▓▓▓▓░░░░░░░░▓▓▒▒▓▓░░",
  "▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒░░░░▓▓░░░░",
  "░░▒▒▒▒▒▒░░▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒░░",
  "░░░░░░░░░░░░▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒░░░░░░",
  "░░░░░░░░░░░░░░░░░░░░░░▒▒▒▒░░░░░░░░░░░░░░░░",
];

// Tiny owl for tight spots (prompt, status line, headless banner).
export const OWL_MICRO = "(◉‿◉)";

// Eye-dart animation for when Bubo is working: the pupils sweep
// left · center · right · center, as if scanning the problem. Idle = OWL_MICRO.
export const OWL_FRAMES = ["(◉‿◉)", "(◐‿◐)", "(◉‿◉)", "(◑‿◑)"];

// He has a name: Bubo — after the bronze mechanical owl Athena forged to watch
// over Perseus in Clash of the Titans. A *built*, watchful companion that
// checks the path ahead — fitting for a tool that verifies before it claims.
export const MASCOT_NAME = "Bubo";
export const MASCOT_BIO =
  "Bubo — the freecode owl, named for the bronze owl Athena built to watch over Perseus. Built to watch the path ahead: he checks before he speaks, so a \"done\" is something he's seen, not something he's guessing.";

// Legacy shaded palette for terminals without color. The body shades from
// brand azure outline (▓) through muted slate (▒) to a receding dim field (░).
function glyphColor(ch: string, theme: Theme): { color?: string; bold?: boolean } {
  switch (ch) {
    case "█":
      return { color: theme.isDark ? "#9ed0ff" : "#1d6fe0", bold: true }; // eyes — glow
    case "▓":
      return { color: theme.hex.assistant }; // outline / facial disc — brand azure
    case "▒":
      return { color: theme.isDark ? "#5f7194" : "#7c8aa6" }; // feathers — slate
    case "░":
      return { color: theme.isDark ? "#313a4e" : "#c3cdda" }; // background — recedes
    default:
      return {}; // spaces (eye-whites) — terminal default
  }
}

// Run-length encode each row so adjacent same-glyph runs share one <Text>.
function colorRow(line: string, theme: Theme): React.ReactElement[] {
  const segs: React.ReactElement[] = [];
  let i = 0;
  while (i < line.length) {
    const ch = line[i]!;
    let j = i + 1;
    while (j < line.length && line[j] === ch) j++;
    const { color, bold } = glyphColor(ch, theme);
    segs.push(
      <Text key={i} color={color} bold={bold}>
        {line.slice(i, j)}
      </Text>,
    );
    i = j;
  }
  return segs;
}

/** Legacy shaded fallback, retaining the original startup dimensions. */
export function owlHalf(): string[] {
  return OWL
    .filter((_, i) => i % 2 === 0)
    .map((row) => [...row].filter((_, j) => j % 2 === 0).join(""));
}

// Eye-dart: the pupils (the only `█` glyphs) live in white sockets bounded by the
// facial disc. Shifting each `█` run one cell toward `dir` — but only INTO a space,
// never over the disc — moves Bubo's gaze while preserving every row's width.
function shiftEyesOnce(rows: string[], dir: 1 | -1): string[] {
  return rows.map((row) => {
    const a = [...row];
    const runs: Array<[number, number]> = [];
    for (let i = 0; i < a.length; ) {
      if (a[i] === "█") { let j = i; while (j < a.length && a[j] === "█") j++; runs.push([i, j]); i = j; }
      else i++;
    }
    // Move outermost run first so a shift never collides with an un-moved run.
    for (const [s, e] of dir > 0 ? runs.slice().reverse() : runs) {
      if (dir > 0) { if (e < a.length && a[e] === " ") { a[e] = "█"; a[s] = " "; } }
      else { if (s > 0 && a[s - 1] === " ") { a[s - 1] = "█"; a[e - 1] = " "; } }
    }
    return a.join("");
  });
}

/** Dart the gaze by `offset` cells (negative = left); the socket clamps it. */
export function dartEyes(rows: string[], offset: number): string[] {
  let out = rows;
  const dir = offset >= 0 ? 1 : -1;
  for (let k = 0; k < Math.abs(offset); k++) out = shiftEyesOnce(out, dir);
  return out;
}

/** Collapse duplicated horizontal source pixels, retaining EVERY source row. */
export function owlPixels(eyeOffset = 0): string[] {
  const pixels = OWL.map((row) => [...row].filter((_, x) => x % 2 === 0).join(""));
  const offset = Number.isFinite(eyeOffset) ? Math.max(-2, Math.min(2, Math.trunc(eyeOffset))) : 0;
  return offset ? dartEyes(pixels, offset) : pixels;
}

export interface OwlCell { glyph: string; color?: string; backgroundColor?: string }

function pixelColor(glyph: string, row: number, theme: Theme): string | undefined {
  switch (glyph) {
    case "▓": return theme.isDark ? "#78acf0" : "#2d67a6";
    case "▒": return theme.isDark ? (row >= 12 ? "#3c526d" : "#6985a8") : (row >= 12 ? "#9aa8ba" : "#6b84a3");
    case "█": return theme.isDark ? "#d6eaff" : "#173c69";
    default: return undefined; // background shading and eye sockets are transparent
  }
}

/** Approved B rendering: pack both vertical pixels into the original 21×14 cells. */
export function owlCells(theme: Theme, eyeOffset = 0): OwlCell[][] {
  const pixels = owlPixels(eyeOffset);
  const rows: OwlCell[][] = [];
  for (let y = 0; y < pixels.length; y += 2) {
    rows.push([...pixels[y]!].map((top, x) => {
      const bottom = pixels[y + 1]?.[x] ?? "░";
      const a = pixelColor(top, y / 2, theme), b = pixelColor(bottom, y / 2, theme);
      if (!a && !b) return { glyph: " " };
      if (!a) return { glyph: "▄", color: b };
      if (!b) return { glyph: "▀", color: a };
      return { glyph: a === b ? "█" : "▀", color: a, backgroundColor: b };
    }));
  }
  return rows;
}

// Keep adjacent cells with identical styling in one Text node.
function colorCells(cells: OwlCell[]): React.ReactElement[] {
  const runs: React.ReactElement[] = [];
  for (let start = 0; start < cells.length;) {
    const cell = cells[start]!; let end = start + 1;
    while (end < cells.length && cells[end]!.color === cell.color && cells[end]!.backgroundColor === cell.backgroundColor) end++;
    runs.push(<Text key={start} color={cell.color} backgroundColor={cell.backgroundColor}>{cells.slice(start, end).map((item) => item.glyph).join("")}</Text>);
    start = end;
  }
  return runs;
}

export function Mascot({ theme, eyeOffset = 0, color = chalk.level > 0 && process.env.NO_COLOR === undefined && process.env.FORCE_COLOR !== "0" }: { theme: Theme; eyeOffset?: number; color?: boolean }): React.ReactElement {
  const rows = color ? owlCells(theme, eyeOffset) : undefined;
  const legacy = rows ? undefined : (eyeOffset ? dartEyes(owlHalf(), eyeOffset) : owlHalf());
  return (
    <Box flexDirection="column" width={21} flexShrink={0}>
      {rows
        ? rows.map((row, i) => <Text key={i}>{colorCells(row)}</Text>)
        : legacy!.map((row, i) => <Text key={i}>{colorRow(row, theme)}</Text>)}
    </Box>
  );
}
