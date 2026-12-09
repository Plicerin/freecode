/** Bound untrusted tool payloads before schema validation, approval rendering,
 * or argument snapshots. These are independent of provider token estimates. */
export function inputBoundsError(value: unknown): string | undefined {
  let bytes = 0, nodes = 0;
  const seen = new Set<object>();
  const visit = (node: unknown, depth: number): boolean => {
    if (++nodes > 50000 || depth > 64) return false;
    if (typeof node === "string") return (bytes += Buffer.byteLength(node, "utf8")) <= 1024 * 1024;
    if (typeof node === "number") return Number.isFinite(node);
    if (node === null || node === undefined || typeof node === "boolean") return true;
    if (typeof node !== "object" || seen.has(node)) return false;
    seen.add(node);
    if (Array.isArray(node)) {
      if (node.length > 10000) return false;
      for (const item of node) if (!visit(item, depth + 1)) return false;
    } else {
      if (![null, Object.prototype].includes(Object.getPrototypeOf(node))) return false;
      let count = 0;
      for (const key in node) if (Object.prototype.hasOwnProperty.call(node, key)) {
        if (++count > 10000 || !visit(key, depth + 1) || !visit((node as Record<string, unknown>)[key], depth + 1)) return false;
      }
    }
    seen.delete(node);
    return true;
  };
  return visit(value, 0) ? undefined : "Tool arguments exceed safety limits (1 MiB text, 10,000 collection entries, 50,000 nodes, depth 64) or are not finite JSON data.";
}
