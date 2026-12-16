// The chat sidebar's history (lib/chat-history.ts): text only, capped, and safe when storage is not.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  HISTORY_KEY, MAX_CONVERSATIONS, MAX_MESSAGES, TITLE_CHARS, loadHistory, renamed, saveHistory, setArchived, textOnly, titleOf, toMessages,
  unchanged, withConversation, type Conversation, type StoredMessage
} from "../lib/chat-history.ts";

const user = (text: string, id = "u"): StoredMessage => ({ id, role: "user", text, tools: [] });
const bot = (text: string, id = "a"): StoredMessage => ({ id, role: "assistant", text, tools: [] });

describe("what a saved conversation keeps", () => {
  test("text parts stay; tool inputs and results go; only the tool names remain", () => {
    const kept = textOnly([
      { id: "1", role: "user", parts: [{ type: "text", text: "who is this?" }] },
      { id: "2", role: "assistant", parts: [
        { type: "reasoning", text: "thinking about patient P-1" },
        { type: "tool-portal_get_page", text: undefined },
        { type: "dynamic-tool", toolName: "portal_get_tab_results" },
        { type: "tool-portal_get_page" },
        { type: "text", text: "A woman with breast cancer." }] }
    ] as never);
    assert.deepEqual(kept, [
      { id: "1", role: "user", text: "who is this?", tools: [] },
      { id: "2", role: "assistant", text: "A woman with breast cancer.", tools: ["portal_get_page", "portal_get_tab_results"] }
    ]);
    assert.ok(!JSON.stringify(kept).includes("thinking about"), "reasoning is not kept");
  });
  test("a reopened message's tool names (its metadata) are written again with it", () => {
    const [m] = textOnly([{ id: "2", role: "assistant", parts: [{ type: "text", text: "a" }, { type: "tool-b" }], metadata: { tools: ["a_tool", "b"] } }] as never);
    assert.deepEqual(m.tools, ["a_tool", "b"]);
  });
  test("a message with nothing in it is not kept; system messages are not kept", () => {
    assert.deepEqual(textOnly([{ id: "1", role: "assistant", parts: [{ type: "step-start" }] }, { id: "2", role: "system", parts: [{ type: "text", text: "x" }] }] as never), []);
  });
  test("reopened, a conversation is text with its tool names and its date in metadata", () => {
    const c: Conversation = { id: "c", title: "t", updatedAt: "2026-11-03T10:00:00Z", messages: [user("q"), { ...bot("a"), tools: ["portal_get_page"] }] };
    const m = toMessages(c);
    assert.deepEqual(m[1].parts, [{ type: "text", text: "a" }]);
    assert.deepEqual(m[1].metadata, { tools: ["portal_get_page"], earlier: "2026-11-03T10:00:00Z" });
  });
});

describe("opened and read, not changed", () => {
  const stored = [user("q", "u1"), { ...bot("a", "a1"), tools: ["portal_get_page"] }, { id: "a2", role: "assistant" as const, text: "", tools: ["portal_get_page"] }];
  test("a conversation reopened as it was saved is unchanged: tool names and tool-only messages do not count", () => {
    const reopened = textOnly(toMessages({ id: "c", title: "t", updatedAt: "t", messages: stored }) as never);
    assert.equal(unchanged(stored, reopened), true);
  });
  test("a new message, or different text, is a change", () => {
    assert.equal(unchanged(stored, [user("q", "u1"), bot("a", "a1"), user("more", "u2")]), false);
    assert.equal(unchanged(stored, [user("q", "u1"), bot("a different answer", "a1")]), false);
    assert.equal(unchanged(stored, [bot("q", "u1"), bot("a", "a1")]), false);
  });
});

describe("titles", () => {
  test("the first question's first line, cut to the limit with an ellipsis", () => {
    assert.equal(titleOf([user("What is KRAS?\nmore")]), "What is KRAS?");
    const t = titleOf([user("x".repeat(200))]);
    assert.equal(t.length, TITLE_CHARS);
    assert.ok(t.endsWith("…"));
  });
  test("no question, no title", () => assert.equal(titleOf([bot("hello")]), "Untitled conversation"));
});

