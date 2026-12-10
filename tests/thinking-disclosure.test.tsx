import React from "react";
import { describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { render } from "ink";
import type { Key } from "ink";
import { thinkingLabel, thinkingDisplayText, thinkingPage, selectThinking, thinkingInput } from "../src/tui/thinking";
import { MessageLine, planStreamFlush, restoredMessagesFromEvents, clampToViewport, type UiMessage } from "../src/commands/repl";
import { makeTheme } from "../src/tui/theme";
import { historyFromEvents } from "../src/session/history";
import type { SessionEvent } from "../src/session/manager";

const key = (value: Partial<Key> = {}) => ({ ctrl: false, escape: false, upArrow: false, downArrow: false, pageUp: false, pageDown: false, ...value });
const thinking = (id: string, text: string): UiMessage => ({ id, text, role: "reasoning" });

describe("thinking disclosure", () => {
  test("renders only a collapsed label even for paragraphs of streamed reasoning", async () => {
    const stdout = new PassThrough();
    let output = "";
    stdout.on("data", (chunk) => { output += String(chunk); });
    const app = render(<MessageLine m={thinking("t", "PRIVATE_THINKING_PARAGRAPH\n".repeat(500))} theme={makeTheme("dark")} />, {
      stdout: stdout as unknown as NodeJS.WriteStream, stdin: new PassThrough() as unknown as NodeJS.ReadStream,
      stderr: new PassThrough() as unknown as NodeJS.WriteStream, exitOnCtrlC: false, patchConsole: false, debug: true,
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(output).toContain(thinkingLabel());
      expect(output).not.toContain("PRIVATE_THINKING_PARAGRAPH");
      expect(output.length).toBeLessThan(500);
    } finally { app.unmount(); app.cleanup(); }
  });

  test("coalescing preserves the full text and separate blocks across tools", () => {
    const first = planStreamFlush({ thinkId: null, answerId: null }, { think: "first\nparagraph", answer: "" }, () => "t1");
    const second = planStreamFlush({ thinkId: "t1", answerId: null }, { think: "\nlast", answer: "answer" }, () => "a1");
    const messages = second.apply(first.apply([]));
    messages.push({ id: "tool", role: "tool", text: "tool output" }, thinking("t2", "second block"));
    expect(selectThinking(messages, 1)?.text).toBe("second block");
    expect(selectThinking(messages, 2)?.text).toBe("first\nparagraph\nlast");
    expect(messages.find((m) => m.role === "assistant")?.text).toBe("answer");
    expect(selectThinking(messages, 3)).toBeUndefined();
  });

  test("selection rejects invalid indices and skips empty blocks", () => {
    const messages = [thinking("t", "retained"), thinking("empty", " \n")];
    for (const n of [0, -1, 1.5, NaN, Infinity]) expect(selectThinking(messages, n)).toBeUndefined();
    expect(selectThinking(messages, 1)?.id).toBe("t");
  });

  test("every paragraph is accessible through bounded pages, including the last", () => {
    const text = Array.from({ length: 70 }, (_, i) => `paragraph-${i}`).join("\n");
    const collected: string[] = [];
    for (let offset = 0; offset < 70; offset += 5) {
      const page = thinkingPage(text, 80, 5, offset);
      expect(page.text.split("\n").length).toBeLessThanOrEqual(5);
      collected.push(page.text);
    }
    expect(collected.join("\n")).toBe(text);
    expect(thinkingPage(text, 80, 5, 10000).end).toBe(70);
    expect(thinkingPage(text, 80, 5, -10).offset).toBe(0);
  });

  test("wraps wide graphemes, preserves blank lines and escapes terminal controls", () => {
    expect(thinkingPage("界".repeat(13), 12, 20).text.split("\n")).toEqual(["界".repeat(6), "界".repeat(6), "界"]);
    expect(thinkingPage("a\r\n\r\nb", 80, 10).text).toBe("a\n\nb");
    const safe = thinkingPage("\x1b[2J\u202eTAIL\ttext", 80, 10).text;
    expect(safe).toContain("\\u001b[2J\\u202eTAIL    text");
    expect(safe).not.toContain("\x1b");
  });

  test("Ctrl+O toggles; closed views leave arrows, Escape and Ctrl+T alone", () => {
    expect(thinkingInput("o", key({ ctrl: true }), false)).toBe("toggle");
    expect(thinkingInput("o", key({ ctrl: true }), true)).toBe("toggle");
    expect(thinkingInput("t", key({ ctrl: true }), false)).toBeUndefined();
    for (const k of [key({ escape: true }), key({ upArrow: true }), key({ pageDown: true })]) {
      expect(thinkingInput("", k, false)).toBeUndefined();
    }
    expect(thinkingInput("", key({ escape: true }), true)).toBe("close");
    expect(thinkingInput("", key({ upArrow: true }), true)).toBe("up");
    expect(thinkingInput("", key({ downArrow: true }), true)).toBe("down");
    expect(thinkingInput("", key({ pageUp: true }), true)).toBe("pageUp");
    expect(thinkingInput("", key({ pageDown: true }), true)).toBe("pageDown");
  });

  test("resumed reasoning remains viewable but does not enter model conversation history", () => {
    const events: SessionEvent[] = [
      { kind: "user", text: "hello", ts: "t" },
      { kind: "thinking", text: "retained reasoning", ts: "t" },
      { kind: "assistant", text: "Hello!", ts: "t" },
    ];
    const restored = restoredMessagesFromEvents(events, "session");
    expect(selectThinking(restored, 1)?.text).toBe("retained reasoning");
    expect(historyFromEvents(events).map((m) => m.content)).toEqual(["hello", "Hello!"]);
  });

  test("hidden reasoning occupies only the label rows in the live budget", () => {
    const label = clampToViewport(thinkingDisplayText(thinking("long", "hidden paragraph\n".repeat(10000))), 8, 80);
    expect(label.rows).toBe(1);
    expect(label.clipped).toBe(false);
    expect(thinkingLabel(true)).toContain("collapse");
  });
});
