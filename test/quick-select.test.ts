// The study chooser's quick select buttons (lib/quick-select.ts): the deployment's config read as
// cBioPortal's ServerConfigHelpers.parseConfigFormat reads skin_quick_select_buttons, and a button's
// studies chosen from those listed as the portal's selectAllMatchingStudies does.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { PORTAL_QUICK_SELECT, parseQuickSelect, quickSelectStudies } from "../lib/quick-select.ts";

describe("quick select: parsing the config", () => {
  test("Q1 unset, empty or blank config reads as cbioportal.org's: 2 buttons, no error", () => {
    const portal = parseQuickSelect(PORTAL_QUICK_SELECT);
    assert.equal(portal.buttons.length, 2);
    assert.equal(portal.error, undefined);
    for (const config of [undefined, "", "  "]) {
      const r = parseQuickSelect(config);
      assert.deepEqual(r, portal, `config ${JSON.stringify(config)}`);
      assert.equal(r.error, undefined);
    }
  });
  test("Q2 the default's first button selects ids containing pan_can_atlas, with no tooltip", () => {
    const b = parseQuickSelect(PORTAL_QUICK_SELECT).buttons[0];
    assert.deepEqual(b, { label: "TCGA PanCancer Atlas Studies", match: { contains: "pan_can_atlas" } });
    assert.ok(!("tip" in b));
  });
  test("Q3 the default's second button is the curated set: tooltip and 242 distinct ids", () => {
    const b = parseQuickSelect(PORTAL_QUICK_SELECT).buttons[1];
    assert.equal(b.label, "Curated set of non-redundant studies");
    assert.equal(b.tip, "242 studies that are manually curated including TCGA and non-TCGA studies with no overlapping samples");
    assert.ok("ids" in b.match);
    const ids = b.match.ids;
    assert.equal(ids.length, 242);
    assert.equal(new Set(ids).size, 242);
    assert.equal(ids[0], "acbc_mskcc_2015");
  });
  test("Q4 \"none\" gives no buttons and no error", () => {
    const r = parseQuickSelect("none");
    assert.deepEqual(r.buttons, []);
    assert.equal(r.error, undefined);
  });
  test("Q5 a label and comma-separated ids", () => {
    const r = parseQuickSelect("A#x,y");
    assert.deepEqual(r.buttons, [{ label: "A", match: { ids: ["x", "y"] } }]);
    assert.equal(r.error, undefined);
  });
  test("Q6 entries split on ';', one trailing ';' dropped, a tooltip after '|', a wrapped value is contains", () => {
    const r = parseQuickSelect("A#x;B|Tip B#*abc*;");
    assert.deepEqual(r.buttons, [
      { label: "A", match: { ids: ["x"] } },
      { label: "B", tip: "Tip B", match: { contains: "abc" } },
    ]);
    assert.equal(r.error, undefined);
  });
  test("Q7 a single wrapped value has every '*' removed", () => {
    assert.deepEqual(parseQuickSelect("A#*ab*cd*").buttons, [{ label: "A", match: { contains: "abcd" } }]);
  });
  test("Q8 with two values, '*' is literal: exact ids", () => {
    assert.deepEqual(parseQuickSelect("A#*abc*,def").buttons, [{ label: "A", match: { ids: ["*abc*", "def"] } }]);
  });
  test("Q9 a value not wrapped on both sides is an exact id", () => {
    assert.deepEqual(parseQuickSelect("A#abc*").buttons, [{ label: "A", match: { ids: ["abc*"] } }]);
  });
  test("Q10 a label given twice is one button with the last values", () => {
    assert.deepEqual(parseQuickSelect("A#x;A#y").buttons, [{ label: "A", match: { ids: ["y"] } }]);
  });
  test("Q11 a repeated label keeps its first position and takes its last values", () => {
    assert.deepEqual(parseQuickSelect("A#x;B#y;A#z").buttons, [
      { label: "A", match: { ids: ["z"] } },
      { label: "B", match: { ids: ["y"] } },
    ]);
  });
  test("Q12 an entry without '#' is refused: no buttons and an error naming '#'", () => {
    const r = parseQuickSelect("A#x;Bnohash");
    assert.deepEqual(r.buttons, []);
    assert.equal(typeof r.error, "string");
    assert.match(r.error!, /#/);
  });
  test("Q13 a second '#' is ignored: the first two parts are label and values", () => {
    assert.deepEqual(parseQuickSelect("A#x#y").buttons, [{ label: "A", match: { ids: ["x"] } }]);
  });
  test("Q14 an empty tooltip gives no tip key", () => {
    const [b] = parseQuickSelect("A|#x").buttons;
    assert.equal(b.label, "A");
    assert.ok(!("tip" in b));
  });
});

describe("quick select: the studies a button selects", () => {
  test("S1 contains: listed ids holding the text, in listed order", () => {
    assert.deepEqual(
      quickSelectStudies({ label: "A", match: { contains: "pan_can" } }, ["b_pan_can_atlas", "a", "c_pan_can_x"]),
      ["b_pan_can_atlas", "c_pan_can_x"],
    );
  });
  test("S2 ids: in listed order, ids not listed left out", () => {
    assert.deepEqual(quickSelectStudies({ label: "A", match: { ids: ["c", "a", "zz"] } }, ["a", "b", "c"]), ["a", "c"]);
  });
  test("S3 nothing listed selects nothing", () => {
    assert.deepEqual(quickSelectStudies({ label: "A", match: { contains: "x" } }, []), []);
    assert.deepEqual(quickSelectStudies({ label: "A", match: { contains: "" } }, []), []);
    assert.deepEqual(quickSelectStudies({ label: "A", match: { ids: ["a"] } }, []), []);
  });
  test("S4 \"A#**\" contains \"\" and selects every listed study", () => {
    const [b] = parseQuickSelect("A#**").buttons;
    assert.deepEqual(b.match, { contains: "" });
    assert.deepEqual(quickSelectStudies(b, ["a", "b"]), ["a", "b"]);
  });
});
