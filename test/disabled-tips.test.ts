// A disabled control says why in its `data-tip` (docs/UI.md), and TooltipLayer finds that tip from
// the element under the pointer. `pointer-events: none` on a disabled control sends the pointer to
// whatever is beneath it, so its tip never shows — and a click passes on to that element too (a
// disabled icon inside a study row's <label> ticked the row). A disabled native control already
// receives no click, and Radix ignores selecting a disabled item, so nothing needs it.
// The browser half of this is in test/e2e/homepage.cjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? files(join(dir, d.name)) : /\.(tsx|ts|css)$/.test(d.name) ? [join(dir, d.name)] : []);
}

// a Tailwind variant naming the disabled state (`disabled:`, `data-[disabled]:`, `aria-disabled:`,
// `peer-disabled:`…) ending in pointer-events-none, or CSS giving `:disabled`/`[disabled]`/
// `[aria-disabled…]`/`[data-disabled…]` `pointer-events: none`
const TW = /\S*disabled\S*:pointer-events-none/g;
const CSS = /[^{}]*(?::disabled|\[(?:aria-|data-)?disabled[^\]]*\])[^{}]*\{[^}]*pointer-events:\s*none/g;

const findings = (text: string) => [...text.matchAll(TW), ...text.matchAll(CSS)].map((m) => m[0].trim());

test("the rule catches each way of writing it", () => {
  for (const bad of [
    `"inline-flex disabled:pointer-events-none disabled:opacity-50"`,
    `"px-2 data-[disabled]:pointer-events-none"`,
    `"aria-disabled:pointer-events-none"`,
    `button:disabled { opacity: 0.5; pointer-events: none; }`,
    `.chip[aria-disabled="true"] { pointer-events: none }`,
  ]) assert.equal(findings(bad).length, 1, bad);
  for (const fine of [
    `"disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:pointer-events-none"`,
    `button:disabled { opacity: 0.5; cursor: not-allowed; }`,
    `.busy { opacity: 0.45; pointer-events: none; }`,
    // a label in a disabled group is not a control and carries no tip of its own
    `"group-data-[disabled=true]:opacity-50"`,
  ]) assert.deepEqual(findings(fine), [], fine);
});

test("no disabled control in app/ is made transparent to the pointer", () => {
  const hits = files("app").flatMap((f) => findings(readFileSync(f, "utf8")).map((m) => f + ": " + m))
    // a label in a disabled group (app/_ui/label.tsx) is not a control and carries no tip of its own
    .filter((h) => !/group-data-\[disabled=true\]:pointer-events-none/.test(h));
  assert.deepEqual(hits, []);
});
