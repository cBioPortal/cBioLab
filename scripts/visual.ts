// Visual regression check: screenshots every page, every Analysis tab state and every gallery
// example (light and dark), and compares them pixel by pixel with a saved baseline.
//
//   node scripts/visual.ts --update              record the baseline from the running app
//   node scripts/visual.ts                       compare the running app against it
//   node scripts/visual.ts --only=example-03     a subset (substring of the shot name)
//
// VISUAL_BASE picks the server (default http://127.0.0.1:3109, this session's next dev). The Explore
// shot picks the e2e suite's two studies (test/e2e/helpers.cjs), one of them the fixture study the
// gate serves as the second database: run that server with CLICKHOUSE2_* from `npm run peer-db`.
// Baselines, current shots and diffs go to .visual/ (ignored by git: they depend on the live
// warehouse and this machine's fonts, so they are a local before/after tool, not a CI fixture).
//
// The shots are scripts/visual/shots.ts; settling and comparing are scripts/visual/shoot.ts. A pull
// request gets its own before and after from CI instead (scripts/visual-pr.ts, docs/UI.md).
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { fmtPct } from "../lib/chart/format.ts";
import { EXAMPLE_SHOTS, PAGES, type Shot } from "./visual/shots.ts";
import { SCHEMES, compare, isNoise, pool, take } from "./visual/shoot.ts";

const require = createRequire(import.meta.url);
const { launch } = require("../e2e-browser.cjs");

const BASE = process.env.VISUAL_BASE || "http://127.0.0.1:3109";
const DIR = new URL("../.visual/", import.meta.url).pathname;
const UPDATE = process.argv.includes("--update");
const ONLY = (process.argv.find((a) => a.startsWith("--only=")) || "").slice(7);
const CONCURRENCY = Number(process.env.VISUAL_CONCURRENCY || 2);

const shots = (): Shot[] => [...PAGES, ...EXAMPLE_SHOTS].filter((s) => !ONLY || s.name.includes(ONLY));

async function main() {
  const list = shots();
  const out = UPDATE ? DIR + "baseline/" : DIR + "current/";
  if (!UPDATE) rmSync(DIR + "diff/", { recursive: true, force: true });
  for (const d of [out, DIR + "diff/"]) mkdirSync(d, { recursive: true });
  if (!UPDATE && !existsSync(DIR + "baseline/")) throw new Error("no baseline: run with --update first");

  const browser = await launch();
  const results: string[] = [];
  let failures = 0;
  const jobs = list.flatMap((s) => SCHEMES.map((scheme) => ({ s, scheme })));
  await pool(jobs, CONCURRENCY, async ({ s, scheme }) => {
    const name = s.name + "-" + scheme;
    try {
      const { png, errors } = await take(browser, BASE, s, scheme);
      writeFileSync(out + name + ".png", png);
      if (UPDATE) results.push("SAVED " + name);
      else {
        const base = DIR + "baseline/" + name + ".png";
        if (!existsSync(base)) { results.push("NEW   " + name + " (no baseline)"); return; }
        const r = compare(readFileSync(base), png, DIR + "diff/" + name + ".png");
        const noise = isNoise(r);
        if (r.changed && !noise) failures++;
        results.push((noise ? "NOISE " : r.changed ? "DIFF  " : "SAME  ") + name +
          (r.changed ? `  ${r.changed} px (${fmtPct(100 * r.changed / r.total, 3)})` : "") + (r.note ? "  " + r.note : ""));
      }
      if (errors.length) results.push("      " + name + " page errors: " + errors.join(" | "));
    } catch (e) {
      failures++;
      results.push("ERROR " + name + ": " + String((e as Error).message).split("\n")[0]);
    }
  });
  await browser.close();
  results.sort((a, b) => a.slice(6).localeCompare(b.slice(6)));
  console.log(results.join("\n"));
  console.log(`\n${jobs.length} shots, ${failures} ${UPDATE ? "errors" : "differ or failed"} — ${out}${!UPDATE && failures ? "  (diffs in " + DIR + "diff/)" : ""}`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
