import React from "react";
import { renderToString } from "ink";
import { makeTheme } from "../src/tui/theme";
import { test, expect } from "bun:test";
import { OWL, owlHalf, dartEyes, owlPixels, owlCells, Mascot, OWL_MICRO, MASCOT_NAME, MASCOT_BIO } from "../src/tui/mascot";

const countEyes = (rows: string[]) => rows.reduce((n, r) => n + [...r].filter((c) => c === "█").length, 0);

// The owl is rendered row-by-row with per-glyph coloring, so any misaligned
// row (a dropped or extra block from a future edit) would visibly break him.
test("owl rows are all the same width", () => {
  const widths = new Set(OWL.map((r) => [...r].length));
  expect(widths.size).toBe(1);
  expect([...widths][0]).toBeGreaterThan(0);
});

test("owl uses only the expected shading glyphs", () => {
  const allowed = new Set(["░", "▒", "▓", "█", " "]);
  for (const row of OWL) {
    for (const ch of row) expect(allowed.has(ch)).toBe(true);
  }
});

// The coloring trick depends on `█` being the eyes and nothing else — if a
// future edit introduces `█` elsewhere, the "glow only the eyes" logic breaks.
test("the solid █ glyph appears only in the eye rows", () => {
  const eyeRows = OWL.map((r, i) => (r.includes("█") ? i : -1)).filter((i) => i >= 0);
  // Eyes are a small contiguous band, not scattered through the body.
  expect(eyeRows.length).toBeGreaterThan(0);
  expect(eyeRows.length).toBeLessThanOrEqual(5);
  for (let i = 1; i < eyeRows.length; i++) {
    expect(eyeRows[i]! - eyeRows[i - 1]!).toBe(1); // contiguous
  }
});

// The startup banner uses the half-height owl (~50% smaller). It must keep the
// eyes, or the launch blink would have nothing to close.
test("owlHalf is ~half height and keeps the eyes", () => {
  expect(owlHalf().length).toBe(Math.ceil(OWL.length / 2));
  expect(owlHalf().length).toBeLessThan(OWL.length);
  expect(owlHalf().some((r) => r.includes("█"))).toBe(true);
});

test("dartEyes moves the gaze without losing pupils, changing width, or escaping the socket", () => {
  const base = owlHalf();
  for (const off of [-2, -1, 1, 2]) {
    const darted = dartEyes(base, off);
    // Same number of rows, each the same width.
    expect(darted.length).toBe(base.length);
    darted.forEach((r, i) => expect([...r].length).toBe([...base[i]!].length));
    // No pupils gained or lost (they moved, didn't vanish or multiply).
    expect(countEyes(darted)).toBe(countEyes(base));
    // Never painted a pupil over the facial disc (only ░▒▓█ + space glyphs remain).
    const glyphs = new Set(darted.join("").split(""));
    for (const g of glyphs) expect(["░", "▒", "▓", "█", " "].includes(g)).toBe(true);
  }
  // A rightward dart actually shifts something (the result differs from center).
  expect(dartEyes(base, 1).join("\n")).not.toBe(base.join("\n"));
});

test("Bubo's identity is intact", () => {
  expect(MASCOT_NAME).toBe("Bubo");
  expect(OWL_MICRO).toBe("(◉‿◉)");
  expect(MASCOT_BIO).toContain("Bubo");
  expect(MASCOT_BIO).toContain("Athena"); // the Clash of the Titans provenance
});


test("B retains every original source row and its additional eye detail", () => {
  const pixels = owlPixels();
  expect(OWL.every((row) => [...row].every((glyph, x) => x % 2 === 0 || glyph === row[x - 1]))).toBe(true);
  expect(pixels.length).toBe(OWL.length);
  expect(new Set(pixels.map((row) => row.length))).toEqual(new Set([21]));
  expect(countEyes(pixels)).toBeGreaterThan(countEyes(owlHalf()));
  expect(pixels[1]).toBe(OWL[1]!.split("").filter((_, x) => x % 2 === 0).join(""));
});

test("B keeps the preview's colors, transparent background, and 21 by 14 footprint", () => {
  const cells = owlCells(makeTheme("dark"));
  expect(cells.length).toBe(14);
  expect(new Set(cells.map((row) => row.length))).toEqual(new Set([21]));
  expect(cells[0]![0]).toEqual({ glyph: " " });
  expect(cells[0]![2]).toEqual({ glyph: "▄", color: "#78acf0" });
  expect(cells.flat().some((cell) => cell.backgroundColor === "#6985a8")).toBe(true);
  expect(cells[12]!.some((cell) => cell.color === "#3c526d")).toBe(true);
});

test("full-detail eye animation preserves the owl and both pupils in every frame", () => {
  const base = owlPixels();
  for (const offset of [-2, -1, 0, 1, 2, NaN, Infinity]) {
    const frame = owlPixels(offset);
    expect(countEyes(frame)).toBe(countEyes(base));
    expect(frame.every((row, y) => row.length === base[y]!.length && [...row].every((glyph, x) => base[y]![x] === "█" || base[y]![x] === " " || glyph === base[y]![x]))).toBe(true);
    expect(owlCells(makeTheme("dark"), offset).length).toBe(14);
  }
  expect(owlPixels(1)).not.toEqual(base);
});

test("actual Ink rendering keeps the footprint in both themes and the legacy monochrome view", () => {
  const strip = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");
  for (const theme of [makeTheme("dark"), makeTheme("light")]) {
    for (const color of [true, false]) {
      const rendered = strip(renderToString(React.createElement(Mascot, { theme, color }), { columns: 21 }));
      const rows = rendered.split("\n");
      expect(rows.length).toBe(14);
      expect(Math.max(...rows.map((row) => [...row].length))).toBeLessThanOrEqual(21);
      if (color) expect(rendered).toMatch(/[▀▄]/);
      else expect(rendered).toContain("▒");
    }
  }
});
