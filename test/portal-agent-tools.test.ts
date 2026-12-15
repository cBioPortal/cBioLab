// The portal pages' assistant tools (app/portal/agent-tools.ts): which tab a name points at, and
// the answers a tool gives before the page is laid out. The tools that run the engine are checked
// in the browser.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { portalTools, readAnalysis, resolveTab, tabArg, type PortalBridge } from "../app/portal/agent-tools.ts";
import type { PageLayout } from "../app/portal/page-doc.ts";

const layout: PageLayout = {
  doc: { study: "s", cohorts: {}, views: [] }, titles: ["A", "B", "C"], names: [], left: ["Pathways: no data"],
  tabs: [
    { title: "Summary", views: [0, 1] },
    { title: "Clinical Data", sub: [{ title: "Patient", views: [2] }, { title: "Samples", views: [1] }] },
    { title: "Trials", views: [], pending: "matching trials" }
  ]
};

describe("a portal page's assistant tools", () => {
  test("a tab is found by its title, any case; the open tab when none is named", () => {
    assert.deepEqual(resolveTab(layout, "summary", ""), { key: "Summary", views: [0, 1] });
    assert.deepEqual(resolveTab(layout, undefined, "Summary"), { key: "Summary", views: [0, 1] });
    assert.equal(resolveTab(layout, undefined, "").key, "Summary");
  });
  test("a tab with sub-tabs opens its named sub-tab, or its first", () => {
    assert.deepEqual(resolveTab(layout, "Clinical Data › Samples", ""), { key: "Clinical Data › Samples", views: [1] });
    assert.deepEqual(resolveTab(layout, "Clinical Data", ""), { key: "Clinical Data › Patient", views: [2] });
  });
  test("a tab not built yet says what it will show", () => {
    assert.equal(resolveTab(layout, "Trials", "").pending, "matching trials");
  });
  test("an unknown tab or sub-tab is refused, listing what there is", () => {
    assert.throws(() => resolveTab(layout, "Nope", ""), /the tabs are: Summary, Clinical Data, Trials/);
    assert.throws(() => resolveTab(layout, "Clinical Data › Nope", ""), /sub-tabs are: Patient, Samples/);
  });
  test("a sub-tab named on a tab that has none is refused, not dropped", () => {
    assert.throws(() => resolveTab(layout, "Summary › Mutations", ""), /"Summary" has no sub-tabs.*"Mutations"/);
    assert.throws(() => resolveTab(layout, "Trials › X", ""), /"Trials" has no sub-tabs/);
  });
  test("an analysis response that is not a result throws what went wrong", async () => {
    const res = (body: string, status: number) => new Response(body, { status });
    await assert.rejects(readAnalysis(res("<html>Bad Gateway</html>", 502)), /HTTP 502\): <html>Bad Gateway/);
    await assert.rejects(readAnalysis(res(JSON.stringify({ error: "unknown study x" }), 400)), /HTTP 400\): unknown study x/);
    await assert.rejects(readAnalysis(res(JSON.stringify({ message: "rate limited" }), 429)), /HTTP 429\): rate limited/);
    await assert.rejects(readAnalysis(res("", 500)), /HTTP 500\)$/);
    await assert.rejects(readAnalysis(res("<html>ok?</html>", 200)), /not JSON/);
    await assert.rejects(readAnalysis(res(JSON.stringify({ error: "refused" }), 200)), /refused/);
    assert.deepEqual(await readAnalysis(res(JSON.stringify({ cohorts: {}, views: [] }), 200)), { cohorts: {}, views: [] });
  });
  test("with no name, the open tab is read as the page reads it: a title that is not there shows the first tab", () => {
    assert.deepEqual(resolveTab(layout, undefined, "Foo"), { key: "Summary", views: [0, 1] });
    assert.deepEqual(resolveTab(layout, undefined, "Clinical Data › Nope"), { key: "Clinical Data › Patient", views: [2] });
    assert.deepEqual(resolveTab(layout, undefined, "Summary › Nope"), { key: "Summary", views: [0, 1] });
    assert.deepEqual(resolveTab(layout, undefined, "Clinical Data › Samples"), { key: "Clinical Data › Samples", views: [1] });
  });
  test("a name given is never swapped for another tab", () => {
    assert.throws(() => resolveTab(layout, "Foo", "Summary"), /no tab "Foo"/);
    assert.throws(() => resolveTab(layout, "Clinical Data › Nope", "Summary"), /no sub-tab "Nope"/);
  });
  test("while the page lays out its tabs, an open tab that is not there yet is waited for, not swapped for the first", () => {
    assert.throws(() => resolveTab({ ...layout, partial: true }, undefined, "Foo"), /still laying out/);
  });
  test("portal_get_page names the tab the page shows, not a ?tab= that is not on it", async () => {
    const bridge: PortalBridge = { page: "patient", subject: {}, doc: layout.doc, layout, open: "Foo", openTab: () => {} };
    const page = (await portalTools(() => bridge).find((t) => t.name === "portal_get_page")!.run({})) as { openTab: string };
    assert.equal(page.openTab, "Summary");
  });
  test("a tab's numbers are asked one view at a time, in the page's own mode, and a failing view is reported beside the others", async () => {
    const asked: { url: string; views: unknown[] }[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { views: { kind: string }[] };
      asked.push({ url: String(url), views: body.views });
      return body.views[0].kind === "bad" ? new Response(JSON.stringify({ error: "unknown attribute X" }), { status: 400 })
        : new Response(JSON.stringify({ involvedStudies: ["s"], stats: { ms: 1 }, cohorts: {}, views: [{ kind: "nothing", empty: true }] }), { status: 200 });
    }) as typeof fetch;
    try {
      const doc = { study: "s", cohorts: {}, views: [{ kind: "ok" }, { kind: "bad" }] } as never;
      const two: PageLayout = { doc, titles: ["Fine", "Broken"], names: [], left: [], tabs: [{ title: "T", views: [0, 1] }] };
      const bridge: PortalBridge = { page: "patient", subject: {}, doc, layout: two, open: "", openTab: () => {} };
      const text = String(await portalTools(() => bridge).find((t) => t.name === "portal_get_tab_results")!.run({}));
      assert.equal(asked.length, 2);
      assert.ok(asked.every((a) => a.views.length === 1 && /\?oncoprint=spec$/.test(a.url)), JSON.stringify(asked));
      assert.match(text, /View 0 \(Fine\)\nAnalysis over s/);
      assert.match(text, /View 1 \(Broken\): could not be computed — .*HTTP 400\): unknown attribute X/);
    } finally { globalThis.fetch = real; }
  });
  test("a tab argument is a string or nothing; anything else is refused naming what was given", () => {
    assert.equal(tabArg(undefined), undefined);
    assert.equal(tabArg(null), undefined);
    assert.equal(tabArg(""), undefined);
    assert.equal(tabArg("Summary"), "Summary");
    assert.throws(() => tabArg(2), /a string.*got 2/);
    assert.throws(() => tabArg({ a: 1 }), /got \{"a":1\}/);
  });
  test("a tool given a tab that is not a string says so, instead of a TypeError", async () => {
    const bridge: PortalBridge = { page: "patient", subject: {}, doc: layout.doc, layout, open: "", openTab: () => {} };
    const tools = portalTools(() => bridge);
    await assert.rejects(tools.find((t) => t.name === "portal_get_tab_results")!.run({ tab: 2 }), /got 2/);
    await assert.rejects(tools.find((t) => t.name === "portal_open_tab")!.run({ tab: 2 }), /got 2/);
  });
  test("before the page is laid out, tools say so instead of failing", async () => {
    const bridge: PortalBridge = { page: "patient", subject: { study: "s" }, doc: null, layout: null, open: "", openTab: () => {} };
    const tools = portalTools(() => bridge);
    const page = (await tools.find((t) => t.name === "portal_get_page")!.run({})) as { ready: boolean };
    assert.equal(page.ready, false);
    assert.match(String(await tools.find((t) => t.name === "portal_get_tab_results")!.run({})), /still laying itself out/);
  });
  test("opening a tab goes through the page, by the tab's own title", async () => {
    const opened: string[] = [];
    const bridge: PortalBridge = { page: "patient", subject: {}, doc: layout.doc, layout, open: "", openTab: (k) => opened.push(k) };
    await portalTools(() => bridge).find((t) => t.name === "portal_open_tab")!.run({ tab: "clinical data › samples" });
    assert.deepEqual(opened, ["Clinical Data › Samples"]);
  });
});
