// The labs switch (lib/labs.ts; #518 design review): ?labs=on|off as asked, and the stored choice
// read back. Off unless the reader turned it on.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { LABS_KEY, labsParam, labsStored } from "../lib/labs.ts";

describe("labs switch", () => {
  test("L1 on words turn it on, off words off, in any case and spacing", () => {
    for (const v of ["on", "ON", " 1 ", "true", "yes"]) assert.equal(labsParam(v), true, v);
    for (const v of ["off", "Off", "0", "false", "no"]) assert.equal(labsParam(v), false, v);
  });
  test("L2 not asked, or a word it does not know, changes nothing", () => {
    for (const v of [null, undefined, "", "maybe", "onn"]) assert.equal(labsParam(v), null, String(v));
  });
  test("L3 the stored choice is on only when it says on; nothing stored is off", () => {
    assert.equal(labsStored("on"), true);
    for (const v of [null, undefined, "", "off", "1", "true"]) assert.equal(labsStored(v), false, String(v));
  });
  test("L4 the storage key is the app's own", () => {
    assert.equal(LABS_KEY, "cbiolab-labs");
  });
});