describe("the history list", () => {
  test("newest first; writing a conversation again replaces it and keeps a rename", () => {
    let h = withConversation([], "a", [user("first")], "t1").history;
    h = withConversation(h, "b", [user("second")], "t2").history;
    assert.deepEqual(h.map((c) => c.id), ["b", "a"]);
    h = renamed(h, "a", "My title");
    h = withConversation(h, "a", [user("first"), bot("reply")], "t3").history;
    assert.deepEqual(h.map((c) => c.id), ["a", "b"]);
    assert.equal(h[0].title, "My title");
    assert.equal(h[0].messages.length, 2);
  });
  test("an empty conversation is not kept, and leaves the list without it", () => {
    const h = withConversation([], "a", [user("q")], "t").history;
    assert.deepEqual(withConversation(h, "a", [], "t").history, []);
  });
  test("past the cap the oldest are archived, never dropped, and counted", () => {
    let h: Conversation[] = [];
    let archived = 0;
    for (let i = 0; i < MAX_CONVERSATIONS + 3; i++) ({ history: h, archived } = withConversation(h, "c" + i, [user("q" + i)], "t" + i));
    assert.equal(h.length, MAX_CONVERSATIONS + 3, "nothing is removed");
    assert.equal(h.filter((c) => !c.archived).length, MAX_CONVERSATIONS);
    assert.equal(archived, 1, "the one this write archived");
    assert.deepEqual(h.filter((c) => c.archived).map((c) => c.id).sort(), ["c0", "c1", "c2"]);
    assert.equal(h[0].id, "c" + (MAX_CONVERSATIONS + 2));
  });
  test("archiving an entry and restoring it; an archived one does not count toward the cap", () => {
    let h = withConversation([], "a", [user("qa")], "t1").history;
    h = withConversation(h, "b", [user("qb")], "t2").history;
    h = setArchived(h, "a", true);
    assert.deepEqual(h.map((c) => [c.id, !!c.archived]), [["b", false], ["a", true]]);
    assert.equal(h[1].messages[0].text, "qa", "its text is kept");
    h = setArchived(h, "a", false);
    assert.deepEqual(h.map((c) => !!c.archived), [false, false]);
    assert.deepEqual(setArchived(h, "missing", true), h);
  });
  test("writing an archived conversation again (it was continued) makes it active, in place at the top", () => {
    let h = withConversation([], "a", [user("qa")], "t1").history;
    h = withConversation(h, "b", [user("qb")], "t2").history;
    h = setArchived(h, "a", true);
    h = withConversation(h, "a", [user("qa"), bot("more")], "t3").history;
    assert.deepEqual(h.map((c) => [c.id, !!c.archived]), [["a", false], ["b", false]]);
  });
  test("a conversation over the message cap is cut from the front, to start at a question, and marked", () => {
    const long: StoredMessage[] = [];
    for (let i = 0; i < MAX_MESSAGES; i++) long.push(i % 2 ? bot("a" + i, "a" + i) : user("q" + i, "u" + i));
    long.push(bot("extra", "x"));
    const c = withConversation([], "a", long, "t").history[0];
    assert.equal(c.trimmed, true);
    assert.ok(c.messages.length <= MAX_MESSAGES);
    assert.equal(c.messages[0].role, "user");
    assert.equal(c.messages.at(-1)!.text, "extra");
  });
  test("rename; a blank rename changes nothing", () => {
    const h = withConversation([], "a", [user("q")], "t").history;
    assert.equal(renamed(h, "a", "  ")[0].title, "q");
    assert.equal(renamed(h, "a", " New ")[0].title, "New");
  });
});

describe("the store", () => {
  const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
  test("what is saved is read back", () => {
    const s = mem();
    const h = withConversation([], "a", [user("q"), bot("a")], "2026-11-03T10:00:00Z").history;
    assert.equal(saveHistory(s, h), true);
    assert.deepEqual(loadHistory(s), h);
  });
  test("a full or blocked store says so; a missing or damaged one reads as empty", () => {
    assert.equal(saveHistory({ getItem: () => null, setItem: () => { throw new Error("QuotaExceededError"); } }, []), false);
    assert.equal(saveHistory(null, []), false);
    assert.deepEqual(loadHistory(null), []);
    assert.deepEqual(loadHistory({ getItem: () => "{not json", setItem: () => {} }), []);
    assert.deepEqual(loadHistory({ getItem: (k) => k === HISTORY_KEY ? JSON.stringify([{ id: 1 }, { id: "ok", messages: [] }, null]) : null, setItem: () => {} }).map((c) => c.id), ["ok"]);
  });
  test("an entry that is not shaped like a conversation is repaired or left out, so the list never shows undefined", () => {
    const raw = JSON.stringify([
      { id: "x", messages: [{}, { id: "m", role: "user", text: "kept?" }, { id: 3, role: "system", text: "no" }, { id: "n", role: "assistant", text: 5 }] },
      { id: "y", title: 7, updatedAt: null, messages: [{ id: "m2", role: "user", text: "hello", tools: "nope" }], archived: "yes" }
    ]);
    const h = loadHistory({ getItem: () => raw, setItem: () => {} });
    assert.deepEqual(h.map((c) => c.id), ["x", "y"]);
    for (const c of h) {
      assert.equal(typeof c.title, "string");
      assert.ok(c.title.length > 0 && c.title !== "undefined");
      assert.ok(!Number.isNaN(new Date(c.updatedAt).getTime()), "a date that can be shown");
      for (const m of c.messages) { assert.equal(typeof m.text, "string"); assert.ok(m.role === "user" || m.role === "assistant"); assert.ok(Array.isArray(m.tools)); }
    }
    assert.deepEqual(h[0].messages.map((m) => m.text), ["kept?"]);
    assert.equal(h[0].title, "kept?");
    assert.deepEqual(h[1].messages[0].tools, []);
    assert.equal(!!h[1].archived, false, "only true archives");
  });
});
