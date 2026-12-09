import type { ApprovalRequest } from "../permissions/modes";

/** Escape terminal controls and bidi overrides before rendering untrusted arguments. */
export function approvalPreviewText(request: ApprovalRequest): string {
  return request.argsSummary.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

function wrapLine(line: string, columns: number): string[] {
  const wrapped: string[] = [];
  let current = "";
  let width = 0;
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(line)) {
    const cells = /[\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe6f\uff01-\uff60\uffe0-\uffe6]/u.test(segment) ? 2 : /^\p{Mark}+$/u.test(segment) ? 0 : 1;
    if (width + cells > columns && current) { wrapped.push(current); current = ""; width = 0; }
    current += segment;
    width += cells;
  }
  wrapped.push(current);
  return wrapped;
}

export function approvalPreviewPage(request: ApprovalRequest, width: number, height: number, offset = 0): { text: string; offset: number; total: number; end: number } {
  const columns = Math.max(12, Math.floor(width));
  const rows = Math.max(1, Math.floor(height));
  const lines = approvalPreviewText(request).split("\n").flatMap((line) => wrapLine(line, columns));
  const first = Math.max(0, Math.min(Math.floor(offset), Math.max(0, lines.length - rows)));
  return { text: lines.slice(first, first + rows).join("\n"), offset: first, total: lines.length, end: Math.min(lines.length, first + rows) };
}
