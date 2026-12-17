// What a reader is told where an aggregate-only study's small counts are withheld, or are not:
//   N1 Explore says so with no filter applied, and with one; it says nothing for an ordinary study
//   N2 a lollipop's grid never draws a withheld count as 0: while the gene has mutations withheld, an
//      empty cell, class or column total is a dash, and its tooltip says it may be too few to report
//   N3 with nothing withheld a grid's zeros stay zeros, and counts are drawn as they are either way
//   G12 a reader who sees a study's patients through their group's access is told so, and which study
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

process.env.CLICKHOUSE_URL = "http://primary.invalid";
process.env.CLICKHOUSE_DB = "agg_a";
register("./support/tsx-loader.mjs", import.meta.url);
const { renderToStaticMarkup } = await import("react-dom/server");
const { createElement } = await import("react");
const { AlterationGrid, classesOf } = await import("../app/_lollipop/AlterationGrid.tsx");
const { ExploreBar } = await import("../app/lab/explore-bar.tsx");

const none = { driver: 0, vus: 0 };
const TALLY = { missense: { driver: 2123, vus: 0 }, truncating: none, inframe: none, splice: none, fusion: { driver: 0, vus: 41 }, other: none };
const grid = (withheld: number | undefined, annotated: boolean, tally = TALLY) => {
  const html = renderToStaticMarkup(createElement(AlterationGrid as never, { tally, classes: classesOf([tally]), hide: new Set(), onHide: () => {}, withheld, annotated } as never));
  return [...html.matchAll(/<button[^>]*class="lp-badge[^"]*"[^>]*data-tip="([^"]*)"[^>]*>([^<]*)</g)].map((m) => ({ tip: m[1], text: m[2] }));
};

describe("N2, N3 the grid beside a lollipop", () => {
  for (const annotated of [true, false]) test("withheld mutations make an empty cell a dash, annotated " + annotated, () => {
    const held = grid(1989, annotated), whole = grid(0, annotated);
    assert.ok(held.length && held.length === whole.length);
    assert.ok(whole.some((b) => b.text === "0"), "the case has an empty cell");
    held.forEach((b, i) => {
      assert.equal(b.text, whole[i].text === "0" ? "–" : whole[i].text);
      assert.equal(/too few to report/.test(b.tip), whole[i].text === "0", b.tip);
      assert.doesNotMatch(b.tip, /\(0 mutation rows/);
    });
    assert.deepEqual(grid(undefined, annotated), whole);
  });
  test("a column with nothing to count is a dash too", () => {
    const heads = grid(5, true, { ...TALLY, fusion: none }).slice(0, 2).map((b) => b.text);
    assert.deepEqual(heads, [(2123).toLocaleString(), "–"]);
  });
});

describe("N1 Explore's notice", () => {
  const bar = (draft: unknown, withheld?: number, addMode: unknown = null) => renderToStaticMarkup(createElement(ExploreBar as never, { ctx: {
    addMode, exMsg: "", exStudies: ["s"], studies: [{ id: "s" }], explore: { clinical: [], draftCount: 50, ...(withheld == null ? {} : { withheld }) }, exploreBusy: false,
    parseDraft: () => draft, exploring: { vocab: { current: { attrs: [] } } }, chartChecked: () => false, xyCharts: [], showClauseData: () => undefined, customCtx: {},
  } } as never));
  const said = /data-withheld[^>]*>[^<]*a group of fewer than 10 is not shown/;
  const filtered = { all: [{ kind: "clinical", attribute: "SEX", values: ["Female"] }] };
  test("is there before any filter", () => { for (const d of [null, { all: [] }]) assert.match(bar(d, 10), said); });
  test("is there once, with a filter", () => { assert.match(bar(filtered, 10), said); assert.equal(bar(filtered, 10).split("data-withheld").length, 2); });
  test("is absent for an ordinary study", () => { for (const d of [null, filtered]) assert.doesNotMatch(bar(d), /data-withheld/); });
});

describe("G12 Explore's notice of a group's access", () => {
  const filtered = { all: [{ kind: "clinical", attribute: "SEX", values: ["Female"] }] };
  const access = { instance: "a", patientLevel: true, remote: false, shares: [] };
  const studies = [{ id: "held_s", access: { ...access, granted: true } }, { id: "other_held_s", access: { ...access, granted: true } }, { id: "open_s", access }, { id: "unknown_s" }];
  const said = (exStudies: string[], draft: unknown) => [...renderToStaticMarkup(createElement(ExploreBar as never, { ctx: {
    addMode: null, exMsg: "", exStudies, studies, explore: { clinical: [], draftCount: 50 }, exploreBusy: false,
    parseDraft: () => draft, exploring: { vocab: { current: { attrs: [] } } }, chartChecked: () => false, xyCharts: [], showClauseData: () => undefined, customCtx: {},
  } } as never)).matchAll(/data-granted[^>]*>([^<]*)</g)].map((m) => m[1]);
  for (const [when, draft] of [["before any filter", null], ["with a filter", filtered]] as const) {
    test("G12 is there once " + when + ", naming the granted studies selected and no other", () => {
      const [note, ...more] = said(["open_s", "held_s"], draft);
      assert.deepEqual(more, []);
      assert.match(note, /patients of held_s\b.*group.*access/);
      assert.doesNotMatch(note, /open_s|other_held_s/);
    });
    test("G12 is absent " + when + " where no selected study is granted", () => assert.deepEqual(said(["open_s", "unknown_s"], draft), []));
  }
});
