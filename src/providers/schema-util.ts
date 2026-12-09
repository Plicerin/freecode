import { z } from "zod";

/** Zod's public converter keeps refinements' underlying fields, descriptions,
 * defaults, and constraints intact without depending on Zod 3 internals. */
export function zodToJsonSchema(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== "object" || !("_zod" in schema)) return { type: "object", properties: {} };
  const result = z.toJSONSchema(schema as z.ZodType, {
    target: "openapi-3.0",
    io: "input",
    override: ({ zodSchema, jsonSchema }) => {
      if (zodSchema._zod.def.type === "object") jsonSchema.additionalProperties = false;
    },
  }) as Record<string, unknown>;
  // Providers use JSON Schema numeric exclusive bounds, while OpenAPI 3 uses
  // boolean flags next to minimum/maximum. Preserve the established wire shape.
  const normalize = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    for (const [exclusive, inclusive] of [["exclusiveMinimum", "minimum"], ["exclusiveMaximum", "maximum"]] as const) {
      if (node[exclusive] === true && typeof node[inclusive] === "number") { node[exclusive] = node[inclusive]; delete node[inclusive]; }
    }
    for (const child of Object.values(node)) normalize(child);
  };
  normalize(result);
  return result;
}
