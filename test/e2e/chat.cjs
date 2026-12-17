// The chat sidebar's history of conversations, and the page's question to it (Summarize). The model is
// stubbed: /api/chat answers "Answer N: <the question>" from a real UI-message stream (built by the
// SDK the route uses), so what is checked is the sidebar — what it keeps, lists, archives and shows.
const HISTORY = "cohortlab.chat.history";
const KEY = "cohortlab.chat.key";
// one saved conversation that used a tool, to see that opening and reading it leaves it as it was
const SEEDED = {
  id: "seeded", title: "Seeded question", updatedAt: "2026-01-02T10:00:00.000Z",
  messages: [
    { id: "s1", role: "user", text: "Seeded question", tools: [] },
    { id: "s2", role: "assistant", text: "", tools: ["portal_get_tab_results"] },   // a step that only called a tool
    { id: "s3", role: "assistant", text: "Seeded answer", tools: ["portal_get_page"] }
  ]
};

async function chat({ browser, ok, BASE }) {
  const { createUIMessageStream, createUIMessageStreamResponse } = await import("ai");
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  // a reader's own key makes the sidebar answer with no model on the server; the history starts with the seeded one
  await ctx.addInitScript(([key, history, seeded]) => {
    try {
      localStorage.setItem(key, "sk-ant-" + "x".repeat(40));
      if (!localStorage.getItem(history)) localStorage.setItem(history, JSON.stringify([seeded]));
    } catch { /* blocked */ }
  }, [KEY, HISTORY, SEEDED]);

  let posts = 0, held = null;
  await ctx.route("**/api/chat", async (route) => {
    const req = route.request();
    if (req.method() === "GET")
      return route.fulfill({ json: { enabled: false, provider: null, model: null, signInRequired: false, ownKeyModel: "claude-sonnet-5-5" } });
    posts++;
    const body = JSON.parse(req.postData() || "{}");
    const last = [...body.messages].reverse().find((m) => m.role === "user");
    const asked = ((last?.parts || []).find((p) => p.type === "text") || {}).text || "";
    if (held) await held.promise;
    const stream = createUIMessageStream({ execute: ({ writer }) => {
      writer.write({ type: "text-start", id: "t" });
      writer.write({ type: "text-delta", id: "t", delta: "Answer " + posts + ": " + asked });
      writer.write({ type: "text-end", id: "t" });
    } });
    const res = createUIMessageStreamResponse({ stream });
    return route.fulfill({ status: 200, headers: Object.fromEntries(res.headers), body: await res.text() });
  });

  const open = async (page) => {
    await page.goto(BASE + "/rationale", { waitUntil: "domcontentloaded" });
    await page.locator("button.chat-launcher").click({ timeout: 60000 });
    await page.locator("aside.chat-sidebar").waitFor();
  };
  const aside = (page) => page.locator("aside.chat-sidebar");
  const ask = async (page, text) => {
    await aside(page).getByPlaceholder("Ask the assistant…").fill(text);
    await aside(page).getByRole("button", { name: "Send" }).click();
  };
  const seen = (page, text, timeout = 15000) => aside(page).getByText(text, { exact: false }).first().waitFor({ timeout }).then(() => true, () => false);
  // shows the list of earlier conversations (a no-op where it is already shown)
  const listOpen = async (page) => {
    const b = aside(page).getByRole("button", { name: "Earlier conversations" });
    if (await b.count()) await b.click();
  };
  // the titles in the main list, not those under Archived
  const titles = (page) => aside(page).locator("button[aria-label^='Open: ']").evaluateAll((bs) => bs.filter((b) => !b.closest("details")).map((b) => b.getAttribute("aria-label").slice(6)));
  const stored = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || "[]").map((c) => ({ id: c.id, title: c.title, archived: !!c.archived, tools: c.messages.flatMap((m) => m.tools), n: c.messages.length })), HISTORY);

  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await open(page);

  // 1. a conversation is kept; a second one leaves the first in the list; the list is newest first
  await ask(page, "first question");
  const first = await seen(page, "Answer 1: first question");
  await aside(page).getByRole("button", { name: "New conversation" }).click();
  await ask(page, "second question");
  const second = await seen(page, "Answer 2: second question");
  await listOpen(page);
  const t1 = await titles(page);
  ok("chat history: finished conversations are listed, newest first", first && second &&
    JSON.stringify(t1) === JSON.stringify(["second question", "first question", "Seeded question"]), JSON.stringify(t1));

  // 2. there is no way to delete everything, or anything: archive instead
  const labels = await aside(page).getByRole("button").evaluateAll((bs) => bs.map((b) => (b.getAttribute("aria-label") || b.textContent || "").trim()));
  ok("chat history: no Clear history and no Delete; each conversation can be archived",
    !labels.some((l) => /clear|delete/i.test(l)) && labels.filter((l) => l.startsWith("Archive: ")).length === 3, labels.filter((l) => /clear|delete|archive/i.test(l)).join(" | "));

  // 3. opening a saved conversation to read it changes nothing: not its order, not its tool names
  await aside(page).getByRole("button", { name: "Open: Seeded question" }).click();
  const reopened = await seen(page, "Seeded answer");
  const note = await seen(page, "Reopened from", 3000);
  await page.waitForTimeout(500);
  const afterOpen = await stored(page);
  ok("chat history: opening a conversation to read it leaves it as it was, tool names and place in the list",
    reopened && note && afterOpen[afterOpen.length - 1].id === "seeded" && afterOpen.find((c) => c.id === "seeded").tools.join() === "portal_get_tab_results,portal_get_page" &&
    afterOpen.find((c) => c.id === "seeded").n === 3,
    JSON.stringify(afterOpen));

  // 4. sending while the list is open goes back to the conversation, where the answer is
  await listOpen(page);
  const listShown = (await aside(page).getByRole("button", { name: /^Open: / }).count()) > 0;
  await ask(page, "typed with the list open");
  const backOnConversation = await seen(page, "Answer 3: typed with the list open");
  ok("chat history: sending while the list is open closes it, and the answer is on screen", listShown && backOnConversation);

  // 5. archiving keeps the text, moves it to Archived, and restoring brings it back
  await listOpen(page);
  await aside(page).getByRole("button", { name: "Archive: second question" }).click();
  const afterArchive = await stored(page);
  const mainTitles = await titles(page);
  const archivedKept = afterArchive.find((c) => c.title === "second question");
  await aside(page).getByText("Archived (1)").click();
  const inArchive = await aside(page).getByRole("button", { name: "Restore: second question" }).count();
  ok("chat history: an archived conversation leaves the list but stays in storage, and is restored from Archived",
    archivedKept && archivedKept.archived && archivedKept.n === 2 && !mainTitles.includes("second question") && inArchive === 1,
    JSON.stringify({ mainTitles, archivedKept }));
  await aside(page).getByRole("button", { name: "Restore: second question" }).click();
  const restored = (await titles(page)).includes("second question") && !(await stored(page)).find((c) => c.title === "second question").archived;
  ok("chat history: a restored conversation is back in the list", restored);

  // 6. archiving the conversation on screen (the seeded one, now with the question typed into it) saves it,
  //    archives it and clears the screen; starting a new conversation does not write it back
  await listOpen(page);
  await aside(page).getByRole("button", { name: "Archive: Seeded question" }).click();
  await page.waitForTimeout(300);
  await aside(page).getByRole("button", { name: "New conversation" }).click();
  await page.waitForTimeout(500);
  const seeded = (await stored(page)).find((c) => c.id === "seeded");
  ok("chat history: archiving the conversation on screen keeps its latest text archived; a new conversation does not write it back",
    !!seeded && seeded.archived === true && seeded.n === 4, JSON.stringify(seeded));

  // 7. two tabs of one browser share the history: a conversation finished in one appears in the other,
  //    and neither one's write removes the other's
  const other = await ctx.newPage();
  await open(other);
  await listOpen(page);
  await ask(other, "asked in the other tab");
  const otherDone = await seen(other, ": asked in the other tab");
  const live = await page.waitForFunction(() => [...document.querySelectorAll("aside.chat-sidebar button[aria-label^='Open: ']")]
    .some((b) => b.getAttribute("aria-label") === "Open: asked in the other tab"), null, { timeout: 8000 }).then(() => true, () => false);
  await aside(page).getByRole("button", { name: "New conversation" }).click();
  await ask(page, "asked in this tab");
  const thisDone = await seen(page, ": asked in this tab");
  await page.waitForTimeout(500);
  const both = (await stored(page)).map((c) => c.title);
  ok("chat history: two tabs share it — each sees the other's conversation, and a write in one does not remove the other's",
    otherDone && thisDone && live && both.includes("asked in the other tab") && both.includes("asked in this tab"), "live=" + live + " " + both.join(" | "));
  await other.close();

  // 8. Summarize (a page's question) while an answer is still being written is refused, with a note;
  //    it does not start a second request
  await aside(page).getByRole("button", { name: "New conversation" }).click();
  held = {}; held.promise = new Promise((r) => { held.release = r; });
  const before = posts;
  await ask(page, "a slow question");
  await aside(page).getByRole("button", { name: "Stop" }).waitFor({ timeout: 10000 });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("cbiolab:ask", { detail: { text: "Summarize this patient", newChat: true } })));
  const said = await seen(page, "An answer is still being written", 5000);
  const noSecond = posts === before + 1;
  held.release(); held = null;
  const finished = await seen(page, ": a slow question");
  await page.waitForTimeout(800);
  const noteGone = (await aside(page).getByText("An answer is still being written").count()) === 0;
  ok("a page's question while an answer is streaming says to wait or press Stop, sends nothing, and the note goes when the answer ends",
    said && noSecond && finished && noteGone, JSON.stringify({ said, noSecond, finished, noteGone }));

  // and when idle it starts a new conversation and is answered, the old one kept
  const prior = (await stored(page)).length;
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("cbiolab:ask", { detail: { text: "Summarize this patient", newChat: true } })));
  const answered = await seen(page, ": Summarize this patient");
  await page.waitForTimeout(500);
  const after = await stored(page);
  ok("a page's question while idle starts a new conversation and leaves the old one in the history",
    answered && after.length === prior + 1 && after.some((c) => c.title === "a slow question"), "history " + prior + " -> " + after.length);

  ok("chat history: no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await ctx.close();
}

module.exports = { chat };
