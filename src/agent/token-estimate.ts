// A cheap, provider-agnostic token estimate for the messages we're ABOUT to send.
// The live context gauge keys off the previous turn's reported usage, so a large
// input added on the current turn (a fetched page, a big pasted file, a verbose
// tool result) isn't reflected until after the request — too late. Estimating
// here lets the loop compact (or stop) before sending a prompt that overflows the
// model's context window. ~4 chars/token is the standard rough heuristic for
// English + code; we only need to be right enough to catch genuine overflow, not
// to bill against it.
import type { ChatMessage, ChatRequest } from "../providers/types";
import { zodToJsonSchema } from "../providers/schema-util";

const CHARS_PER_TOKEN = 4;
const PER_MESSAGE_OVERHEAD = 4; // role + delimiters the provider adds around each message
const PER_IMAGE_TOKENS = 1_000; // rough fixed allowance per attached image

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/** Estimate the total tokens of a request: the system prompt plus every message
 *  (content, tool-call arguments, and a flat allowance per image). */
export function estimateMessagesTokens(messages: ChatMessage[], system?: string): number {
  let total = system ? estimateTokens(system) : 0;
  for (const m of messages) {
    total += PER_MESSAGE_OVERHEAD;
    total += estimateTokens(m.content);
    total += estimateTokens(m.name ?? "") + estimateTokens(m.toolCallId ?? "");
    if (m.toolCalls) {
      for (const tc of m.toolCalls) {
        total += 8 + estimateTokens(tc.id) + estimateTokens(tc.name);
        total += estimateTokens(JSON.stringify(tc.arguments ?? {}));
      }
    }
    if (m.images) total += m.images.length * PER_IMAGE_TOKENS;
  }
  return total;
}

export interface RequestTokenEstimate {
  system: number;
  messages: number;
  images: number;
  tools: number;
  total: number;
}

/** Complete component estimate, not a tokenizer or billing guarantee. Includes
 * raw MCP schemas or converted Zod schemas, tool arguments/results and framing.
 * Images use a fixed allowance because provider image tokenization differs. */
export function estimateRequestTokens(req: Pick<ChatRequest, "system" | "messages" | "tools">): RequestTokenEstimate {
  const images = req.messages.reduce((sum, message) => sum + (message.images?.length ?? 0) * PER_IMAGE_TOKENS, 0);
  const messages = estimateMessagesTokens(req.messages) - images;
  const system = req.system ? estimateTokens(req.system) + PER_MESSAGE_OVERHEAD : 0;
  const definitions = (req.tools ?? []).map((tool) => ({
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.parameters ?? zodToJsonSchema(tool.schema) },
  }));
  const tools = definitions.length ? estimateTokens(JSON.stringify(definitions)) + definitions.length * PER_MESSAGE_OVERHEAD : 0;
  return { system, messages, images, tools, total: system + messages + images + tools };
}

export function contextOverflowMessage(model: string, window: number, estimate: RequestTokenEstimate, reserve: number, latest: ChatMessage): string {
  const fmt = (n: number) => n.toLocaleString("en-US");
  const detail = `Estimated request for ${model}: ~${fmt(estimate.total)} input tokens + ${fmt(reserve)} reserved reply tokens exceeds its ${fmt(window)}-token context window. ` +
    `Breakdown: system ${fmt(estimate.system)}, tool schemas ${fmt(estimate.tools)}, conversation ${fmt(estimate.messages)}, images ${fmt(estimate.images)}. `;
  if (estimate.system + estimate.tools + reserve > window) {
    return detail + "Startup instructions and tool schemas alone do not fit. Increase the model's loaded context window or choose a model with more context. /new will not reduce startup overhead.";
  }
  if (estimateMessagesTokens([latest]) + reserve > window) {
    return detail + "The latest user input or its attachments are too large. Reduce that input or use a larger context window.";
  }
  return detail + "The conversation no longer fits. Use /compact or /new, reduce attachments, or choose a larger context window.";
}

/** Last-resort shrink to fit a (small, local) window when compaction couldn't:
 *  drop the OLDEST messages — keeping the first (original context) and the last
 *  (the current request) — until the estimate is within budget. Returns the
 *  trimmed list + how many were dropped (0 if it already fit or can't shrink). */
export function trimToFit(messages: ChatMessage[], system: string | undefined, budgetTokens: number, tools: ChatRequest["tools"] = []): { messages: ChatMessage[]; dropped: number } {
  const msgs = [...messages];
  let dropped = 0;
  while (msgs.length > 2 && estimateRequestTokens({ messages: msgs, system, tools }).total > budgetTokens) {
    msgs.splice(1, 1); // remove the oldest message after the head
    dropped++;
  }
  return { messages: msgs, dropped };
}
